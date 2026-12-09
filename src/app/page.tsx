"use client";

import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { createAnyKernelPackage } from "@/lib/anykernel-package";
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@/components/ui/sidebar";
import { SidebarNav } from "@/components/dashboard/SidebarNav";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { KernelLogs } from "@/components/dashboard/KernelLogs";
import { useToast } from "@/hooks/use-toast";
import {
  Cpu,
  Settings2,
  Terminal,
  Save,
  ShieldAlert,
  Zap,
  Box,
  Activity,
  Globe,
  GitBranch,
  Smartphone,
  ShieldCheck,
  Layers,
  FileArchive,
  EyeOff
} from "lucide-react";

interface LogEntry {
  id: string;
  timestamp: string;
  level: "info" | "error" | "warning" | "success";
  message: string;
}

async function deliverFile(blob: Blob, filename: string, shareText: string) {
  const safeFilename = filename.replace(/[^A-Za-z0-9._+-]/g, "-");
  if (Capacitor.isNativePlatform()) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== "string") {
          reject(new Error("Could not read the generated ZIP for Android sharing."));
          return;
        }
        resolve(reader.result);
      };
      reader.onerror = () => reject(reader.error ?? new Error("Could not read the generated ZIP."));
      reader.readAsDataURL(blob);
    });
    const uri = await Filesystem.writeFile({
      path: safeFilename,
      data: dataUrl.slice(dataUrl.indexOf(",") + 1),
      directory: Directory.Cache,
    });
    await Share.share({
      title: safeFilename,
      text: shareText,
      files: [uri.uri],
      dialogTitle: "Save or share kernel package",
    });
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeFilename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export default function KernelcrafterDashboard() {
  const [activeTab, setActiveTab] = useState("dashboard");
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [templateFile, setTemplateFile] = useState<File | null>(null);
  const [kernelFile, setKernelFile] = useState<File | null>(null);
  const [kernelFilename, setKernelFilename] = useState("Image.lz4-dtb");
  const [packageFilename, setPackageFilename] = useState("AnyKernel3-kernel.zip");
  const [isPackaging, setIsPackaging] = useState(false);
  const { toast } = useToast();
  
  // Setup States
  const [kernelUrl, setKernelUrl] = useState("https://github.com/LineageOS/android_kernel_qcom_msm-5.15");
  const [kernelBranch, setKernelBranch] = useState("lineage-21");
  const [deviceCodename, setDeviceCodename] = useState("kalama");
  const [deviceModel, setDeviceModel] = useState("SM8550");
  const [gkiVersion, setGkiVersion] = useState("android13-5.15");
  const [kmiVersion, setKmiVersion] = useState("v5.15-android13");
  
  // Patching States
  const [kernelSu, setKernelSu] = useState(true);
  const [ksuVariant, setKsuVariant] = useState("official"); // official, next, gki
  const [susfs, setSusfs] = useState(true);
  const [susfsBranch, setSusfsBranch] = useState("v1.5.x");
  const [noMount, setNoMount] = useState(true);
  
  // Compilation States
  const [bbr, setBbr] = useState(true);
  const [compiler, setCompiler] = useState("Clang 17.0.4");
  const [projectPath, setProjectPath] = useState("~/android/lineage/kernel/msm-5.15");
  
  const addLog = (message: string, level: "info" | "error" | "warning" | "success" = "info") => {
    setLogs(prev => [...prev, {
      id: Math.random().toString(36),
      timestamp: new Date().toLocaleTimeString(),
      level,
      message
    }]);
  };

  const createFlashableZip = async () => {
    if (!templateFile || !kernelFile || isPackaging) return;

    setIsPackaging(true);
    addLog("Validating AnyKernel3 template and kernel image...", "info");
    try {
      const { blob, otherKernelImages } = await createAnyKernelPackage(
        templateFile,
        kernelFile,
        kernelFilename
      );
      const safeFilename = packageFilename.trim().replace(/[^A-Za-z0-9._+-]/g, "-");
      const downloadName = safeFilename.toLowerCase().endsWith(".zip")
        ? safeFilename
        : `${safeFilename}.zip`;
      await deliverFile(blob, downloadName, "AnyKernel3 kernel package");

      addLog(`Created ${downloadName} from the supplied AnyKernel3 template.`, "success");
      if (otherKernelImages.length > 0) {
        addLog(
          `Template also contains other kernel images: ${otherKernelImages.join(", ")}. Verify the installer uses ${kernelFilename}.`,
          "warning"
        );
      }
      toast({
        title: "Package created",
        description: "The ZIP contains your uploaded kernel image and AnyKernel3 template.",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not create the ZIP package.";
      addLog(message, "error");
      toast({ title: "Package failed", description: message, variant: "destructive" });
    } finally {
      setIsPackaging(false);
    }
  };

  const exportLogs = async () => {
    if (logs.length === 0) return;
    const blob = new Blob([logs.map((entry) => `[${entry.timestamp}] ${entry.level}: ${entry.message}`).join("\n")], {
      type: "text/plain",
    });
    try {
      await deliverFile(blob, "kernelforge-log.txt", "KernelForge activity log");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not export the activity log.";
      toast({ title: "Log export failed", description: message, variant: "destructive" });
    }
  };

  const exportConfiguration = async () => {
    const config = {
      kernelUrl,
      kernelBranch,
      deviceModel,
      deviceCodename,
      gkiVersion,
      kmiVersion,
      compiler,
      projectPath,
      kernelSu,
      ksuVariant,
      susfs,
      susfsBranch,
      noMount,
      bbr,
    };
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
    try {
      await deliverFile(blob, `kernelforge-${deviceCodename || "project"}-config.json`, "KernelForge project configuration");
      toast({ title: "Configuration exported", description: "Saved your current settings as a JSON file." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not export the configuration.";
      toast({ title: "Configuration export failed", description: message, variant: "destructive" });
    }
  };

  return (
    <SidebarProvider>
      <SidebarNav activeTab={activeTab} onTabChange={setActiveTab} />
      <SidebarInset className="bg-[#161D18]">
        <header className="flex h-16 shrink-0 items-center justify-between px-6 border-b border-border/50 bg-background/50 backdrop-blur-md sticky top-0 z-10">
          <div className="flex items-center gap-4">
            <SidebarTrigger />
            <div className="h-4 w-px bg-border/50 mx-2 hidden md:block" />
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="border-primary/30 bg-primary/5 text-primary uppercase">{deviceCodename}</Badge>
              <Badge variant="outline" className="border-secondary/30 bg-secondary/5 text-secondary">{deviceModel}</Badge>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden md:flex flex-col items-end mr-4">
              <span className="text-[10px] text-muted-foreground uppercase tracking-widest font-headline">Status</span>
              <span className="text-xs font-bold text-primary">Ready to package</span>
            </div>
            <Button size="sm" onClick={() => setActiveTab("flashable")} className="h-9 bg-primary text-primary-foreground hover:bg-primary/90 neon-glow">
              <FileArchive className="h-4 w-4 mr-2" /> Create package
            </Button>
          </div>
        </header>

        <main className="p-6">
          <div className="max-w-7xl mx-auto space-y-8">
            
            {activeTab === "dashboard" && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card className="md:col-span-2 border-border/50">
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Cpu className="h-5 w-5 text-primary" />
                        <CardTitle className="font-headline">Kernel Package Workspace</CardTitle>
                      </div>
                      <Badge variant="outline" className="border-primary/30 text-primary">Local processing</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                      <div className="p-4 rounded-lg bg-muted/20 border border-border/30">
                        <div className="text-[10px] uppercase text-muted-foreground tracking-widest mb-1">Target Device</div>
                        <div className="text-sm font-bold font-headline truncate">{deviceModel}</div>
                      </div>
                      <div className="p-4 rounded-lg bg-muted/20 border border-border/30">
                        <div className="text-[10px] uppercase text-muted-foreground tracking-widest mb-1">Codename</div>
                        <div className="text-sm font-bold font-headline truncate">{deviceCodename}</div>
                      </div>
                      <div className="p-4 rounded-lg bg-muted/20 border border-border/30">
                        <div className="text-[10px] uppercase text-muted-foreground tracking-widest mb-1">GKI Version</div>
                        <div className="text-sm font-bold font-headline truncate">{gkiVersion}</div>
                      </div>
                      <div className="p-4 rounded-lg bg-muted/20 border border-border/30">
                        <div className="text-[10px] uppercase text-muted-foreground tracking-widest mb-1">Kernel Image</div>
                        <div className="text-sm font-bold font-headline truncate">{kernelFile?.name ?? "Not selected"}</div>
                      </div>
                    </div>
                    
                    <CardDescription>
                      Kernel builds, firmware downloads, and patch application are not run by this app. Compile and patch the kernel with your device&apos;s supported toolchain, then package the resulting image here.
                    </CardDescription>
                  </CardContent>
                  <CardFooter className="flex justify-end gap-3 border-t border-border/20 pt-4 bg-muted/5">
                    <Button onClick={() => setActiveTab("flashable")} className="bg-primary text-primary-foreground hover:bg-primary/90">
                      <FileArchive className="h-4 w-4 mr-2" /> Package a kernel image
                    </Button>
                  </CardFooter>
                </Card>

                <Card className="border-border/50">
                  <CardHeader>
                    <div className="flex items-center gap-2">
                      <Zap className="h-5 w-5 text-secondary" />
                      <CardTitle className="font-headline">Quick Stats</CardTitle>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex justify-between items-center py-2 border-b border-border/20">
                      <span className="text-sm text-muted-foreground">KMI Version</span>
                      <span className="text-xs font-code truncate max-w-[120px]">{kmiVersion}</span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-border/20">
                      <span className="text-sm text-muted-foreground">Branch</span>
                      <span className="text-sm font-code">{kernelBranch}</span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-border/20">
                      <span className="text-sm text-muted-foreground">NoMount Patch</span>
                      <span className="text-xs text-muted-foreground">Configuration only</span>
                    </div>
                    <div className="flex justify-between items-center py-2">
                      <span className="text-sm text-muted-foreground">Template</span>
                      <span className="text-xs font-code">{templateFile?.name ?? "Not selected"}</span>
                    </div>
                    <div className="pt-4">
                      <Button variant="outline" onClick={() => setActiveTab("flashable")} className="w-full border-border/50 text-xs">Open package creator</Button>
                    </div>
                  </CardContent>
                </Card>
                
                <div className="md:col-span-3">
                  <KernelLogs logs={logs} />
                </div>
              </div>
            )}

            {activeTab === "setup" && (
              <Card className="border-border/50">
                <CardHeader>
                  <CardTitle className="font-headline text-2xl flex items-center gap-2">
                    <Settings2 className="h-6 w-6 text-primary" /> Project Setup
                  </CardTitle>
                  <CardDescription>Record build settings for your external kernel build environment. This app does not fetch or compile this source.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <div className="grid gap-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label className="flex items-center gap-2"><Globe className="h-3.5 w-3.5" /> Kernel Source Repository URL</Label>
                        <Input 
                          type="text"
                          placeholder="https://github.com/..." 
                          value={kernelUrl} 
                          onChange={(e) => setKernelUrl(e.target.value)} 
                          className="bg-muted/20" 
                        />
                      </div>
                      <div className="space-y-2">
                        <Label className="flex items-center gap-2"><GitBranch className="h-3.5 w-3.5" /> Default Branch</Label>
                        <Input 
                          type="text"
                          placeholder="main" 
                          value={kernelBranch} 
                          onChange={(e) => setKernelBranch(e.target.value)} 
                          className="bg-muted/20" 
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label className="flex items-center gap-2"><Smartphone className="h-3.5 w-3.5" /> Device Model Name</Label>
                        <Input 
                          type="text"
                          placeholder="Google Pixel 8" 
                          value={deviceModel} 
                          onChange={(e) => setDeviceModel(e.target.value)} 
                          className="bg-muted/20" 
                        />
                      </div>
                      <div className="space-y-2">
                        <Label className="flex items-center gap-2"><Terminal className="h-3.5 w-3.5" /> Device Codename</Label>
                        <Input 
                          type="text"
                          placeholder="shiba" 
                          value={deviceCodename} 
                          onChange={(e) => setDeviceCodename(e.target.value)} 
                          className="bg-muted/20" 
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label className="flex items-center gap-2"><Layers className="h-3.5 w-3.5" /> GKI Version</Label>
                        <Select value={gkiVersion} onValueChange={setGkiVersion}>
                          <SelectTrigger className="bg-muted/20">
                            <SelectValue placeholder="Select GKI version" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="android12-5.10">Android 12 (5.10)</SelectItem>
                            <SelectItem value="android13-5.15">Android 13 (5.15)</SelectItem>
                            <SelectItem value="android14-6.1">Android 14 (6.1)</SelectItem>
                            <SelectItem value="android15-6.6">Android 15 (6.6)</SelectItem>
                            <SelectItem value="legacy">Non-GKI (Legacy)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2">
                        <Label className="flex items-center gap-2"><Activity className="h-3.5 w-3.5" /> Target KMI (Kernel Module Interface)</Label>
                        <Input 
                          type="text"
                          placeholder="v5.15-android13" 
                          value={kmiVersion} 
                          onChange={(e) => setKmiVersion(e.target.value)} 
                          className="bg-muted/20" 
                        />
                        <p className="text-[10px] text-muted-foreground italic px-1">Must match your device's expected KMI for module compatibility.</p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label>Kernel Local Path (for compilation)</Label>
                      <Input value={projectPath} onChange={(e) => setProjectPath(e.target.value)} className="bg-muted/20" />
                      <p className="text-xs text-muted-foreground">Reference only; the app cannot access or compile a path on your device.</p>
                    </div>

                    <div className="space-y-2">
                      <Label>Toolchain Selection</Label>
                      <div className="grid grid-cols-3 gap-2">
                        <Button variant={compiler.includes("Clang") ? "default" : "outline"} onClick={() => setCompiler("Clang 17.0.4")} className="text-xs">Clang 17.0.4</Button>
                        <Button variant={compiler.includes("GCC") ? "default" : "outline"} onClick={() => setCompiler("GCC 13.2")} className="text-xs">GCC 13.2</Button>
                        <Button variant={compiler.includes("Proton") ? "default" : "outline"} onClick={() => setCompiler("Proton Clang")} className="text-xs">Proton Clang</Button>
                      </div>
                    </div>
                  </div>
                </CardContent>
                <CardFooter className="bg-muted/10 border-t border-border/30 pt-4">
                  <Button onClick={exportConfiguration} className="ml-auto neon-glow"><Save className="h-4 w-4 mr-2" /> Export Configuration</Button>
                </CardFooter>
              </Card>
            )}

            {activeTab === "patching" && (
              <div className="space-y-4">
                <Card className="border-yellow-500/30 bg-yellow-500/5">
                  <CardContent className="p-4 text-sm text-yellow-200">
                    These switches are build notes only. KernelSU, SUSFS, and NoMount are not downloaded or patched into your source by this app.
                  </CardContent>
                </Card>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <Card className="border-border/50 overflow-hidden">
                  <div className="h-1 bg-primary neon-glow" />
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <CardTitle className="font-headline flex items-center gap-2">
                        <ShieldAlert className="h-5 w-5 text-primary" /> KernelSU Variant
                      </CardTitle>
                      <Switch checked={kernelSu} onCheckedChange={setKernelSu} />
                    </div>
                    <CardDescription>Choose your root integration type</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <RadioGroup value={ksuVariant} onValueChange={setKsuVariant} disabled={!kernelSu} className="grid grid-cols-1 gap-4">
                      <div className="flex items-center space-x-2 p-3 rounded-lg border border-border/50 hover:bg-muted/20 cursor-pointer transition-colors">
                        <RadioGroupItem value="official" id="official" />
                        <Label htmlFor="official" className="flex-1 cursor-pointer">
                          <div className="font-bold">Official KernelSU</div>
                          <div className="text-[10px] text-muted-foreground">Stable kernel-level root access</div>
                        </Label>
                      </div>
                      <div className="flex items-center space-x-2 p-3 rounded-lg border border-border/50 hover:bg-muted/20 cursor-pointer transition-colors">
                        <RadioGroupItem value="next" id="next" />
                        <Label htmlFor="next" className="flex-1 cursor-pointer">
                          <div className="font-bold text-secondary">KernelSU-Next</div>
                          <div className="text-[10px] text-muted-foreground">Enhanced features & experimental patches</div>
                        </Label>
                      </div>
                    </RadioGroup>
                  </CardContent>
                </Card>

                <Card className="border-border/50 overflow-hidden">
                  <div className="h-1 bg-secondary purple-glow" />
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <CardTitle className="font-headline flex items-center gap-2">
                        <ShieldCheck className="h-5 w-5 text-secondary" /> SUSFS Integration
                      </CardTitle>
                      <Switch checked={susfs} onCheckedChange={setSusfs} />
                    </div>
                    <CardDescription>Advanced filesystem hiding for security</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="space-y-2">
                      <Label className="text-xs">SUSFS Repository Branch</Label>
                      <Input 
                        type="text"
                        placeholder="v1.5.x" 
                        value={susfsBranch} 
                        onChange={(e) => setSusfsBranch(e.target.value)} 
                        disabled={!susfs}
                        className="bg-muted/20" 
                      />
                    </div>
                    
                    <div className="pt-4 border-t border-border/20 space-y-3">
                       <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <EyeOff className="h-4 w-4 text-orange-400" />
                          <Label className="text-sm font-bold">NoMount (maxsteeel)</Label>
                        </div>
                        <Switch checked={noMount} onCheckedChange={setNoMount} />
                      </div>
                      <p className="text-[10px] text-muted-foreground leading-relaxed">
                        maxsteeel's NoMount patches add hooks to prevent detection of modified filesystems by preventing certain mounting behaviors.
                      </p>
                    </div>
                  </CardContent>
                </Card>
                </div>
              </div>
            )}

            {activeTab === "logs" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-headline text-2xl font-bold flex items-center gap-2">
                    <Terminal className="h-6 w-6 text-primary" /> Build Output
                  </h2>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setLogs([])}>Clear Console</Button>
                    <Button variant="outline" size="sm" onClick={exportLogs} disabled={logs.length === 0} className="border-primary/50 text-primary">Export Log</Button>
                  </div>
                </div>
                <KernelLogs logs={logs} />
              </div>
            )}

            {activeTab === "flashable" && (
              <Card className="border-border/50">
                <CardHeader>
                  <CardTitle className="font-headline text-2xl flex items-center gap-2">
                    <Box className="h-6 w-6 text-secondary" /> AnyKernel3 Flashable Creator
                  </CardTitle>
                  <CardDescription>
                    Combine a compiled kernel image with an AnyKernel3 template ZIP. Files are processed locally in your browser and are not uploaded.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="anykernel-template">AnyKernel3 template ZIP</Label>
                      <Input
                        id="anykernel-template"
                        type="file"
                        accept=".zip,application/zip"
                        onChange={(event) => setTemplateFile(event.target.files?.[0] ?? null)}
                        disabled={isPackaging}
                        className="bg-muted/20 file:mr-3 file:rounded file:border-0 file:bg-primary file:px-3 file:py-1 file:text-primary-foreground"
                      />
                      <p className="text-xs text-muted-foreground">
                        Must contain root-level anykernel.sh and META-INF/com/google/android/update-binary.
                      </p>
                      {templateFile && <p className="text-xs text-primary">{templateFile.name} ({(templateFile.size / 1024 / 1024).toFixed(1)} MiB)</p>}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="kernel-image">Compiled kernel image</Label>
                      <Input
                        id="kernel-image"
                        type="file"
                        accept=".img,.bin,.gz,.lz4,.dtb,.dtbo,.elf,application/octet-stream"
                        onChange={(event) => {
                          const file = event.target.files?.[0] ?? null;
                          setKernelFile(file);
                          if (file) {
                            setKernelFilename(file.name.split(/[\\/]/).pop()?.replace(/[^A-Za-z0-9._+-]/g, "-") || "Image");
                          }
                        }}
                        disabled={isPackaging}
                        className="bg-muted/20 file:mr-3 file:rounded file:border-0 file:bg-primary file:px-3 file:py-1 file:text-primary-foreground"
                      />
                      {kernelFile && <p className="text-xs text-primary">{kernelFile.name} ({(kernelFile.size / 1024 / 1024).toFixed(1)} MiB)</p>}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="kernel-archive-name">Kernel filename expected by the template</Label>
                      <Input
                        id="kernel-archive-name"
                        value={kernelFilename}
                        onChange={(event) => setKernelFilename(event.target.value)}
                        placeholder="Image.lz4-dtb"
                        disabled={isPackaging}
                        className="bg-muted/20"
                      />
                      <p className="text-xs text-muted-foreground">The file is placed at the ZIP root. It must match the name used by the template&apos;s installer script.</p>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="package-filename">Output ZIP filename</Label>
                      <Input
                        id="package-filename"
                        value={packageFilename}
                        onChange={(event) => setPackageFilename(event.target.value)}
                        placeholder={`AnyKernel3-${deviceCodename}.zip`}
                        disabled={isPackaging}
                        className="bg-muted/20"
                      />
                    </div>
                  </div>
                  <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/5 p-4 text-sm text-yellow-100">
                    Packaging does not compile, patch, or download firmware. Creating a ZIP does not verify that its installer supports your device, Android release, kernel, or recovery. Check the template&apos;s device checks and kernel filename before flashing; keep a recovery/backup available.
                  </div>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <Button
                      onClick={createFlashableZip}
                      disabled={!templateFile || !kernelFile || !kernelFilename.trim() || !packageFilename.trim() || isPackaging}
                      className="bg-secondary text-secondary-foreground hover:bg-secondary/90 purple-glow"
                    >
                      <FileArchive className="mr-2 h-4 w-4" />
                      {isPackaging ? "Creating ZIP..." : "Create AnyKernel3 ZIP"}
                    </Button>
                    <span className="text-xs text-muted-foreground">Maximum ZIP: 256 MiB compressed / 512 MiB uncompressed. Maximum kernel image: 128 MiB.</span>
                  </div>
                </CardContent>
              </Card>
            )}

            {activeTab === "compilation" && (
              <Card className="border-border/50">
                <CardHeader>
                  <CardTitle className="font-headline text-2xl">External kernel build</CardTitle>
                  <CardDescription>Compilation must happen in a compatible Linux build environment for your exact device and kernel source.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4 text-sm text-muted-foreground">
                  <p>This mobile app does not download kernel repositories, provision a compiler, apply patches, or run shell commands. Use the device maintainer&apos;s documented build instructions and verify the resulting image before packaging.</p>
                  <Button onClick={() => setActiveTab("flashable")} className="bg-primary text-primary-foreground">
                    <FileArchive className="mr-2 h-4 w-4" /> Package a compiled image
                  </Button>
                </CardContent>
              </Card>
            )}

          </div>
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}
