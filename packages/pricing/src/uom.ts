import { D, Decimal } from "./decimal.js";

export interface UomSpec {
  selling_uom: string;
  base_uom: string;
  pack_conversion_factor: number;
  /** Pieces in one box. Null/omitted = unknown; never assume 10. */
  pack_size?: number | null;
}

export interface UomConversionInput {
  requested_qty: number;
  requested_uom: string;
  sku: UomSpec;
  /** When true, fractional packs round UP to the next whole selling unit. */
  allow_pack_rounding?: boolean;
}

export interface UomConversionResult {
  quoted_qty: Decimal;
  quoted_uom: string;
  requested_base_qty: Decimal;
  quoted_base_qty: Decimal;
  conversion_applied: boolean;
  rounding_applied: boolean;
  conversion_formula: string | null;
  error: string | null;
  /** Seller-facing box label, e.g. "1 caja (100 pzas)". */
  pack_display: string | null;
}

export const MISSING_BOX_SIZE_QUESTION =
  "¿Cuántas piezas trae la caja? El catálogo no tiene el tamaño de empaque.";

const BOX_UOMS = new Set(["CJA", "CJA10", "CJA25", "CAJA", "CAJAS"]);

const UOM_ALIASES: Record<string, string> = {
  PZA: "PZA",
  PZ: "PZA",
  PZS: "PZA",
  PIEZA: "PZA",
  PIEZAS: "PZA",
  PZA_: "PZA",
  M: "M",
  MT: "M",
  MTS: "M",
  METRO: "M",
  METROS: "M",
  MTS_: "M",
  RLL: "RLL100",
  RLL100: "RLL100",
  ROLLO: "RLL100",
  ROLLOS: "RLL100",
  "R/100M": "RLL100",
  "R100M": "RLL100",
  CAR: "CAR1000",
  CAR1000: "CAR1000",
  CARRETE: "CAR1000",
  CARRETES: "CAR1000",
  CJA: "CJA10",
  CJA10: "CJA10",
  CJA25: "CJA10",
  CAJA: "CJA10",
  CAJAS: "CJA10",
  TRM: "TRM3M",
  TRM3M: "TRM3M",
  TRAMO: "TRM3M",
  TRAMOS: "TRM3M",
  KG: "KG",
  JGO: "JGO",
  JUEGO: "JGO",
};

export function normalizeUom(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9/]/g, "");
  return UOM_ALIASES[key] ?? key;
}

export function isBoxUom(raw: string | null | undefined): boolean {
  const normalized = normalizeUom(raw);
  if (normalized === "CJA10") return true;
  if (!raw) return false;
  const key = raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9/]/g, "");
  return BOX_UOMS.has(key);
}

export function packFactor(sku: UomSpec): Decimal {
  const factor = D(sku.pack_conversion_factor);
  if (factor.lte(0)) {
    throw new Error(`Invalid pack_conversion_factor ${sku.pack_conversion_factor}`);
  }
  return factor;
}

/**
 * Pieces in one box from the catalog. Never falls back to 10.
 * A box sold as CJA10 with pack_conversion_factor > 1 already stores its size.
 */
export function storedBoxSize(sku: UomSpec): Decimal | null {
  if (sku.pack_size != null) {
    const size = D(sku.pack_size);
    if (size.gt(0) && size.isInteger()) return size;
    return null;
  }
  if (isBoxUom(sku.selling_uom)) {
    const factor = D(sku.pack_conversion_factor);
    if (factor.gt(1) && factor.isInteger()) return factor;
  }
  return null;
}

/** Display helper. Callers must pass sizes that packages/pricing already resolved. */
export function formatBoxContents(boxQty: Decimal.Value, piecesPerBox: Decimal.Value): string {
  const boxes = D(boxQty);
  const size = D(piecesPerBox);
  const pieces = boxes.mul(size);
  const boxWord = boxes.lte(1) ? "caja" : "cajas";
  return `${plainQty(boxes)} ${boxWord} (${plainQty(pieces)} pzas)`;
}

