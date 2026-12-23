import { CFDI_NOTICE, COPPER_VALIDITY_DISCLAIMER, NOM_EQUIVALENT_DISCLAIMER } from "../approval-gates";
import { isNotCarriedLine } from "../exception-review";
import { formatMxn, importeConLetra } from "../money";
import {
  creditTerms,
  deliveryLabel,
  formatDateEsMx,
  formatQty,
  lineCode,
  lineDescription,
  substitutionLabel,
  unpricedLabel,
} from "../quote-output";
import { bankAccountText, fxNote, type QuotePdfModel } from "./quote-document";

function pdfEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[^\x20-\x7E]/g, (ch) => {
    const map: Record<string, string> = {
      á: "a",
      é: "e",
      í: "i",
      ó: "o",
      ú: "u",
      ñ: "n",
      Á: "A",
      É: "E",
      Í: "I",
      Ó: "O",
      Ú: "U",
      Ñ: "N",
      ü: "u",
      "¿": "?",
      "¡": "!",
      "·": "-",
      "—": "-",
      "÷": "/",
      "\u00a0": " ",
    };
    return map[ch] ?? "?";
  });
}

function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > width) {
      if (current) lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

function pageStream(lines: string[]): string {
  const commands = ["BT", "/F1 10 Tf", "50 760 Td", "14 TL"];
  lines.forEach((line, idx) => {
    if (idx > 0) commands.push("T*");
    commands.push(`(${pdfEscape(line)}) Tj`);
  });
  commands.push("ET");
  return commands.join("\n");
}

/** Minimal PDF 1.4 writer used when @react-pdf/renderer cannot run on the host. */
export function renderSimpleQuotePdf(model: QuotePdfModel): Buffer {
  const rows: string[] = [];
  const { customer, profile, projectName, salesperson } = model;
  const terms = creditTerms(customer);
  if (profile?.trade_name) rows.push(profile.trade_name);
  rows.push(model.distributor.legal_name);
  rows.push(`RFC ${model.distributor.rfc}`);
  if (profile?.address) rows.push(profile.address);
  if (profile?.phone) rows.push(`Tel. ${profile.phone}`);
  if (profile?.email) rows.push(profile.email);
  rows.push("");
  rows.push(`Cotización ${model.quote.folio}`);
  rows.push(`Emisión: ${model.issuedAt}  Vigencia: ${formatDateEsMx(model.quote.valid_until)}`);
  if (customer) rows.push(`Cliente: ${customer.legal_name}${customer.rfc ? `  RFC ${customer.rfc}` : ""}`);
  if (terms) rows.push(terms);
  if (projectName) rows.push(`Obra / Proyecto: ${projectName}`);
  if (salesperson) {
    rows.push(`Atendido por: ${[salesperson.name, salesperson.phone, salesperson.email].filter(Boolean).join("  ")}`);
  }
  rows.push(`Moneda: ${model.quote.currency}  ${fxNote(model)}`);
  rows.push("");
  rows.push("#  Codigo            Cant  UM      P.Neto        Importe");
  for (const line of model.lines.filter((l) => l.status_override !== "DISCARDED")) {
    const pending = unpricedLabel(line);
    const label = substitutionLabel(line);
    const desc = `${lineDescription(line)}${label ? ` · ${label}` : ""}${pending ? ` · ${pending}` : ""}`;
    rows.push(
      `${String(line.line_number).padEnd(3)} ${(lineCode(line) ?? "-").padEnd(16)} ${
        pending ? "-" : line.pack_display ?? formatQty(line.quoted_qty)
      } ${line.pack_display ? "" : line.quoted_uom}  ${pending ? "-" : formatMxn(line.unit_net_price, model.quote.currency)}  ${
        pending ? (isNotCarriedLine(line) ? "-" : "Pendiente") : formatMxn(line.line_total, model.quote.currency)
      }`,
    );
    rows.push(`    ${desc}`);
    const delivery = deliveryLabel(line);
    if (delivery) rows.push(`    ${delivery}`);
  }
  rows.push("");
  rows.push(`Subtotal  ${formatMxn(model.totals.subtotal, model.quote.currency)}`);
  rows.push(`IVA 16%   ${formatMxn(model.totals.iva_amount, model.quote.currency)}`);
  rows.push(`Total     ${formatMxn(model.totals.grand_total, model.quote.currency)}`);
  rows.push(importeConLetra(model.totals.grand_total, model.quote.currency));
  if (profile?.delivery_time) rows.push(`Tiempo de entrega: ${profile.delivery_time}`);
  if (profile?.bank_accounts.length) rows.push("Datos bancarios", ...profile.bank_accounts.map(bankAccountText));
  if (model.totals.has_copper_indexed_lines) rows.push(COPPER_VALIDITY_DISCLAIMER);
  if (model.totals.has_equivalent_lines) rows.push(NOM_EQUIVALENT_DISCLAIMER);
  rows.push(CFDI_NOTICE);

  const contentLines = rows.flatMap((line) => wrap(line, 92));
  const linesPerPage = 48;
  const pages: string[][] = [];
  for (let i = 0; i < contentLines.length; i += linesPerPage) {
    pages.push(contentLines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push([""]);

  const objects: string[] = [];
  const pageIds: number[] = [];
  let nextId = 3;
  const fontId = nextId + pages.length * 2;
  for (const pageLines of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageIds.push(pageId);
    const stream = pageStream(pageLines);
    objects.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >> endobj\n`,
    );
    objects.push(
      `${contentId} 0 obj << /Length ${Buffer.byteLength(stream, "utf8")} >> stream\n${stream}\nendstream endobj\n`,
    );
  }
  objects.push(`${fontId} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n`);

  const kids = pageIds.map((id) => `${id} 0 R`).join(" ");
  const header = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    `2 0 obj << /Type /Pages /Kids [${kids}] /Count ${pageIds.length} >> endobj\n`,
  ];
  const all = [...header, ...objects];
  let offset = 9;
  const xref = ["0000000000 65535 f "];
  let body = "%PDF-1.4\n";
  for (const obj of all) {
    xref.push(`${String(offset).padStart(10, "0")} 00000 n `);
    body += obj;
    offset += Buffer.byteLength(obj, "utf8");
  }
  const xrefStart = offset;
  const size = all.length + 1;
  body += `xref\n0 ${size}\n${xref.join("\n")}\ntrailer << /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body, "utf8");
}
