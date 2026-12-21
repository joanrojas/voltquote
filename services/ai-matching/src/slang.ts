import type { SkuCategory, StructuredSpecs } from "@voltquote/schema";
import { normalizeUom } from "@voltquote/pricing";
import { normalizeMpn, normalizeText } from "./normalize.js";
import { prepareElectricalQuery } from "./preprocess.js";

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
  wants_cut_meter: boolean;
  mpn_guess: string | null;
  unsupported_breaker: boolean;
}

export const BRAND_ALIASES: Array<{ brand: string; aliases: string[] }> = [
  { brand: "SCHNEIDER", aliases: ["SCHNEIDER", "SQUARE D", "SQUARED", "SQD", "SCHN", "SCH"] },
  { brand: "SIEMENS", aliases: ["SIEMENS", "SIE"] },
  { brand: "ABB", aliases: ["ABB"] },
  { brand: "EATON", aliases: ["EATON", "BUSSMANN"] },
  { brand: "CONDUMEX", aliases: ["CONDUMEX", "COND", "CDMX", "VINANEL", "CONDUMX"] },
  { brand: "VIAKON", aliases: ["VIAKON", "VKN", "VIAK", "VIAKN"] },
  { brand: "IUSA", aliases: ["IUSA"] },
  { brand: "LEVITON", aliases: ["LEVITON", "LEV"] },
  { brand: "LEGRAND", aliases: ["LEGRAND", "LEG"] },
  { brand: "MERSEN", aliases: ["MERSEN", "FERRAZ", "SHAWMUT", "FERRAZ SHAWMUT"] },
];

/** Breaker families the demo catalog can quote without a silent series swap. */
export const SUPPORTED_BREAKER_SERIES = [
  "QO",
  "QOB",
  "QP",
  "BR",
  "SH200",
  "POWERPACT",
  "3VA",
  "TMAX",
] as const;

const UNKNOWN_BREAKER_BRAND_RE =
  /\b(?:GE|GENERAL ELECTRIC|CUTLER(?:[\s\-]?HAMMER)?|MURRAY|WESTINGHOUSE|ZINSCO|FEDERAL PACIFIC|FPE|CHALLENGER|ITE)\b/;

const UNKNOWN_BREAKER_SERIES_RE = /\b(?:THQL|THQP|THQB|THHQL|HOMELINE|HOM)\b/;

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
  MAR: "marfil",
  GRIS: "gris",
  GRI: "gris",
};

const COLOR_CODES: Record<string, string> = {
  negro: "NG",
  rojo: "RJ",
  blanco: "BL",
  verde: "VD",
  azul: "AZ",
  marfil: "MAR",
  gris: "GRI",
};

