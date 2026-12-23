import type { Quote, RfqLine } from "@voltquote/schema";

/** Folio the buyer and the rep see. Only revisions carry a suffix: "COT-2026-0082 R2". */
export function quoteLabel(folio: string, revision: number | undefined): string {
  return (revision ?? 1) > 1 ? `${folio} R${revision}` : folio;
}

export function quoteFileName(folio: string, revision: number | undefined): string {
  return `${quoteLabel(folio, revision).replace(/\s+/g, "-")}.pdf`;
}

/** Won, lost and exported quotes are closed. A draft is edited directly. */
export function isRevisable(quote: Pick<Quote, "status" | "erp_export_url">): boolean {
  return (quote.status === "APPROVED" || quote.status === "SENT") && !quote.erp_export_url;
}

/** Uploaded files always keep an extension, so these never match a real file name. */
export const REP_ADDED_FROM_CATALOG = "Agregada por ventas: catálogo";
export const REP_ADDED_FROM_TEXT = "Agregada por ventas: texto";

export function isRepAddedLine(line: Pick<RfqLine, "source_ref"> | undefined): boolean {
  const file = line?.source_ref.file;
  return file === REP_ADDED_FROM_CATALOG || file === REP_ADDED_FROM_TEXT;
}
