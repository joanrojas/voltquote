import { normalizeText, productNoun } from "@voltquote/ai-matching";

const LABELS: Record<string, string> = {
  BREAKER: "Interruptor",
  LOAD_CENTER: "Centro de carga",
  FUSE: "Fusible",
  LIGHTING: "Luminaria",
  AMPERIMETRO: "Amperímetro",
  BATERIA: "Batería",
  EXTENSION: "Extensión",
  GUIA: "Guía",
  MULTIMETRO: "Multímetro",
  VOLTIMETRO: "Voltímetro",
};

const OTHER = "Otro producto";
/** "800A", "3/4" or "8X1". Never a bare number, which may be a quantity or a phone. */
const SIZE = /^(?=.*\d)(?=.*[A-Z/])[A-Z0-9/.-]{2,8}$/;
/** The word after the quantity and its unit: "3 yunques", "2 bultos de cemento". */
const COUNTED_WORD =
  /(?:^|\s)\d+(?:[.,]\d+)?\s+(?:(?:PIEZAS?|PZAS?|PZ|CAJAS?|ROLLOS?|METROS?|MTS?|TRAMOS?|PAQUETES?|BOLSAS?|BULTOS?|KILOS?|KG|LITROS?|CIENTOS?|JUEGOS?)\s+)?(?:DE\s+)?([A-Z]{3,})\b/;

function sentenceCase(word: string): string {
  return word.charAt(0) + word.slice(1).toLowerCase();
}

/**
 * The product a buyer asked for, to count demand across requests. It returns the kind of product
 * and never the rest of the text, which can hold a name, a phone or an address.
 */
export function requestedProduct(rawText: string): string {
  const text = normalizeText(rawText);
  const noun = productNoun(rawText);
  if (!noun) {
    const word = COUNTED_WORD.exec(text)?.[1];
    return word ? sentenceCase(word.replace(/(?<=[AEIOU])S$/, "")) : OTHER;
  }
  const label = LABELS[noun.family] ?? sentenceCase(noun.family);
  // The catalog may sell this kind of product in other sizes, so the size is what is missing.
  const size = noun.known ? text.split(/\s+/).filter((token) => SIZE.test(token)).slice(0, 2) : [];
  return [label, ...size].join(" ");
}