export function parseMexicanElectricalQuery(raw: string): ParsedQuery {
  const prepared = prepareElectricalQuery(raw);
  const text = normalizeText(prepared);
  const tokens = text.split(" ").filter(Boolean);
  const packUom = extractPackUom(text);
  const qtyUom = extractQtyUom(text, packUom);
  const brand = extractBrand(text);
  const category = extractCategory(text);
  const specs: StructuredSpecs = {};
  let poles_unconfirmed = false;
  let missing_critical_spec = false;

  const compact = normalizeMpn(text);
  const tokenMpns = tokens.map(parseBreakerMpnToken).filter((row): row is BreakerMpnToken => Boolean(row));
  const tokenMpn = tokenMpns[0] ?? null;

  const polesP = text.match(/\b([123])\s*P(?:OLOS?)?\b/);
  if (polesP) specs.poles = Number(polesP[1]);
  const poloWord = text.match(/\b([123])\s*POLOS?\b/);
  if (!specs.poles && poloWord) specs.poles = Number(poloWord[1]);
  const xMatch = text.match(/\b([123])\s*[X×]\s*(\d{1,3})\b/);
  if (xMatch) {
    specs.poles = Number(xMatch[1]);
    specs.amps = Number(xMatch[2]);
  }

  const ampMatch =
    text.match(/\b(\d{1,3})\s*A\b/) ||
    text.match(/\bDE\s+(\d{1,3})\b/) ||
    text.match(/\b(\d{1,3})\s*AMP/) ||
    text.match(/\b(?:QO|QOB|QP|BR|SH200)\s+(\d{1,3})\b/);
  if (!specs.amps && ampMatch) specs.amps = Number(ampMatch[1]);
  if (!specs.amps && tokenMpn?.amps) specs.amps = tokenMpn.amps;
  if (!specs.poles && tokenMpn?.poles) specs.poles = tokenMpn.poles;

  const cal =
    text.match(/\b(?:CAL(?:IBRE)?\.?|AWG|#)\s*([0-9]{1,2}(?:\/0)?)\b/) ||
    text.match(/\bCABLE\s+(?:DEL\s+)?([0-9]{1,2}(?:\/0)?)\b/) ||
    text.match(/#\s*([0-9]{1,2}(?:\/0)?)/);
  if (cal?.[1]) specs.gauge_awg = cal[1];
  // Bare "del 12" is counter cable slang. Do not treat "pastilla del 20" or
  // "poliducto del 2" as AWG, and only apply it on cable/uncategorized queries.
  if (!specs.gauge_awg && (category === "cable" || !category)) {
    const delGauge = text.match(/\bDEL\s+(14|12|10|8|6|4|2|1\/0)\b/);
    if (delGauge?.[1]) specs.gauge_awg = delGauge[1];
  }

  if (/\bTHW-?2-?LS\b/.test(text) || /\bTHW2LS\b/.test(text) || compact.includes("THW2LS")) {
    specs.insulation = "THW-2-LS";
  } else if (/\bTHW-?LS\b/.test(text) || /\bTHWLS\b/.test(text) || compact.includes("THWLS")) {
    specs.insulation = brand === "VIAKON" ? "THW-2-LS" : "THW-LS";
  } else if (/\bTHW\b/.test(text)) {
    specs.insulation = brand === "VIAKON" ? "THW-2-LS" : "THW-LS";
  }
  if (/\bXHHW-?2\b/.test(text) || /\bXHHW\b/.test(text)) specs.insulation = "XHHW-2";
  if (/\bUSO\s*RUDO\b/.test(text)) specs.insulation = specs.insulation ?? "USO-RUDO";

  for (const [alias, color] of Object.entries(COLOR_ALIASES)) {
    if (new RegExp(`\\b${alias}\\b`).test(text)) {
      specs.color = color;
      break;
    }
  }

  const qod = text.match(/\bQOD[\s\-]?(\d{1,2})\b/) || compact.match(/QOD(\d{1,2})/);
  if (qod) {
    specs.series = "QOD";
    specs.spaces = Number(qod[1]);
    specs.busbar_family = "QO";
  } else if (/\bQOD\b/.test(text)) {
    specs.series = "QOD";
    specs.busbar_family = "QO";
  }

  if (/\bQOB\b/.test(text) || /QOB\d/.test(compact)) {
    specs.series = "QOB";
    specs.busbar_family = "QOB";
    specs.mount = "atornillable";
  } else if (/\bQO\b/.test(text) || /(?:^|[^A-Z])QO\d/.test(compact) || /\bQO[\s\-]?\d/.test(text)) {
    specs.series = specs.series ?? "QO";
    specs.busbar_family = specs.busbar_family ?? "QO";
    specs.mount = specs.mount ?? "enchufable";
  }
  if (/\bPOWERPACT\b/.test(text) || /\bHDL\b/.test(text) || /\bHGL\b/.test(text)) {
    specs.series = "POWERPACT";
    specs.busbar_family = "POWERPACT";
    specs.mount = "atornillable";
  }
  if (/\b3VA\b/.test(text) || /\bSENTRON\b/.test(text) || /\bVL\d/.test(text)) {
    specs.series = "3VA";
    specs.busbar_family = "3VA";
    specs.mount = "atornillable";
  }
  if (/\bTMAX\b/.test(text) || /\bTMAXT\b/.test(text) || /\bXT1\b/.test(text) || /\bXT2\b/.test(text)) {
    specs.series = "TMAX";
    specs.busbar_family = "TMAX";
    specs.mount = "atornillable";
  }
  if (
    (/\bQP\b/.test(text) || (brand === "SIEMENS" && category === "breaker")) &&
    !["3VA", "POWERPACT", "TMAX"].includes(specs.series ?? "")
  ) {
    specs.series = "QP";
    specs.busbar_family = "QP";
  }
  if (/\bSH200\b/.test(text) || /\bS20[123]\b/.test(text)) {
    specs.series = specs.series ?? "SH200";
    specs.busbar_family = specs.busbar_family ?? "DIN";
    specs.mount = "riel_din";
  }
  if (/\bBR\b/.test(text) && (brand === "EATON" || category === "breaker" || /\b(?:PASTILLA|BREAKER|INT TERM)\b/.test(text))) {
    specs.series = specs.series ?? "BR";
    specs.busbar_family = specs.busbar_family ?? "BR";
  }
  if (tokenMpn?.series && !specs.series) {
    specs.series = tokenMpn.series;
    specs.busbar_family = specs.busbar_family ?? tokenMpn.busbar_family;
    if (tokenMpn.mount) specs.mount = specs.mount ?? tokenMpn.mount;
  }

  if (/\bENCHUFABLE\b/.test(text)) specs.mount = "enchufable";
  if (/\bATORNILLABLE\b/.test(text)) specs.mount = "atornillable";

  const kaic = text.match(/\b(\d{1,2})\s*KA(?:IC)?\b/);
  if (kaic) specs.kaic = Number(kaic[1]);
  const volts = text.match(/\b(\d{2,3})\s*V\b/);
  if (volts) specs.voltage_v = Number(volts[1]);

  const spaces =
    text.match(/\bQOD[\s\-]?(\d{1,2})\b/) ||
    text.match(/\b(\d{1,2})\s*(?:P|ESPACIOS|CIRCUITOS)\b/);
  if ((category === "load_center" || specs.series === "QOD") && spaces) {
    specs.spaces = Number(spaces[1]);
  }
  if (/\bEMPOTRAR\b/.test(text)) specs.flush_mount = true;
  if (/\bSOBREPONER\b/.test(text)) specs.flush_mount = false;

  if (
    category === "conduit" ||
    /\bPOLIDUCTO\b/.test(text) ||
    /\bCHAROLA\b/.test(text) ||
    /\bTUBOS?\b/.test(text) ||
    /\b(CODOS?|COPLES?|CONECTORES?)\b/.test(text)
  ) {
    const size = text.match(/\b(1-1\/4|1-1\/2|1\/2|3\/4|2|1)\b/);
    if (size?.[1]) specs.conduit_inches = size[1];
    if (/\bPOLIDUCTO\b/.test(text) || /\bNARANJA\b/.test(text)) specs.conduit_type = specs.conduit_type ?? "POL-NJA";
    if (/\bCHAROLA\b/.test(text)) specs.conduit_type = "CHAROLA";
    if (/\bCOPLES?\b/.test(text)) specs.conduit_type = "COP-PDG";
    else if (/\bCONECTORES?\b/.test(text) && /\b(PDG|DELGADA|CONDUIT)\b/.test(text)) specs.conduit_type = "CON-PDG";
    else if (/\bCODOS?\b/.test(text)) specs.conduit_type = "COD-PDG";
    else if (/\bPARED DELGADA\b/.test(text) || /\bPDG\b/.test(text)) specs.conduit_type = "PDG";
    else if (/\bPARED GRUESA\b/.test(text) || /\bPGG\b/.test(text)) specs.conduit_type = "PGG";
    if (/\bPVC\b/.test(text) && /\bPESADO\b/.test(text)) specs.conduit_type = "PVC-PES";
    const tray = text.match(/\b(\d{2})\s*CM\b/);
    if (tray) specs.series = `${tray[1]}CM`;
  }

  if (/\bDUPLEX\b/.test(text) || /\bCONTACTOS?\b/.test(text)) {
    if (/\bCOMERCIAL\b/.test(text)) specs.series = "DUP-COM";
    if (/\bINDUSTRIAL\b/.test(text)) specs.series = "DUP-IND";
    if (/\bGFCI\b/.test(text) || /\bFALLA TIERRA\b/.test(text)) specs.series = "GFCI-20";
  }
  if (/\bAPAGADOR(?:ES)?\b/.test(text)) {
    if (/\b3\s*VIAS?\b/.test(text) || /\bTRES VIAS\b/.test(text)) specs.series = "APAG-3V";
    else specs.series = specs.series ?? "APAG-SEN";
  }
  if (/\bCANALETA\b/.test(text)) {
    const dim = text.match(/\b(\d{2})\s*[X×]\s*(\d{2})\b/);
    if (dim) specs.series = `CAN-${dim[1]}X${dim[2]}`;
  }
  if (/\bGABINETE\b/.test(text)) {
    const size = text.match(/\b(\d{6})\b/) || text.match(/\b(\d{2}\s*[X×]\s*\d{2}\s*[X×]\s*\d{2})\b/);
    if (size?.[1]) specs.series = size[1].replace(/\s+/g, "").replace(/[X×]/g, "");
  }
  if (/\b(LUMINARIA|LAMPARA)S?\b/.test(text) || /\bLED\b/.test(text)) {
    if (/\bT8\b/.test(text) || /\bTUBO LED\b/.test(text)) specs.series = "LED-T8";
    if (/\bHIGH\s*BAY\b/.test(text) || /\bHB\b/.test(text) || /\bCAMPANA\b/.test(text)) specs.series = "LED-HB";
    if (/\bREFLECTORES?\b/.test(text) || /\bREF\b/.test(text)) specs.series = "LED-REF";
    const watts = text.match(/\b(\d{2})\s*W(?:ATTS?)?\b/);
    if (watts) specs.amps = Number(watts[1]);
  }
  if (/\bLC1D\d+/.test(compact) || /\bTESYS\b/.test(text)) specs.series = specs.series ?? "TESYS-D";
  if (/\b3RT\d+/.test(compact) || /\bSIRIUS\b/.test(text)) specs.series = specs.series ?? "SIRIUS-3RT";
  if (/\bDILM\d+/.test(compact)) specs.series = specs.series ?? "DILM";
  if (/\bAF\d+/.test(compact) && (category === "contactor" || /\bCONTACTOR/.test(text))) {
    specs.series = specs.series ?? "AF";
  }
  const fuseClass = text.match(/\b(FRS-?R|LPN-?RK|LPJ|KTN-?R|TRS-?R|A6D)\b/);
  if (fuseClass) specs.fuse_class = fuseClass[1]!.replace(/FRSR/, "FRS-R").replace(/LPNRK/, "LPN-RK").replace(/KTNR/, "KTN-R").replace(/TRSR/, "TRS-R");

  const coil = text.match(/\bBOB(?:INA)?\s*(\d{2,3})\s*V\b/) || text.match(/\b(\d{2,3})\s*V\b/);
  if (category === "contactor" && coil) specs.coil_voltage_v = Number(coil[1]);

  const unsupported_breaker = detectUnsupportedBreaker(text, category, brand, specs);
  if (unsupported_breaker) {
    missing_critical_spec = true;
  }

  const mpn_guess = guessMpnFromText(text, tokens, specs, brand);

  if (category === "breaker" && !specs.poles) poles_unconfirmed = true;
  if (category === "breaker" && !specs.amps) missing_critical_spec = true;
  if (category === "breaker" && !specs.series && !specs.busbar_family) missing_critical_spec = true;
  if (category === "cable" && !specs.gauge_awg) missing_critical_spec = true;
  if (/INTERRUPTOR PRINCIPAL/.test(text) && !specs.amps) missing_critical_spec = true;
  if (category === "cable" && !brand) missing_critical_spec = true;
  if (category === "contactor" && (!specs.amps || !specs.coil_voltage_v)) missing_critical_spec = true;
  if (category === "fuse" && (!specs.amps || !specs.fuse_class)) missing_critical_spec = true;
  if (category === "load_center" && (!specs.spaces || specs.flush_mount === undefined)) missing_critical_spec = true;
  if (category === "lighting" && (!specs.series || !specs.amps)) missing_critical_spec = true;

  const resolvedCategory =
    category ?? (specs.series === "QOD" ? "load_center" : unsupported_breaker ? "breaker" : null);
  let qty = qtyUom.qty;
  let uom = packUom ?? qtyUom.uom;
  if (qty == null && resolvedCategory) qty = 1;
  if (!uom && resolvedCategory) {
    if (resolvedCategory === "cable") {
      uom = /\b(METRO|METROS|MTS)\b/.test(text) ? "M" : "RLL100";
    } else if (resolvedCategory === "conduit" && /\b(POLIDUCTO|METRO|METROS|MTS)\b/.test(text)) {
      uom = "M";
    } else {
      uom = "PZA";
    }
  }

  return {
    raw,
    qty,
    uom,
    category: resolvedCategory,
    brand,
    specs,
    tokens,
    poles_unconfirmed,
    missing_critical_spec,
    wants_roll: packUom === "RLL100" || /\b(ROLLO|ROLLOS|RLLOS|RLLS|RLL)\b/.test(text),
    wants_cut_meter:
      packUom === "M" ||
      (/\b(METRO|METROS|MTS)\b/.test(text) &&
        packUom !== "RLL100" &&
        packUom !== "CAR1000" &&
        qtyUom.uom !== "RLL100" &&
        qtyUom.uom !== "CAR1000"),
    mpn_guess,
    unsupported_breaker,
  };
}

export function expandQueryForRetrieval(raw: string, parsed: ParsedQuery): string {
  const extra: string[] = [];
  if (parsed.brand) extra.push(parsed.brand);
  if (parsed.specs.color) {
    extra.push(parsed.specs.color);
    const code = COLOR_CODES[parsed.specs.color];
    if (code) extra.push(code);
  }
  if (parsed.specs.gauge_awg) extra.push(`CAL ${parsed.specs.gauge_awg}`, parsed.specs.gauge_awg);
  if (parsed.specs.series) extra.push(parsed.specs.series);
  if (parsed.specs.spaces) extra.push(`${parsed.specs.spaces}P`, String(parsed.specs.spaces));
  if (parsed.specs.amps) extra.push(`${parsed.specs.amps}A`);
  if (parsed.specs.poles) extra.push(`${parsed.specs.poles}P`);
  if (parsed.mpn_guess) extra.push(parsed.mpn_guess, normalizeMpn(parsed.mpn_guess));
  if (parsed.uom === "RLL100") extra.push("R/100M", "RLL100");
  if (parsed.uom === "M") extra.push("XM");
  if (parsed.specs.insulation) extra.push(parsed.specs.insulation, normalizeMpn(parsed.specs.insulation));
  if (parsed.specs.flush_mount === true) extra.push("EMPOTRAR");
  if (parsed.specs.flush_mount === false) extra.push("SOBREPONER");
  if (parsed.category === "load_center") extra.push("CENTRO CARGA");
  if (parsed.category === "breaker") extra.push("INT TERM");
  return `${raw} ${extra.join(" ")}`.trim();
}

function extractBrand(text: string): string | null {
  for (const row of BRAND_ALIASES) {
    if (row.aliases.some((a) => new RegExp(`\\b${a}\\b`).test(text))) return row.brand;
  }
  return null;
}

function extractCategory(text: string): SkuCategory | null {
  if (/\b(PASTILLA|PASTILLAS|PASTILLITAS|PASTIYA|PASTIAS|INT TERM|INTERRUPTOR(?:ES)? TERMOMAG(?:NETICO)?S?|BREAKER|CAJA MOLDEADA|POWERPACT|TMAX|3VA)\b/.test(text)) {
    return "breaker";
  }
  if (/\b(QO|QP|QOB|BR|SH200|THQL|THQP|THQB|HOMELINE)\b/.test(text) && !/\bQOD\b/.test(text)) {
    return "breaker";
  }
  if (UNKNOWN_BREAKER_BRAND_RE.test(text) && /\b(?:[123]\s*P(?:OLOS?)?|\d{1,3}\s*A|PASTILLA|BREAKER|INT(?:ERRUPTOR)?)\b/.test(text)) {
    return "breaker";
  }
  if (/\bEATON\b/.test(text) && /\bCH\b/.test(text)) {
    return "breaker";
  }
  if (/\bINTERRUPTOR PRINCIPAL\b/.test(text)) return "breaker";
  if (/\bCENTROS?(?: DE)? CARGA\b|\bQOD[\s\-]?\d/.test(text) || /\bQOD\b/.test(text) || /\bTABLERO\b/.test(text)) return "load_center";
  if (/\bCONTACTOR(?:ES)?\b/.test(text) || /\bLC1D\d/.test(text) || /\b3RT\d/.test(text) || /\bDILM\d/.test(text)) {
    return "contactor";
  }
  if (/\bFUSIBLES?\b/.test(text) || /\b(FRS-?R|LPN-?RK|TRS-?R|A6D|KTN-?R)\b/.test(text)) return "fuse";
  if (/\b(CABLE|CABLES|CAB CU|THW|XHHW)\b/.test(text) || (/\bCAL(?:IBRE)?\b/.test(text) && /\b(AWG|THW|COBRE|CU)\b/.test(text))) {
    return "cable";
  }
  if (/\b(POLIDUCTO|POLIDUTO|CONDUIT|TUBOS?|CANALETA|CHAROLA|COPLES?|CONECTORES?|CODOS?)\b/.test(text)) return "conduit";
  if (/\b(CONTACTOS?|APAGADOR(?:ES)?|PLACAS?|GFCI)\b/.test(text)) return "wiring_device";
  if (/\bGABINETES?\b/.test(text)) return "enclosure";
  if (/\b(LUMINARIA|LAMPARA)S?\b/.test(text) || /\bLED[- ]?(T8|HB|REF)\b/.test(text) || /\bREFLECTORES?\b/.test(text) || /\bHIGH\s*BAY\b/.test(text)) return "lighting";
  if (/\bCAL\b/.test(text) && /\b(12|10|8|14|6)\b/.test(text)) return "cable";
  if (/\bDEL\s+(?:14|12|10|8|6|4|2|1\/0)\b/.test(text)) return "cable";
  return null;
}

function extractPackUom(text: string): string | null {
  if (/\bR\/?100M\b/.test(text) || /\bRLL100\b/.test(text) || /\bR100M\b/.test(text)) return "RLL100";
  if (/\bC\/?1000M\b/.test(text) || /\bCAR1000\b/.test(text)) return "CAR1000";
  if (/\bXM\b/.test(text) && !/\bR\/?100M\b/.test(text)) return "M";
  return null;
}

function extractQtyUom(text: string, packUom: string | null): { qty: number | null; uom: string | null } {
  const sanitized = text
    .replace(/\bR\/?100M\b/g, " RLL100 ")
    .replace(/\bC\/?1000M\b/g, " CAR1000 ")
    .replace(/\bR100M\b/g, " RLL100 ");
  // Roll/carrete counts must win over the 100 m pack length in phrases like
  // "3 rollos de 100 m"; otherwise the meter regex under-quotes by 3×.
  const rollWithPackLength = sanitized.match(
    /\b(\d+(?:\.\d+)?)\s*(?:ROLLOS?|RLLOS|RLLS|RLL)\s*(?:DE\s+)?100\s*(?:M|MTS|METROS?)?\b/,
  );
  if (rollWithPackLength) {
    return { qty: Number(rollWithPackLength[1]), uom: packUom ?? "RLL100" };
  }
  const carreteWithPackLength = sanitized.match(
    /\b(\d+(?:\.\d+)?)\s*(?:CARRETES?|CAR)\s*(?:DE\s+)?1000\s*(?:M|MTS|METROS?)?\b/,
  );
  if (carreteWithPackLength) {
    return { qty: Number(carreteWithPackLength[1]), uom: packUom ?? "CAR1000" };
  }
  const patterns: Array<{ re: RegExp; uom: string }> = [
    { re: /\b(\d+(?:\.\d+)?)\s*(?:ROLLOS?|RLLOS|RLLS|RLL|RLL100)\b/, uom: "RLL100" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:CARRETES?|CAR|CAR1000)\b/, uom: "CAR1000" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:M|MTS|METROS?)\b/, uom: "M" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:TRAMOS?|TRM3M)\b/, uom: "TRM3M" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:CAJAS|CJA10)\b/, uom: "CJA10" },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:PZA|PZAS|PZS|PIEZAS?|PZ)\b/, uom: "PZA" },
    {
      re: /\b(\d+(?:\.\d+)?)\s*(?:PASTILLAS?|CENTROS?|GABINETES?|LUMINARIAS?|REFLECTORES?|CONTACTORES?|APAGADORES?|INTERRUPTORES?|TABLEROS?|CANALETAS?|CHALUPAS?|CAJAS?|BREAKERS?|CONTACTOS?|CODOS?|COPLES?|CONECTORES?|FUSIBLES?)\b/,
      uom: "PZA",
    },
  ];
  for (const p of patterns) {
    const m = sanitized.match(p.re);
    if (m) return { qty: Number(m[1]), uom: packUom ?? p.uom };
  }
  const leading = sanitized.match(/^(\d+(?:\.\d+)?)\b/);
  if (leading) {
    const uomHint = packUom
      ? packUom
      : /\b(ROLLO|ROLLOS)\b/.test(sanitized)
        ? "RLL100"
        : /\b(METRO|METROS|MTS)\b/.test(sanitized)
          ? "M"
          : "PZA";
    return { qty: Number(leading[1]), uom: normalizeUom(uomHint) };
  }
  return { qty: null, uom: packUom };
}

