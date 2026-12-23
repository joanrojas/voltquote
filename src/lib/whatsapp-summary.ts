import type { Quote } from "@voltquote/schema";
import { COPPER_VALIDITY_DISCLAIMER, NOM_EQUIVALENT_DISCLAIMER } from "./approval-gates";
import { isDiscardedLine } from "./exception-review";
import { isNotCarriedLine } from "./not-carried";
import { formatMxn } from "./money";
import {
  deliveryLabel,
  formatDateEsMx,
  formatQty,
  isApprovedForBuyer,
  buyerUnpricedLabel,
  isUnpricedLine,
  lineDescription,
  substitutionLabel,
} from "./quote-output";
import type { QuoteTotalsView, WorkspaceQuoteLine } from "./types";

export const WHATSAPP_MAX_LINES = 15;
const MAX_DESCRIPTION_CHARS = 60;

function shortDescription(line: WorkspaceQuoteLine): string {
  const chars = [...lineDescription(line)];
  if (chars.length <= MAX_DESCRIPTION_CHARS) return chars.join("");
  return `${chars.slice(0, MAX_DESCRIPTION_CHARS - 1).join("").trimEnd()}…`;
}

function lineText(line: WorkspaceQuoteLine, currency: Quote["currency"]): string {
  const label = substitutionLabel(line);
  const description = `${shortDescription(line)}${label ? ` (${label})` : ""}`;
  if (isUnpricedLine(line)) return `${line.line_number}. ${description}: ${buyerUnpricedLabel(line)}`;
  const delivery = deliveryLabel(line);
  const qty = line.pack_display ?? `${formatQty(line.quoted_qty)} ${line.quoted_uom}`;
  return `${line.line_number}. ${qty} · ${description}: ${formatMxn(line.line_total, currency)}${delivery ? ` · ${delivery}` : ""}`;
}

/** Text the buyer receives. Guidance for the rep belongs in the UI, never here. */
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
  const { currency } = args.quote;
  const approved = isApprovedForBuyer(args.quote);
  const lines = args.lines.filter((line) => !isDiscardedLine(line) && !isNotCarriedLine(line));
  const notCarried = args.lines.filter(isNotCarriedLine);
  const hidden = lines.length - WHATSAPP_MAX_LINES;
  const hasCopper = lines.some((line) => line.is_copper_indexed);
  const customer = args.customerName.trim();
  const project = args.projectName?.trim();

  const intro = [customer && customer !== "Cliente" ? `Hola, ${customer}:` : "Hola:"];
  if (approved) {
    intro.push(`Te compartimos la *Cotización ${args.folio}* de ${args.distributorName}.`);
  } else {
    intro.push(
      `*BORRADOR ${args.folio}* de ${args.distributorName}.`,
      "Precios y partidas sujetos a confirmación. No es una cotización final.",
    );
  }
  if (project) intro.push(`Obra / Proyecto: ${project}`);

  const items = lines.slice(0, WHATSAPP_MAX_LINES).map((line) => lineText(line, currency));
  if (hidden > 0) {
    items.push(`y ${hidden} ${hidden === 1 ? "partida" : "partidas"} más${approved ? ", ver PDF" : ""}`);
  }

  const unavailable =
    notCarried.length > 0
      ? ["No lo manejamos:", ...notCarried.map((line) => `• ${shortDescription(line)}`)]
      : [];

  const totals = [
    `Subtotal: ${formatMxn(args.totals.subtotal, currency)}`,
    `IVA (16%): ${formatMxn(args.totals.iva_amount, currency)}`,
    `*Total: ${formatMxn(args.totals.grand_total, currency)}*`,
    `Moneda: ${currency}`,
    `Vigencia: ${formatDateEsMx(args.quote.valid_until)}${hasCopper ? " — vigencia cobre 24–48h" : ""}`,
  ];

  const notes: string[] = [];
  if (args.totals.has_equivalent_lines) notes.push(NOM_EQUIVALENT_DISCLAIMER);
  if (hasCopper) notes.push(COPPER_VALIDITY_DISCLAIMER);

  const closing = !approved
    ? []
    : args.pdfAttached
      ? ["Adjuntamos PDF con el desglose completo. Quedamos atentos para confirmar pedido."]
      : ["Quedamos atentos para confirmar pedido."];

  return [intro, items, unavailable, totals, notes, closing]
    .filter((block) => block.length > 0)
    .map((block) => block.join("\n"))
    .join("\n\n");
}
