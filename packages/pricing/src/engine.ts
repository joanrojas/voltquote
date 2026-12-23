import type {
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
  Currency,
  QuoteLineFlag,
  TrafficLight,
} from "@voltquote/schema";
import { DEFAULT_COPPER_TTL_HOURS, IVA_RATE } from "@voltquote/schema";
import { D, Decimal, money2, money4, pct2, toNumber } from "./decimal.js";
import { convertToSellingUom, isBoxUom, MISSING_BOX_SIZE_QUESTION, normalizeUom } from "./uom.js";

export interface PricingContext {
  fx_usd_mxn: number;
  copper_ttl_hours?: number;
  now?: Date;
  iva_rate?: number;
  /** Historical median line value by category, used for >5× outlier detection. */
  category_median_line_value?: Record<string, number>;
}

export interface PriceLineInput {
  sku: CanonicalSkuRecord;
  price: CanonicalPriceRecord;
  customer: CanonicalCustomerRecord;
  stock: CanonicalStockRecord[];
  requested_qty: number;
  requested_uom: string;
  category?: string;
  match_confidence?: number;
  match_type?: "EXACT" | "EQUIVALENT" | "MANUAL" | "UNMATCHED";
  extra_flags?: QuoteLineFlag[];
  /** Seller answer when the catalog has no pack size. Never used as a silent default. */
  pack_size_override?: number | null;
}

export interface BranchStockView {
  branch_code: string;
  branch_name: string;
  qty_available: number;
}

export interface PricedLine {
  erp_sku_id: string;
  currency_original: Currency;
  fx_rate_applied: number;
  requested_qty: number;
  requested_uom: string;
  quoted_qty: number;
  quoted_uom: string;
  conversion_formula: string | null;
  unit_list_price_mxn: number;
  discount_pct: number;
  unit_net_price: number;
  unit_cost_mxn: number;
  line_subtotal: number;
  line_iva: number;
  line_total_with_iva: number;
  line_margin_pct: number;
  min_margin_pct: number;
  copper_age_hours: number | null;
  stock_by_branch: BranchStockView[];
  qty_available_total: number;
  traffic_light: TrafficLight;
  flags: QuoteLineFlag[];
  lock_reason: string | null;
  uom_error: string | null;
  pack_display: string | null;
}

export interface QuoteTotals {
  subtotal: number;
  iva_amount: number;
  grand_total: number;
  overall_margin_pct: number;
  currency: "MXN";
  fx_rate_applied: number;
}

const BRAND_DISCOUNT_KEYS: Record<string, string[]> = {
  SCHNEIDER: ["SCHNEIDER", "SQUARE D", "SQUARED", "SQD"],
  SIEMENS: ["SIEMENS"],
  ABB: ["ABB"],
  EATON: ["EATON", "BUSSMANN"],
  CONDUMEX: ["CONDUMEX"],
  VIAKON: ["VIAKON"],
  IUSA: ["IUSA"],
  LEVITON: ["LEVITON"],
  LEGRAND: ["LEGRAND"],
};

export function convertUsdToMxn(amountUsd: Decimal.Value, fxUsdMxn: Decimal.Value): Decimal {
  const fx = D(fxUsdMxn);
  if (fx.lte(0)) throw new Error("FX USD/MXN debe ser mayor a cero");
  return money4(D(amountUsd).mul(fx));
}

export function applyDiscount(listPrice: Decimal.Value, discountPct: Decimal.Value): Decimal {
  const pct = D(discountPct);
  if (pct.lt(0) || pct.gte(100)) {
    throw new Error(`Descuento fuera de rango: ${pct.toString()}`);
  }
  return money4(D(listPrice).mul(D(1).minus(pct.div(100))));
}

export function computeIva(subtotal: Decimal.Value, rate: number = IVA_RATE): {
  iva_amount: Decimal;
  grand_total: Decimal;
} {
  const sub = money2(subtotal);
  const iva = money2(sub.mul(rate));
  return { iva_amount: iva, grand_total: money2(sub.plus(iva)) };
}