interface BreakerMpnToken {
  mpn: string;
  series: string;
  busbar_family: string;
  poles?: number;
  amps?: number;
  mount?: string;
}

/** Parse poles/amps from a single MPN token so "QO 30 15 pzas" never becomes QO3015. */
export function parseBreakerMpnToken(token: string): BreakerMpnToken | null {
  const compact = normalizeMpn(token);
  let match = compact.match(/^QOB([123])(\d{2,3})$/);
  if (match) {
    return {
      mpn: compact,
      series: "QOB",
      busbar_family: "QOB",
      poles: Number(match[1]),
      amps: Number(match[2]),
      mount: "atornillable",
    };
  }
  match = compact.match(/^QO([123])(\d{2,3})$/);
  if (match) {
    return {
      mpn: compact,
      series: "QO",
      busbar_family: "QO",
      poles: Number(match[1]),
      amps: Number(match[2]),
      mount: "enchufable",
    };
  }
  match = compact.match(/^BR([123])(\d{2,3})$/);
  if (match) {
    return {
      mpn: compact,
      series: "BR",
      busbar_family: "BR",
      poles: Number(match[1]),
      amps: Number(match[2]),
      mount: "enchufable",
    };
  }
  match = compact.match(/^Q([123])(\d{2,3})$/);
  if (match) {
    return {
      mpn: compact,
      series: "QP",
      busbar_family: "QP",
      poles: Number(match[1]),
      amps: Number(match[2]),
      mount: "enchufable",
    };
  }
  match = compact.match(/^S(20[123])[\-]?(\d{2,3})$/);
  if (match) {
    const poles = match[1] === "201" ? 1 : match[1] === "202" ? 2 : 3;
    return {
      mpn: `S${match[1]}-${match[2]}`,
      series: "SH200",
      busbar_family: "DIN",
      poles,
      amps: Number(match[2]),
      mount: "riel_din",
    };
  }
  return null;
}

