import { inflateRawSync, inflateSync } from "node:zlib";
import { ApiError } from "../errors";
import { MAX_UPLOAD_BYTES, payloadTooLarge } from "../upload-limits";

export const MAX_SPREADSHEET_ROWS = 5_000;
export const MAX_SPREADSHEET_SHEETS = 8;
export const MAX_ZIP_ENTRIES = 64;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_ZIP_RATIO = 100;
export const MAX_PDF_PAGES_SCAN = 40;

export function assertDecodedBytesWithinCap(bytes: number, label = "La carga"): void {
  if (bytes > MAX_UPLOAD_BYTES) {
    throw payloadTooLarge(`${label} excede el límite de 5 MB`);
  }
}

function findEocdOffset(buffer: Buffer): number {
  const min = Math.max(0, buffer.length - 22 - 65_535);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  return -1;
}

export interface ZipInspection {
  entries: number;
  compressedBytes: number;
  uncompressedBytes: number;
}

export function inspectZipArchive(buffer: Buffer): ZipInspection {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new ApiError(400, "VALIDATION_ERROR", "El archivo Excel no es un ZIP válido");
  }
  const eocd = findEocdOffset(buffer);
  if (eocd < 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
  }
  const entries = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (entries > MAX_ZIP_ENTRIES) {
    throw payloadTooLarge("El Excel contiene demasiadas entradas comprimidas");
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new ApiError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
  }

  let cursor = cdOffset;
  let compressedBytes = 0;
  let declaredUncompressedBytes = 0;
  const localEntries: Array<{ offset: number; compressed: number; method: number }> = [];
  for (let i = 0; i < entries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ApiError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const uncompressed = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) {
      throw new ApiError(400, "VALIDATION_ERROR", "El Excel usa ZIP64, que no está soportado");
    }
    compressedBytes += compressed;
    declaredUncompressedBytes += uncompressed;
    localEntries.push({ offset: localOffset, compressed, method });
    if (declaredUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw payloadTooLarge("El Excel se expande más allá del límite seguro");
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  if (
    compressedBytes > 0 &&
    declaredUncompressedBytes / compressedBytes > MAX_ZIP_RATIO &&
    declaredUncompressedBytes > 1024 * 1024
  ) {
    throw payloadTooLarge("El Excel parece una bomba de descompresión");
  }

  const actualUncompressedBytes = inflateZipEntriesWithinCap(buffer, localEntries);
  if (
    compressedBytes > 0 &&
    actualUncompressedBytes / compressedBytes > MAX_ZIP_RATIO &&
    actualUncompressedBytes > 1024 * 1024
  ) {
    throw payloadTooLarge("El Excel parece una bomba de descompresión");
  }

  return { entries, compressedBytes, uncompressedBytes: actualUncompressedBytes };
}

function inflateZipEntriesWithinCap(
  buffer: Buffer,
  localEntries: Array<{ offset: number; compressed: number; method: number }>,
): number {
  let actualUncompressedBytes = 0;
  for (const entry of localEntries) {
    const localOffset = entry.offset;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new ApiError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
    }
    const method = buffer.readUInt16LE(localOffset + 8);
    const localCompressed = buffer.readUInt32LE(localOffset + 18);
    const compressed = localCompressed || entry.compressed;
    const nameLen = buffer.readUInt16LE(localOffset + 26);
    const extraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + compressed;
    if (dataEnd > buffer.length) {
      throw new ApiError(400, "VALIDATION_ERROR", "El archivo Excel está incompleto o corrupto");
    }
    const payload = buffer.subarray(dataStart, dataEnd);
    const remaining = MAX_ZIP_UNCOMPRESSED_BYTES - actualUncompressedBytes;
    if (remaining <= 0) {
      throw payloadTooLarge("El Excel se expande más allá del límite seguro");
    }
    let inflatedBytes = 0;
    if (method === 0) {
      inflatedBytes = payload.byteLength;
    } else if (method === 8) {
      inflatedBytes = inflateZipEntryLimited(payload, remaining).byteLength;
    } else {
      throw new ApiError(400, "VALIDATION_ERROR", "El Excel usa un método de compresión no soportado");
    }
    actualUncompressedBytes += inflatedBytes;
    if (actualUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw payloadTooLarge("El Excel se expande más allá del límite seguro");
    }
  }
  return actualUncompressedBytes;
}

