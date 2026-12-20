export function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "");
}

export function normalizeText(value: string): string {
  return stripAccents(value)
    .toUpperCase()
    .replace(/[^A-Z0-9/.\-#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(" ")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

export function trigrams(value: string): Set<string> {
  const s = `  ${normalizeText(value)} `;
  const grams = new Set<string>();
  for (let i = 0; i < s.length - 2; i++) grams.add(s.slice(i, i + 3));
  return grams;
}

export function trigramSimilarity(a: string, b: string): number {
  const A = trigrams(a);
  const B = trigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Compact MPN/series key: strip spaces, hyphens, and slashes while callers keep the raw token. */
export function normalizeMpn(value: string): string {
  return normalizeText(value).replace(/[\s\-/]/g, "");
}

export function specRichness(specs: Record<string, unknown> | undefined): number {
  if (!specs) return 0;
  let n = 0;
  for (const value of Object.values(specs)) {
    if (value === undefined || value === null || value === "") continue;
    n += 1;
  }
  return n;
}

export function hasCleanMpn(mpn: string | null | undefined): boolean {
  const value = (mpn ?? "").trim();
  if (!value) return false;
  if (/^[*?\-_.]+$/.test(value)) return false;
  return /[A-Z0-9]/i.test(value);
}