function detectUnsupportedBreaker(
  text: string,
  category: SkuCategory | null,
  brand: string | null,
  specs: StructuredSpecs,
): boolean {
  const breakerLike =
    category === "breaker" ||
    /\b(?:PASTILLA|PASTILLAS|BREAKER|INT TERM|INTERRUPTOR TERMOMAG)\b/.test(text) ||
    UNKNOWN_BREAKER_SERIES_RE.test(text) ||
    (UNKNOWN_BREAKER_BRAND_RE.test(text) && /\b(?:[123]\s*P(?:OLOS?)?|\d{1,3}\s*A|PASTILLA|BREAKER)\b/.test(text)) ||
    (/\b(?:EATON|CH)\b/.test(text) && /\bCH\b/.test(text) && /\b(?:[123]\s*P(?:OLOS?)?|\d{1,3}\s*A)\b/.test(text));
  if (!breakerLike) return false;
  if (UNKNOWN_BREAKER_BRAND_RE.test(text)) return true;
  if (UNKNOWN_BREAKER_SERIES_RE.test(text)) return true;
  if (/\bCH\b/.test(text) && (brand === "EATON" || category === "breaker" || /\b(?:PASTILLA|BREAKER|INT TERM)\b/.test(text))) {
    return true;
  }
  if (
    category === "breaker" &&
    specs.series &&
    !SUPPORTED_BREAKER_SERIES.includes(specs.series as (typeof SUPPORTED_BREAKER_SERIES)[number])
  ) {
    return true;
  }
  return false;
}

