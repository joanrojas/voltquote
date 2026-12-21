import { D, money2, toNumber } from "@voltquote/pricing";

/**
 * Display-only helpers. These format server-authoritative numbers.
 * They MUST NOT recompute IVA, FX, discounts, UoM, or margins.
 */

export function formatMxn(amount: number, currency: "MXN" | "USD" = "MXN"): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatPct(value: number | string): string {
  const n = typeof value === "string" ? Number(value) : value;
  return `${n.toFixed(2)}%`;
}

export function formatConfidence(score: number): string {
  const clamped = Math.max(0, Math.min(1, score));
  return `${Math.round(clamped * 100)}%`;
}

export function clampConfidence(score: number): number {
  return Math.max(0, Math.min(1, score));
}

export function pesosToCentavos(amount: number): number {
  return Math.round(amount * 100);
}

/** Display a packages/pricing centavos snapshot. Does not recompute tax or totals. */
export function formatMxnFromCentavos(centavos: number, currency: "MXN" | "USD" = "MXN"): string {
  return formatMxn(toNumber(money2(D(centavos).div(100))), currency);
}

const UNITS = [
  "",
  "UN",
  "DOS",
  "TRES",
  "CUATRO",
  "CINCO",
  "SEIS",
  "SIETE",
  "OCHO",
  "NUEVE",
  "DIEZ",
  "ONCE",
  "DOCE",
  "TRECE",
  "CATORCE",
  "QUINCE",
  "DIECISEIS",
  "DIECISIETE",
  "DIECIOCHO",
  "DIECINUEVE",
  "VEINTE",
  "VEINTIUN",
  "VEINTIDOS",
  "VEINTITRES",
  "VEINTICUATRO",
  "VEINTICINCO",
  "VEINTISEIS",
  "VEINTISIETE",
  "VEINTIOCHO",
  "VEINTINUEVE",
];

const TENS = ["", "", "VEINTE", "TREINTA", "CUARENTA", "CINCUENTA", "SESENTA", "SETENTA", "OCHENTA", "NOVENTA"];
const HUNDREDS = [
  "",
  "CIENTO",
  "DOSCIENTOS",
  "TRESCIENTOS",
  "CUATROCIENTOS",
  "QUINIENTOS",
  "SEISCIENTOS",
  "SETECIENTOS",
  "OCHOCIENTOS",
  "NOVECIENTOS",
];

function underThousand(n: number): string {
  if (n === 0) return "";
  if (n === 100) return "CIEN";
  if (n < 30) return UNITS[n] ?? "";
  if (n < 100) {
    const ten = Math.floor(n / 10);
    const unit = n % 10;
    return unit === 0 ? (TENS[ten] ?? "") : `${TENS[ten]} Y ${UNITS[unit]}`;
  }
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  const head = HUNDREDS[hundred] ?? "";
  return rest === 0 ? head : `${head} ${underThousand(rest)}`;
}

function integerToSpanish(n: number): string {
  if (n === 0) return "CERO";
  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;
  const parts: string[] = [];
  if (millions === 1) parts.push("UN MILLON");
  else if (millions > 1) parts.push(`${integerToSpanish(millions)} MILLONES`);
  if (thousands === 1) parts.push("MIL");
  else if (thousands > 1) parts.push(`${underThousand(thousands)} MIL`);
  if (rest > 0) parts.push(underThousand(rest));
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Mexican CFDI-style amount in words. Input is a server-computed peso amount. */
export function importeConLetra(amount: number, currency: "MXN" | "USD" = "MXN"): string {
  const centsTotal = Math.round(amount * 100);
  const pesos = Math.floor(centsTotal / 100);
  const cents = centsTotal % 100;
  const words = integerToSpanish(pesos);
  const centavos = String(cents).padStart(2, "0");
  if (currency === "USD") {
    return `SON: ${words} DOLARES ${centavos}/100 USD`;
  }
  return `SON: ${words} PESOS ${centavos}/100 M.N.`;
}

export function copperTtlLabel(ageHours: number | null, ttlHours: number): string | null {
  if (ageHours === null) return null;
  if (!Number.isFinite(ageHours)) {
    return "Precio cobre desactualizado — confirmar antes de cotizar";
  }
  if (ageHours > ttlHours) {
    const days = Math.max(1, Math.round(ageHours / 24));
    return `Precio cobre desactualizado (hace ${days} día${days === 1 ? "" : "s"}) — confirmar antes de cotizar`;
  }
  const remaining = Math.max(0, Math.round(ttlHours - ageHours));
  return `Cobre vigente · ${remaining}h restantes`;
}
