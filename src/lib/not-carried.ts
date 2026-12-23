import type { RfqLine } from "@voltquote/schema";
import type { WorkspaceQuoteLine } from "./types";

export type UnmatchedKind = "NOT_IN_CATALOG" | "UNREAD";

export const NOT_IN_CATALOG_LABEL = "No está en tu catálogo";
export const UNREAD_LINE_LABEL = "No entendí esta línea";
export const NOT_CARRIED_BUYER_LABEL = "No lo manejamos";

const READING_CONFIDENCE_FLOOR = 0.85;
const TOP_NOT_CARRIED_LIMIT = 10;

const PRODUCT_HINT =
  /\b(chalupa|pinza|tornillo|cable|tubo|conduit|pastilla|contacto|apagador|breaker|interruptor|tablero|centro|codo|cople|conector|abrazadera|fusible|cinta|foco|lampara|luminaria|transformador|multimetro|zapata|canaleta|gabinete|placa|toma|clavija|balastra|fotocelda|arrancador|contactor|relevador|guarda|caja|rollo|metro|pieza)s?\b/;

export function isNotCarriedLine(
  line: Pick<WorkspaceQuoteLine, "not_carried" | "status_override">,
): boolean {
  return Boolean(line.not_carried) && line.status_override !== "DISCARDED";
}

export function unmatchedKind(
  line: Pick<
    WorkspaceQuoteLine,
    "matched_sku_id" | "match_type" | "raw_text" | "reading_note" | "reading_confirmed_by_user_id" | "not_carried"
  >,
  rfqLine?: Pick<RfqLine, "parsed_qty" | "extraction_confidence"> | null,
): UnmatchedKind | null {
  if (line.matched_sku_id && line.match_type !== "UNMATCHED") return null;
  if (Boolean(line.reading_note) && !line.reading_confirmed_by_user_id) return "UNREAD";
  const confidence = rfqLine?.extraction_confidence;
  if (confidence != null && confidence < READING_CONFIDENCE_FLOOR) return "UNREAD";
  if (!looksLikeProductRequest(line.raw_text, rfqLine?.parsed_qty ?? null)) return "UNREAD";
  return "NOT_IN_CATALOG";
}

export function unmatchedLineCopy(kind: UnmatchedKind | null | undefined): { reason: string; action: string } {
  if (kind === "UNREAD") {
    return {
      reason: UNREAD_LINE_LABEL,
      action: "Aclara el producto con el cliente o búscalo en el catálogo.",
    };
  }
  return {
    reason: NOT_IN_CATALOG_LABEL,
    action: "Márcala como No lo manejamos, o busca otro producto en el catálogo.",
  };
}

export function stampUnmatchedKind(
  line: WorkspaceQuoteLine,
  rfqLine?: Pick<RfqLine, "parsed_qty" | "extraction_confidence"> | null,
): WorkspaceQuoteLine {
  line.unmatched_kind = unmatchedKind(line, rfqLine);
  return line;
}

export function notCarriedProductKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/^[–—-]+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface NotCarriedCountRow {
  product: string;
  request_count: number;
}

/** Counts not-carried requests by product text. Never includes buyer names or quote ids. */
export function aggregateNotCarriedCounts(
  quotes: Array<{
    distributor_id: string;
    lines: Array<Pick<WorkspaceQuoteLine, "raw_text" | "not_carried" | "status_override">>;
  }>,
  distributorId: string,
): NotCarriedCountRow[] {
  const counts = new Map<string, { product: string; request_count: number }>();
  for (const quote of quotes) {
    if (quote.distributor_id !== distributorId) continue;
    for (const line of quote.lines) {
      if (!isNotCarriedLine(line)) continue;
      const key = notCarriedProductKey(line.raw_text);
      if (!key) continue;
      const current = counts.get(key) ?? { product: line.raw_text.replace(/^[–—-]+\s*/, "").trim(), request_count: 0 };
      current.request_count += 1;
      counts.set(key, current);
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.request_count - a.request_count || a.product.localeCompare(b.product, "es-MX"))
    .slice(0, TOP_NOT_CARRIED_LIMIT);
}

function looksLikeProductRequest(raw: string, parsedQty: number | null): boolean {
  if (parsedQty != null && parsedQty > 0) return true;
  const text = raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/^[–—-]+\s*/, "")
    .trim();
  if (!text) return false;
  if (/[a-z]{2,}.*\d|\d.*[a-z]{2,}/.test(text)) return true;
  return PRODUCT_HINT.test(text);
}