function guessMpnFromText(
  text: string,
  tokens: string[],
  specs: StructuredSpecs,
  brand: string | null,
): string | null {
  for (const token of tokens) {
    const parsed = parseBreakerMpnToken(token);
    if (parsed) return parsed.mpn;
  }
  const qodToken = tokens.map((token) => normalizeMpn(token)).find((token) => /^QOD\d{1,2}(?:EMP|SOB)?$/.test(token));
  if (qodToken) return qodToken;
  const qod = text.match(/\bQOD[\s\-]?(\d{1,2})(?:[\s\-]?(EMP|SOB))?\b/);
  if (qod) return `QOD${qod[1]}${qod[2] ?? ""}`;
  const compact = normalizeMpn(text);
  if (specs.series === "QO" && specs.amps) {
    const poles = specs.poles ?? 1;
    return `QO${poles}${specs.amps}`;
  }
  if ((brand === "SIEMENS" || specs.series === "QP") && specs.amps && specs.series !== "3VA") {
    const poles = specs.poles ?? 1;
    return `Q${poles}${specs.amps}`;
  }
  if (specs.series === "3VA" && specs.amps) return `3VA13${specs.amps}`;
  if (specs.series === "TMAX" && specs.amps) return `TMAXT3${specs.amps}`;
  if (specs.series === "POWERPACT" && specs.amps) return `HDL3${specs.amps}`;
  if (specs.series === "QOB" && specs.amps) {
    const poles = specs.poles ?? 1;
    return `QOB${poles}${specs.amps}`;
  }
  const siemens3rt = compact.match(/3RT\d{4,}/);
  if (siemens3rt) return siemens3rt[0]!;
  const tesys = compact.match(/LC1D\d{2,3}(?:\d{2,3})?/);
  if (tesys) return tesys[0]!;
  const dilm = compact.match(/DILM\d{1,3}(?:\d{2,3})?/);
  if (dilm) return dilm[0]!;
  const hdl = compact.match(/HDL3\d{3}/);
  if (hdl) return hdl[0]!;
  const fuse = text.match(/\b((?:FRS-?R|LPN-?RK|LPJ|KTN-?R|TRS-?R|A6D)\s*-?\s*\d{1,3})\b/);
  if (fuse) return fuse[1]!.replace(/\s+/g, "");
  if (specs.series === "QOB" && specs.amps) {
    const poles = specs.poles ?? 1;
    return `QOB${poles}${specs.amps}`;
  }
  if (specs.series === "BR" && specs.amps) {
    const poles = specs.poles ?? 1;
    return `BR${poles}${specs.amps}`;
  }
  if (specs.series === "SH200" && specs.amps) {
    const poles = specs.poles ?? 1;
    const polesCode = poles === 1 ? "201" : poles === 2 ? "202" : "203";
    return `S${polesCode}-${specs.amps}`;
  }
  const explicit = text.match(/\b([A-Z]{1,5}-?[A-Z0-9]{2,}(?:-[A-Z0-9]+)*)\b/);
  if (explicit && /\d/.test(explicit[1]!)) return explicit[1]!;
  return null;
}
