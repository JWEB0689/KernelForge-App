import test from "node:test";
import assert from "node:assert/strict";
import {
  APP_REPO,
  BUILDER_REPO,
  BuildConfig,
  LOCAL_PROFILES,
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
      { ...baseCfg, device: "custom", customCodename: "fogona", kernelRepo: "https://github.com/LineageOS/android_kernel_motorola_sm8550", kernelBranch: "lineage-23.2", defconfig: "gki_defconfig" },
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
