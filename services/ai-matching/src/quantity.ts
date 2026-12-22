import { normalizeUom } from "@voltquote/pricing";
import type { SkuCategory } from "@voltquote/schema";

export interface QtyUom {
  /** Null when the text does not state a quantity. Never defaults to 1 here. */
  qty: number | null;
  uom: string | null;
  /** The text supports more than one reading of the quantity. */
  unclear: boolean;
  /** Requested by box or package, so the piece count is not stated. */
  pack_unclear: boolean;
  /** Text without the quantity, so "2 coples 3/4" is not read as a 2 inch cople. */
  rest: string;
}

/** Number grouping: "1,500 m" is 1500 and "2,5 rollos" is 2.5. */
export function normalizeGroupedNumbers(text: string): string {
  return text
    .replace(/(?<![\d.,/])\d{1,3}(?:,\d{3})+(?![\d/]|,\d)/g, (match) => match.replace(/,/g, ""))
    .replace(
      /(?<![\d.,/])(\d+),(\d{1,2})(?=\s*(?:rollos?|rllos?|rll|carretes?|metros?|mts?|m|kg)\b)/gi,
      (_match, whole: string, part: string, offset: number, all: string) =>
        // "cable 12,50 m" is gauge 12 and 50 m.
        endsWithGaugeWord(all.slice(0, offset)) ? `${whole} ${part}` : `${whole}.${part}`,
    );
}

