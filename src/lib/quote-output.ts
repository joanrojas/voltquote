import type { CanonicalCustomerRecord, Quote } from "@voltquote/schema";
import { isNotCarriedLine, isPorCotizarLine, requiresNomDisclaimer } from "./exception-review";
import { confirmedDeliveryTime } from "./delivery-time";
import type { WorkspaceQuoteLine } from "./types";

/** Display helpers shared by everything the buyer receives (WhatsApp text and PDF). */

/** Same rule as requireApprovedQuote in quote-service.ts. */
export function isApprovedForBuyer(quote: Pick<Quote, "status" | "approved_by_user_id">): boolean {
  return (
    (quote.status === "APPROVED" || quote.status === "SENT" || quote.status === "WON") &&
    Boolean(quote.approved_by_user_id)
  );
}

export function isUnpricedLine(line: WorkspaceQuoteLine): boolean {
  return isPorCotizarLine(line) || isNotCarriedLine(line) || !line.matched_sku_id || Boolean(line.uom_error);
}

/** Null when the line has a price. */
export function unpricedLabel(line: WorkspaceQuoteLine): string | null {
  if (isNotCarriedLine(line)) return "No lo manejamos";
  return isUnpricedLine(line) ? "Por cotizar / Pendiente" : null;
}

/** A product we do not sell keeps no code, even when the matcher had proposed one. */
export function lineCode(line: WorkspaceQuoteLine): string | null {
  return isNotCarriedLine(line) ? null : (line.sku?.erp_code ?? null);
}

export function quoteQtyLabel(line: WorkspaceQuoteLine): string {
  return line.pack_display ?? `${line.quoted_qty} ${line.quoted_uom}`;
}

export function lineDescription(line: WorkspaceQuoteLine): string {
  return ((isNotCarriedLine(line) ? null : line.sku?.raw_description) ?? line.raw_text).replace(/\s+/g, " ").trim();
}

export function substitutionLabel(line: WorkspaceQuoteLine): string | null {
  if (isNotCarriedLine(line) || !requiresNomDisclaimer(line)) return null;
  return line.match_type === "MANUAL" ? "Cambio de marca" : "Equivalente";
}

/** Null unless a rep confirmed it for this line as quoted. */
export function deliveryLabel(line: WorkspaceQuoteLine): string | null {
  const text = isUnpricedLine(line) ? null : confirmedDeliveryTime(line);
  return text ? `Entrega: ${text}` : null;
}

export function formatQty(qty: number): string {
  return new Intl.NumberFormat("es-MX", { maximumFractionDigits: 4 }).format(qty);
}

export function formatDateEsMx(isoDate: string): string {
  const parsed = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
}

/** Only credit that is active today is printed; on hold or under review prints nothing. */
export function creditTerms(customer: CanonicalCustomerRecord | null): string | null {
  if (!customer || customer.credit_status !== "ACTIVE" || customer.payment_terms_days <= 0) return null;
  return `Crédito ${customer.payment_terms_days} días`;
}
