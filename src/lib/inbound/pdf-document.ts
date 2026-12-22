import { ApiError } from "../errors";
import { payloadTooLarge } from "../upload-limits";
import { inflatePdfFlateLimited } from "./limits";

/**
 * Minimal PDF reader for 1-page RFQ lists. It counts pages, flags active
 * content and reads simple text layers with their position. Anything it cannot
 * read with certainty returns null so the caller uses the vision extractor
 * instead of guessing a quantity.
 */

const MAX_STREAM_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_INFLATED_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_RUNS = 20_000;

interface PdfObject {
  id: string;
  /** Syntax only: strings and comments are blanked and #xx names are decoded. */
  dict: string;
  stream: Buffer | null;
}

export interface PdfInspection {
  pages: number;
  encrypted: boolean;
  activeContent: boolean;
  /** Visual rows of the text layer, or null when it is absent or unreliable. */
  textRows: string[] | null;
}

function invalidPdf(): ApiError {
  return new ApiError(
    400,
    "VALIDATION_ERROR",
    "El archivo no es un PDF válido. Expórtalo de nuevo e inténtalo otra vez.",
  );
}

class InflateBudget {
  private used = 0;

  inflate(object: PdfObject): Buffer {
    const data = object.stream ?? Buffer.alloc(0);
    const out = /\/FlateDecode\b/.test(object.dict) ? inflatePdfFlateLimited(data, MAX_STREAM_BYTES) : data;
    this.used += out.byteLength;
    if (this.used > MAX_TOTAL_INFLATED_BYTES) {
      throw payloadTooLarge("El PDF se expande más allá del límite seguro");
    }
    return out;
  }
}

const OBJECT_HEADER = /(\d{1,10})\s{1,4}\d{1,5}\s{1,4}obj\b/;
const PDF_TOKEN = /%[^\r\n]*|[\s\0]+|<<|>>|<[^<>]*>|\/?[^\s\0%()<>[\]{}/]+|[^]/y;

/** PDF names may hide characters as #xx. */
function decodeNames(source: string): string {
  return source.replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Walks real PDF tokens up to `endobj` or a `stream` that follows `>>`, so text
 * inside strings and comments never acts as a keyword. Misplaced keywords and
 * unterminated strings are rejected instead of guessed.
 */
function readSyntax(source: string, start: number): { dict: string; next: number; stop: "endobj" | "stream" | null } {
  const parts: string[] = [];
  let previous = "";
  let i = start;
  while (i < source.length) {
    if (source[i] === "(") {
      i = readLiteralString(source, i).next;
      if (i > source.length) throw invalidPdf();
      previous = "()";
      parts.push(previous);
      continue;
    }
    PDF_TOKEN.lastIndex = i;
    const token = PDF_TOKEN.exec(source)![0];
    i += token.length;
    if (token[0] === "%" || /^[\s\0]/.test(token)) {
      parts.push(" ");
      continue;
    }
    if (token[0] !== "/" && token.endsWith("endobj")) return { dict: parts.join(""), next: i, stop: "endobj" };
    if (token === "stream") {
      if (previous !== ">>") throw invalidPdf();
      return { dict: parts.join(""), next: i, stop: "stream" };
    }
    previous = token;
    parts.push(token[0] === "/" ? decodeNames(token) : token.length > 2 && token[0] === "<" ? "<>" : token);
  }
  return { dict: parts.join(""), next: i, stop: null };
}

interface PdfStructure {
  objects: PdfObject[];
  /** Everything between objects, trailers included. */
  gaps: string;
  /** All bytes outside stream data, strings and comments included. */
  text: string;
}

/** Fails closed: an object that cannot be delimited would hide the ones after it. */
function readIndirectObjects(raw: string): PdfStructure {
  const objects: PdfObject[] = [];
  const gaps: string[] = [];
  const text: string[] = [];
  const header = new RegExp(OBJECT_HEADER, "g");
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = header.exec(raw))) {
    gaps.push(raw.slice(cursor, match.index));
    const id = match[1]!;
    const start = header.lastIndex;
    const { dict, next, stop } = readSyntax(raw, start);
    if (!stop) throw invalidPdf();
    text.push(raw.slice(cursor, next));
    cursor = next;
    let stream: Buffer | null = null;
    if (stop === "stream") {
      const lineEnd = /[ \t]*(?:\r\n|\n|\r)/y;
      lineEnd.lastIndex = next;
      if (!lineEnd.test(raw)) throw invalidPdf();
      const dataEnd = raw.indexOf("endstream", lineEnd.lastIndex);
      if (dataEnd === -1) throw invalidPdf();
      const data = raw.slice(lineEnd.lastIndex, dataEnd);
      // A viewer can reach an object placed inside stream data through the xref table.
      if (OBJECT_HEADER.test(data)) throw invalidPdf();
      stream = Buffer.from(data, "latin1");
      cursor = dataEnd + "endstream".length;
    }
    objects.push({ id, dict, stream });
    header.lastIndex = cursor;
  }
  gaps.push(raw.slice(cursor));
  text.push(raw.slice(cursor));
  // An `obj` keyword left between objects is a header this reader did not recognize.
  if (gaps.some((gap) => /\bobj\b/.test(gap))) throw invalidPdf();
  return { objects, gaps: gaps.join("\n"), text: text.join("\n") };
}

