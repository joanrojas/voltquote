import { D, Decimal } from "@voltquote/pricing";
import type { Currency } from "@voltquote/schema";

export const RFC_REGEX = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

export const DEFAULT_CURRENCY_MAP: Record<string, Currency> = {
  MXN: "MXN",
  MN: "MXN",
  MXP: "MXN",
  PESOS: "MXN",
  PESO: "MXN",
  "1": "MXN",
  USD: "USD",
  DLLS: "USD",
  DLS: "USD",
  DOLAR: "USD",
  DOLARES: "USD",
  "2": "USD",
};

export const CABLE_ROLL_PATTERN =
  /\b(R\/\s*100\s*M|ROLLO\s*100|C\/\s*100\s*M|CARRETE\s*500|CAR\s*1000|RLL\s*100|CARRETE\s*1000)\b/i;

export interface NormalizeWarning {
  code: string;
  message: string;
}

export function normalizeCurrency(
  raw: string,
  currencyMap: Record<string, Currency> = DEFAULT_CURRENCY_MAP,
): { currency: Currency | null; error: string | null } {
  const key = raw.trim().toUpperCase();
  const mapped = currencyMap[key] ?? DEFAULT_CURRENCY_MAP[key];
  if (mapped === "MXN" || mapped === "USD") return { currency: mapped, error: null };
  return { currency: null, error: "UNSUPPORTED_CURRENCY" };
}

export function parseDecimalExact(
  raw: string | number,
  decimalSeparator: "." | "," = ".",
  thousandsSeparator: "," | "." | "" = ",",
): Decimal {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw new Error(`Número inválido: ${raw}`);
    return D(String(raw));
  }
  let s = String(raw).trim();
  s = s.replace(/\$/g, "").replace(/\b(MXN|USD|MN|DLLS)\b/gi, "").replace(/\s/g, "");
  if (!s) throw new Error("Número vacío");
  if (thousandsSeparator) s = s.split(thousandsSeparator).join("");
  if (decimalSeparator === ",") s = s.replace(",", ".");
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) throw new Error(`Número inválido: ${raw}`);
  return D(s);
}

export function decimalToNumber(value: Decimal, places = 4): number {
  return value.toDecimalPlaces(places, Decimal.ROUND_HALF_UP).toNumber();
}

export function normalizeRfc(raw: string | null | undefined): {
  rfc: string | null;
  warning: NormalizeWarning | null;
} {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return { rfc: null, warning: null };
  }
  const rfc = String(raw).trim().toUpperCase().replace(/\s+/g, "");
  if (!RFC_REGEX.test(rfc)) {
    return {
      rfc,
      warning: { code: "INVALID_RFC_FORMAT", message: `RFC con formato inválido: ${rfc}` },
    };
  }
  return { rfc, warning: null };
}

export function detectCableUomMismatch(args: {
  raw_description: string;
  selling_uom: string;
  pack_conversion_factor: Decimal.Value;
}): NormalizeWarning | null {
  const selling = args.selling_uom.trim().toUpperCase();
  const factor = D(args.pack_conversion_factor);
  if (CABLE_ROLL_PATTERN.test(args.raw_description) && selling === "M" && factor.eq(1)) {
    return {
      code: "UOM_MISMATCH_SUSPECTED",
      message: "Descripción de rollo/carrete con UDM de venta M y factor 1 — riesgo de error 100×",
    };
  }
  return null;
}

export function computeQtyAvailable(
  qtyOnHand: Decimal.Value,
  qtyCommitted: Decimal.Value,
  suppliedAvailable?: Decimal.Value | null,
): { qty_available: Decimal; warning: NormalizeWarning | null } {
  const onHand = D(qtyOnHand);
  const committed = D(qtyCommitted);
  const computed = Decimal.max(0, onHand.minus(committed));
  if (suppliedAvailable === null || suppliedAvailable === undefined || suppliedAvailable === "") {
    return { qty_available: computed, warning: null };
  }
  const supplied = D(suppliedAvailable);
  if (!supplied.eq(onHand.minus(committed))) {
    return {
      qty_available: supplied,
      warning: {
        code: "STOCK_FORMULA_DRIFT",
        message: `qty_available ERP ${supplied.toString()} ≠ on_hand-committed ${(onHand.minus(committed)).toString()}`,
      },
    };
  }
  return { qty_available: supplied, warning: null };
}

const SPANISH_MONTHS: Record<string, string> = {
  ENE: "01",
  FEB: "02",
  MAR: "03",
  ABR: "04",
  MAY: "05",
  JUN: "06",
  JUL: "07",
  AGO: "08",
  SEP: "09",
  OCT: "10",
  NOV: "11",
  DIC: "12",
};

export function parseMxDate(raw: string, fallbackIso?: string): string {
  const value = raw.trim();
  if (!value) {
    if (fallbackIso) return fallbackIso;
    throw new Error("Fecha vacía");
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(value) || /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const iso = value.length === 10 ? `${value}T00:00:00-06:00` : value;
    if (Number.isNaN(new Date(iso).getTime())) throw new Error(`Fecha inválida: ${raw}`);
    return iso;
  }
  const dmy = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const dd = dmy[1]!.padStart(2, "0");
    const mm = dmy[2]!.padStart(2, "0");
    return `${dmy[3]}-${mm}-${dd}T00:00:00-06:00`;
  }
  const dMonY = value.match(/^(\d{1,2})[/-]([A-Za-zÁÉÍÓÚáéíóú]{3})[/-](\d{4})$/);
  if (dMonY) {
    const mon = SPANISH_MONTHS[dMonY[2]!.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase()];
    if (!mon) throw new Error(`Mes inválido: ${raw}`);
    return `${dMonY[3]}-${mon}-${dMonY[1]!.padStart(2, "0")}T00:00:00-06:00`;
  }
  throw new Error(`Fecha inválida: ${raw}`);
}

export function isCopperPriceStale(args: {
  is_copper_indexed: boolean;
  price_updated_at: string;
  now: Date;
  copper_ttl_hours: number;
}): boolean {
  if (!args.is_copper_indexed) return false;
  const ageMs = args.now.getTime() - new Date(args.price_updated_at).getTime();
  return ageMs > args.copper_ttl_hours * 3_600_000;
}

export function nfc(value: string): string {
  return value.normalize("NFC");
}
