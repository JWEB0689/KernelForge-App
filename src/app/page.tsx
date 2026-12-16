"use client";

// KernelForge: real per-device Motorola kernel builds via GitHub Actions.
// No simulated progress, no placeholder downloads. Status/logs/artifacts
// are the real workflow run's.
import { useCallback, useEffect, useRef, useState } from "react";
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@/components/ui/sidebar";
import { SidebarNav } from "@/components/dashboard/SidebarNav";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  APP_REPO, Artifact, BuildConfig, CUSTOM_ONLY, DEFAULT_LINEAGE_CONFIG, DeviceProfile,
  LINKS, LOCAL_PROFILES, LINEAGE_WORKFLOW_URL, LineageBuildConfig, WORKFLOW_URL,
  dispatchBuild, dispatchLineage,
  downloadArtifact, fetchProfiles, latestLineageRun, latestRun, openExternal,
  runArtifacts, validateConfig, workflowInputs, WorkflowRun,
} from "@/lib/kernelforge";
import {
  Cpu, Play, RefreshCcw, ShieldAlert, CheckCircle2, FileDown, ExternalLink,
  Smartphone, Link2, KeyRound, TriangleAlert, Copy, Trash2, X,
} from "lucide-react";

const TOKEN_KEY = "kernelforge.github_token";

