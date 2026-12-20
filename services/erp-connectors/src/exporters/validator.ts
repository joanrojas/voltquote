import { D, money2 } from "@voltquote/pricing";
import { IVA_RATE } from "@voltquote/schema";

export interface ExportQuoteLine {
  line_number: number;
  matched_sku_id: string | null;
  erp_code: string;
  description: string;
  traffic_light: "GREEN" | "YELLOW" | "RED";
  quoted_qty: number;
  quoted_uom: string;
  unit_list_price: number;
  discount_pct: number;
  unit_net_price: number;
  line_total: number;
  sat_clave_prod_serv?: string | null;
  sat_clave_unidad?: string | null;
  warehouse_code?: string;
  excluded?: boolean;
  exclusion_reason?: string | null;
}

export interface ExportQuoteInput {
  id: string;
  folio: string;
  status: string;
  approved_by_user_id: string | null;
  currency: "MXN" | "USD";
  fx_rate_applied: number;
  subtotal: number;
  iva_amount: number;
  grand_total: number;
  valid_until: string;
  issued_at: string;
  customer: {
    erp_customer_id: string;
    rfc: string;
    legal_name: string;
    uso_cfdi?: string | null;
    regimen_fiscal?: string | null;
    payment_terms_days: number;
    price_list_code?: string;
  };
  lines: ExportQuoteLine[];
  tax_code?: string;
}

export interface ExportGateResult {
  ok: boolean;
  reasons: string[];
  exportable_lines: ExportQuoteLine[];
  recomputed: { subtotal: string; iva_amount: string; grand_total: string };
}

export function assertExportable(quote: ExportQuoteInput): ExportGateResult {
  const reasons: string[] = [];
  if (quote.status !== "APPROVED" && quote.status !== "SENT" && quote.status !== "WON") {
    reasons.push("QUOTE_NOT_APPROVED");
  }
  if (!quote.approved_by_user_id) {
    reasons.push("MISSING_APPROVER");
  }

  const exportable = quote.lines.filter((line) => !line.excluded);
  for (const line of quote.lines) {
    if (line.excluded) {
      if (line.exclusion_reason !== "PENDING_SOURCING") {
        reasons.push(`LINE_${line.line_number}_INVALID_EXCLUSION`);
      }
      continue;
    }
    if (line.traffic_light === "RED") reasons.push(`LINE_${line.line_number}_UNRESOLVED_RED`);
    if (!line.matched_sku_id) reasons.push(`LINE_${line.line_number}_MISSING_SKU`);
  }

  let subtotal = D(0);
  for (const line of exportable) {
    const expected = money2(D(line.unit_net_price).mul(line.quoted_qty));
    if (!expected.eq(money2(line.line_total))) {
      reasons.push(`LINE_${line.line_number}_TOTAL_MISMATCH`);
    }
    subtotal = subtotal.plus(expected);
  }
  const sub = money2(subtotal);
  const iva = money2(sub.mul(IVA_RATE));
  const grand = money2(sub.plus(iva));
  if (!sub.eq(money2(quote.subtotal))) reasons.push("SUBTOTAL_MISMATCH");
  if (!iva.eq(money2(quote.iva_amount))) reasons.push("IVA_MISMATCH");
  if (!grand.eq(money2(quote.grand_total))) reasons.push("GRAND_TOTAL_MISMATCH");

  return {
    ok: reasons.length === 0,
    reasons,
    exportable_lines: exportable,
    recomputed: {
      subtotal: sub.toFixed(2),
      iva_amount: iva.toFixed(2),
      grand_total: grand.toFixed(2),
    },
  };
}

export function formatMoney2(value: number | string): string {
  return money2(value).toFixed(2);
}

export function formatDateMx(iso: string): string {
  const d = iso.slice(0, 10);
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
}

export function formatDateSap(iso: string): string {
  return iso.slice(0, 10).replace(/-/g, "");
}