export function marginPct(unitNet: Decimal.Value, unitCost: Decimal.Value): Decimal {
  const net = D(unitNet);
  if (net.lte(0)) return D(0);
  return pct2(net.minus(unitCost).div(net).mul(100));
}

export function resolveDiscountPct(
  customer: CanonicalCustomerRecord,
  brandRaw: string,
): number {
  const brand = brandRaw.toUpperCase();
  for (const [canonical, aliases] of Object.entries(BRAND_DISCOUNT_KEYS)) {
    const hit = aliases.some((a) => brand.includes(a));
    if (!hit) continue;
    const direct = customer.brand_discounts[canonical] ?? customer.brand_discounts[brandRaw];
    if (typeof direct === "number") return direct;
    for (const [key, value] of Object.entries(customer.brand_discounts)) {
      if (aliases.some((a) => key.toUpperCase().includes(a)) && typeof value === "number") return value;
    }
  }
  for (const [key, value] of Object.entries(customer.brand_discounts)) {
    if (brand.includes(key.toUpperCase()) || key.toUpperCase().includes(brand)) {
      if (typeof value === "number") return value;
    }
  }
  return customer.default_discount_pct;
}

/** Contracted customer/brand discount is the ceiling a rep may apply without supervisor override. */
export function discountCeilingPct(customer: CanonicalCustomerRecord, brandRaw: string): number {
  return resolveDiscountPct(customer, brandRaw);
}

export function copperAgeHours(priceUpdatedAt: string, now: Date): number {
  const then = new Date(priceUpdatedAt).getTime();
  const nowMs = now.getTime();
  if (!Number.isFinite(then) || !Number.isFinite(nowMs)) return Number.POSITIVE_INFINITY;
  const ageHours = (nowMs - then) / 3_600_000;
  // Unparseable timestamps already returned Infinity. Future prices are not fresh.
  if (ageHours < 0) return Number.POSITIVE_INFINITY;
  return ageHours;
}

export function isCopperPriceStale(
  sku: CanonicalSkuRecord,
  price: CanonicalPriceRecord,
  now: Date,
  ttlHours: number = DEFAULT_COPPER_TTL_HOURS,
): boolean {
  if (!sku.is_copper_indexed) return false;
  const then = new Date(price.price_updated_at).getTime();
  if (!Number.isFinite(then) || then > now.getTime()) return true;
  return copperAgeHours(price.price_updated_at, now) > ttlHours;
}

export function summarizeStock(stock: CanonicalStockRecord[]): {
  branches: BranchStockView[];
  qty_available_total: number;
} {
  const branches = stock.map((s) => ({
    branch_code: s.branch_code,
    branch_name: s.branch_name,
    qty_available: s.qty_available,
  }));
  const qty_available_total = stock.reduce((acc, s) => acc + s.qty_available, 0);
  return { branches, qty_available_total };
}

