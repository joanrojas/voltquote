import type { SkuCategory, StructuredSpecs } from "@voltquote/schema";
import { normalizeUom } from "@voltquote/pricing";
import { normalizeText } from "./normalize.js";

export interface ParsedQuery {
  raw: string;
  qty: number | null;
  uom: string | null;
  category: SkuCategory | null;
  brand: string | null;
  specs: StructuredSpecs;
  tokens: string[];
  poles_unconfirmed: boolean;
  missing_critical_spec: boolean;
  wants_roll: boolean;
}

const BRAND_ALIASES: Array<{ brand: string; aliases: string[] }> = [
  { brand: "SCHNEIDER", aliases: ["SCHNEIDER", "SQUARE D", "SQUARED", "SQD", "SCHN", "SCH"] },
  { brand: "SIEMENS", aliases: ["SIEMENS", "SIE"] },
  { brand: "ABB", aliases: ["ABB"] },
  { brand: "EATON", aliases: ["EATON", "BUSSMANN", "BUS"] },
  { brand: "CONDUMEX", aliases: ["CONDUMEX", "CDMX", "COND", "VINANEL"] },
  { brand: "VIAKON", aliases: ["VIAKON", "VKN", "VIAK"] },
  { brand: "IUSA", aliases: ["IUSA"] },
  { brand: "LEVITON", aliases: ["LEVITON", "LEV"] },
  { brand: "LEGRAND", aliases: ["LEGRAND", "LEG"] },
];

const COLOR_ALIASES: Record<string, string> = {
  NG: "negro",
  NEGRO: "negro",
  NEGRA: "negro",
  RJ: "rojo",
  ROJO: "rojo",
  ROJA: "rojo",
  BL: "blanco",
  BLANCO: "blanco",
  BLANCA: "blanco",
  VD: "verde",
  VERDE: "verde",
  AZ: "azul",
  AZUL: "azul",
  MARFIL: "marfil",
  GRIS: "gris",
};

