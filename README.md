# KernelForge

KernelForge is a Next.js and Capacitor Android app for packaging an already-built kernel image with an AnyKernel3 template.

## What it does
- **AnyKernel3 ZIP packaging**: Select a template ZIP and compiled kernel image. The app checks for the AnyKernel3 installer files, replaces/adds the selected root-level kernel image, and preserves the other template files. It generates a real ZIP locally, then opens Android's share sheet or downloads it in a browser.
- **Project configuration**: Record device, kernel source, toolchain, and patch preferences and export them as JSON.
- **Activity log**: Review and export packaging events and validation errors.

The app does **not** download firmware or source repositories, compile kernels, or apply KernelSU/SUSFS/NoMount patches. These require a compatible external build environment and device-specific instructions. A successfully-created ZIP is not proof that its installer is compatible with a particular device, Android release, kernel, or recovery. Verify the template's device checks and kernel filename before flashing.

The packager accepts template ZIPs up to 256 MiB (512 MiB total uncompressed) and kernel images up to 128 MiB. The template must contain `anykernel.sh` at its root and `META-INF/com/google/android/update-binary`.

## Mobile Native Architecture
KernelForge is a locally installable Android app (ARM64). It uses a statically exported Next.js interface inside a Capacitor Android shell. Gradle builds the APK; Capacitor's filesystem and share plugins hand the locally-created ZIP to Android's share sheet. A Kotlin rewrite is unnecessary for this file-packaging workflow.
- Web Framework: **Next.js 16**
- Native Bridge: **Capacitor 6**, including the filesystem and share plugins for generated APK-side ZIP files.

## Local Development
- `npm run dev` to start a browser-based development layout.

## Build the Android App
Requires a JDK and Android SDK. The repository uses Capacitor's Android project and Gradle wrapper rather than a separate Kotlin UI:
```sh
npm ci
npm run build
npx cap add android  # only the first time
npx cap sync android
cd android
./gradlew assembleDebug
```

## Automated APK Builds & Releases
The GitHub Actions workflow builds and signs an `arm64-v8a` APK on pushes to `main`/`master`, `v*` tags, and manual runs. Tag builds also publish the APK as a GitHub Release.