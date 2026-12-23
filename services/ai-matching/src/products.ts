import { normalizeText } from "./normalize.js";

/**
 * Product nouns. The first noun in a phrase names the product: "placa para
 * contacto" asks for a placa and "abrazadera para tubo" is not a tubo.
 */
const FAMILIES: Array<{ family: string; re: RegExp }> = [
  {
    family: "BREAKER",
    re: /\b(?:PASTILL\w*|PASTIY\w*|PASTIAS|INT TERM|INTERRUPTOR(?:ES)?|TERMOMAG\w*|BREAKERS?|CAJAS? MOLDEADAS?)\b/,
  },
  { family: "LOAD_CENTER", re: /\b(?:CENTROS?(?: DE)? CARGA|TABLEROS?)\b/ },
  { family: "CONTACTOR", re: /\bCONTACTOR(?:ES)?\b/ },
  { family: "FUSE", re: /\bFUSIBLES?\b/ },
  { family: "CABLE", re: /\b(?:CABLES?|CAB|ALAMBRES?)\b/ },
  { family: "LIGHTING", re: /\b(?:LUMINARIAS?|LAMPARAS?|REFLECTOR(?:ES)?|HIGH ?BAY|TUBOS? LED)\b/ },
  { family: "TUBO", re: /\b(?:TUBOS?|TUBERIAS?|CONDUIT)\b/ },
  { family: "POLIDUCTO", re: /\bPOLIDUC?TOS?\b/ },
  { family: "CANALETA", re: /\bCANALETAS?\b/ },
  { family: "CHAROLA", re: /\bCHAROLAS?\b/ },
  { family: "COPLE", re: /\bCOPLES?\b/ },
  { family: "CODO", re: /\bCODOS?\b/ },
  { family: "CONECTOR", re: /\bCONECTOR(?:ES)?\b/ },
  { family: "CONTRATUERCA", re: /\bCONTRATUERCAS?\b/ },
  { family: "MONITOR", re: /\bMONITOR(?:ES)?\b/ },
  { family: "REGISTRO", re: /\b(?:CAJAS?(?: DE)? )?REGISTROS?\b/ },
  { family: "CONTACTO", re: /\b(?:CONTACTOS?|TOMACORRIENTES?|RECEPTACULOS?)\b/ },
  { family: "APAGADOR", re: /\bAPAGADOR(?:ES)?\b/ },
  { family: "PLACA", re: /\b(?:PLACAS?|TAPAS?)\b/ },
  { family: "GABINETE", re: /\bGABINETES?\b/ },
];

/** Products counter reps ask for that are not one of the quotable categories. */
const OTHER_PRODUCT =
  /\b(ABRAZADERA|ZAPATA|TERMINAL|CINTA|CINCHO|CLEMA|SOPORTE|TRANSFORMADOR|MULTIMETRO|FOCO|BOMBILLA|MOTOR|ARRANCADOR|GUARDAMOTOR|RELEVADOR|TIMER|CLAVIJA|EXTENSION|SOCKET|VARILLA|TORNILLO|TAQUETE|PIJA|TUERCA|RONDANA|CAPACITOR|BALASTRO|BALASTRA|SENSOR|FOTOCELDA|SUPRESOR|VENTILADOR|BOMBA|PINZA|DESARMADOR|CHALUPA|MUFA|POSTE|DRIVER|GUIA|BOBINA|MEDIDOR|AISLADOR|EMPALME|TIMBRE|DIMMER|BATERIA|PILA|AMPERIMETRO|VOLTIMETRO|GUANTE|BROCA|SEGUETA)(?:S|ES)?\b/;

export interface ProductNoun {
  family: string;
  /** True when the noun maps to a quotable catalog family. */
  known: boolean;
}

const descriptionNouns = new Map<string, ProductNoun | null>();

/** Catalog descriptions repeat on every match, so their noun is kept. */
function descriptionNoun(description: string): ProductNoun | null {
  let noun = descriptionNouns.get(description);
  if (noun === undefined) {
    if (descriptionNouns.size >= 50_000) descriptionNouns.clear();
    noun = productNoun(description);
    descriptionNouns.set(description, noun);
  }
  return noun;
}

export function productNoun(raw: string): ProductNoun | null {
  const text = normalizeText(raw);
  let best: ProductNoun | null = null;
  let bestIndex = Infinity;
  for (const { family, re } of FAMILIES) {
    const index = re.exec(text)?.index ?? Infinity;
    if (index < bestIndex) {
      best = { family, known: true };
      bestIndex = index;
    }
  }
  // "contactor TeSys bobina 220V" names the contactor first.
  const other = OTHER_PRODUCT.exec(text);
  return other && other.index < bestIndex ? { family: other[1]!, known: false } : best;
}

/** False when both sides name a product and they are different products. */
export function productAgrees(wanted: ProductNoun | null, description: string): boolean {
  if (!wanted) return true;
  if (!wanted.known) return new RegExp(`\\b${wanted.family}(?:S|ES)?\\b`).test(normalizeText(description));
  const offered = descriptionNoun(description);
  return !offered || offered.family === wanted.family;
}

/** Unlike `productAgrees`, a description that names no product is not evidence of this one. */
export function namesProduct(wanted: ProductNoun, description: string): boolean {
  return wanted.known ? descriptionNoun(description)?.family === wanted.family : productAgrees(wanted, description);
}

const NOT_A_PRODUCT_WORD =
  /^(?:HOLA|NECESIT\w*|OCUP\w*|QUIER\w*|COTIZ\w*|PIEZAS?|PZAS?|ROLLOS?|METROS?|TRAMOS?|CAJAS?|PAQUETES?|PARA|POR|CON|DEL|LOS|LAS|UNA|COMO|FAVOR|UNOS|UNAS|SUPER|TIPO|MARCA|URGENTE)$/;

/** Weak evidence for items outside the known categories: the first real word is in the ERP description. */
export function leadWordInDescription(raw: string, description: string): boolean {
  const word = normalizeText(raw)
    .split(" ")
    .find((token) => /^[A-Z]{3,}$/.test(token) && !NOT_A_PRODUCT_WORD.test(token));
  const stem = word?.replace(/(?:ES|S)$/, "") ?? "";
  return stem.length >= 3 && new RegExp(`\\b${stem}(?:S|ES|E)?\\b`).test(normalizeText(description));
}
