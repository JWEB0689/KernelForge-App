import test from "node:test";
import assert from "node:assert/strict";
import {
  APP_REPO,
  BUILDER_REPO,
  BuildConfig,
  LINEAGE_WORKFLOW_FILE,
  LOCAL_PROFILES,
  dispatchLineage,
  downloadArtifact,
  runArtifacts,
  sanitizeArtifactFilename,
  validateConfig,
} from "./kernelforge";

const baseCfg: BuildConfig = {
  device: "fogona",
  customCodename: "",
  kernelRepo: "",
  kernelBranch: "",
  defconfig: "",
  configFragments: "",
  susfsBranch: "",
  ksuVariant: "official",
  susfs: true,
  nomount: false,
  bbr: true,
};

test("validateConfig rejects malformed GitHub URLs on custom and catalog overrides", () => {
  assert.equal(validateConfig(baseCfg, LOCAL_PROFILES), null);
  assert.match(
    validateConfig({ ...baseCfg, kernelRepo: "https://github.com/bad repo;rm" }, LOCAL_PROFILES) ?? "",
    /valid https:\/\/github\.com\/owner\/repo/,
  );
  assert.match(
    validateConfig(
      { ...baseCfg, device: "custom", customCodename: "fogona", kernelRepo: "https://github.com/", kernelBranch: "main", defconfig: "gki_defconfig" },
      LOCAL_PROFILES,
    ) ?? "",
    /valid https:\/\/github\.com\/owner\/repo/,
  );
  assert.equal(
    validateConfig(
      { ...baseCfg, device: "custom", customCodename: "fogona", kernelRepo: "https://github.com/naf419/android_kernel_motorola_sm8550", kernelBranch: "lineage-24.0", defconfig: "gki_defconfig" },
      LOCAL_PROFILES,
    ),
    null,
  );
});

test("sanitizeArtifactFilename blocks path traversal", () => {
  assert.equal(sanitizeArtifactFilename("../../etc/passwd"), "etc_passwd.zip");
  assert.equal(sanitizeArtifactFilename("KernelForge-fogona-v1.0"), "KernelForge-fogona-v1.0.zip");
  assert.equal(sanitizeArtifactFilename("..."), "artifact.zip");
});

test("runArtifacts targets APP_REPO when specified and BUILDER_REPO by default", async () => {
  const seen: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ artifacts: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    await runArtifacts(123, undefined);
    await runArtifacts(456, undefined, APP_REPO);
    assert.ok(seen[0].includes(`/repos/${BUILDER_REPO}/actions/runs/123/artifacts`));
    assert.ok(seen[1].includes(`/repos/${APP_REPO}/actions/runs/456/artifacts`));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("dispatchLineage sends fogona KernelSU + SUSFS inputs to APP_REPO and rejects SUSFS without KernelSU", async () => {
  await assert.rejects(
    () => dispatchLineage("ghp_test", { kernelsu: false, susfs: true }),
    /SUSFS4KSU requires KernelSU/,
  );

  let calledUrl = "";
  let sentBody: Record<string, unknown> = {};
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calledUrl = String(url);
    sentBody = JSON.parse(String(init?.body ?? "{}"));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    await dispatchLineage("ghp_test", { branch: "lineage-24.0", kernelsu: true, susfs: true, bbr: true });
    assert.ok(calledUrl.includes(`/repos/${APP_REPO}/actions/workflows/${LINEAGE_WORKFLOW_FILE}/dispatches`));
    assert.deepEqual(sentBody, {
      ref: "main",
      inputs: {
        branch: "lineage-24.0",
        build_type: "userdebug",
        kernelsu: true,
        susfs: true,
        bbr: true,
        lto: "thin",
      },
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("downloadArtifact refuses to send GitHub token to non-GitHub URLs", async () => {
  await assert.rejects(
    () =>
      downloadArtifact(
        { id: 1, name: "evil", size_in_bytes: 10, expired: false, archive_download_url: "https://evil.example/steal" },
        "ghp_secret",
      ),
    /Refused to send GitHub token/,
  );
});
