import { stripAccents } from "./normalize.js";
import { productNoun } from "./products.js";
import { normalizeFractionQuantities, normalizeGroupedNumbers } from "./quantity.js";

export const NOM_001_SEDE_SUBSTITUTE_DISCLAIMER =
  "Equivalente comercial — no garantiza NOM-001-SEDE / UVIE ni compatibilidad física de montaje.";

const SPOKEN_UNITS: Record<string, number> = {
  cero: 0,
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciseis: 16,
  diecisiete: 17,
  dieciocho: 18,
  diecinueve: 19,
  veinte: 20,
  veintiuno: 21,
  veintiun: 21,
  veintidos: 22,
  veintitres: 23,
  veinticuatro: 24,
  veinticinco: 25,
  veintiseis: 26,
  veintisiete: 27,
  veintiocho: 28,
  veintinueve: 29,
  treinta: 30,
  cuarenta: 40,
  cincuenta: 50,
  sesenta: 60,
  setenta: 70,
  ochenta: 80,
  noventa: 90,
};

const SPOKEN_HUNDREDS: Record<string, number> = {
  cien: 100,
  ciento: 100,
  doscientos: 200,
  doscientas: 200,
  trescientos: 300,
  trescientas: 300,
  cuatrocientos: 400,
  cuatrocientas: 400,
  quinientos: 500,
  quinientas: 500,
  seiscientos: 600,
  seiscientas: 600,
  setecientos: 700,
  setecientas: 700,
  ochocientos: 800,
  ochocientas: 800,
  novecientos: 900,
  novecientas: 900,
};

const NUMBER_FOLLOWERS =
  /^(?:rollos?|rllos?|rll|carretes?|car|metros?|mts?|m|pastillas?|piezas?|pzas?|pzs|pz|tramos?|contactos?|codos?|coples?|conector(?:es)?|abrazaderas?|fusibles?|tubos?|amperes?|amps?|polos?|polo|espacios?|awg|watts?|w|centros?|gabinetes?|luminarias?|reflector(?:es)?|contactor(?:es)?|apagador(?:es)?|interruptor(?:es)?|tableros?|canaletas?|chalupas?|cajas?|breakers?|cintas?|paquetes?|bolsas?)$/i;

const QTY_OR_ITEM_FOLLOWER =
  /^(?:metros?|mts?|m|rollos?|rllos?|rll|carretes?|car|pzas?|pzs|pz|piezas?|pastillas?|tramos?|contactos?|codos?|coples?|conector(?:es)?|abrazaderas?|fusibles?|tubos?|luminarias?|reflector(?:es)?|gabinetes?|centros?|apagador(?:es)?|contactor(?:es)?|interruptor(?:es)?|tableros?|canaletas?|chalupas?|cajas?|breakers?|cintas?)\b/i;

const CURRENCY_PRICE_MARKER = /(?:\$|mxn|usd|pesos|c\/u|cada uno|\/\s*m\b|\/\s*pza|por metro|por pieza)/i;

const HEADER_LINE =
  /^(?:obra|lista(?:\s+de)?\s+material(?:es)?|bom|pedido|solicitud|material(?:es)?\s+obra)\b|\bing\.?\s+[a-záéíóúñ]+|\b\d{1,2}\s*[\/\-]\s*(?:ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)\b/i;

const DATE_LIKE = /\b(?:ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)\b/;

const FOOTER_LINE =
  /^(?:total|subtotal|suma|iva|firma|entregar|notas?|obs(?:ervaciones)?)\b/i;

const VOICE_FILLER_PREFIX =
  /^(?:oye|oiga|qué onda|que onda|fíjate(?:\s+que)?|fijate(?:\s+que)?|mira|pues|este+|eh+|mmm+|a ver|bueno|entonces|también(?:\s+échame|\s+echame)?|tambien(?:\s+echame)?|me urge(?:\s+cotizar)?|porfa|por favor|urgente)[:\s,¡!¿?]*/i;