function plainQty(value: Decimal): string {
  return value.isInteger() ? value.toFixed(0) : value.toString();
}

function boxDisplayFor(
  requestedQty: Decimal,
  requestedUom: string,
  quotedQty: Decimal,
  quotedUom: string,
  size: Decimal | null,
): string | null {
  if (!size) return null;
  if (isBoxUom(requestedUom)) return formatBoxContents(requestedQty, size);
  if (isBoxUom(quotedUom)) return formatBoxContents(quotedQty, size);
  return null;
}

/**
 * Convert a requested quantity into the SKU selling UoM using ONLY the
 * locked pack_conversion_factor and the catalog pack size. Never infers
 * pack size from description text and never assumes a box holds 10.
 */
export function convertToSellingUom(input: UomConversionInput): UomConversionResult {
  const requestedUom = normalizeUom(input.requested_uom);
  const sellingUom = normalizeUom(input.sku.selling_uom);
  const baseUom = normalizeUom(input.sku.base_uom);
  const qty = D(input.requested_qty);

  if (!requestedUom || !sellingUom || !baseUom) {
    return fail(qty, input.sku.selling_uom, "UoM faltante");
  }
  if (qty.lte(0)) {
    return fail(qty, sellingUom, "Cantidad debe ser mayor a cero");
  }

  const boxSize = storedBoxSize(input.sku);
  const involvesBox = isBoxUom(requestedUom) || isBoxUom(sellingUom);
  if (involvesBox && !boxSize) {
    return fail(qty, sellingUom, MISSING_BOX_SIZE_QUESTION);
  }
  // A box-sold SKU converts with the catalog/seller pack size, even when the
  // stored pack_conversion_factor is still 1 because the size was missing at import.
  const factor = isBoxUom(sellingUom) && boxSize ? boxSize : packFactor(input.sku);

  // Same selling unit: quote as-is. This is the guard against the 100× blowup
  // (never treat a RLL100 list price as a per-meter price).
  if (requestedUom === sellingUom) {
    return {
      quoted_qty: qty,
      quoted_uom: sellingUom,
      requested_base_qty: qty.mul(factor),
      quoted_base_qty: qty.mul(factor),
      conversion_applied: false,
      rounding_applied: false,
      conversion_formula: null,
      error: null,
      pack_display: boxDisplayFor(qty, requestedUom, qty, sellingUom, boxSize),
    };
  }

  const requestedBase = toBaseQty(qty, requestedUom, baseUom, factor, sellingUom, boxSize);
  if (requestedBase.error || requestedBase.base_qty === null) {
    return fail(qty, sellingUom, requestedBase.error ?? "UoM incompatible");
  }

  const sellingQtyExact = requestedBase.base_qty.div(factor);
  const needsRounding = !sellingQtyExact.isInteger();
  let quotedQty = sellingQtyExact;
  let rounding = false;

  if (needsRounding) {
    if (input.allow_pack_rounding === false) {
      return {
        quoted_qty: sellingQtyExact,
        quoted_uom: sellingUom,
        requested_base_qty: requestedBase.base_qty,
        quoted_base_qty: requestedBase.base_qty,
        conversion_applied: true,
        rounding_applied: false,
        conversion_formula: `${input.requested_qty} ${requestedUom} ÷ ${factor.toString()} ${baseUom}/${sellingUom} = ${sellingQtyExact.toString()} ${sellingUom}`,
        error: "La cantidad solicitada no es un múltiplo exacto del empaque de venta",
        pack_display: boxDisplayFor(qty, requestedUom, sellingQtyExact, sellingUom, boxSize),
      };
    }
    quotedQty = sellingQtyExact.toDecimalPlaces(0, Decimal.ROUND_CEIL);
    rounding = true;
  }

  const quotedBase = quotedQty.mul(factor);
  const formula = rounding
    ? `${input.requested_qty} ${requestedUom} ÷ ${factor.toString()} ${baseUom}/${sellingUom} = ${sellingQtyExact.toString()} → ${quotedQty.toString()} ${sellingUom}`
    : `${input.requested_qty} ${requestedUom} ÷ ${factor.toString()} ${baseUom}/${sellingUom} = ${quotedQty.toString()} ${sellingUom}`;

  return {
    quoted_qty: quotedQty,
    quoted_uom: sellingUom,
    requested_base_qty: requestedBase.base_qty,
    quoted_base_qty: quotedBase,
    conversion_applied: true,
    rounding_applied: rounding,
    conversion_formula: formula,
    error: null,
    pack_display: boxDisplayFor(qty, requestedUom, quotedQty, sellingUom, boxSize),
  };
}

