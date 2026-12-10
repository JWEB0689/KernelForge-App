#!/usr/bin/env python3
"""Create a GitHub Pull Request automatically from an issue or failed workflow run."""

from __future__ import annotations

import argparse
import json
import os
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


def extract_mentioned_files(
    text: str, tracked_files: list[str], limit: int = MAX_CONTEXT_FILES
) -> list[str]:
    selected: list[str] = []
    seen: set[str] = set()
    by_basename: dict[str, list[str]] = {}
    for f in tracked_files:
        by_basename.setdefault(Path(f).name, []).append(f)

    # First pass: exact relative path matches in the issue or failure log.
    for f in tracked_files:
        if f in text and f not in seen:
            selected.append(f)
            seen.add(f)
            if len(selected) >= limit:
                return selected

    # Second pass: unique basename matches (e.g. stack traces showing only filename).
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
    # Validate all paths before writing anything so a bad entry leaves disk untouched.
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


def fetch_context(
    event_name: str, issue_number: str, run_id: str
) -> tuple[str, str, str, str]:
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
        return branch, title, footer, context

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
        if len(failed_log) > MAX_LOG_CHARS:
            failed_log = "...[truncated]...\n" + failed_log[-MAX_LOG_CHARS:]
        context = (
            f"Failed GitHub Actions Workflow: {meta.get('name')} (run {run_id})\n"
            f"Branch: {meta.get('headBranch')} | Commit: {meta.get('headSha')}\n"
            f"URL: {meta.get('url')}\n\n"
            f"Failed Job Logs:\n{failed_log or '(no failed log output captured)'}"
        )
        branch = f"auto-pr/run-{run_id}"
        title = f"fix: repair failed workflow {meta.get('name', run_id)}"
        footer = f"Addresses failed workflow run: {meta.get('url', run_id)}"
        return branch, title, footer, context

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
                    "Return ONLY valid JSON with keys: "
                    '"summary" (short markdown explanation of the root cause and fix) and '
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
            "User-Agent": "github-auto-pr/1.0",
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


def build_prompt(repo_root: Path, problem_context: str) -> str:
    tracked = run(["git", "ls-files"]).splitlines()
    mentioned = extract_mentioned_files(problem_context, tracked)
    snippets = []
    for rel in mentioned:
        path = repo_root / rel
        if path.is_file():
            text = path.read_text(encoding="utf-8", errors="replace")[:MAX_FILE_CHARS]
            snippets.append(f"### {rel}\n```\n{text}\n```")

    file_tree = "\n".join(tracked[:200])
    return (
        f"## Problem Report\n{problem_context}\n\n"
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

    existing = json.loads(
        run(["gh", "pr", "list", "--head", branch, "--state", "open", "--json", "url"])
    )
    if existing:
        pr_url = existing[0]["url"]
        print(f"Updated existing PR: {pr_url}")
        return pr_url

    cmd = ["gh", "pr", "create", "--head", branch, "--title", title, "--body", body]
    if draft:
        cmd.append("--draft")
    pr_url = run(cmd)
    print(f"Created PR: {pr_url}")
    return pr_url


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

    branch, title, footer, context = fetch_context(event_name, issue_number, run_id)
    prompt = build_prompt(repo_root, context)
    result = call_llm(
        base_url, api_key, model, prompt, allow_workflow_edits=allow_workflow_edits
    )

    changes = result.get("changes", [])
    if not allow_workflow_edits:
        kept = [c for c in changes if not c["path"].lstrip("./").startswith(".github/workflows/")]
        if len(kept) != len(changes):
            print("Skipping .github/workflows/* edits because AUTO_PR_TOKEN is not configured.")
        changes = kept

    if not changes:
        print("Model returned no applicable changes; skipping PR creation.")
        return 0

    summary = result.get("summary", "Automated fix generated from repository context.").strip()
    if args.dry_run:
        print(json.dumps({"branch": branch, "title": title, "summary": summary, "files": [c["path"] for c in changes]}, indent=2))
        return 0

    written = apply_changes(repo_root, changes, allow_workflow_edits=allow_workflow_edits)
    body = (
        f"## Summary\n{summary}\n\n"
        f"## Files Changed\n" + "\n".join(f"- `{p}`" for p in written) + f"\n\n{footer}\n\n"
        f"---\n*Generated automatically by Auto PR. Please review before merging.*"
    )
    open_or_update_pr(branch, title, body, draft)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
