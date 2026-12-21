import { inflateRawSync } from "node:zlib";

export const MAX_ZIP_ENTRIES = 64;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_ZIP_RATIO = 100;

export class SpreadsheetArchiveError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "SpreadsheetArchiveError";
    this.status = status;
    this.code = code;
  }
}

function findEocdOffset(buffer: Buffer): number {
  const min = Math.max(0, buffer.length - 22 - 65_535);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  return -1;
}

function isMaxOutputError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : "";
  return code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|too large|exceed/i.test(message);
}

/** Reject ZIP/XLSX archives that expand past a safe decompressed size. */
export function assertSafeSpreadsheetArchive(buffer: Buffer): void {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "El archivo Excel no es un ZIP válido");
  }
  const eocd = findEocdOffset(buffer);
  if (eocd < 0) {
    throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
  }
  const entries = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (entries > MAX_ZIP_ENTRIES) {
    throw new SpreadsheetArchiveError(413, "PAYLOAD_TOO_LARGE", "El Excel contiene demasiadas entradas comprimidas");
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
  }

  let cursor = cdOffset;
  let compressedBytes = 0;
  let declaredUncompressedBytes = 0;
  const localEntries: Array<{ offset: number; compressed: number }> = [];
  for (let i = 0; i < entries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
    }
    const compressed = buffer.readUInt32LE(cursor + 20);
    const uncompressed = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) {
      throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "El Excel usa ZIP64, que no está soportado");
    }
    compressedBytes += compressed;
    declaredUncompressedBytes += uncompressed;
    localEntries.push({ offset: localOffset, compressed });
    if (declaredUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new SpreadsheetArchiveError(413, "PAYLOAD_TOO_LARGE", "El Excel se expande más allá del límite seguro");
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  if (
    compressedBytes > 0 &&
    declaredUncompressedBytes / compressedBytes > MAX_ZIP_RATIO &&
    declaredUncompressedBytes > 1024 * 1024
  ) {
    throw new SpreadsheetArchiveError(413, "PAYLOAD_TOO_LARGE", "El Excel parece una bomba de descompresión");
  }

  const actualUncompressedBytes = inflateZipEntriesWithinCap(buffer, localEntries);
  if (
    compressedBytes > 0 &&
    actualUncompressedBytes / compressedBytes > MAX_ZIP_RATIO &&
    actualUncompressedBytes > 1024 * 1024
  ) {
    throw new SpreadsheetArchiveError(413, "PAYLOAD_TOO_LARGE", "El Excel parece una bomba de descompresión");
  }
}

function inflateZipEntriesWithinCap(
  buffer: Buffer,
  localEntries: Array<{ offset: number; compressed: number }>,
): number {
  let actualUncompressedBytes = 0;
  for (const entry of localEntries) {
    const localOffset = entry.offset;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
    }
    const method = buffer.readUInt16LE(localOffset + 8);
    const localCompressed = buffer.readUInt32LE(localOffset + 18);
    const compressed = localCompressed || entry.compressed;
    const nameLen = buffer.readUInt16LE(localOffset + 26);
    const extraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + compressed;
    if (dataEnd > buffer.length) {
      throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
    }
    const payload = buffer.subarray(dataStart, dataEnd);
    const remaining = MAX_ZIP_UNCOMPRESSED_BYTES - actualUncompressedBytes;
    if (remaining <= 0) {
      throw new SpreadsheetArchiveError(413, "PAYLOAD_TOO_LARGE", "El Excel se expande más allá del límite seguro");
    }
    let inflatedBytes = 0;
    if (method === 0) {
      inflatedBytes = payload.byteLength;
    } else if (method === 8) {
      inflatedBytes = inflateZipEntryLimited(payload, remaining).byteLength;
    } else {
      throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "El Excel usa un método de compresión no soportado");
    }
    actualUncompressedBytes += inflatedBytes;
    if (actualUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new SpreadsheetArchiveError(413, "PAYLOAD_TOO_LARGE", "El Excel se expande más allá del límite seguro");
    }
  }
  return actualUncompressedBytes;
}

function inflateZipEntryLimited(compressed: Buffer, maxBytes: number): Buffer {
  try {
    return Buffer.from(inflateRawSync(compressed, { maxOutputLength: maxBytes }));
  } catch (error) {
    if (isMaxOutputError(error)) {
      throw new SpreadsheetArchiveError(413, "PAYLOAD_TOO_LARGE", "El Excel se expande más allá del límite seguro");
    }
    throw new SpreadsheetArchiveError(400, "VALIDATION_ERROR", "No se pudo descomprimir el Excel de forma segura");
  }
}