export function parseMexicanElectricalQuery(raw: string): ParsedQuery {
  const text = normalizeText(raw);
  const tokens = text.split(" ").filter(Boolean);
  const qtyUom = extractQtyUom(text);
  const brand = extractBrand(text);
  const category = extractCategory(text);
  const specs: StructuredSpecs = {};
  let poles_unconfirmed = false;
  let missing_critical_spec = false;

  const poles = text.match(/\b([123])\s*P\b/) || text.match(/\b([123])\s*X\s*(\d{1,3})\b/);
  if (text.match(/\b([123])P\b/)) specs.poles = Number(text.match(/\b([123])P\b/)![1]);
  const xMatch = text.match(/\b([123])\s*[X×]\s*(\d{1,3})\b/);
  if (xMatch) {
    specs.poles = Number(xMatch[1]);
    specs.amps = Number(xMatch[2]);
  }
  if (!specs.poles && poles && poles[1] && text.includes("P")) specs.poles = Number(poles[1]);

  const ampMatch = text.match(/\b(\d{1,3})\s*A\b/) || text.match(/\bDE\s+(\d{1,3})\b/);
  if (!specs.amps && ampMatch) specs.amps = Number(ampMatch[1]);

  const cal = text.match(/\b(?:CAL(?:IBRE)?|AWG)\s*([0-9]{1,2}(?:\/0)?)\b/) || text.match(/\bCABLE\s+([0-9]{1,2})\b/);
  if (cal?.[1]) specs.gauge_awg = cal[1];

  if (/\bTHW-?2-?LS\b/.test(text) || /\bTHW2LS\b/.test(text)) specs.insulation = "THW-2-LS";
  else if (/\bTHW-?LS\b/.test(text) || /\bTHW\b/.test(text)) specs.insulation = text.includes("VIAKON") || text.includes("VKN") ? "THW-2-LS" : "THW-LS";
  if (/\bXHHW\b/.test(text)) specs.insulation = "XHHW-2";

  for (const [alias, color] of Object.entries(COLOR_ALIASES)) {
    if (new RegExp(`\\b${alias}\\b`).test(text)) {
      specs.color = color;
      break;
    }
  }

  if (/\bQO\b/.test(text)) {
    specs.series = "QO";
    specs.busbar_family = "QO";
    specs.mount = "enchufable";
  }
  if (/\bQOD\b/.test(text)) specs.series = "QOD";
  if (/\bQP\b/.test(text) || (brand === "SIEMENS" && category === "breaker")) {
    specs.series = specs.series ?? "QP";
    specs.busbar_family = specs.busbar_family ?? "QP";
  }

  const spaces = text.match(/\bQOD\s*(\d{1,2})\b/) || text.match(/\b(\d{1,2})\s*(?:P|ESPACIOS|CIRCUITOS)\b/);
  if (category === "load_center" && spaces) specs.spaces = Number(spaces[1]);
  if (/\bEMPOTRAR\b/.test(text)) specs.flush_mount = true;
  if (/\bSOBREPONER\b/.test(text)) specs.flush_mount = false;

  const inches = text.match(/\b(\d(?:-\d)?(?:\/\d)?)\s*(?:IN|PULG|")?\b/);
  if (category === "conduit") {
    const size = text.match(/\b(1-1\/4|1-1\/2|1\/2|3\/4|2|1)\b/);
    if (size?.[1]) specs.conduit_inches = size[1];
    if (/\bPOLIDUCTO\b/.test(text) || /\bNARANJA\b/.test(text)) specs.conduit_type = "POL-NJA";
  }
  void inches;

  if (category === "breaker" && !specs.poles) poles_unconfirmed = true;
  if (category === "breaker" && !specs.amps) missing_critical_spec = true;
  if (category === "cable" && !specs.gauge_awg) missing_critical_spec = true;
  if (/INTERRUPTOR PRINCIPAL/.test(text) && !specs.amps) missing_critical_spec = true;

  return {
    raw,
    qty: qtyUom.qty,
    uom: qtyUom.uom,
    category,
    brand,
    specs,
    tokens,
    poles_unconfirmed,
    missing_critical_spec,
    wants_roll: /\b(ROLLO|ROLLOS|RLL)\b/.test(text),
  };
}

function extractBrand(text: string): string | null {
  for (const row of BRAND_ALIASES) {
    if (row.aliases.some((a) => new RegExp(`\\b${a}\\b`).test(text))) return row.brand;
  }
  return null;
}

function extractCategory(text: string): SkuCategory | null {
  if (/\b(PASTILLA|PASTILLAS|PASTILLITAS|INT TERM|INTERRUPTOR TERMOMAG|TERMOMAGNETICO|BREAKER)\b/.test(text)) {
    return "breaker";
  }
  if (/\bINTERRUPTOR PRINCIPAL\b/.test(text)) return "breaker";
  if (/\bCENTRO(?:S)? DE CARGA\b|\bQOD\d/.test(text)) return "load_center";
  if (/\b(CABLE|CAB CU|THW|XHHW|CAL)\b/.test(text)) return "cable";
  if (/\b(POLIDUCTO|CONDUIT|TUBO|CANALETA|CHAROLA|COPLE|CONECTOR|CODO)\b/.test(text)) return "conduit";
  if (/\bCONTACTOR\b/.test(text)) return "contactor";
  if (/\bFUSIBLE\b/.test(text)) return "fuse";
  if (/\b(CONTACTO|APAGADOR|PLACA|GFCI)\b/.test(text)) return "wiring_device";
  if (/\bGABINETE\b/.test(text)) return "enclosure";
  if (/\b(LUMINARIA|LAMPARA)\b/.test(text)) return "lighting";
  return null;
}

function extractQtyUom(text: string): { qty: number | null; uom: string | null } {
  const patterns: Array<{ re: RegExp; uom: string }> = [
    { re: /\b(\d+(?:\.\d+)?)\s*(?:M|MTS|METROS?)\b/, uom: "M" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:ROLLOS?|RLL)\b/, uom: "RLL100" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:CARRETES?)\b/, uom: "CAR1000" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:TRAMOS?)\b/, uom: "TRM3M" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:CAJAS?)\b/, uom: "CJA10" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:PZA|PZAS|PIEZAS?|PZ)\b/, uom: "PZA" },
  ];
  for (const p of patterns) {
    const m = text.match(p.re);
    if (m) return { qty: Number(m[1]), uom: p.uom };
  }
  const leading = text.match(/^(\d+(?:\.\d+)?)\b/);
  if (leading) {
    const uomHint = /\b(ROLLO|ROLLOS)\b/.test(text)
      ? "RLL100"
      : /\b(METRO|METROS|MTS)\b/.test(text)
        ? "M"
        : "PZA";
    return { qty: Number(leading[1]), uom: normalizeUom(uomHint) };
  }
  return { qty: null, uom: null };
}