export function stripPriceAnnotations(text: string): string {
  let out = text.replace(
    /\(\s*(?:~+\s*)?(?:aprox(?:imadamente)?|aprox\.)?\s*\$?\s*\d{1,6}(?:[.,]\d{3})*(?:[.,]\d{1,2})?\s*(?:mxn|usd|pesos|c\/u|cada uno)?\s*\)/gi,
    " ",
  );
  out = out.replace(
    /(?:~+\s*)?\$\s*\d{1,6}(?:[.,]\d{3})*(?:[.,]\d{1,2})?(?:\s*(?:mxn|usd|pesos|c\/u|cada uno|\/\s*m|\/\s*pza|por metro|por pieza))?/gi,
    " ",
  );
  out = out.replace(/\bprecio\s*(?:aprox\.?)?\s*\$?\s*\d+(?:[.,]\d+)?(?:\s*(?:mxn|usd|pesos))?/gi, " ");
  out = out.replace(
    /(?:aprox(?:imadamente)?|aprox\.|alrededor de|como)\s*\$?\s*\d{1,6}(?:[.,]\d{3})*(?:[.,]\d{1,2})?(?:\s*(?:mxn|usd|pesos|c\/u|cada uno|\/\s*m|\/\s*pza|por metro|por pieza))?/gi,
    (match, offset: number, whole: string) => {
      const after = whole.slice(offset + match.length).trim();
      if (QTY_OR_ITEM_FOLLOWER.test(after)) return match;
      if (CURRENCY_PRICE_MARKER.test(match)) return " ";
      const before = whole.slice(0, offset);
      const trailing = after === "" || /^[)\],.;:]+$/.test(after);
      const precededBySep = /[-~(]\s*$/.test(before);
      if (trailing && precededBySep) return " ";
      return match;
    },
  );
  return out.replace(/\(\s*\)/g, " ").replace(/\s+/g, " ").trim();
}

export function looksLikeHeaderOrFooter(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const folded = stripAccents(trimmed).toLowerCase();
  // "Pedido: 3 transformadores" and "entregar 5 cintas" ask for material.
  if (/(?:^|[\s:])\d+(?:[.,]\d+)?\s*[a-z]/.test(folded) && productNoun(folded) && !DATE_LIKE.test(folded)) return false;
  if (FOOTER_LINE.test(folded)) return true;
  if (HEADER_LINE.test(folded) && !/\b(?:cable|pastilla|rollo|poliducto|conduit|contacto|fusible|gabinete|luminaria|qo|thw)\b/i.test(folded)) {
    return true;
  }
  return false;
}

export function stripVoiceFillers(text: string): string {
  let out = text.trim();
  for (let i = 0; i < 6; i++) {
    const next = out.replace(VOICE_FILLER_PREFIX, "").trim();
    if (next === out) break;
    out = next;
  }
  out = out.replace(/\s+(?:porfa|por favor|gracias|sale|va)\s*[.!?]*$/i, "").trim();
  return out;
}

export function normalizeOcrArtifacts(text: string): string {
  let out = text;
  out = out.replace(/\bQ0(\d{2,3})\b/gi, "QO$1");
  out = out.replace(/\bQO[\s\-]?I(\d{2})\b/gi, "QO1$1");
  out = out.replace(/\b1\s*[\/]\s*[Oo]\b/g, "1/0");
  out = out.replace(/\bTHW[\s\-]?LS\b/gi, "THW-LS");
  out = out.replace(/\bcal\.?\s*(\d{1,2}(?:\/0)?)\b/gi, "cal $1");
  out = out.replace(/(\d)\s*[x×]\s*(\d)/gi, "$1x$2");
  out = out.replace(/\b(\d+)\s*(?:pzs|pzas|pz)\b/gi, "$1 pza");
  out = out.replace(/\b(\d+)\s*(?:rllos|rlls|rll)\b/gi, "$1 rollos");
  out = out.replace(/\b(\d+)\s*(?:mts|mt)\b/gi, "$1 m");
  out = out.replace(/\b(\d+)\s*car(?:rete)?s?\s*(?:de\s*)?1000\s*(?:m|mts|metros?)?\b/gi, "$1 carrete");
  out = out.replace(/[•·▪◦]/g, " ");
  out = out.replace(/^\s*(?:\d+[).:\-]|[-*])\s+/gm, "");
  return out.replace(/[ \t]+/g, " ").trim();
}

export function normalizeAsrSlips(text: string): string {
  let out = text;
  out = out.replace(/\bcondu[\s\-]?mex\b/gi, "Condumex");
  out = out.replace(/\bcondumes\b/gi, "Condumex");
  out = out.replace(/\bcondumx\b/gi, "Condumex");
  out = out.replace(/\bviacon\b/gi, "Viakon");
  out = out.replace(/\bvia[\s\-]?kon\b/gi, "Viakon");
  out = out.replace(/\bcinta\s+tres\s+e?m+e\b/gi, "cinta 3M");
  out = out.replace(/\bq\s+o\s+(\d{1,3})\b/gi, "QO $1");
  out = out.replace(/\bcuo\s+(\d{1,3})\b/gi, "QO $1");
  out = out.replace(/\bcuo\b/gi, "QO");
  out = out.replace(/\btres\s+cuartos\b/gi, "3/4");
  out = out.replace(/\bun\s+medio\b/gi, "1/2");
  out = out.replace(/\bmedia\s+pulgada\b/gi, "1/2");
  out = out.replace(/\bde\s+tres\s+cuartos\b/gi, "de 3/4");
  return normalizeSpokenTradeSizes(out);
}

