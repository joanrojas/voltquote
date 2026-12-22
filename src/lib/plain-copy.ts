/**
 * Plain Spanish for text the server stores or that comes from pricing, matching and the seed.
 * Display only: the stored value keeps its original wording.
 */
const PLAIN_TERMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bUoM\b/g, "Unidad"],
  [/^MPN exacto\b/, "Número de parte exacto"],
  [/^(BM25|Trigram) descripción$/, "Descripción parecida"],
  [/\bNO es drop-in en\b/g, "NO es intercambiable directo en"],
  [/\bDIN-rail\b/g, "riel DIN"],
];

export function plainSpanish(text: string): string {
  return PLAIN_TERMS.reduce((current, [pattern, plain]) => current.replace(pattern, plain), text);
}

const STORED_TITLES: Record<string, string> = {
  "RFQ web": "Solicitud web",
  "RFQ email": "Solicitud por correo",
  "RFQ WhatsApp": "Solicitud por WhatsApp",
};

/** Titles this app or the demo seed wrote. Any other text comes back unchanged. */
export function requestTitle(title: string): string {
  return (
    STORED_TITLES[title] ??
    title
      .replace(/^BOM Excel\b/, "Lista Excel")
      .replace(/^CSV BOM\b/, "Lista CSV")
      .replace(/^Foto BOM\b/, "Foto lista")
  );
}
