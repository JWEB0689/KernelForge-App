declare module "jszip/lib/zipEntries" {
  export default class ZipEntries {
    constructor(options: { decodeFileName: (bytes: Uint8Array) => string });
    prepareReader(bytes: Uint8Array): void;
    readEndOfCentral(): void;
    centralDirOffset: number;
    reader: {
      index: number;
      zero: number;
      setIndex(index: number): void;
      readAndCheckSignature(signature: string): boolean;
      readInt(size: number): number;
      skip(size: number): void;
    };
  }
}