/** PDF 1.5 files keep dictionaries, pages included, in compressed object streams. */
function expandObjectStreams(objects: PdfObject[], budget: InflateBudget): { objects: PdfObject[]; text: string } {
  const expanded: PdfObject[] = [];
  const text: string[] = [];
  for (const object of objects) {
    if (!object.stream || !/\/ObjStm\b/.test(object.dict)) continue;
    const first = Number(/\/First\s{1,4}(\d{1,8})/.exec(object.dict)?.[1] ?? Number.NaN);
    const unreadable = /\/Filter\b/.test(object.dict) && !/\/FlateDecode\b/.test(object.dict);
    if (!Number.isFinite(first) || unreadable) throw invalidPdf();
    const content = budget.inflate(object).toString("latin1");
    text.push(content);
    const index = content
      .slice(0, first)
      .trim()
      .split(/\s+/);
    const offsets = index.filter((_, idx) => idx % 2 === 1).map(Number);
    if (offsets.length === 0) throw invalidPdf();
    offsets.forEach((offset, idx) => {
      if (!Number.isInteger(offset) || offset < (offsets[idx - 1] ?? 0)) throw invalidPdf();
      const next = offsets[idx + 1];
      const body = readSyntax(content.slice(first + offset, next === undefined ? undefined : first + next), 0);
      if (body.stop) throw invalidPdf();
      expanded.push({ id: index[idx * 2]!, dict: body.dict, stream: null });
    });
  }
  return { objects: expanded, text: text.join("\n") };
}

/** The larger of the declared count and the page objects found, so neither can hide pages. */
function countPages(objects: PdfObject[]): number {
  let declared = 0;
  // Incremental saves repeat a page under the same object number.
  const pages = new Set<string>();
  for (const { id, dict } of objects) {
    if (/\/Type\s{0,4}\/Pages\b/.test(dict)) {
      declared = Math.max(declared, Number(/\/Count\s{1,4}(\d{1,8})/.exec(dict)?.[1] ?? 0));
    }
    if (/\/Type\s{0,4}\/Page\b/.test(dict)) pages.add(id);
  }
  return Math.max(declared, pages.size);
}

function hasActiveContent(text: string): boolean {
  return /\/(?:JavaScript|JS|Launch|EmbeddedFiles?|RichMedia)\b/.test(decodeNames(text));
}

export function inspectPdf(buffer: Buffer): PdfInspection {
  const raw = buffer.toString("latin1");
  if (!raw.startsWith("%PDF-")) throw invalidPdf();
  const budget = new InflateBudget();
  const direct = readIndirectObjects(raw);
  const encrypted =
    /\/Encrypt\b/.test(decodeNames(direct.gaps)) ||
    direct.objects.some(({ dict }) => /\/XRef\b/.test(dict) && /\/Encrypt\b/.test(dict));
  if (encrypted) return { pages: 0, encrypted, activeContent: false, textRows: null };

  const compressed = expandObjectStreams(direct.objects, budget);
  return {
    pages: countPages([...direct.objects, ...compressed.objects]),
    encrypted,
    // Scans the source text, not the parsed objects, so a parser slip cannot hide a script.
    activeContent: hasActiveContent(direct.text) || hasActiveContent(compressed.text),
    textRows: readTextRows(direct.objects, budget),
  };
}

