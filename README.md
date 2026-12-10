# KernelForge

Real per-device Motorola Android kernel builds — no simulated progress,
no placeholder kernel images, no fake ZIPs.

KernelForge is the front end; compilation happens in GitHub Actions in
[JWEB0689/android-kernel-build](https://github.com/JWEB0689/android-kernel-build)
(workflow: **KernelForge — Motorola Kernel Builder**). A phone/browser
cannot compile a kernel, so the app dispatches and monitors the real
workflow run and downloads its real AnyKernel3 artifact.

## Suitable for all Motorola phones — honestly

There is **no universal Motorola kernel**. Each phone builds from its own
kernel source/defconfig, and the flashable ZIP device-checks the exact
codename. KernelForge supports every Motorola two ways:

1. **Catalog profiles** (`src/lib/devices.json`, fetched live from the
   builder repo with bundled fallback): rtwo, eqs, fogos, bangkk, dubai,
   berlin, devon, hawao, nio — LineageOS kernel trees, repo/branch/defconfig
   verified to exist. Status is *source-verified, not device-tested* until
   a profile is compiled and flashed on hardware.
2. **Custom profile** for any other Motorola: supply codename
   (`ro.product.device`), kernel repo, branch and defconfig. Unsupported
   codenames without a custom profile are blocked with a clear message.
   Example: Moto G Play (2024) `fogna` has no verified LineageOS kernel
   source, so it is custom-only.

## Build flow

- **With a GitHub token** (fine-grained PAT, Actions read/write on
  android-kernel-build): paste it in Custom Profile — stored only in
  localStorage, sent only to api.github.com, clearable any time. The app
  dispatches the workflow, polls the real run, and downloads the artifact.
- **Without a token**: Build opens the GitHub workflow page with the exact
  input values shown (copyable) in the app; click **Run workflow** there,
  then watch the real run status/downloads in the app.

Options: KernelSU off/official (v3.3.1)/Next (v3.4.2), SUSFS (per-KMI
branch, requires KernelSU), NoMount, TCP BBR. Patches are pinned and a
patch that does not apply fails the build loudly.

## Before flashing

Back up `boot` and `vendor_boot` first. Flash only the ZIP built for your
exact codename and Android version. A wrong kernel means a bootloop; the
backup is the way back.

## Built-in links

The app's Built-in Links tab: builder workflow/repo, this repo, AnyKernel3,
KernelSU, KernelSU-Next, SUSFS, NoMount, LineageOS device wiki, and every
profile's kernel source + wiki page.

## Development

Next.js + Capacitor (static export). `npm run dev`, `npm run typecheck`,
`npm run build`. Keep `src/lib/devices.json` in sync with
android-kernel-build `devices.json` (the app prefers the live copy).

## Adding a Motorola profile

Verify the kernel repo+branch+defconfig+fragments exist, add the profile
to `devices.json` in both repos, and add the codename to the builder
workflow's `device` options.