function toBaseQty(
  qty: Decimal,
  requestedUom: string,
  baseUom: string,
  factor: Decimal,
  sellingUom: string,
  boxSize: Decimal | null,
): { base_qty: Decimal | null; error: string | null } {
  if (requestedUom === baseUom) {
    return { base_qty: qty, error: null };
  }
  // Requested a pack unit that matches this SKU's selling pack (already handled)
  // or a known pack whose factor we can derive only when it equals the SKU pack.
  if (requestedUom === sellingUom) {
    return { base_qty: qty.mul(factor), error: null };
  }
  if (isBoxUom(requestedUom)) {
    if (!boxSize) return { base_qty: null, error: MISSING_BOX_SIZE_QUESTION };
    if (baseUom === "PZA") return { base_qty: qty.mul(boxSize), error: null };
    return {
      base_qty: null,
      error: `No se puede convertir ${requestedUom} a ${sellingUom} (base ${baseUom})`,
    };
  }
  // Allow converting between standard cable packs when the SKU base is meters.
  const requestedPack = knownPackFactor(requestedUom, baseUom);
  if (requestedPack) {
    return { base_qty: qty.mul(requestedPack), error: null };
  }
  return {
    base_qty: null,
    error: `No se puede convertir ${requestedUom} a ${sellingUom} (base ${baseUom})`,
  };
}

function knownPackFactor(uom: string, baseUom: string): Decimal | null {
  if (baseUom === "M") {
    if (uom === "RLL100") return D(100);
    if (uom === "CAR1000") return D(1000);
    if (uom === "TRM3M") return D(3);
  }
  return null;
}

function fail(qty: Decimal, uom: string, error: string): UomConversionResult {
  return {
    quoted_qty: qty,
    quoted_uom: uom,
    requested_base_qty: qty,
    quoted_base_qty: qty,
    conversion_applied: false,
    rounding_applied: false,
    conversion_formula: null,
    error,
    pack_display: null,
  };
}

/**
 * Detect the classic 100× cable blowup: quoting N meters of a roll-priced SKU
 * as if N were rolls, or quoting rolls at the per-meter price.
 */
export function detectUomBlowup(args: {
  requested_qty: number;
  requested_uom: string;
  sku: UomSpec;
  unit_list_price: number;
  computed_line_list_total: number;
}): boolean {
  const selling = normalizeUom(args.sku.selling_uom);
  const requested = normalizeUom(args.requested_uom);
  if (!selling || !requested) return false;
  const factor = packFactor(args.sku);
  if (factor.lte(1)) return false;

  const naive = D(args.requested_qty).mul(args.unit_list_price);
  const computed = D(args.computed_line_list_total);
  // If requested meters were multiplied by a roll price, naive is ~factor times too big.
  if (requested === normalizeUom(args.sku.base_uom) && selling !== requested) {
    const ratio = naive.div(computed.eq(0) ? 1 : computed);
    if (ratio.gte(factor.mul(0.9))) return true;
  }
  return false;
}