export default function KernelForgeDashboard() {
  const [activeTab, setActiveTab] = useState("dashboard");
  const [profiles, setProfiles] = useState<DeviceProfile[]>(LOCAL_PROFILES);
  const [catalogLive, setCatalogLive] = useState(false);
  const [cfg, setCfg] = useState<BuildConfig>({
    device: "fogona", customCodename: "", kernelRepo: "", kernelBranch: "",
    defconfig: "", configFragments: "", susfsBranch: "",
    ksuVariant: "official", susfs: true, nomount: false, bbr: true,
  });
  const [token, setToken] = useState("");
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [lineageCfg, setLineageCfg] = useState<LineageBuildConfig>(DEFAULT_LINEAGE_CONFIG);
  const [lineageRun, setLineageRun] = useState<WorkflowRun | null>(null);
  const [lineageArtifacts, setLineageArtifacts] = useState<Artifact[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lineagePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const { toast } = useToast();

  const profile = profiles.find((p) => p.codename === cfg.device);
  const set = (patch: Partial<BuildConfig>) => setCfg((c) => ({ ...c, ...patch }));

  useEffect(() => {
    setToken((localStorage.getItem(TOKEN_KEY) ?? "").trim());
    fetchProfiles()
      .then(({ profiles: p, live }) => { setProfiles(p); setCatalogLive(live); })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const refreshRun = useCallback(async () => {
    try {
      const r = await latestRun(token || undefined);
      setRun(r);
      setError(null);
      if (r && r.status === "completed") {
        setArtifacts(await runArtifacts(r.id, token || undefined));
        if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
      } else {
        setArtifacts([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [token]);

  const refreshRunRef = useRef(refreshRun);
  useEffect(() => {
    refreshRunRef.current = refreshRun;
  });

  useEffect(() => {
    refreshRun();
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [refreshRun]);

  const startPolling = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(() => refreshRunRef.current(), 15000);
  };

  const startBuild = async () => {
    const invalid = validateConfig(cfg, profiles);
    if (invalid) { setError(invalid); return; }
    setError(null);
    if (!token) {
      // No token: hand off to GitHub with exact inputs to enter.
      void openExternal(WORKFLOW_URL);
      toast({ title: "Opened GitHub workflow", description: "Click Run workflow and enter the inputs shown in this app, then watch the real run here." });
      startPolling();
      return;
    }
    setBusy(true);
    try {
      await dispatchBuild(cfg, token);
      toast({ title: "Build dispatched", description: "Real GitHub Actions run started. Polling its status…" });
      setTimeout(() => refreshRunRef.current(), 5000);
      startPolling();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const refreshLineage = useCallback(async () => {
    try {
      const r = await latestLineageRun(token || undefined);
      setLineageRun(r);
      setError(null);
      if (r && r.status === "completed") {
        setLineageArtifacts([]);
        setLineageArtifacts(await runArtifacts(r.id, token || undefined, APP_REPO));
        if (lineagePollRef.current) { clearInterval(lineagePollRef.current); lineagePollRef.current = null; }
      } else {
        setLineageArtifacts([]);
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [token]);

  const refreshLineageRef = useRef(refreshLineage);
  useEffect(() => {
    refreshLineageRef.current = refreshLineage;
  });

  useEffect(() => {
    void refreshLineage();
    return () => {
      if (lineagePollRef.current) clearInterval(lineagePollRef.current);
    };
  }, [refreshLineage]);

  const startLineagePolling = () => {
    if (lineagePollRef.current) clearInterval(lineagePollRef.current);
    lineagePollRef.current = setInterval(() => void refreshLineageRef.current(), 30000);
  };

  const startLineage = async () => {
    if (lineageCfg.susfs && !lineageCfg.kernelsu) {
      setError("SUSFS4KSU requires KernelSU to be enabled.");
      return;
    }
    setError(null);
    if (!token) {
      void openExternal(LINEAGE_WORKFLOW_URL);
      toast({ title: "Opened GitHub workflow", description: `Click Run workflow (branch ${lineageCfg.branch}), then watch the real run here. Full ROM builds take hours.` });
      startLineagePolling();
      return;
    }
    setBusy(true);
    try {
      await dispatchLineage(token, lineageCfg);
      toast({ title: "LineageOS build dispatched", description: `Started fogona (${lineageCfg.branch}) with KernelSU=${lineageCfg.kernelsu}, SUSFS=${lineageCfg.susfs}. Polling status…` });
      setTimeout(() => void refreshLineageRef.current(), 8000);
      startLineagePolling();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const saveToken = (value: string) => {
    const clean = value.trim();
    setToken(clean);
    if (clean) localStorage.setItem(TOKEN_KEY, clean);
    else localStorage.removeItem(TOKEN_KEY);
  };

  const inputsText = Object.entries(workflowInputs(cfg))
    .map(([k, v]) => `${k} = ${v === "" ? "(blank)" : v}`).join("\n");

  const runBadge = !run ? "No runs yet"
    : run.status !== "completed" ? `Run ${run.status.replace("_", " ")}…`
    : `Run ${run.conclusion}`;

  return (
    <SidebarProvider>
      <SidebarNav activeTab={activeTab} onTabChange={setActiveTab} />
      <SidebarInset className="bg-[#161D18]">
        <header className="flex h-16 shrink-0 items-center justify-between px-6 border-b border-border/50 bg-background/50 backdrop-blur-md sticky top-0 z-10">
          <div className="flex items-center gap-4">
            <SidebarTrigger />
            <div className="h-4 w-px bg-border/50 mx-2 hidden md:block" />
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="border-primary/30 bg-primary/5 text-primary uppercase">
                {cfg.device === "custom" ? cfg.customCodename || "custom" : cfg.device}
              </Badge>
              <Badge variant="outline" className="border-secondary/30 bg-secondary/5 text-secondary">
                {profile ? `${profile.kernel_version} · ${profile.kmi}` : "custom profile"}
              </Badge>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs font-bold text-primary">{runBadge}</span>
            <Button size="sm" variant="outline" className="h-9" onClick={refreshRun}>
              <RefreshCcw className="h-4 w-4 mr-2" /> Refresh run
            </Button>
            <Button size="sm" onClick={startBuild} disabled={busy} className="h-9 bg-primary text-primary-foreground hover:bg-primary/90">
              <Play className="h-4 w-4 mr-2" /> {token ? "Build Kernel" : "Build on GitHub"}
            </Button>
          </div>
        </header>

        <main className="p-6">
          <div className="max-w-7xl mx-auto space-y-8">
            {error && (
              <Card className="border-red-500/50" role="alert">
                <CardContent className="pt-4 flex items-start justify-between gap-2 text-sm text-red-400">
                  <div className="flex gap-2">
                    <TriangleAlert className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                  <Button size="icon" variant="ghost" className="h-6 w-6 shrink-0 text-red-400 hover:text-red-300" aria-label="Dismiss error" onClick={() => setError(null)}>
                    <X className="h-4 w-4" />
                  </Button>
                </CardContent>
              </Card>
            )}


            {activeTab === "dashboard" && (
              <Card className="border-primary/40">
                <CardHeader>
                  <CardTitle className="font-headline flex items-center gap-2">
                    <Smartphone className="h-5 w-5 text-primary" /> Build LineageOS for this phone
                  </CardTitle>
                  <CardDescription>
                    Moto G Play 2024 (fogona) — full OS build with KernelSU + SUSFS + BBR +
                    LTO Thin. Produces the flashable zip + boot/super/vbmeta/dtbo/recovery
                    images as a GitHub artifact. Takes hours; status stays live here and in
                    the LineageOS tab.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center gap-3 text-sm">
                  <Button onClick={startLineage} disabled={busy} className="bg-primary text-primary-foreground">
                    <Play className="h-4 w-4 mr-2" /> {token ? "Build OS images for fogona" : "Open GitHub to build OS"}
                  </Button>
                  <span className="text-muted-foreground">
                    {lineageRun
                      ? `Latest OS run: ${lineageRun.status}${lineageRun.conclusion ? ` · ${lineageRun.conclusion}` : ""}`
                      : "No OS runs yet."}
                  </span>
                  <Button variant="outline" size="sm" onClick={() => setActiveTab("lineage")}>
                    Install steps + artifacts
                  </Button>
                </CardContent>
              </Card>
            )}

            {activeTab === "dashboard" && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card className="md:col-span-2 border-border/50">
                  <CardHeader>
                    <CardTitle className="font-headline flex items-center gap-2">
                      <Smartphone className="h-5 w-5 text-primary" /> Motorola Device Profile
                    </CardTitle>
                    <CardDescription>
                      Per-device builds only — there is no universal Motorola kernel.
                      Catalog {catalogLive ? "loaded live from the builder repo" : "bundled (live fetch unavailable)"}.
                      Profiles are source-verified, not yet device-tested.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <Select value={cfg.device} onValueChange={(v) => set({ device: v })}>
                      <SelectTrigger className="bg-muted/20"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {profiles.map((p) => (
                          <SelectItem key={p.codename} value={p.codename}>
                            {p.model} ({p.codename})
                          </SelectItem>
                        ))}
                        <SelectItem value="custom">Custom Motorola (your kernel source)…</SelectItem>
                      </SelectContent>
                    </Select>
                    {profile && (
                      <div className="grid grid-cols-2 gap-3 text-sm">
                        <div><span className="text-muted-foreground">SoC:</span> {profile.soc}</div>
                        <div><span className="text-muted-foreground">Kernel:</span> {profile.kernel_version} · {profile.kmi}</div>
                        <div><span className="text-muted-foreground">Defconfig:</span> <span className="font-code text-xs">{profile.defconfig}</span></div>
                        <div><span className="text-muted-foreground">Status:</span> {profile.status} (not device-tested)</div>
                        <div className="col-span-2 flex flex-wrap gap-3">
                          <a className="text-primary underline text-xs" href={profile.kernel_repo} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); void openExternal(profile.kernel_repo); }}>Kernel source</a>
                          <a className="text-primary underline text-xs" href={profile.wiki} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); void openExternal(profile.wiki); }}>LineageOS wiki</a>
                        </div>
                      </div>
                    )}
                    {cfg.device === "custom" && (
                      <p className="text-sm text-muted-foreground">
                        Fill the Custom Profile tab with your phone&apos;s exact codename, kernel repo,
                        branch and defconfig. Unsupported codenames are blocked — a kernel for
                        another Motorola will not boot yours.
                      </p>
                    )}
                    {CUSTOM_ONLY.map((c) => (
                      <p key={c.codename} className="text-xs text-muted-foreground">
                        {c.model} ({c.codename}): {c.note}
                      </p>
                    ))}
                  </CardContent>
                  <CardFooter className="justify-end border-t border-border/20 pt-4">
                    <Button onClick={startBuild} disabled={busy} className="bg-primary text-primary-foreground">
                      <Play className="h-4 w-4 mr-2" /> {token ? "Dispatch real build" : "Open GitHub to run build"}
                    </Button>
                  </CardFooter>
                </Card>

                <Card className="border-border/50">
                  <CardHeader><CardTitle className="font-headline text-sm uppercase tracking-widest">Latest real run</CardTitle></CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    {run ? (<>
                      <div>Status: <b>{run.status}</b>{run.conclusion ? ` · ${run.conclusion}` : ""}</div>
                      <div className="text-muted-foreground text-xs">{new Date(run.created_at).toLocaleString()}</div>
                      <a className="text-primary underline flex items-center gap-1" href={run.html_url} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); void openExternal(run.html_url); }}>
                        Run + logs on GitHub <ExternalLink className="h-3 w-3" />
                      </a>
                    </>) : <p className="text-muted-foreground">No workflow runs yet. Your first build is the end-to-end proof.</p>}
                    <p className="text-xs text-muted-foreground">
                      Progress is the real run status above — never a simulated percentage.
                      Downloads only ever point at real build artifacts.
                    </p>
                  </CardContent>
                </Card>
              </div>
            )}

            {activeTab === "setup" && (
              <Card className="border-border/50">
                <CardHeader>
                  <CardTitle className="font-headline flex items-center gap-2"><Cpu className="h-5 w-5 text-primary" /> Custom Profile + GitHub Token</CardTitle>
                  <CardDescription>Any Motorola can be added with its own kernel source. Overrides also apply to catalog profiles.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2"><Label>Codename (ro.product.device)</Label>
                      <Input value={cfg.customCodename} onChange={(e) => set({ customCodename: e.target.value })} placeholder="fogona" className="bg-muted/20" /></div>
                    <div className="space-y-2"><Label>Kernel repo URL</Label>
                      <Input value={cfg.kernelRepo} onChange={(e) => set({ kernelRepo: e.target.value })} placeholder="https://github.com/LineageOS/android_kernel_motorola_…" className="bg-muted/20" /></div>
                    <div className="space-y-2"><Label>Kernel branch</Label>
                      <Input value={cfg.kernelBranch} onChange={(e) => set({ kernelBranch: e.target.value })} placeholder="lineage-23.2" className="bg-muted/20" /></div>
                    <div className="space-y-2"><Label>Defconfig</Label>
                      <Input value={cfg.defconfig} onChange={(e) => set({ defconfig: e.target.value })} placeholder="vendor/…_defconfig" className="bg-muted/20" /></div>
                    <div className="space-y-2"><Label>Config fragments (comma-separated)</Label>
                      <Input value={cfg.configFragments} onChange={(e) => set({ configFragments: e.target.value })} className="bg-muted/20" /></div>
                    <div className="space-y-2"><Label>SUSFS branch (must match kernel/KMI)</Label>
                      <Input value={cfg.susfsBranch} onChange={(e) => set({ susfsBranch: e.target.value })} placeholder="gki-android13-5.15" className="bg-muted/20" /></div>
                  </div>
                  <div className="border-t border-border/30 pt-4 space-y-2">
                    <Label className="flex items-center gap-2"><KeyRound className="h-4 w-4" /> GitHub token (optional, for in-app dispatch)</Label>
                    <div className="flex gap-2">
                      <Input type="password" value={token} onChange={(e) => saveToken(e.target.value)}
                        placeholder="Fine-grained PAT with Actions read/write on android-kernel-build & KernelForge-App" className="bg-muted/20" />
                      <Button variant="outline" onClick={() => saveToken("")}><Trash2 className="h-4 w-4 mr-2" /> Clear</Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Stored only in this browser&apos;s localStorage, sent only to api.github.com.
                      Without a token, Build opens the GitHub workflow page and you click Run workflow yourself.
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label>Exact workflow inputs for this config</Label>
                    <pre className="bg-muted/20 rounded p-3 text-xs font-code whitespace-pre-wrap">{inputsText}</pre>
                    <Button variant="outline" size="sm" onClick={async () => { try { await navigator.clipboard.writeText(inputsText); toast({ title: "Copied" }); } catch { setError("Clipboard blocked — long-press the inputs text to copy it manually."); } }}>
                      <Copy className="h-4 w-4 mr-2" /> Copy inputs
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {activeTab === "patching" && (
              <Card className="border-border/50">
                <CardHeader>
                  <CardTitle className="font-headline flex items-center gap-2"><ShieldAlert className="h-5 w-5 text-primary" /> Patching</CardTitle>
                  <CardDescription>Pinned versions; a patch that does not apply fails the build loudly.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-5">
                  <div className="space-y-2"><Label>KernelSU variant</Label>
                    <Select
                      value={cfg.ksuVariant}
                      onValueChange={(v) => {
                        const ksuVariant = v as BuildConfig["ksuVariant"];
                        set(ksuVariant === "off" ? { ksuVariant, susfs: false } : { ksuVariant });
                      }}
                    >
                      <SelectTrigger className="bg-muted/20"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="off">Off (stock kernel)</SelectItem>
                        <SelectItem value="official">Official KernelSU v3.3.1</SelectItem>
                        <SelectItem value="next">KernelSU-Next v3.4.2</SelectItem>
                      </SelectContent>
                    </Select></div>
                  {([
                    ["susfs", "SUSFS", "Root hiding; branch matched to this kernel/KMI. Requires KernelSU."],
                    ["nomount", "NoMount", "VFS path redirection (maxsteeel/nomount, pinned)."],
                    ["bbr", "TCP BBR", "BBR as default congestion control."],
                  ] as const).map(([key, label, note]) => (
                    <div key={key} className="flex items-center justify-between">
                      <div><div className="font-bold text-sm">{label}</div>
                        <div className="text-xs text-muted-foreground">{note}</div></div>
                      <Switch
                        checked={cfg[key]}
                        disabled={key === "susfs" && cfg.ksuVariant === "off"}
                        onCheckedChange={(v) => set({ [key]: v })}
                      />
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            {activeTab === "logs" && (
              <Card className="border-border/50">
                <CardHeader><CardTitle className="font-headline">Build Run</CardTitle>
                  <CardDescription>Real GitHub Actions status. Full logs live on the run page.</CardDescription></CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {run ? (<>
                    <div>Run #{run.id}: <b>{run.status}</b>{run.conclusion ? ` · ${run.conclusion}` : ""}</div>
                    <a className="text-primary underline flex items-center gap-1" href={run.html_url} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); void openExternal(run.html_url); }}>
                      Open run + step logs <ExternalLink className="h-3 w-3" /></a>
                  </>) : <p className="text-muted-foreground">No runs yet.</p>}
                  <Button variant="outline" size="sm" onClick={() => { refreshRun(); startPolling(); }}>
                    <RefreshCcw className="h-4 w-4 mr-2" /> Poll every 15s
                  </Button>
                </CardContent>
              </Card>
            )}

            {activeTab === "flashable" && (
              <Card className="border-border/50">
                <CardHeader><CardTitle className="font-headline flex items-center gap-2">
                  <CheckCircle2 className="h-5 w-5 text-primary" /> Downloads (real artifacts only)</CardTitle>
                  <CardDescription>
                    Back up boot + vendor_boot before flashing. Flash only the ZIP built for your
                    exact codename and Android version.
                  </CardDescription></CardHeader>
                <CardContent className="space-y-3">
                  {artifacts.length === 0 && (
                    <p className="text-sm text-muted-foreground">
                      No artifacts yet — they appear here after a successful real build.
                      Nothing is generated locally.
                    </p>
                  )}
                  {artifacts.map((a) => (
                    <div key={a.id} className="flex items-center justify-between border border-border/40 rounded p-3">
                      <div className="text-sm"><b>{a.name}</b>
                        <span className="text-muted-foreground"> · {(a.size_in_bytes / 1048576).toFixed(1)} MB{a.expired ? " · expired" : ""}</span></div>
                      {token ? (
                        <Button size="sm" disabled={a.expired} onClick={() =>
                          downloadArtifact(a, token)
                            .then((where) => toast({ title: "Saved", description: where }))
                            .catch((e) => setError(e instanceof Error ? e.message : String(e)))}>
                          <FileDown className="h-4 w-4 mr-2" /> Download
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" disabled={!run} onClick={() => run && void openExternal(run.html_url)}>
                          <ExternalLink className="h-4 w-4 mr-2" /> Get on GitHub
                        </Button>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}


            {activeTab === "lineage" && (
              <Card className="border-border/50">
                <CardHeader>
                  <CardTitle className="font-headline flex items-center gap-2">
                    <Smartphone className="h-5 w-5 text-primary" /> LineageOS — Moto G Play 2024 (fogona)
                  </CardTitle>
                  <CardDescription>
                    Unofficial LineageOS from naf419&apos;s fogona device tree with KernelSU + SUSFS + BBR + LTO Thin baked into the kernel, built by GitHub
                    Actions in this app&apos;s repo. A full ROM build takes hours; the zip +
                    boot images land as artifacts on the run. Verify your codename is exactly
                    fogona (XT2413) before flashing anything.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4 text-sm">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 rounded border border-border/30 p-4 bg-muted/10">
                    <div className="space-y-2">
                      <Label>LineageOS branch</Label>
                      <Select
                        value={lineageCfg.branch}
                        onValueChange={(v) => setLineageCfg((c) => ({ ...c, branch: v as LineageBuildConfig["branch"] }))}
                      >
                        <SelectTrigger className="bg-muted/20"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="lineage-24.0">lineage-24.0 (default)</SelectItem>
                          <SelectItem value="lineage-23.2">lineage-23.2</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <div><div className="font-bold text-xs">KernelSU (v3.3.2)</div>
                          <div className="text-xs text-muted-foreground">Bake kernel-level root into boot image</div></div>
                        <Switch
                          checked={lineageCfg.kernelsu}
                          onCheckedChange={(v) => setLineageCfg((c) => ({ ...c, kernelsu: v, susfs: v ? c.susfs : false }))}
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <div><div className="font-bold text-xs">SUSFS4KSU (gki-android13-5.15)</div>
                          <div className="text-xs text-muted-foreground">Root hiding; requires KernelSU</div></div>
                        <Switch
                          checked={lineageCfg.susfs}
                          disabled={!lineageCfg.kernelsu}
                          onCheckedChange={(v) => setLineageCfg((c) => ({ ...c, susfs: v }))}
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <div><div className="font-bold text-xs">TCP BBR</div>
                          <div className="text-xs text-muted-foreground">Default congestion control</div></div>
                        <Switch
                          checked={lineageCfg.bbr}
                          onCheckedChange={(v) => setLineageCfg((c) => ({ ...c, bbr: v }))}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <Button onClick={startLineage} disabled={busy} className="bg-primary text-primary-foreground">
                      <Play className="h-4 w-4 mr-2" /> {token ? "Build LineageOS for fogona" : "Open GitHub to run build"}
                    </Button>
                    <Button variant="outline" onClick={() => void refreshLineage()}>
                      <RefreshCcw className="h-4 w-4 mr-2" /> Refresh run
                    </Button>
                  </div>
                  {lineageRun ? (<>
                    <div>Latest run: <b>{lineageRun.status}</b>{lineageRun.conclusion ? ` · ${lineageRun.conclusion}` : ""}
                      <span className="text-muted-foreground"> · {new Date(lineageRun.created_at).toLocaleString()}</span></div>
                    <a className="text-primary underline flex items-center gap-1" href={lineageRun.html_url} target="_blank" rel="noreferrer"
                      onClick={(e) => { e.preventDefault(); void openExternal(lineageRun.html_url); }}>
                      Run + logs on GitHub <ExternalLink className="h-3 w-3" /></a>
                  </>) : <p className="text-muted-foreground">No LineageOS runs yet.</p>}
                  {lineageArtifacts.map((a) => (
                    <div key={a.id} className="flex items-center justify-between border border-border/40 rounded p-3">
                      <div><b>{a.name}</b>
                        <span className="text-muted-foreground"> · {(a.size_in_bytes / 1048576).toFixed(1)} MB{a.expired ? " · expired" : ""}</span></div>
                      {token ? (
                        <Button size="sm" disabled={a.expired} onClick={() =>
                          downloadArtifact(a, token)
                            .then((where) => toast({ title: "Saved", description: where }))
                            .catch((e) => setError(e instanceof Error ? e.message : String(e)))}>
                          <FileDown className="h-4 w-4 mr-2" /> Download
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" disabled={!lineageRun} onClick={() => lineageRun && void openExternal(lineageRun.html_url)}>
                          <ExternalLink className="h-4 w-4 mr-2" /> Get on GitHub
                        </Button>
                      )}
                    </div>
                  ))}
                  <div className="border-t border-border/30 pt-3 space-y-2">
                    <div className="font-bold">Install (from a PC, bootloader unlocked — unlock wipes the phone)</div>
                    <pre className="bg-muted/20 rounded p-3 text-xs font-code whitespace-pre-wrap">{`fastboot flash boot boot.img
fastboot flash init_boot init_boot.img
fastboot flash vendor_boot vendor_boot.img
fastboot flash vbmeta vbmeta.img
fastboot flash dtbo dtbo.img
fastboot flash recovery recovery.img
# reboot into recovery, factory reset, Apply update from ADB:
adb sideload lineage-*-UNOFFICIAL-fogona.zip`}</pre>
                    <p className="text-xs text-muted-foreground">
                      Back up first. Flash only fogona builds on a fogona phone — a ROM for
                      another codename can brick it. Keep stock firmware handy to recover.
                    </p>
                  </div>
                </CardContent>
              </Card>
            )}

            {activeTab === "links" && (
              <Card className="border-border/50">
                <CardHeader><CardTitle className="font-headline flex items-center gap-2">
                  <Link2 className="h-5 w-5 text-primary" /> Built-in Links</CardTitle></CardHeader>
                <CardContent className="space-y-3">
                  {LINKS.map((l) => (
                    <div key={l.url} className="flex items-center justify-between gap-4">
                      <div><a className="text-primary underline text-sm" href={l.url} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); void openExternal(l.url); }}>{l.label}</a>
                        <div className="text-xs text-muted-foreground">{l.note}</div></div>
                      <ExternalLink className="h-4 w-4 text-muted-foreground shrink-0" />
                    </div>
                  ))}
                  <div className="border-t border-border/30 pt-3 space-y-2">
                    <div className="text-sm font-bold">Profile kernel sources</div>
                    {profiles.map((p) => (
                      <div key={p.codename} className="text-xs flex gap-3">
                        <span className="font-code">{p.codename}</span>
                        <a className="text-primary underline" href={p.kernel_repo} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); void openExternal(p.kernel_repo); }}>source</a>
                        <a className="text-primary underline" href={p.wiki} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); void openExternal(p.wiki); }}>wiki</a>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}
