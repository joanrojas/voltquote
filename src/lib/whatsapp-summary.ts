import type { Quote } from "@voltquote/schema";
import { CFDI_NOTICE, COPPER_VALIDITY_DISCLAIMER, NOM_EQUIVALENT_DISCLAIMER } from "./approval-gates";
import { formatMxn } from "./money";
import type { QuoteTotalsView, WorkspaceQuoteLine } from "./types";

function formatVigenciaEsMx(validUntil: string): string {
  const parsed = new Date(`${validUntil}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return validUntil;
  return parsed.toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
}

export function buildWhatsAppSummary(args: {
  folio: string;
  distributorName: string;
  customerName: string;
  projectName?: string | null;
  quote: Quote;
  totals: QuoteTotalsView;
  lines: WorkspaceQuoteLine[];
  pdfAttached?: boolean;
}): string {
  const quoted = args.lines.filter((l) => l.status_override !== "POR_COTIZAR" && l.status_override !== "DISCARDED");
  const pending = args.lines.filter((l) => l.status_override === "POR_COTIZAR");
  const pendingNote = pending.length > 0 ? `(${pending.length} por cotizar / pendiente)` : "";
  const hasCopper = args.lines.some(
    (l) => l.is_copper_indexed && l.status_override !== "DISCARDED",
  );
  const copperWarning = hasCopper ? "— vigencia cobre 24–48h" : "";
  const nom = args.totals.has_equivalent_lines ? `\n${NOM_EQUIVALENT_DISCLAIMER}` : "";
  const copper = hasCopper ? `\n${COPPER_VALIDITY_DISCLAIMER}` : "";
  const pdfLine = args.pdfAttached
    ? "Adjuntamos PDF con el desglose completo. Quedamos atentos para confirmar pedido."
    : "PDF pendiente: aprueba la cotización y descarga el PDF en VoltQuote para adjuntarlo. Este texto se copia para pegarlo en WhatsApp; no se envía automáticamente.";
  const obra = args.projectName?.trim() ? args.projectName.trim() : "Sin obra / proyecto";
  const draftNote =
    args.quote.status === "DRAFT"
      ? "BORRADOR: esta cotización aún no está aprobada. Revisa las excepciones antes de enviarla al comprador."
      : "";
  const vigencia = formatVigenciaEsMx(args.quote.valid_until);

  return [
    `*Cotización ${args.folio}* — ${args.distributorName}`,
    draftNote,
    `Cliente: ${args.customerName}`,
    `Obra / Proyecto: ${obra}`,
    `Partidas cotizadas: ${quoted.length} ${pendingNote}`.trim(),
    `Subtotal: ${formatMxn(args.totals.subtotal, args.quote.currency)}`,
    `IVA (16%): ${formatMxn(args.totals.iva_amount, args.quote.currency)}`,
    `*Total: ${formatMxn(args.totals.grand_total, args.quote.currency)}*`,
    `Vigencia: ${vigencia} ${copperWarning}`.trim(),
    nom,
    copper,
    "",
    pdfLine,
    CFDI_NOTICE,
  ]
    .filter((line) => line !== "")
    .join("\n");
}
