// KernelForge core: Motorola device profiles + real GitHub Actions builds.
// No simulation anywhere: status, logs and downloads come from GitHub.
import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { Directory, Filesystem } from "@capacitor/filesystem";
import catalog from "./devices.json";

const GITHUB_REPO_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\.git)?\/?$/;

/** Open an http(s) link in the system browser on Android (never trap the WebView). */
export async function openExternal(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid external URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Blocked non-HTTP URL protocol: ${parsed.protocol}`);
  }
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url: parsed.toString() });
  } else {
    window.open(parsed.toString(), "_blank", "noopener,noreferrer");
  }
}

export interface DeviceProfile {
  codename: string;
  model: string;
  soc: string;
  kernel_repo: string;
  kernel_branch: string;
  defconfig: string;
  config_fragments: string[];
  image: string;
  kernel_version: string;
  kmi: string;
  susfs_branch: string;
  slot_device: boolean;
  status: string;
  wiki: string;
}

export const BUILDER_REPO = "JWEB0689/android-kernel-build";
export const APP_REPO = "JWEB0689/KernelForge-App";
export const WORKFLOW_FILE = "universal-kernel-builder.yml";
export const WORKFLOW_URL = `https://github.com/${BUILDER_REPO}/actions/workflows/${WORKFLOW_FILE}`;
export const DEVICES_JSON_URL = `https://raw.githubusercontent.com/${BUILDER_REPO}/main/devices.json`;

export const LOCAL_PROFILES = catalog.profiles as DeviceProfile[];
export const CUSTOM_ONLY = catalog.custom_only as { codename: string; model: string; note: string }[];

/** Fetch the live catalog from the builder repo; fall back to the bundled copy. */
export async function fetchProfiles(): Promise<{ profiles: DeviceProfile[]; live: boolean }> {
  try {
    const res = await fetch(DEVICES_JSON_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    if (!Array.isArray(data.profiles) || data.profiles.length === 0) throw new Error("empty");
    return { profiles: data.profiles as DeviceProfile[], live: true };
  } catch {
    return { profiles: LOCAL_PROFILES, live: false };
  }
}

export interface BuildConfig {
  device: string; // codename or "custom"
  customCodename: string;
  kernelRepo: string;
  kernelBranch: string;
  defconfig: string;
  configFragments: string;
  susfsBranch: string;
  ksuVariant: "off" | "official" | "next";
  susfs: boolean;
  nomount: boolean;
  bbr: boolean;
}

export function workflowInputs(cfg: BuildConfig): Record<string, string | boolean> {
  return {
    device: cfg.device,
    custom_codename: cfg.device === "custom" ? cfg.customCodename.trim().toLowerCase() : "",
    kernel_repo: cfg.kernelRepo.trim(),
    kernel_branch: cfg.kernelBranch.trim(),
    defconfig: cfg.defconfig.trim(),
    config_fragments: cfg.configFragments.trim(),
    susfs_branch: cfg.susfsBranch.trim(),
    ksu_variant: cfg.ksuVariant,
    susfs: cfg.susfs,
    nomount: cfg.nomount,
    bbr: cfg.bbr,
  };
}

/** Validate before dispatch; returns an error message or null. */
export function validateConfig(cfg: BuildConfig, profiles: DeviceProfile[]): string | null {
  const repo = cfg.kernelRepo.trim();
  if (cfg.device === "custom") {
    if (!/^[a-z0-9_]+$/.test(cfg.customCodename.trim().toLowerCase()))
      return "Custom profile: enter the exact codename (ro.product.device, lowercase).";
    if (!GITHUB_REPO_RE.test(repo))
      return "Custom profile: kernel repo must be a valid https://github.com/owner/repo URL for YOUR device.";
    if (!cfg.kernelBranch.trim()) return "Custom profile: kernel branch is required.";
    if (!cfg.defconfig.trim()) return "Custom profile: defconfig is required.";
  } else {
    if (!profiles.some((p) => p.codename === cfg.device)) {
      return `Unsupported codename "${cfg.device}". There is no universal Motorola kernel — pick a profile or use Custom with your device's own kernel source.`;
    }
    if (repo && !GITHUB_REPO_RE.test(repo)) {
      return "Kernel repo override must be a valid https://github.com/owner/repo URL.";
    }
  }
  if (cfg.susfs && cfg.ksuVariant === "off") return "SUSFS requires KernelSU (official or next).";
  return null;
}

export interface WorkflowRun {
  id: number;
  status: string; // queued | in_progress | completed
  conclusion: string | null; // success | failure | cancelled | ...
  html_url: string;
  created_at: string;
  display_title?: string;
}

export interface Artifact {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
  archive_download_url: string;
}

const API = "https://api.github.com";

function headers(token?: string): HeadersInit {
  const h: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const trimmed = token?.trim();
  if (trimmed) h.Authorization = `Bearer ${trimmed}`;
  return h;
}

/** Dispatch the builder workflow. Token goes only to api.github.com. */
export async function dispatchBuild(cfg: BuildConfig, token: string): Promise<void> {
  const res = await fetch(
    `${API}/repos/${BUILDER_REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
    {
      method: "POST",
      headers: { ...headers(token), "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs: workflowInputs(cfg) }),
    },
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Dispatch failed (${res.status}): ${body.slice(0, 300)}`);
  }
}

export async function latestRun(token?: string): Promise<WorkflowRun | null> {
  const res = await fetch(
    `${API}/repos/${BUILDER_REPO}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=1`,
    { headers: headers(token), cache: "no-store" },
  );
  if (!res.ok) throw new Error(`Run lookup failed (${res.status})`);
  const data = await res.json();
  return (data.workflow_runs?.[0] as WorkflowRun) ?? null;
}

export async function runArtifacts(
  runId: number,
  token?: string,
  repo: string = BUILDER_REPO,
): Promise<Artifact[]> {
  const res = await fetch(`${API}/repos/${repo}/actions/runs/${runId}/artifacts`, {
    headers: headers(token),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Artifact lookup failed (${res.status})`);
  const data = await res.json();
  return (data.artifacts ?? []) as Artifact[];
}

export function sanitizeArtifactFilename(name: string): string {
  const safe = name
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^[._]+/, "");
  return `${safe || "artifact"}.zip`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const idx = result.indexOf(",");
      if (idx === -1) reject(new Error("Failed to encode artifact"));
      else resolve(result.slice(idx + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read artifact"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Artifact download needs auth; fetch with the user's token.
 * On Android, an <a download> blob click does nothing in the WebView, so
 * save through the Filesystem plugin into Documents/KernelForge instead.
 * Returns where the file landed (native path or "browser download").
 */
export async function downloadArtifact(artifact: Artifact, token: string): Promise<string> {
  if (!artifact.archive_download_url.startsWith(`${API}/`)) {
    throw new Error("Refused to send GitHub token to non-GitHub artifact URL.");
  }
  const res = await fetch(artifact.archive_download_url, { headers: headers(token) });
  if (!res.ok) throw new Error(`Artifact download failed (${res.status})`);
  const blob = await res.blob();
  const filename = sanitizeArtifactFilename(artifact.name);
  if (Capacitor.isNativePlatform()) {
    const data = await blobToBase64(blob);
    const written = await Filesystem.writeFile({
      path: `KernelForge/${filename}`,
      data,
      directory: Directory.Documents,
      recursive: true,
    });
    return written.uri;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return filename;
}

// ---- LineageOS for fogona (Moto G Play 2024) ----
// Built by the lineageos-fogona.yml workflow in this app's own repo from
// naf419's unofficial device tree. Full ROM zip + boot images come back as
// workflow artifacts; flashing is fastboot + recovery sideload (see tab).
export const LINEAGE_WORKFLOW_FILE = "lineageos-fogona.yml";
export const LINEAGE_WORKFLOW_URL = `https://github.com/${APP_REPO}/actions/workflows/${LINEAGE_WORKFLOW_FILE}`;
export const APK_WORKFLOW_URL = `https://github.com/${APP_REPO}/actions/workflows/android-build.yml`;

export interface LineageBuildConfig {
  branch: "lineage-24.0" | "lineage-23.2";
  buildType: "userdebug" | "user" | "eng";
  kernelsu: boolean;
  susfs: boolean;
  bbr: boolean;
  lto: "thin" | "full" | "none";
}

export const DEFAULT_LINEAGE_CONFIG: LineageBuildConfig = {
  branch: "lineage-24.0",
  buildType: "userdebug",
  kernelsu: true,
  susfs: true,
  bbr: true,
  lto: "thin",
};

export async function dispatchLineage(
  token: string,
  opts: Partial<LineageBuildConfig> = {},
): Promise<void> {
  const cfg: LineageBuildConfig = { ...DEFAULT_LINEAGE_CONFIG, ...opts };
  if (cfg.susfs && !cfg.kernelsu) {
    throw new Error("SUSFS4KSU requires KernelSU to be enabled.");
  }
  const res = await fetch(
    `${API}/repos/${APP_REPO}/actions/workflows/${LINEAGE_WORKFLOW_FILE}/dispatches`,
    {
      method: "POST",
      headers: { ...headers(token), "Content-Type": "application/json" },
      body: JSON.stringify({
        ref: "main",
        inputs: {
          branch: cfg.branch,
          build_type: cfg.buildType,
          kernelsu: cfg.kernelsu,
          susfs: cfg.susfs,
          bbr: cfg.bbr,
          lto: cfg.lto,
        },
      }),
    },
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LineageOS dispatch failed (${res.status}): ${body.slice(0, 300)}`);
  }
}

export async function latestLineageRun(token?: string): Promise<WorkflowRun | null> {
  const res = await fetch(
    `${API}/repos/${APP_REPO}/actions/workflows/${LINEAGE_WORKFLOW_FILE}/runs?per_page=1`,
    { headers: headers(token), cache: "no-store" },
  );
  if (!res.ok) throw new Error(`LineageOS run lookup failed (${res.status})`);
  const data = await res.json();
  return (data.workflow_runs?.[0] as WorkflowRun) ?? null;
}

export const LINKS: { label: string; url: string; note: string }[] = [
  { label: "Builder repo + workflow", url: WORKFLOW_URL, note: "Run builds here (Run workflow)" },
  { label: "android-kernel-build", url: `https://github.com/${BUILDER_REPO}`, note: "Profiles (devices.json) + builder scripts" },
  { label: "KernelForge-App", url: `https://github.com/${APP_REPO}`, note: "This app" },
  { label: "AnyKernel3 (osm0sis)", url: "https://github.com/osm0sis/AnyKernel3", note: "Flashable ZIP template" },
  { label: "KernelSU (tiann)", url: "https://github.com/tiann/KernelSU", note: "Official kernel-level root" },
  { label: "KernelSU-Next", url: "https://github.com/KernelSU-Next/KernelSU-Next", note: "KernelSU fork" },
  { label: "SUSFS (simonpunk)", url: "https://gitlab.com/simonpunk/susfs4ksu", note: "Root-hiding patches, per-KMI branches" },
  { label: "NoMount (maxsteeel)", url: "https://github.com/maxsteeel/nomount", note: "VFS path redirection" },
  { label: "LineageOS devices", url: "https://wiki.lineageos.org/devices/", note: "Per-device wiki + install guides" },
  { label: "LineageOS fogona workflow", url: LINEAGE_WORKFLOW_URL, note: "Build LineageOS for Moto G Play 2024 (fogona) — Run workflow" },
  { label: "Android APK workflow", url: APK_WORKFLOW_URL, note: "Build this app's APK — Run workflow, pick debug/release" },
  { label: "fogona LineageOS (XDA, unofficial)", url: "https://xdaforums.com/t/rom-fogona-lineageos-24-0-unofficial-for-moto-g-play-2024.4798129/", note: "Device tree source + install steps by naf419" },
];