interface TextRun {
  x: number;
  y: number;
  size: number;
  text: string;
}

type Matrix = [number, number, number, number, number, number];
type Operand = number | string | { name: string } | Operand[];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

const winAnsi = new TextDecoder("windows-1252");

function decodeText(bytes: number[]): string {
  return winAnsi.decode(Uint8Array.from(bytes));
}

function readLiteralString(source: string, start: number): { text: string; next: number } {
  const bytes: number[] = [];
  let depth = 1;
  let i = start + 1;
  for (; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 1;
      const escaped = source[i] ?? "";
      const octal = /^[0-7]{1,3}/.exec(source.slice(i, i + 3))?.[0];
      if (octal) {
        bytes.push(parseInt(octal, 8) & 0xff);
        i += octal.length - 1;
      } else if (escaped === "\r") {
        if (source[i + 1] === "\n") i += 1;
      } else if (escaped !== "\n" && escaped !== "") {
        bytes.push(/[nrtbf]/.test(escaped) ? 32 : escaped.charCodeAt(0));
      }
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
    bytes.push(ch.charCodeAt(0));
  }
  return { text: decodeText(bytes), next: i + 1 };
}

/** Null when the stream has invisible text: that is a scanner OCR layer, not typed text. */
function readTextRuns(source: string): TextRun[] | null {
  const runs: TextRun[] = [];
  const saved: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  let tm: Matrix = IDENTITY;
  let lineMatrix: Matrix = IDENTITY;
  let leading = 0;
  let fontSize = 1;
  let operands: Operand[] = [];
  let array: Operand[] | null = null;
  let moved = true;
  let hiddenText = false;

  const num = (idx: number): number => {
    const value = operands[idx];
    return typeof value === "number" ? value : 0;
  };
  const push = (value: Operand): void => {
    (array ?? operands).push(value);
  };
  const matrixOperand = (): Matrix => [num(0), num(1), num(2), num(3), num(4), num(5)];
  const newLine = (tx: number, ty: number): void => {
    lineMatrix = multiply([1, 0, 0, 1, tx, ty], lineMatrix);
    tm = lineMatrix;
    moved = true;
  };
  const show = (value: Operand | undefined): void => {
    const parts = Array.isArray(value) ? value : [value];
    // A large negative kern inside a TJ array is a visible space.
    const text = parts
      .map((part) => (typeof part === "string" ? part : typeof part === "number" && part < -200 ? " " : ""))
      .join("");
    if (!text) return;
    const last = runs[runs.length - 1];
    if (!moved && last) {
      last.text += text;
      return;
    }
    const at = multiply(tm, ctm);
    runs.push({ x: at[4], y: at[5], size: Math.abs(fontSize) * Math.hypot(at[2], at[3]) || 1, text });
    moved = false;
  };
  const apply = (operator: string): void => {
    switch (operator) {
      case "q":
        saved.push(ctm);
        break;
      case "Q":
        ctm = saved.pop() ?? ctm;
        break;
      case "cm":
        ctm = multiply(matrixOperand(), ctm);
        break;
      case "BT":
        tm = lineMatrix = IDENTITY;
        moved = true;
        break;
      case "Tm":
        tm = lineMatrix = matrixOperand();
        moved = true;
        break;
      case "Tf":
        fontSize = num(1) || 1;
        break;
      case "Tr":
        if (num(0) === 3) hiddenText = true;
        break;
      case "TL":
        leading = num(0);
        break;
      case "Td":
        newLine(num(0), num(1));
        break;
      case "TD":
        leading = -num(1);
        newLine(num(0), num(1));
        break;
      case "T*":
        newLine(0, -leading);
        break;
      case "'":
      case '"':
        newLine(0, -leading);
        show(operands[operands.length - 1]);
        break;
      case "Tj":
      case "TJ":
        show(operands[operands.length - 1]);
        break;
    }
  };

  let i = 0;
  while (i < source.length && runs.length < MAX_TEXT_RUNS) {
    const ch = source[i]!;
    if (/[\s\0{})]/.test(ch)) {
      i += 1;
    } else if (ch === "%") {
      while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i += 1;
    } else if (ch === "(") {
      const parsed = readLiteralString(source, i);
      push(parsed.text);
      i = parsed.next;
    } else if (ch === ">" || source.startsWith("<<", i)) {
      i += source[i + 1] === ch ? 2 : 1;
    } else if (ch === "<") {
      const end = source.indexOf(">", i);
      if (end === -1) break;
      const hex = source.slice(i + 1, end).replace(/[^0-9a-f]/gi, "");
      const bytes: number[] = [];
      for (let h = 0; h < hex.length; h += 2) bytes.push(parseInt(hex.slice(h, h + 2).padEnd(2, "0"), 16));
      push(decodeText(bytes));
      i = end + 1;
    } else if (ch === "[") {
      array = [];
      i += 1;
    } else if (ch === "]") {
      if (array) operands.push(array);
      array = null;
      i += 1;
    } else {
      let end = i + 1;
      while (end < source.length && !/[\s\0()<>[\]{}/%]/.test(source[end]!)) end += 1;
      const token = source.slice(i, end);
      i = end;
      if (ch === "/") {
        push({ name: token });
      } else if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
        push(Number(token));
      } else {
        if (token === "ID") {
          const endImage = source.indexOf("EI", i);
          if (endImage === -1) break;
          i = endImage + 2;
        }
        apply(token);
        operands = [];
        array = null;
      }
    }
  }
  return hiddenText ? null : runs;
}