export function priceLine(input: PriceLineInput, ctx: PricingContext): PricedLine {
  const now = ctx.now ?? new Date();
  const ttl = ctx.copper_ttl_hours ?? DEFAULT_COPPER_TTL_HOURS;
  const ivaRate = ctx.iva_rate ?? IVA_RATE;
  const flags: QuoteLineFlag[] = [...(input.extra_flags ?? [])];
  const fx = D(ctx.fx_usd_mxn);

  const skuForUom =
    input.pack_size_override != null
      ? {
          ...input.sku,
          pack_size: input.pack_size_override,
          pack_conversion_factor: isBoxUom(input.sku.selling_uom)
            ? input.pack_size_override
            : input.sku.pack_conversion_factor,
        }
      : input.sku;
  const uom = convertToSellingUom({
    requested_qty: input.requested_qty,
    requested_uom: input.requested_uom,
    sku: skuForUom,
    allow_pack_rounding: true,
  });

  const listOriginal = D(input.price.list_price);
  const costOriginal = D(input.price.unit_cost);
  let listMxn = listOriginal;
  let costMxn = costOriginal;
  if (input.price.currency === "USD") {
    listMxn = convertUsdToMxn(listOriginal, fx);
    costMxn = convertUsdToMxn(costOriginal, fx);
    flags.push("USD_FX_APPLIED");
  } else {
    listMxn = money4(listOriginal);
    costMxn = money4(costOriginal);
  }

  const discountPct = resolveDiscountPct(input.customer, input.sku.brand_raw);
  const unitNet = applyDiscount(listMxn, discountPct);
  const missingBoxSize = uom.error === MISSING_BOX_SIZE_QUESTION;
  // A box without a stored size is a question: do not price it as 10 pieces.
  const quotedQty = missingBoxSize ? D(0) : uom.error ? D(input.requested_qty) : uom.quoted_qty;
  const lineSubtotal = money2(unitNet.mul(quotedQty));
  const lineCost = money2(costMxn.mul(quotedQty));
  const lineMargin = marginPct(unitNet, costMxn);
  const iva = computeIva(lineSubtotal, ivaRate);

  if (uom.error) flags.push("UOM_ERROR");
  if (uom.conversion_applied) flags.push("UOM_CONVERTED");
  if (uom.rounding_applied) flags.push("UOM_ROUNDING");

  // Blowup = requested base units were priced as selling packs without conversion.
  const requestedNorm = normalizeUom(input.requested_uom);
  const sellingNorm = normalizeUom(input.sku.selling_uom);
  const baseNorm = normalizeUom(input.sku.base_uom);
  if (
    !uom.conversion_applied &&
    requestedNorm &&
    sellingNorm &&
    baseNorm &&
    requestedNorm === baseNorm &&
    sellingNorm !== baseNorm &&
    input.sku.pack_conversion_factor > 1
  ) {
    flags.push("LINE_VALUE_OUTLIER");
  }

  const stock = summarizeStock(input.stock);
  if (stock.qty_available_total <= 0) flags.push("ZERO_STOCK");
  else if (stock.qty_available_total < toNumber(quotedQty)) flags.push("LOW_STOCK");

  let copperAge: number | null = null;
  if (input.sku.is_copper_indexed) {
    copperAge = copperAgeHours(input.price.price_updated_at, now);
    if (isCopperPriceStale(input.sku, input.price, now, ttl)) {
      flags.push("STALE_COPPER");
    }
  }

  if (lineMargin.lt(input.price.min_margin_pct)) {
    flags.push("BELOW_MARGIN_FLOOR");
  }

  const median = ctx.category_median_line_value?.[input.category ?? ""];
  if (median && median > 0 && lineSubtotal.gt(D(median).mul(5))) {
    if (!flags.includes("LINE_VALUE_OUTLIER")) flags.push("LINE_VALUE_OUTLIER");
  }

  if (input.match_type === "EQUIVALENT") flags.push("EQUIVALENT_SUGGESTED");
  if ((input.match_confidence ?? 1) < 0.9) flags.push("AMBIGUOUS_MATCH");

  const uniqueFlags = [...new Set(flags)];
  // A missing box size is a seller question, not an incompatible unit.
  const trafficFlags = missingBoxSize
    ? uniqueFlags.filter((flag) => flag !== "UOM_ERROR")
    : uniqueFlags;
  const traffic = trafficLightFor(
    trafficFlags,
    input.match_type ?? "EXACT",
    missingBoxSize ? null : uom.error,
  );
  const trafficWithQuestion =
    missingBoxSize && traffic !== "RED" ? "YELLOW" : traffic;
  const lock =
    uniqueFlags.includes("BELOW_MARGIN_FLOOR")
      ? "Margen por debajo del piso — requiere override de supervisor"
      : uniqueFlags.includes("ZERO_STOCK")
        ? "Sin existencia en todas las sucursales"
        : uom.error
          ? uom.error
          : input.match_type === "UNMATCHED"
            ? "SKU no identificado"
            : null;

  return {
    erp_sku_id: input.sku.erp_sku_id,
    currency_original: input.price.currency,
    fx_rate_applied: toNumber(fx),
    requested_qty: input.requested_qty,
    requested_uom: normalizeUom(input.requested_uom) ?? input.requested_uom,
    quoted_qty: toNumber(quotedQty),
    quoted_uom: uom.quoted_uom,
    conversion_formula: uom.conversion_formula,
    unit_list_price_mxn: toNumber(listMxn),
    discount_pct: discountPct,
    unit_net_price: toNumber(unitNet),
    unit_cost_mxn: toNumber(costMxn),
    line_subtotal: toNumber(lineSubtotal),
    line_iva: toNumber(iva.iva_amount),
    line_total_with_iva: toNumber(iva.grand_total),
    line_margin_pct: toNumber(lineMargin),
    min_margin_pct: input.price.min_margin_pct,
    copper_age_hours: copperAge,
    stock_by_branch: stock.branches,
    qty_available_total: stock.qty_available_total,
    traffic_light: trafficWithQuestion,
    flags: uniqueFlags,
    lock_reason: lock,
    uom_error: uom.error,
    pack_display: uom.pack_display,
  };
}