const CONDUIT_SIZE_CONTEXT =
  /\b(?:tubos?|tuber[ií]as?|conduit|coples?|codos?|conectores?|poliduc?tos?|contratuercas?|monitores?)\b/i;

/** Spoken trade sizes: "de media" is 1/2 in, never a roll fraction. */
export function normalizeSpokenTradeSizes(text: string): string {
  let out = text;
  out = out.replace(/\bp\s*\/\s*delgada\b/gi, "pared delgada");
  out = out.replace(/\bp\s*\/\s*gruesa\b/gi, "pared gruesa");
  out = out.replace(/\bpulgada\s+y\s+media\b/gi, "1-1/2");
  const conduit = CONDUIT_SIZE_CONTEXT.test(out);
  if (!conduit && !/\b(?:de\s+)?(?:media|tres\s+cuartos|una?\s+pulgada)\b/i.test(out)) {
    return out;
  }
  out = out.replace(/\bde\s+media\b/gi, "de 1/2");
  out = out.replace(/\bmedia\s+pulgada\b/gi, "1/2");
  out = out.replace(
    /\b((?:tubos?|tuber[ií]as?|conduit|coples?|codos?|conectores?|poliduc?tos?)\s+(?:conduit\s+)?)media\b/gi,
    "$11/2",
  );
  out = out.replace(/\bde\s+tres\s+cuartos\b/gi, "de 3/4");
  if (conduit) {
    out = out.replace(/\bde\s+un\s+cuarto\b/gi, "de 1/4");
    out = out.replace(/\bde\s+una(?:\s+pulgada)?\b/gi, "de 1");
    out = out.replace(/\buna\s+pulgada\b/gi, "1");
    out = out.replace(/\bde\s+dos(?:\s+pulgadas?)?\b/gi, "de 2");
  }
  return out;
}

export function replaceSpokenNumbers(text: string): string {
  const tokens = text.split(/(\s+)/);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (/^\s+$/.test(token) || token === "") {
      out.push(token);
      continue;
    }
    const parsed = parseSpokenNumberAt(tokens, i);
    if (!parsed) {
      out.push(token);
      continue;
    }
    const nextWord = nextContentToken(tokens, parsed.endIndex);
    const prevWord = previousContentToken(out);
    const followerOk = nextWord ? NUMBER_FOLLOWERS.test(stripAccents(nextWord).toLowerCase()) : false;
    const seriesAmp = prevWord
      ? /^(?:qo|qob|qp|br|sh200|cuo)$/i.test(stripAccents(prevWord).replace(/[^a-z0-9]/gi, ""))
      : false;
    if (parsed.value === 1 && /^(?:un|una)$/i.test(stripAccents(token)) && !followerOk && !seriesAmp) {
      out.push(token);
      continue;
    }
    out.push(String(parsed.value));
    i = parsed.endIndex;
  }
  return out.join("");
}

export function prepareElectricalQuery(raw: string): string {
  let text = normalizeGroupedNumbers(stripPriceAnnotations(raw));
  text = normalizeOcrArtifacts(text);
  text = text.replace(/\btres\s+cuartos\b/gi, "3/4");
  text = text.replace(/\bun\s+medio\b/gi, "1/2");
  text = normalizeSpokenTradeSizes(text);
  text = normalizeFractionQuantities(replaceSpokenNumbers(text));
  text = normalizeAsrSlips(text);
  text = stripVoiceFillers(text);
  return text.replace(/\s+/g, " ").trim();
}

export function splitVoiceTranscript(message: string): string[] {
  const preparedLines = message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  for (const line of preparedLines) {
    const stripped = stripVoiceFillers(stripPriceAnnotations(line));
    if (!stripped || looksLikeHeaderOrFooter(stripped)) continue;
    const parts = stripped
      .split(/\s+(?:también(?:\s+échame|\s+echame)?|tambien(?:\s+echame)?|y luego|aparte|además|ademas)\s+/i)
      .flatMap((part) => splitOnQuantityBoundaries(part));
    for (const part of parts) {
      const cleaned = stripVoiceFillers(part)
        .replace(/^(?:y|e|échame|echame)\s+/i, "")
        .replace(/[.;:]+$/g, "")
        .trim();
      if (!cleaned || looksLikeHeaderOrFooter(cleaned)) continue;
      chunks.push(cleaned);
    }
  }
  return chunks;
}

export function splitHandwrittenTranscript(message: string): string[] {
  const chunks: string[] = [];
  for (const raw of message.split(/\r?\n/)) {
    const withoutPrice = stripPriceAnnotations(raw);
    const normalized = normalizeOcrArtifacts(withoutPrice);
    if (!normalized || looksLikeHeaderOrFooter(normalized)) continue;
    const pieces = normalized
      .split(/\s+[|;]\s+|\s+-\s+(?=\d)/)
      .map((part) => part.replace(/^\s*(?:\d+[).:\-]|[-*])\s+/, "").trim())
      .filter(Boolean);
    for (const piece of pieces) {
      if (!looksLikeHeaderOrFooter(piece)) chunks.push(piece);
    }
  }
  return chunks;
}