export function inflateZipEntryLimited(compressed: Buffer, maxBytes: number): Buffer {
  try {
    return Buffer.from(inflateRawSync(compressed, { maxOutputLength: maxBytes }));
  } catch (error) {
    if (isMaxOutputError(error)) {
      throw payloadTooLarge("El Excel se expande más allá del límite seguro");
    }
    throw new ApiError(400, "VALIDATION_ERROR", "No se pudo descomprimir el Excel de forma segura");
  }
}

export function inflatePdfFlateLimited(compressed: Buffer, maxBytes: number): Buffer {
  try {
    return Buffer.from(inflateSync(compressed, { maxOutputLength: maxBytes }));
  } catch (error) {
    if (isMaxOutputError(error)) {
      throw payloadTooLarge("El PDF se expande más allá del límite seguro");
    }
    throw new ApiError(400, "VALIDATION_ERROR", "El PDF comprimido no es válido");
  }
}

function isMaxOutputError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : "";
  return code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|too large|exceed/i.test(message);
}

export function extractPdfTextLayer(buffer: Buffer): string {
  assertDecodedBytesWithinCap(buffer.byteLength, "El PDF");
  const raw = buffer.toString("latin1");
  if (!raw.startsWith("%PDF")) {
    throw new ApiError(400, "VALIDATION_ERROR", "El adjunto PDF no es válido");
  }

  const chunks: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  let scanned = 0;
  while ((match = streamRe.exec(raw)) && scanned < MAX_PDF_PAGES_SCAN) {
    scanned += 1;
    const headerStart = Math.max(0, match.index - 180);
    const header = raw.slice(headerStart, match.index);
    let payload: Buffer = Buffer.from(match[1] ?? "", "latin1");
    if (payload.subarray(-1).toString("latin1") === "\n") payload = payload.subarray(0, payload.length - 1);
    if (payload.subarray(-1).toString("latin1") === "\r") payload = payload.subarray(0, payload.length - 1);
    if (/\/FlateDecode/.test(header)) {
      payload = inflatePdfFlateLimited(payload, MAX_UPLOAD_BYTES);
    }
    chunks.push(extractPdfOperators(payload.toString("latin1")));
  }
  if (chunks.length === 0) {
    chunks.push(extractPdfOperators(raw));
  }
  return chunks.join("\n").replace(/[ \t]+\n/g, "\n").trim();
}

function extractPdfOperators(content: string): string {
  const texts: string[] = [];
  const tj = /\((?:\\.|[^\\)])*\)\s*Tj/g;
  let match: RegExpExecArray | null;
  while ((match = tj.exec(content))) {
    texts.push(unescapePdfString(match[0].replace(/\s*Tj$/, "")));
  }
  const tjArray = /\[(.*?)\]\s*TJ/g;
  while ((match = tjArray.exec(content))) {
    const inner = match[1] ?? "";
    const parts = inner.match(/\((?:\\.|[^\\)])*\)/g) ?? [];
    texts.push(parts.map((part) => unescapePdfString(part)).join(""));
  }
  return texts.join("\n");
}

function unescapePdfString(token: string): string {
  const inner = token.startsWith("(") && token.endsWith(")") ? token.slice(1, -1) : token;
  return inner
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
}

export function decodeBase64Limited(value: string, label: string): Buffer {
  const cleaned = value.replace(/\s+/g, "");
  if (!cleaned) return Buffer.alloc(0);
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const estimated = Math.floor((cleaned.length * 3) / 4) - padding;
  assertDecodedBytesWithinCap(estimated, label);
  let decoded: Buffer;
  try {
    decoded = Buffer.from(cleaned, "base64");
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", `${label} no es Base64 válido`);
  }
  assertDecodedBytesWithinCap(decoded.byteLength, label);
  return decoded;
}