/** Joins runs that share a baseline. Null when two digit groups may be one number. */
function groupRows(runs: TextRun[]): string[] | null {
  const rows: TextRun[][] = [];
  for (const run of [...runs].sort((a, b) => b.y - a.y)) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0]!.y - run.y) <= Math.max(row[0]!.size, run.size) * 0.4) row.push(run);
    else rows.push([run]);
  }
  const lines: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    for (const [idx, run] of row.entries()) {
      const previous = row[idx - 1];
      if (!previous || !/[\d.,]$/.test(previous.text) || !/^[\d.,]/.test(run.text)) continue;
      const gapInEms = (run.x - previous.x) / previous.size - previous.text.length * 0.5;
      if (gapInEms < 0.6) return null;
    }
    const text = row
      .map((run) => run.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text) lines.push(text);
  }
  return lines;
}

function readTextRows(objects: PdfObject[], budget: InflateBudget): string[] | null {
  // Expand every stream before any early return, so the size limits always apply.
  const contents: string[] = [];
  let unreadable = false;
  for (const object of objects) {
    if (!object.stream) continue;
    if (/\/(?:Image|XRef|ObjStm|Metadata|Length1|CIDFontType0C|Type1C|OpenType)\b/.test(object.dict)) continue;
    try {
      contents.push(budget.inflate(object).toString("latin1"));
    } catch (error) {
      // Over the limit is a rejection. Another encoding only means a visual reading.
      if (error instanceof ApiError && error.status === 413) throw error;
      unreadable = true;
    }
  }
  if (unreadable) return null;

  let found: TextRun[] | null = null;
  for (const content of contents) {
    const runs = readTextRuns(content);
    if (!runs) return null;
    if (runs.length === 0) continue;
    // Several text streams may use different coordinates, so rows could be mixed.
    if (found) return null;
    found = runs;
  }
  if (!found || found.length >= MAX_TEXT_RUNS) return null;
  const rows = groupRows(found);
  if (!rows?.length) return null;
  // Control characters mean glyph ids of an embedded font, not text.
  if (rows.some((row) => /[\u0000-\u001f\u0080-\u009f�]/.test(row))) return null;
  return rows;
}