function splitOnQuantityBoundaries(text: string): string[] {
  const prepared = replaceSpokenNumbers(normalizeAsrSlips(text));
  const itemStart =
    /(?:^|\s)(\d+(?:\.\d+)?)\s+(rollos?|rllos?|rll|carretes?|metros?|mts|pastillas?|pzas?|pzs|piezas?|tramos?|contactos?|apagadores?|fusibles?|luminarias?|reflectores?|gabinetes?|codos?|tubos?|centros?)\b/gi;
  const hits = [...prepared.matchAll(itemStart)].filter((hit) => {
    const idx = hit.index ?? 0;
    const before = prepared.slice(0, idx).trim();
    if (/\b(?:rollos?|rllos?|rll|carretes?|car)\s+(?:de\s+)?$/i.test(before) && /^(?:100|1000)$/.test(hit[1] ?? "")) {
      return false;
    }
    if (/\b(?:de|del|qo|qob|qp|cal|calibre|#)\s*$/i.test(before)) return false;
    return true;
  });
  if (hits.length < 2) return [prepared.trim() || text.trim()].filter(Boolean);
  const parts: string[] = [];
  let last = 0;
  for (let i = 1; i < hits.length; i++) {
    const idx = hits[i]!.index ?? 0;
    const slice = prepared.slice(last, idx).trim();
    if (slice) parts.push(slice);
    last = idx;
  }
  const tail = prepared.slice(last).trim();
  if (tail) parts.push(tail);
  return parts.length >= 2 ? parts : [prepared.trim()].filter(Boolean);
}

function parseSpokenNumberAt(
  tokens: string[],
  start: number,
): { value: number; endIndex: number; consumed: number } | null {
  const word = contentWord(tokens[start] ?? "");
  if (!word) return null;
  if (word === "mil") {
    return { value: 1000, endIndex: start, consumed: 1 };
  }
  let value = 0;
  let consumed = 0;
  let idx = start;
  const hundred = SPOKEN_HUNDREDS[word];
  if (hundred !== undefined) {
    value += hundred;
    consumed += 1;
    idx = skipSpaces(tokens, idx + 1);
    const next = contentWord(tokens[idx] ?? "");
    if (next && (SPOKEN_UNITS[next] !== undefined || next === "y")) {
      if (next === "y") idx = skipSpaces(tokens, idx + 1);
      const rest = parseTensUnits(tokens, idx);
      if (rest) {
        value += rest.value;
        consumed += rest.consumed + (next === "y" ? 1 : 0);
        idx = rest.endIndex;
      } else {
        idx = start;
      }
    } else {
      idx = start;
    }
    return { value, endIndex: idx, consumed };
  }
  const tens = parseTensUnits(tokens, start);
  if (!tens) return null;
  return tens;
}

function parseTensUnits(
  tokens: string[],
  start: number,
): { value: number; endIndex: number; consumed: number } | null {
  const word = contentWord(tokens[start] ?? "");
  if (!word) return null;
  const unit = SPOKEN_UNITS[word];
  if (unit === undefined) return null;
  let value = unit;
  let consumed = 1;
  let idx = start;
  if (unit >= 30 && unit % 10 === 0) {
    const after = skipSpaces(tokens, idx + 1);
    if (contentWord(tokens[after] ?? "") === "y") {
      const unitIdx = skipSpaces(tokens, after + 1);
      const unitWord = contentWord(tokens[unitIdx] ?? "");
      const ones = unitWord ? SPOKEN_UNITS[unitWord] : undefined;
      if (ones !== undefined && ones < 10) {
        value += ones;
        consumed += 2;
        idx = unitIdx;
      }
    }
  }
  return { value, endIndex: idx, consumed };
}

function contentWord(token: string): string {
  return stripAccents(token).toLowerCase().replace(/[^a-z0-9/]/g, "");
}

function skipSpaces(tokens: string[], idx: number): number {
  let i = idx;
  while (i < tokens.length && /^\s+$/.test(tokens[i] ?? "")) i += 1;
  return i;
}

function nextContentToken(tokens: string[], idx: number): string | null {
  const i = skipSpaces(tokens, idx + 1);
  return i < tokens.length ? tokens[i]! : null;
}

function previousContentToken(out: string[]): string | null {
  for (let i = out.length - 1; i >= 0; i--) {
    if (!/^\s+$/.test(out[i] ?? "") && out[i]) return out[i]!;
  }
  return null;
}

