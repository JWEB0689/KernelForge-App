import JSZip from "jszip";
import ZipEntries from "jszip/lib/zipEntries";

const MAX_TEMPLATE_SIZE = 256 * 1024 * 1024;
const MAX_KERNEL_SIZE = 128 * 1024 * 1024;
const MAX_UNCOMPRESSED_TEMPLATE_SIZE = 512 * 1024 * 1024;
const TEMPLATE_SIZE_ERROR = "The uncompressed template is larger than the 512 MiB processing limit.";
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

function normalizeDarwinZipHosts(bytes: Uint8Array) {
  // Reuse JSZip's central directory locator, including ZIP64 and prepended data.
  const decoder = new TextDecoder();
  const archive = new ZipEntries({ decodeFileName: (name) => decoder.decode(name) });
  archive.prepareReader(bytes);
  archive.readEndOfCentral();
  const { reader } = archive;
  reader.setIndex(archive.centralDirOffset);
  while (reader.readAndCheckSignature("PK\x01\x02")) {
    const hostOffset = reader.zero + reader.index + 1; // High byte of "version made by".
    reader.skip(24);
    const nameLength = reader.readInt(2);
    const extraLength = reader.readInt(2);
    const commentLength = reader.readInt(2);
    reader.skip(12 + nameLength + extraLength + commentLength);
    // JSZip reads the full upper 16 mode bits for Unix (3), but not Darwin (19).
    if (bytes[hostOffset] === 19) bytes[hostOffset] = 3;
  }
}

function readTemplateEntry(
  entry: JSZip.JSZipObject,
  remaining: number,
  keepContent: boolean
) {
  // JSZip exposes internalStream at runtime but does not declare it on JSZipObject.
  const stream = (entry as JSZip.JSZipObject & {
    internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
  }).internalStream("uint8array");

  return new Promise<{ size: number; content: Uint8Array }>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let overLimit = false;
    stream
      .on("data", (chunk) => {
        // A running inflate call may still emit chunks after pause.
        if (overLimit) return;
        if (chunk.byteLength > remaining - size) {
          overLimit = true;
          stream.pause();
          chunks.length = 0;
          reject(new Error(TEMPLATE_SIZE_ERROR));
          return;
        }
        size += chunk.byteLength;
        if (keepContent) chunks.push(chunk);
      })
      .on("error", reject)
      .on("end", () => {
        if (overLimit) return;
        try {
          const content = new Uint8Array(keepContent ? size : 0);
          let offset = 0;
          for (const chunk of chunks) {
            content.set(chunk, offset);
            offset += chunk.byteLength;
          }
          resolve({ size, content });
        } catch (error) {
          reject(error);
        }
      })
      .resume();
  });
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
    const bytes = new Uint8Array(await templateFile.arrayBuffer());
    normalizeDarwinZipHosts(bytes);
    template = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error("Could not read the template. Select a valid, unencrypted ZIP file.");
  }

  const entries = Object.values(template.files);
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
  }

  if (!template.files[ANYKERNEL_SCRIPT] || template.files[ANYKERNEL_SCRIPT].dir) {
    throw new Error("This ZIP is missing the AnyKernel3 root file anykernel.sh.");
  }
  if (!template.files[UPDATE_BINARY] || template.files[UPDATE_BINARY].dir) {
    throw new Error("This ZIP is missing META-INF/com/google/android/update-binary.");
  }

  const conflictingKernelImages = entries
    .filter((entry) =>
      !entry.dir &&
      !entry.name.includes("/") &&
      /^(?:Image(?:[-.]|$)|zImage(?:[-.]|$)|kernel$)/i.test(entry.name) &&
      entry.name !== kernelFilename
    )
    .map((entry) => entry.name);
  if (conflictingKernelImages.length > 0) {
    throw new Error(
      `Remove conflicting kernel images from the template before packaging: ${conflictingKernelImages.join(", ")}. Keep only the image named ${kernelFilename}.`
    );
  }

  const otherKernelImages = entries
    .filter((entry) => !entry.dir && !entry.name.includes("/") && KERNEL_IMAGE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => name !== kernelFilename);

  if (entries.some((entry) =>
    entry.name.startsWith(`${kernelFilename}/`) ||
    (entry.dir && entry.name === kernelFilename)
  )) {
    throw new Error("The kernel filename conflicts with a directory in the template.");
  }

  const output = new JSZip();
  let totalUncompressedSize = 0;
  for (const entry of entries) {
    const replaceEntry = entry.name === kernelFilename;

    if (entry.dir) {
      output.file(entry.name, null, {
        dir: true,
        date: entry.date,
        unixPermissions: entry.unixPermissions,
        dosPermissions: entry.dosPermissions,
      });
      continue;
    }

    const { size, content } = await readTemplateEntry(
      entry,
      MAX_UNCOMPRESSED_TEMPLATE_SIZE - totalUncompressedSize,
      !replaceEntry
    );
    totalUncompressedSize += size;
    if (replaceEntry) continue;

    output.file(entry.name, content, {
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
