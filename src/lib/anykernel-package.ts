import JSZip from "jszip";

const MAX_TEMPLATE_SIZE = 256 * 1024 * 1024;
const MAX_KERNEL_SIZE = 128 * 1024 * 1024;
const MAX_UNCOMPRESSED_TEMPLATE_SIZE = 512 * 1024 * 1024;
const ANYKERNEL_SCRIPT = "anykernel.sh";
const UPDATE_BINARY = "META-INF/com/google/android/update-binary";
const KERNEL_IMAGE_NAME = /^(?:Image(?:[-.]|$)|zImage$|kernel$|dtb(?:o)?\.img$)/i;

export interface AnyKernelPackageResult {
  blob: Blob;
  otherKernelImages: string[];
}

function isSafeArchivePath(path: string) {
  return (
    path.length > 0 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !path.split("/").includes("..")
  );
}

function validateKernelFilename(filename: string) {
  if (
    !/^[A-Za-z0-9._+-]+$/.test(filename) ||
    filename === "." ||
    filename === ".." ||
    filename.toLowerCase() === ANYKERNEL_SCRIPT ||
    filename.startsWith("META-INF")
  ) {
    throw new Error("Enter a safe root-level kernel filename such as Image.lz4-dtb.");
  }
}

export async function createAnyKernelPackage(
  templateFile: File,
  kernelFile: File,
  kernelFilename: string
): Promise<AnyKernelPackageResult> {
  if (templateFile.size === 0 || templateFile.size > MAX_TEMPLATE_SIZE) {
    throw new Error("The AnyKernel template ZIP must be between 1 byte and 256 MiB.");
  }
  if (kernelFile.size === 0 || kernelFile.size > MAX_KERNEL_SIZE) {
    throw new Error("The kernel image must be between 1 byte and 128 MiB.");
  }
  validateKernelFilename(kernelFilename);

  let template: JSZip;
  try {
    template = await JSZip.loadAsync(templateFile);
  } catch {
    throw new Error("Could not read the template. Select a valid, unencrypted ZIP file.");
  }

  const entries = Object.values(template.files);
  let totalUncompressedSize = 0;
  for (const entry of entries) {
    if (!isSafeArchivePath(entry.name)) {
      throw new Error(`The template contains an unsafe archive path: ${entry.name}`);
    }
    if (
      entry.unsafeOriginalName !== undefined &&
      entry.unsafeOriginalName !== entry.name
    ) {
      throw new Error(`The template contains an unsafe archive path: ${entry.unsafeOriginalName}`);
    }
    if (!entry.dir) {
      const size = (
        entry as JSZip.JSZipObject & { _data?: { uncompressedSize?: number } }
      )._data?.uncompressedSize;
      if (size === undefined || size > MAX_UNCOMPRESSED_TEMPLATE_SIZE) {
        throw new Error("The template contains a file that is too large to process safely.");
      }
      totalUncompressedSize += size;
      if (totalUncompressedSize > MAX_UNCOMPRESSED_TEMPLATE_SIZE) {
        throw new Error("The uncompressed template is larger than the 512 MiB processing limit.");
      }
    }
  }

  if (!template.files[ANYKERNEL_SCRIPT] || template.files[ANYKERNEL_SCRIPT].dir) {
    throw new Error("This ZIP is missing the AnyKernel3 root file anykernel.sh.");
  }
  if (!template.files[UPDATE_BINARY] || template.files[UPDATE_BINARY].dir) {
    throw new Error("This ZIP is missing META-INF/com/google/android/update-binary.");
  }

  const otherKernelImages = entries
    .filter((entry) => !entry.dir && !entry.name.includes("/") && KERNEL_IMAGE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => name !== kernelFilename);

  const output = new JSZip();
  for (const entry of entries) {
    if (entry.name === kernelFilename) continue;

    if (entry.dir) {
      output.file(entry.name, null, {
        dir: true,
        date: entry.date,
        unixPermissions: entry.unixPermissions,
        dosPermissions: entry.dosPermissions,
      });
      continue;
    }

    output.file(entry.name, entry.async("uint8array"), {
      date: entry.date,
      unixPermissions: entry.unixPermissions,
      dosPermissions: entry.dosPermissions,
      createFolders: false,
    });
  }

  output.file(kernelFilename, kernelFile, {
    compression: "STORE",
    createFolders: false,
  });

  const blob = await output.generateAsync({
    type: "blob",
    mimeType: "application/zip",
    compression: "DEFLATE",
    compressionOptions: { level: 1 },
    platform: "UNIX",
  });

  return { blob, otherKernelImages };
}
