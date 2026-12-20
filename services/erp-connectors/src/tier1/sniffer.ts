import { decodeLatin1, decodeWindows1252 } from "../cp1252.js";

export type DetectedFormat = "XLSX" | "XLS" | "TEXT";
export type DetectedEncoding = "UTF-8" | "UTF-8-BOM" | "UTF-16LE" | "UTF-16BE" | "CP1252" | "LATIN-1";
export type DetectedDelimiter = "TAB" | "COMMA" | "SEMICOLON" | "PIPE" | "FIXED_WIDTH";

export interface SniffResult {
  format: DetectedFormat;
  encoding: DetectedEncoding;
  delimiter: DetectedDelimiter;
  text: string | null;
}

const DELIMS: Array<{ name: DetectedDelimiter; char: string }> = [
  { name: "TAB", char: "\t" },
  { name: "PIPE", char: "|" },
  { name: "SEMICOLON", char: ";" },
  { name: "COMMA", char: "," },
];

export function sniffFile(
  bytes: Buffer,
  options?: { encoding?: string; delimiter?: string },
): SniffResult {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return { format: "XLSX", encoding: "UTF-8", delimiter: "COMMA", text: null };
  }
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return { format: "XLS", encoding: "UTF-8", delimiter: "COMMA", text: null };
  }

  const forced = (options?.encoding ?? "AUTO").toUpperCase();
  const decoded = decodeText(bytes, forced);
  const delimiter =
    options?.delimiter && options.delimiter !== "AUTO"
      ? (options.delimiter.toUpperCase() as DetectedDelimiter)
      : detectDelimiter(decoded.text);
  return { format: "TEXT", encoding: decoded.encoding, delimiter, text: decoded.text };
}

export function decodeText(
  bytes: Buffer,
  forced = "AUTO",
): { text: string; encoding: DetectedEncoding } {
  if (forced === "UTF-8") return { text: stripBom(bytes.toString("utf8")), encoding: "UTF-8" };
  if (forced === "CP1252") return { text: decodeWindows1252(bytes), encoding: "CP1252" };
  if (forced === "LATIN-1" || forced === "LATIN1") return { text: decodeLatin1(bytes), encoding: "LATIN-1" };

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: bytes.subarray(3).toString("utf8"), encoding: "UTF-8-BOM" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "UTF-16LE" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "UTF-16BE" };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text, encoding: "UTF-8" };
  } catch {
    // Microsip / CONTPAQi / Aspel Windows ANSI
  }
  try {
    return { text: decodeWindows1252(bytes), encoding: "CP1252" };
  } catch {
    return { text: decodeLatin1(bytes), encoding: "LATIN-1" };
  }
}

export function detectDelimiter(text: string): DetectedDelimiter {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\t+$/g, ""))
    .filter((l) => l.trim().length > 0)
    .slice(0, 30);
  let best: DetectedDelimiter = "COMMA";
  let bestScore = -1;
  for (const delim of DELIMS) {
    const counts = lines.map((l) => splitCount(l, delim.char));
    const nonzero = counts.filter((c) => c > 0);
    if (nonzero.length === 0) continue;
    const avg = nonzero.reduce((a, b) => a + b, 0) / nonzero.length;
    const variance =
      nonzero.reduce((acc, c) => acc + (c - avg) ** 2, 0) / Math.max(1, nonzero.length);
    const score = avg * 10 - variance + nonzero.length;
    if (score > bestScore) {
      bestScore = score;
      best = delim.name;
    }
  }
  return best;
}

export function delimiterChar(delimiter: DetectedDelimiter): string {
  if (delimiter === "TAB") return "\t";
  if (delimiter === "PIPE") return "|";
  if (delimiter === "SEMICOLON") return ";";
  return ",";
}

function splitCount(line: string, delim: string): number {
  return line.split(delim).length - 1;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
