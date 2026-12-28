import { extractHandwrittenPhotoLines, extractVoiceTranscriptLines } from "./extract.js";
import { stripPriceAnnotations } from "./preprocess.js";
import { stripAccents } from "./normalize.js";

/**
 * Voice-note STT and handwritten-photo OCR may recover written qty, uom and
 * description text only. Matching, UoM conversion, IVA, FX, stock and
 * eligibility stay in the deterministic matcher and packages/pricing.
 */
export interface RawExtractedText {
  qty: string | null;
  uom: string | null;
  description: string;
  raw_text: string;
}

const FORBIDDEN_KEYS = [
  "price",
  "precio",
  "total",
  "iva",
  "tax",
  "fx",
  "stock",
  "existencia",
  "eligible",
  "eligibility",
  "converted_qty",
  "money",
] as const;

const WRITTEN_QTY =
  /^(?<qty>\d+(?:[.,]\d+)?|medio|media|un|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|veinte|treinta|cuarenta|cincuenta|cien|ciento)\b/i;

const WRITTEN_UOM =
  /^(?:(?:de|del)\s+)?(?<uom>rollos?|rllos?|rll|carretes?|car|metros?|mts?|m|pzas?|pzs|pz|piezas?|cajas?|cjas?|tramos?|pastillas?|paquetes?)\b/i;

function writtenFields(raw: string): RawExtractedText {
  const text = stripPriceAnnotations(raw).replace(/\s+/g, " ").trim();
  const qtyMatch = WRITTEN_QTY.exec(text);
  const qty = qtyMatch?.groups?.qty ?? null;
  const afterQty = qty ? text.slice(qtyMatch![0].length).trim() : text;
  const uomMatch = WRITTEN_UOM.exec(afterQty);
  const uom = uomMatch?.groups?.uom ?? null;
  const description =
    (uom ? afterQty.slice(uomMatch![0].length) : afterQty).trim().replace(/^(?:de|del)\s+/i, "").trim() || text;
  return { qty, uom, description, raw_text: text };
}

function sanitizeBuyerMoneyTalk(value: string): string {
  return stripPriceAnnotations(value)
    .replace(/\b(?:iva|mxn|usd|dls|pesos|tipo de cambio|existencia|existencias)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function assertRawOnly(line: RawExtractedText): RawExtractedText {
  const keys = Object.keys(line);
  if (keys.some((key) => FORBIDDEN_KEYS.includes(key as (typeof FORBIDDEN_KEYS)[number]))) {
    throw new Error("extractor emitted a forbidden money, stock or eligibility field");
  }
  return {
    qty: line.qty,
    uom: line.uom,
    description: sanitizeBuyerMoneyTalk(line.description) || line.description,
    raw_text: sanitizeBuyerMoneyTalk(line.raw_text) || line.raw_text,
  };
}

export function extractRawVoiceNoteLines(transcript: string): RawExtractedText[] {
  return extractVoiceTranscriptLines(transcript).map((line) => assertRawOnly(writtenFields(line.raw_text)));
}

export function extractRawHandwrittenPhotoLines(ocrText: string): RawExtractedText[] {
  return extractHandwrittenPhotoLines(ocrText).map((line) => assertRawOnly(writtenFields(line.raw_text)));
}

/** True when a payload has only the raw extraction fields. */
export function isRawExtractedText(value: unknown): value is RawExtractedText {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort();
  return keys.join(",") === "description,qty,raw_text,uom";
}

export function foldRawToken(value: string | null): string | null {
  return value === null ? null : stripAccents(value).toLowerCase();
}