function endsWithGaugeWord(before: string): boolean {
  return /(?:\b(?:cables?|cal(?:ibre)?|awg|thw(?:-?ls)?|del)\.?|#)\s*$/i.test(before);
}

const FRACTIONS: Record<string, string> = { "1/2": "5", "1/4": "25", "3/4": "75" };
const FRACTION_UNIT = "rollos?|rllos?|rlls?|carretes?|cajas?|metros?|mts?|m|paquetes?";
const CONDUIT_WORD = /\b(?:poliduc?to|tubos?|tuber[ií]as?|conduit|codos?|coples?|conector(?:es)?)\b/i;

/** "1/2 rollo", "2 1/2 rollos", "medio rollo", "rollo y medio". Conduit sizes stay untouched. */
export function normalizeFractionQuantities(text: string): string {
  let out = text.replace(
    /(?:\b(\d+)\s+)?\b(rollo|carrete|metro|caja)s?\s+y\s+medi[oa]\b/gi,
    (_match, whole: string | undefined, unit: string) => `${whole ?? "1"}.5 ${unit}s`,
  );
  out = out.replace(
    new RegExp(`\\b(\\d+)\\s+y\\s+medi[oa]\\s+(${FRACTION_UNIT})\\b`, "gi"),
    (_match, whole: string, unit: string) => `${whole}.5 ${unit}`,
  );
  out = out.replace(/\bmedi[oa]\s+(rollo|carrete|metro|caja|paquete)\b/gi, "0.5 $1");
  return out.replace(
    new RegExp(`(?<![\\d/.-])(?:(\\d+)(\\s+y\\s+|\\s+|-))?(1/2|1/4|3/4)\\s*(?:de\\s+)?(${FRACTION_UNIT})\\b`, "gi"),
    (
      match: string,
      whole: string | undefined,
      gap: string | undefined,
      fraction: string,
      unit: string,
      offset: number,
      all: string,
    ) => {
      const before = all.slice(0, offset);
      if (CONDUIT_WORD.test(before)) return match;
      const decimals = FRACTIONS[fraction]!;
      if (whole === undefined) return `0.${decimals} ${unit}`;
      // "cable 14 1/2 rollo": 14 is the gauge.
      if (endsWithGaugeWord(before)) return `${whole}${gap} 0.${decimals} ${unit}`;
      return `${whole}.${decimals} ${unit}`;
    },
  );
}

const NUM = "(?<![\\d/.])(?<!\\d-)(\\d+(?:\\.\\d+)?)";
const SPEC_UNIT =
  "(?:A|AMPS?|AMPER(?:ES?|IOS?)|V|VCA|VCD|VOLTS?|W|WATTS?|KVA|KW|KA|KAIC|HP|P|POLOS?|AWG|MM2?|CM|IN|PULG|PULGADAS?|VIAS?|ESPACIOS|CIRCUITOS|HILOS|FASES?)";
const LEAD_IN =
  /^(?:(?:HOLA|BUEN[AO]?S?|DIAS?|TARDES|INGE|INGENIERO|OYE|POR FAVOR|PORFA|PORFAVOR|ME|NOS|COTIZ\w*|NECESIT\w*|OCUP\w*|QUIERO|QUEREMOS|QUISIERA|REQUIER\w*|SURTE\w*|PONLE|PONME|MAND\w*|ECHA\w*|DAME|SON|SERIAN|TAMBIEN|PEDIDO|COMO|APROX\.?|UNAS|UNOS|Y|-)\s+)+/;
const AWG_VALUES = new Set(["18", "16", "14", "12", "10", "8", "6", "4", "2", "1"]);
const GAUGE_WORD_BEFORE = /(?:\b(?:CABLES?|CAL(?:IBRE)?\.?|AWG|DEL|THW(?:-?2)?(?:-?LS)?|XHHW(?:-2)?)|#)\s*$/;
const RATING_WORD_BEFORE =
  /\b(?:QO|QOB|QOD|QP|BR|SH200|NEMA|FRS-?R|LPN-?RK|LPJ|KTN-?R|TRS-?R|A6D|TIPO|BOB(?:INA)?|DE)\s*$/;
const COMMON_VOLTAGES = new Set([24, 110, 115, 120, 127, 208, 220, 230, 240, 250, 254, 277, 440, 460, 480, 600]);

/** Words after "caja" that make the box itself the product. */
const BOX_PRODUCT =
  "(?:DE\\s+)?(?:MOLDEADAS?|REGISTROS?|PASO|CONEXION(?:ES)?|CHALUPAS?|CUADRADAS?|OCTAGONAL(?:ES)?|RECTANGULAR(?:ES)?|GALV\\w*|METALICAS?|PLASTICAS?|CONDUIT|PVC|FS|FD|EMPOTRAR|SOBREPONER|\\d+\\s*X|\\d+/\\d)";
const BOX_PRODUCT_RE = new RegExp(`\\bCAJAS?\\s+${BOX_PRODUCT}`);

const UNIT_PATTERNS: Array<{ re: RegExp; uom: string }> = [
  { re: new RegExp(`${NUM}\\s*(?:ROLLOS?|RLLOS|RLLS|RLL|RLL100)\\b`, "g"), uom: "RLL100" },
  { re: new RegExp(`${NUM}\\s*(?:CARRETES?|CAR|CAR1000)\\b`, "g"), uom: "CAR1000" },
  { re: new RegExp(`${NUM}\\s*(?:PAQUETES?|PAQS?|BOLSAS?|BULTOS?)\\b`, "g"), uom: "PAQUETE" },
  { re: new RegExp(`${NUM}\\s*(?:CAJAS?|CJAS?|CJA10)\\b(?!\\s+${BOX_PRODUCT})`, "g"), uom: "CJA10" },
  { re: new RegExp(`${NUM}\\s*(?:M|MTS|METROS?)\\b`, "g"), uom: "M" },
  { re: new RegExp(`${NUM}\\s*(?:TRAMOS?|TRM3M)\\b`, "g"), uom: "TRM3M" },
  { re: new RegExp(`${NUM}\\s*(?:PZA|PZAS|PZS|PIEZAS?|PZ)\\b`, "g"), uom: "PZA" },
  {
    re: new RegExp(
      `${NUM}\\s*(?:PASTILLAS?|CENTROS?|GABINETES?|LUMINARIAS?|REFLECTORES?|CONTACTORES?|APAGADORES?|INTERRUPTORES?|TABLEROS?|CANALETAS?|CHALUPAS?|CAJAS?|BREAKERS?|CONTACTOS?|CODOS?|COPLES?|CONECTORES?|FUSIBLES?)\\b`,
      "g",
    ),
    uom: "PZA",
  },
];

/** `text` is the normalized upper-case query. */
export function extractQuantity(text: string, packUom: string | null, category: SkuCategory | null): QtyUom {
  const sanitized = text
    .replace(/\bR\/?100M\b/g, " RLL100 ")
    .replace(/\bC\/?1000M\b/g, " CAR1000 ")
    .replace(/\bR100M\b/g, " RLL100 ")
    .replace(/\s+/g, " ")
    .trim();
  const body = sanitized.replace(LEAD_IN, "");
  const times = timesCount(body, category);
  const leading = leadingCount(body);
  const result = (qty: number | null, uom: string | null, extra: Partial<QtyUom> = {}): QtyUom => ({
    qty,
    uom,
    unclear: hasTwoReadings(body) || (times !== null && qty !== null && times.qty !== qty),
    pack_unclear: false,
    rest: stripCounts(body, leading, times),
    ...extra,
  });

  // Roll/carrete counts must win over the 100 m pack length in phrases like
  // "3 rollos de 100 m"; otherwise the meter regex under-quotes by 3×.
  const rollWithPackLength = sanitized.match(
    new RegExp(`${NUM}\\s*(?:ROLLOS?|RLLOS|RLLS|RLL)\\s*(?:DE\\s+)?100\\s*(?:M|MTS|METROS?)?\\b`),
  );
  if (rollWithPackLength) return result(Number(rollWithPackLength[1]), packUom ?? "RLL100");
  const carreteWithPackLength = sanitized.match(
    new RegExp(`${NUM}\\s*(?:CARRETES?|CAR)\\s*(?:DE\\s+)?1000\\s*(?:M|MTS|METROS?)?\\b`),
  );
  if (carreteWithPackLength) return result(Number(carreteWithPackLength[1]), packUom ?? "CAR1000");

  for (const { re, uom } of UNIT_PATTERNS) {
    for (const hit of sanitized.matchAll(re)) {
      if (numberIsSpec(sanitized, hit.index, hit[1]!)) continue;
      const isPack = uom === "CJA10" || uom === "PAQUETE";
      return result(Number(hit[1]), isPack ? uom : (packUom ?? uom), { pack_unclear: isPack });
    }
  }

  const unnumberedPack = /\b(CAJA|PAQUETE|BOLSA|BULTO)\b/.exec(sanitized)?.[1];
  if (unnumberedPack && !(unnumberedPack === "CAJA" && BOX_PRODUCT_RE.test(sanitized))) {
    return result(times?.qty ?? null, unnumberedPack === "CAJA" ? "CJA10" : "PAQUETE", { pack_unclear: true });
  }

  const mentionsRoll = /\b(?:ROLLOS?|RLL100)\b/.test(sanitized);
  const trailing = times || leading ? null : trailingCount(body, category);
  const count = times ?? leading ?? trailing;
  if (count) {
    const uom = packUom ?? (mentionsRoll ? "RLL100" : /\b(?:METROS?|MTS)\b/.test(sanitized) ? "M" : "PZA");
    return result(count.qty, normalizeUom(uom), trailing ? { rest: body.slice(0, trailing.index).trim() } : {});
  }
  return result(null, packUom ?? (mentionsRoll ? "RLL100" : null));
}

/** "cable 12 rollo" and "QO 20 pzas": the number is the gauge or rating unless that spec is stated elsewhere. */
function numberIsSpec(text: string, index: number, value: string): boolean {
  const before = text.slice(0, index);
  if (GAUGE_WORD_BEFORE.test(before) && AWG_VALUES.has(value)) {
    const others = `${before} ${text.slice(index + value.length)}`;
    return !/(?:\b(?:CAL(?:IBRE)?\.?|AWG|DEL)|#)\s*\d/.test(others);
  }
  return RATING_WORD_BEFORE.test(before) && !/\d\s*A(?:MP\w*)?\b/.test(text);
}

interface Count {
  qty: number;
  index: number;
  length: number;
}

function leadingCount(body: string): Count | null {
  const hit = body.match(new RegExp(`^(\\d+(?:\\.\\d+)?)(?![\\d/.]|-\\d)(?!\\s*${SPEC_UNIT}\\b)(?=[\\s-]|$)`));
  return hit ? { qty: Number(hit[1]), index: 0, length: hit[0].length } : null;
}

/** "x 6" / "x6" after the item. A digit right before the X means a dimension such as 25x16. */
function timesCount(body: string, category: SkuCategory | null): Count | null {
  const hit =
    new RegExp(`\\sX\\s*(\\d{1,5})(?=\\s|$)(?!\\s*(?:M|MTS|METROS?|${SPEC_UNIT})\\b)`).exec(body) ??
    /(?<=\d\s?A)X(\d{1,5})$/.exec(body) ??
    (category === "breaker" ? /(?<=\b\d{2,3})X(\d{1,5})$/.exec(body) : null) ??
    (category === "conduit" && !/\bCANALETAS?\b/.test(body) ? /(?<=\b\d\/\d)X(\d{1,5})$/.exec(body) : null);
  return hit ? { qty: Number(hit[1]), index: hit.index, length: hit[0].length } : null;
}

/** Bare number at the end. Only where it cannot be a rating, gauge, size or voltage. */
function trailingCount(body: string, category: SkuCategory | null): Count | null {
  const hit = /\s(?:-\s*)?(\d{1,4})$/.exec(body);
  if (!hit) return null;
  const before = body.slice(0, hit.index);
  const qty = Number(hit[1]);
  if (qty === 0 || COMMON_VOLTAGES.has(qty)) return null;
  if (/\b(?:DE|DEL|EL|LAS?|A|NO\.?|NUM|MOD(?:ELO)?|CAT|REF|SERIE|LOTE|CAL|NEMA)$/.test(before)) return null;
  const ampsStated = /\b\d{1,3}\s*A(?:MP\w*)?\b/.test(before);
  const count = { qty, index: hit.index, length: hit[0].length };
  if (category === "wiring_device") return ampsStated || ![15, 20, 30, 50].includes(qty) ? count : null;
  if (category === "breaker") {
    const plugIn = /\b(?:QO|QOB|QP|BR|SH200)\b/.test(before);
    return plugIn && ampsStated && /\b[123]\s*P(?:OLOS?)?\b/.test(before) ? count : null;
  }
  if (category === "conduit") {
    return /\b(?:CODOS?|COPLES?|CONECTOR(?:ES)?)\b/.test(before) && /\d\/\d/.test(before) ? count : null;
  }
  return null;
}

/** "1 500 m" is thousands or an item number plus 500. "1.500 m" is 1.5 or 1500. */
function hasTwoReadings(body: string): boolean {
  if (/(?:^|\s)\d{1,3}\.\d{3}\s*(?:M|MTS|METROS?|PZAS?|PIEZAS?)\b/.test(body)) return true;
  return new RegExp(`^\\d+(?:\\.\\d+)?\\s+\\d+(?:\\.\\d+)?(?=\\s)(?!\\s*${SPEC_UNIT}\\b)`).test(body);
}

function stripCounts(body: string, leading: Count | null, times: Count | null): string {
  let out = body;
  if (times) out = `${out.slice(0, times.index)} ${out.slice(times.index + times.length)}`;
  if (leading) out = out.slice(leading.length);
  return out.replace(/\s+/g, " ").trim();
}