export function trafficLightFor(
  flags: QuoteLineFlag[],
  matchType: "EXACT" | "EQUIVALENT" | "MANUAL" | "UNMATCHED",
  uomError: string | null,
): TrafficLight {
  if (
    matchType === "UNMATCHED" ||
    flags.includes("BELOW_MARGIN_FLOOR") ||
    flags.includes("ZERO_STOCK") ||
    flags.includes("LINE_VALUE_OUTLIER") ||
    flags.includes("UOM_ERROR") ||
    uomError
  ) {
    return "RED";
  }
  if (
    matchType === "EQUIVALENT" ||
    flags.includes("STALE_COPPER") ||
    flags.includes("UOM_CONVERTED") ||
    flags.includes("UOM_ROUNDING") ||
    flags.includes("LOW_STOCK") ||
    flags.includes("EQUIVALENT_SUGGESTED") ||
    flags.includes("MISSING_SPEC") ||
    flags.includes("AMBIGUOUS_MATCH") ||
    flags.includes("POLES_UNCONFIRMED")
  ) {
    return "YELLOW";
  }
  return "GREEN";
}

export function priceQuote(lines: PricedLine[], ctx: PricingContext): QuoteTotals {
  const subtotal = money2(lines.reduce((acc, line) => acc.plus(line.line_subtotal), D(0)));
  const { iva_amount, grand_total } = computeIva(subtotal, ctx.iva_rate ?? IVA_RATE);
  const revenue = lines.reduce((acc, line) => acc.plus(line.line_subtotal), D(0));
  const cost = lines.reduce(
    (acc, line) => acc.plus(D(line.unit_cost_mxn).mul(line.quoted_qty)),
    D(0),
  );
  const overall = revenue.lte(0) ? D(0) : pct2(revenue.minus(cost).div(revenue).mul(100));
  return {
    subtotal: toNumber(subtotal),
    iva_amount: toNumber(iva_amount),
    grand_total: toNumber(grand_total),
    overall_margin_pct: toNumber(overall),
    currency: "MXN",
    fx_rate_applied: ctx.fx_usd_mxn,
  };
}

export function canSendQuote(args: {
  status: string;
  approved_by_user_id: string | null;
  lines: Array<{ traffic_light: TrafficLight }>;
}): { ok: boolean; reason: string | null } {
  if (!args.approved_by_user_id) {
    return { ok: false, reason: "La cotización requiere approved_by_user_id" };
  }
  if (args.lines.some((l) => l.traffic_light === "RED")) {
    return { ok: false, reason: "Hay líneas en Rojo sin resolver" };
  }
  if (args.status !== "APPROVED" && args.status !== "SENT") {
    return { ok: false, reason: "La cotización debe estar APPROVED antes de enviarse" };
  }
  return { ok: true, reason: null };
}
