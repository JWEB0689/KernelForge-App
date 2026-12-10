#!/usr/bin/env python3
"""Create a GitHub Pull Request automatically from an issue or failed workflow run.

Includes failure-signature deduplication, issue retry circuit-breaking, prior
rejected-PR context, regression-test prompting, and pre-push verification with
one self-correction pass.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import py_compile
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

MAX_LOG_CHARS = 12_000
MAX_FILE_CHARS = 4_000
MAX_CONTEXT_FILES = 8
DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"

ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
VOLATILE_RE = re.compile(
    r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?"
    r"|[0-9a-f]{7,40}"
    r"|\b\d{4,}\b"
)
ERROR_LINE_RE = re.compile(
    r"(?i)(error:|fatal:|exception|traceback|assertionerror|failed|syntaxerror|modulenotfounderror|exit code [1-9])"
)


def run(cmd: list[str], *, check: bool = True) -> str:
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if check and proc.returncode != 0:
        raise RuntimeError(
            f"Command failed ({proc.returncode}): {' '.join(cmd)}\n{proc.stderr.strip()}"
        )
    return proc.stdout.strip()


def safe_repo_path(
    repo_root: Path, rel_path: str, *, allow_workflow_edits: bool = True
) -> Path:
    if not rel_path or rel_path.startswith("/") or rel_path.startswith("\\"):
        raise ValueError(f"Unsafe path: {rel_path!r}")
    root = repo_root.resolve()
    target = (root / rel_path).resolve()
    if root != target and root not in target.parents:
        raise ValueError(f"Path escapes repository root: {rel_path!r}")
    rel_parts = target.relative_to(root).parts
    if not rel_parts or rel_parts[0] == ".git":
        raise ValueError(f"Refusing to modify internal path: {rel_path!r}")
    if (
        not allow_workflow_edits
        and len(rel_parts) >= 2
        and rel_parts[0] == ".github"
        and rel_parts[1] == "workflows"
    ):
        raise ValueError(
            f"Refusing to modify workflow file {rel_path!r} without AUTO_PR_TOKEN"
        )
    return target


def normalize_error_signature(workflow_name: str, failed_log: str) -> str:
    """Build a stable 10-char signature from workflow name + first key error line."""
    clean = ANSI_RE.sub("", failed_log or "")
    lines = [ln.strip() for ln in clean.splitlines() if ln.strip()]
    key_line = ""
    for ln in lines:
        if ERROR_LINE_RE.search(ln):
            key_line = ln
            break
    if not key_line and lines:
        key_line = lines[-1]
    normalized = VOLATILE_RE.sub("<N>", key_line).lower()[:200]
    wf_name = (workflow_name or "").strip().lower()
    digest = hashlib.sha256(f"{wf_name}\n{normalized}".encode("utf-8")).hexdigest()
    return digest[:10]


def extract_mentioned_files(
    text: str, tracked_files: list[str], limit: int = MAX_CONTEXT_FILES
) -> list[str]:
    selected: list[str] = []
    seen: set[str] = set()
    by_basename: dict[str, list[str]] = {}
    for f in tracked_files:
        by_basename.setdefault(Path(f).name, []).append(f)

    for f in tracked_files:
        if f in text and f not in seen:
            selected.append(f)
            seen.add(f)
            if len(selected) >= limit:
                return selected

    tokens = set(re.findall(r"[A-Za-z0-9_.-]+\.[A-Za-z0-9]+", text))
    for token in sorted(tokens):
        matches = by_basename.get(token, [])
        if len(matches) == 1 and matches[0] not in seen:
            selected.append(matches[0])
            seen.add(matches[0])
            if len(selected) >= limit:
                return selected
    return selected


def parse_llm_json(raw: str) -> dict:
    cleaned = raw.strip()
    fence = re.match(r"^```(?:json)?\s*(.*?)\s*```$", cleaned, flags=re.DOTALL)
    if fence:
        cleaned = fence.group(1).strip()
    data = json.loads(cleaned)
    if not isinstance(data, dict) or not isinstance(data.get("changes"), list):
        raise ValueError("LLM response must be a JSON object with a 'changes' list")
    for item in data["changes"]:
        if (
            not isinstance(item, dict)
            or not isinstance(item.get("path"), str)
            or not isinstance(item.get("content"), str)
        ):
            raise ValueError("Each change must contain string 'path' and 'content'")
    return data


def apply_changes(
    repo_root: Path, changes: list[dict], *, allow_workflow_edits: bool = True
) -> list[str]:
    written: list[str] = []
    targets = [
        (
            safe_repo_path(repo_root, c["path"], allow_workflow_edits=allow_workflow_edits),
            c["content"],
            c["path"],
        )
        for c in changes
    ]
    for target, content, rel_path in targets:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        written.append(rel_path)
    return written


def verify_changes(repo_root: Path, written: list[str], test_cmd: str = "") -> str | None:
    """Validate syntax of modified files and run optional AUTO_PR_TEST_CMD. Returns error or None."""
    for rel in written:
        path = repo_root / rel
        if path.suffix == ".py":
            try:
                py_compile.compile(str(path), doraise=True)
            except py_compile.PyCompileError as exc:
                return f"Python syntax error in {rel}: {exc}"
        elif path.suffix == ".json":
            try:
                json.loads(path.read_text(encoding="utf-8"))
            except json.JSONDecodeError as exc:
                return f"JSON syntax error in {rel}: {exc}"
    if test_cmd.strip():
        proc = subprocess.run(test_cmd, shell=True, cwd=repo_root, capture_output=True, text=True)
        if proc.returncode != 0:
            out = (proc.stdout + "\n" + proc.stderr).strip()
            return f"Verification command failed ({proc.returncode}):\n{out[-3000:]}"
    return None


def check_existing_pr(branch: str, *, force_retry: bool = False) -> str | None:
    """Return skip reason if an open or previously rejected PR already exists for this branch."""
    if force_retry:
        return None
    raw = run(
        ["gh", "pr", "list", "--head", branch, "--state", "all", "--json", "number,state,url,mergedAt"],
        check=False,
    )
    if not raw:
        return None
    try:
        prs = json.loads(raw)
    except json.JSONDecodeError:
        return None
    if not isinstance(prs, list):
        return None
    for pr in prs:
        if pr.get("state") == "OPEN":
            return f"Open PR already exists for {branch}: {pr.get('url')}"
        if pr.get("state") == "CLOSED" and not pr.get("mergedAt"):
            return f"Previously closed (unmerged) PR exists for {branch}: {pr.get('url')} (set FORCE_RETRY=true to override)"
    return None


def fetch_rejected_attempts() -> str:
    """Fetch recent closed-unmerged auto-pr/* PRs so the model does not repeat failed fixes."""
    raw = run(
        ["gh", "pr", "list", "--state", "closed", "--limit", "15", "--json", "headRefName,title,body,mergedAt"],
        check=False,
    )
    if not raw:
        return ""
    try:
        prs = json.loads(raw)
    except json.JSONDecodeError:
        return ""
    if not isinstance(prs, list):
        return ""
    rejected = [
        p for p in prs
        if (p.get("headRefName") or "").startswith("auto-pr/") and not p.get("mergedAt")
    ][:5]
    if not rejected:
        return ""
    lines = []
    for p in rejected:
        summary = (p.get("body") or "").strip().splitlines()
        snippet = " ".join(summary[:4])[:300]
        lines.append(f"- {p.get('title')} ({p.get('headRefName')}): {snippet}")
    return "\n".join(lines)


def mark_issue_label(issue_number: str, label: str) -> None:
    if not issue_number:
        return
    run(["gh", "label", "create", label, "--color", "ededed", "--force"], check=False)
    run(["gh", "issue", "edit", issue_number, "--add-label", label], check=False)


def fetch_context(
    event_name: str, issue_number: str, run_id: str, *, force_retry: bool = False
) -> tuple[str, str, str, str, str | None]:
    if issue_number:
        raw = run(
            [
                "gh",
                "issue",
                "view",
                issue_number,
                "--json",
                "number,title,body,labels,comments",
            ]
        )
        issue = json.loads(raw)
        label_names = {l.get("name", "") for l in issue.get("labels", [])}
        if not force_retry and ({"auto-pr-attempted", "needs-human"} & label_names):
            return "", "", "", "", f"Issue #{issue['number']} already labeled {sorted(label_names & {'auto-pr-attempted', 'needs-human'})}; skipping repeat run."
        comments = "\n\n".join(
            f"- {c.get('author', {}).get('login', 'user')}: {c.get('body', '')}"
            for c in issue.get("comments", [])
        )
        context = (
            f"GitHub Issue #{issue['number']}: {issue['title']}\n\n"
            f"Description:\n{issue.get('body') or '(empty)'}\n\n"
            f"Comments:\n{comments or '(none)'}"
        )
        branch = f"auto-pr/issue-{issue['number']}"
        title = f"fix: resolve #{issue['number']} ({issue['title'][:60]})"
        footer = f"Closes #{issue['number']}"
        return branch, title, footer, context, None

    if run_id:
        raw = run(
            [
                "gh",
                "run",
                "view",
                run_id,
                "--json",
                "databaseId,name,url,headBranch,headSha,conclusion",
            ]
        )
        meta = json.loads(raw)
        failed_log = run(["gh", "run", "view", run_id, "--log-failed"], check=False)
        wf_name = meta.get("name") or "workflow"
        sig = normalize_error_signature(wf_name, failed_log)
        if len(failed_log) > MAX_LOG_CHARS:
            failed_log = "...[truncated]...\n" + failed_log[-MAX_LOG_CHARS:]
        context = (
            f"Failed GitHub Actions Workflow: {wf_name} (run {run_id}, signature {sig})\n"
            f"Branch: {meta.get('headBranch')} | Commit: {meta.get('headSha')}\n"
            f"URL: {meta.get('url')}\n\n"
            f"Failed Job Logs:\n{failed_log or '(no failed log output captured)'}"
        )
        branch = f"auto-pr/fix-{sig}"
        title = f"fix: repair failed workflow {wf_name}"
        footer = f"Addresses failed workflow run: {meta.get('url') or run_id} (signature `{sig}`)"
        return branch, title, footer, context, None

    raise SystemExit(
        f"No ISSUE_NUMBER or WORKFLOW_RUN_ID provided for event {event_name!r}."
    )


def call_llm(
    base_url: str,
    api_key: str,
    model: str,
    prompt: str,
    *,
    allow_workflow_edits: bool = True,
) -> dict:
    url = f"{base_url.rstrip('/')}/chat/completions"
    wf_rule = (
        ""
        if allow_workflow_edits
        else " Do NOT modify files under .github/workflows/ (if the only fix requires editing a workflow file, return an empty changes list)."
    )
    # shortcut: replaces full file contents from LLM output; switch to unified diff patching for very large files
    payload = {
        "model": model,
        "temperature": 0.1,
        "response_format": {"type": "json_object"},
        "messages": [
            {
                "role": "system",
                "content": (
                    "You are an automated software engineer fixing a GitHub issue or CI failure. "
                    "Fix the root cause (not a superficial workaround), add or update a regression test if the repository has tests, "
                    "and do not repeat any previously rejected Auto-PR attempts listed in the prompt. "
                    "Return ONLY valid JSON with keys: "
                    '"summary" (short markdown explanation of the root cause, fix, and how it prevents recurrence) and '
                    '"changes" (list of {"path": "relative/file/path", "content": "full updated file text"}). '
                    f"Make the smallest complete fix.{wf_rule} "
                    "If you cannot safely fix it, return an empty changes list."
                ),
            },
            {"role": "user", "content": prompt},
        ],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "github-auto-pr/2.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"LLM API error {exc.code}: {detail[:500]}") from exc
    content = body["choices"][0]["message"]["content"]
    return parse_llm_json(content)


def build_prompt(repo_root: Path, problem_context: str, rejected_context: str = "") -> str:
    tracked = run(["git", "ls-files"]).splitlines()
    mentioned = extract_mentioned_files(problem_context, tracked)
    snippets = []
    for rel in mentioned:
        path = repo_root / rel
        if path.is_file():
            text = path.read_text(encoding="utf-8", errors="replace")[:MAX_FILE_CHARS]
            snippets.append(f"### {rel}\n```\n{text}\n```")

    file_tree = "\n".join(tracked[:200])
    rejected_block = (
        f"\n\n## Previously Rejected Auto-PR Attempts (Do Not Repeat)\n{rejected_context}"
        if rejected_context
        else ""
    )
    return (
        f"## Problem Report\n{problem_context}"
        f"{rejected_block}\n\n"
        f"## Repository Files (up to 200)\n{file_tree}\n\n"
        f"## Relevant File Contents\n"
        + ("\n\n".join(snippets) if snippets else "(none matched automatically)")
    )


def open_or_update_pr(branch: str, title: str, body: str, draft: bool) -> str:
    run(["git", "config", "user.name", "github-actions[bot]"])
    run(["git", "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"])
    run(["git", "checkout", "-B", branch])
    run(["git", "add", "-A"])

    if not run(["git", "status", "--porcelain"]):
        print("No effective file changes after applying patch; skipping PR.")
        return ""

    run(["git", "commit", "-m", title])
    run(["git", "push", "--force-with-lease", "-u", "origin", branch])

    existing_raw = run(
        ["gh", "pr", "list", "--head", branch, "--state", "open", "--json", "url"],
        check=False,
    )
    existing = []
    if existing_raw:
        try:
            parsed = json.loads(existing_raw)
            if isinstance(parsed, list):
                existing = parsed
        except json.JSONDecodeError:
            pass
    if existing:
        pr_url = existing[0]["url"]
        run(["gh", "pr", "edit", pr_url, "--title", title, "--body", body], check=False)
        print(f"Updated existing PR: {pr_url}")
        return pr_url

    cmd = ["gh", "pr", "create", "--head", branch, "--title", title, "--body", body]
    if draft:
        cmd.append("--draft")
    pr_url = run(cmd)
    print(f"Created PR: {pr_url}")
    return pr_url


def filter_changes(changes: list[dict], *, allow_workflow_edits: bool) -> list[dict]:
    if allow_workflow_edits:
        return changes
    kept = [
        c for c in changes
        if Path(c["path"]).parts[:2] != (".github", "workflows")
    ]
    if len(kept) != len(changes):
        print("Skipping .github/workflows/* edits because AUTO_PR_TOKEN is not configured.")
    return kept


def main() -> int:
    parser = argparse.ArgumentParser(description="Automated GitHub PR creator")
    parser.add_argument("--dry-run", action="store_true", help="Generate and print changes without pushing or opening a PR")
    args = parser.parse_args()

    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        print("Error: GEMINI_API_KEY secret is not set.", file=sys.stderr)
        return 1

    repo_root = Path.cwd()
    event_name = os.environ.get("EVENT_NAME", "workflow_dispatch")
    issue_number = os.environ.get("ISSUE_NUMBER", "").strip()
    run_id = os.environ.get("WORKFLOW_RUN_ID", "").strip()
    base_url = os.environ.get("GEMINI_BASE_URL", DEFAULT_GEMINI_BASE_URL).strip()
    model = os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip()
    draft = os.environ.get("AUTO_PR_DRAFT", "true").lower() != "false"
    allow_workflow_edits = os.environ.get("ALLOW_WORKFLOW_EDITS", "false").lower() == "true"
    force_retry = (
        os.environ.get("FORCE_RETRY", "false").lower() == "true"
        or event_name == "workflow_dispatch"
    )
    test_cmd = os.environ.get("AUTO_PR_TEST_CMD", "").strip()

    branch, title, footer, context, skip_reason = fetch_context(
        event_name, issue_number, run_id, force_retry=force_retry
    )
    if skip_reason:
        print(skip_reason)
        return 0

    pr_skip = check_existing_pr(branch, force_retry=force_retry)
    if pr_skip:
        print(pr_skip)
        return 0

    rejected_context = fetch_rejected_attempts()
    prompt = build_prompt(repo_root, context, rejected_context)
    result = call_llm(
        base_url, api_key, model, prompt, allow_workflow_edits=allow_workflow_edits
    )

    changes = filter_changes(result.get("changes", []), allow_workflow_edits=allow_workflow_edits)
    if not changes:
        print("Model returned no applicable changes; skipping PR creation.")
        return 0

    summary = result.get("summary", "Automated fix generated from repository context.").strip()
    if args.dry_run:
        print(json.dumps({"branch": branch, "title": title, "summary": summary, "files": [c["path"] for c in changes]}, indent=2))
        return 0

    written = apply_changes(repo_root, changes, allow_workflow_edits=allow_workflow_edits)
    verify_err = verify_changes(repo_root, written, test_cmd)
    if verify_err:
        print(f"Initial verification failed; requesting one self-correction:\n{verify_err}")
        run(["git", "checkout", "--", "."], check=False)
        run(["git", "clean", "-fd"], check=False)
        retry_prompt = f"{prompt}\n\n## Previous Patch Failed Verification\n{verify_err}\nFix the error and return corrected JSON."
        result = call_llm(
            base_url, api_key, model, retry_prompt, allow_workflow_edits=allow_workflow_edits
        )
        changes = filter_changes(result.get("changes", []), allow_workflow_edits=allow_workflow_edits)
        if not changes:
            print("Self-correction returned no changes; aborting PR.")
            mark_issue_label(issue_number, "needs-human")
            return 0
        summary = result.get("summary", summary).strip()
        written = apply_changes(repo_root, changes, allow_workflow_edits=allow_workflow_edits)
        verify_err2 = verify_changes(repo_root, written, test_cmd)
        if verify_err2:
            print(f"Verification failed after self-correction; aborting PR:\n{verify_err2}")
            run(["git", "checkout", "--", "."], check=False)
            run(["git", "clean", "-fd"], check=False)
            mark_issue_label(issue_number, "needs-human")
            return 0

    body = (
        f"## Summary\n{summary}\n\n"
        f"## Files Changed\n" + "\n".join(f"- `{p}`" for p in written) + f"\n\n{footer}\n\n"
        f"---\n*Generated automatically by Auto PR. Please review before merging.*"
    )
    pr_url = open_or_update_pr(branch, title, body, draft)
    if pr_url and issue_number:
        mark_issue_label(issue_number, "auto-pr-attempted")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
