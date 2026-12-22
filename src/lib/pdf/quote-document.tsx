import "./register-pdfkit-standard-fonts";
import React from "react";
import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { CanonicalCustomerRecord, Distributor, Quote } from "@voltquote/schema";
import { CFDI_NOTICE, COPPER_VALIDITY_DISCLAIMER, NOM_EQUIVALENT_DISCLAIMER } from "../approval-gates";
import { requiresNomDisclaimer } from "../exception-review";
import { formatMxn, importeConLetra } from "../money";
import type { QuoteTotalsView, WorkspaceQuoteLine } from "../types";

const styles = StyleSheet.create({
  page: { padding: 36, fontSize: 9, fontFamily: "Helvetica", color: "#111827" },
  brand: { fontSize: 14, fontFamily: "Helvetica-Bold", marginBottom: 2 },
  muted: { color: "#4b5563", marginBottom: 2 },
  banner: {
    marginTop: 10,
    marginBottom: 10,
    padding: 8,
    backgroundColor: "#fff7ed",
    border: "1 solid #fdba74",
  },
  tableHeader: {
    flexDirection: "row",
    backgroundColor: "#111827",
    color: "#ffffff",
    paddingVertical: 4,
    paddingHorizontal: 3,
    fontFamily: "Helvetica-Bold",
  },
  row: {
    flexDirection: "row",
    borderBottom: "0.5 solid #e5e7eb",
    paddingVertical: 4,
    paddingHorizontal: 3,
  },
  totals: { marginTop: 12, alignSelf: "flex-end", width: 240 },
  totalLine: { flexDirection: "row", justifyContent: "space-between", marginBottom: 3 },
  footnote: { marginTop: 8, fontSize: 8, color: "#374151" },
  letra: { marginTop: 8, fontFamily: "Helvetica-Bold" },
});

export interface QuotePdfModel {
  distributor: Distributor;
  customer: CanonicalCustomerRecord | null;
  quote: Quote;
  totals: QuoteTotalsView;
  lines: WorkspaceQuoteLine[];
  issuedAt: string;
}

export function QuotePdfDocument({ model }: { model: QuotePdfModel }) {
  const hasEquivalent = model.totals.has_equivalent_lines;
  const hasCopper = model.totals.has_copper_indexed_lines;
  const fxApplied = model.lines.some((line) => line.flags.includes("USD_FX_APPLIED"));

  return (
    <Document>
      <Page size="LETTER" style={styles.page}>
        <Text style={styles.brand}>{model.distributor.legal_name}</Text>
        <Text style={styles.muted}>RFC {model.distributor.rfc} · Folio {model.quote.folio} · v{model.quote.version}</Text>
        <Text style={styles.muted}>
          Emisión {model.issuedAt} · Vigencia {model.quote.valid_until}
        </Text>

        <View style={{ marginTop: 10 }}>
          <Text style={{ fontFamily: "Helvetica-Bold" }}>Cliente</Text>
          <Text>{model.customer?.legal_name ?? "Cliente por confirmar"}</Text>
          <Text style={styles.muted}>
            RFC {model.customer?.rfc ?? "—"} · {model.customer?.segment ?? ""} ·{" "}
            {model.customer?.payment_terms_days ?? 0} días
          </Text>
        </View>

        <View style={styles.banner}>
          <Text>Moneda: {model.quote.currency}</Text>
          {fxApplied ? (
            <Text>Tipo de cambio aplicado: ${model.totals.fx_rate_applied} MXN/USD</Text>
          ) : (
            <Text>Tipo de cambio de referencia: ${model.totals.fx_rate_applied} MXN/USD</Text>
          )}
        </View>

        <View style={styles.tableHeader}>
          <Text style={{ width: "6%" }}>#</Text>
          <Text style={{ width: "16%" }}>Código</Text>
          <Text style={{ width: "28%" }}>Descripción</Text>
          <Text style={{ width: "8%" }}>Cant.</Text>
          <Text style={{ width: "10%" }}>U.M.</Text>
          <Text style={{ width: "14%" }}>P. Neto</Text>
          <Text style={{ width: "18%" }}>Importe</Text>
        </View>
        {model.lines
          .filter((line) => line.status_override !== "DISCARDED")
          .map((line) => (
          <View key={line.id} style={styles.row} wrap={false}>
            <Text style={{ width: "6%" }}>{line.line_number}</Text>
            <Text style={{ width: "16%" }}>{line.sku?.erp_code ?? "—"}</Text>
            <Text style={{ width: "28%" }}>
              {line.sku?.raw_description ?? line.raw_text}
              {requiresNomDisclaimer(line)
                ? line.match_type === "MANUAL"
                  ? " · Cambio de marca"
                  : " · Equivalente"
                : ""}
              {line.status_override === "POR_COTIZAR" ? " · Por cotizar / Pendiente" : ""}
              {line.conversion_formula ? ` · ${line.conversion_formula}` : ""}
            </Text>
            <Text style={{ width: "8%" }}>{line.status_override === "POR_COTIZAR" ? "—" : String(line.quoted_qty)}</Text>
            <Text style={{ width: "10%" }}>{line.quoted_uom}</Text>
            <Text style={{ width: "14%" }}>
              {line.status_override === "POR_COTIZAR" ? "—" : formatMxn(line.unit_net_price, model.quote.currency)}
            </Text>
            <Text style={{ width: "18%" }}>
              {line.status_override === "POR_COTIZAR" ? "Pendiente" : formatMxn(line.line_total, model.quote.currency)}
            </Text>
          </View>
        ))}

        <View style={styles.totals}>
          <View style={styles.totalLine}>
            <Text>Subtotal</Text>
            <Text>{formatMxn(model.totals.subtotal, model.quote.currency)}</Text>
          </View>
          <View style={styles.totalLine}>
            <Text>IVA (16%)</Text>
            <Text>{formatMxn(model.totals.iva_amount, model.quote.currency)}</Text>
          </View>
          <View style={styles.totalLine}>
            <Text style={{ fontFamily: "Helvetica-Bold" }}>Total</Text>
            <Text style={{ fontFamily: "Helvetica-Bold" }}>
              {formatMxn(model.totals.grand_total, model.quote.currency)}
            </Text>
          </View>
        </View>

        <Text style={styles.letra}>{importeConLetra(model.totals.grand_total, model.quote.currency)}</Text>

        {hasCopper ? <Text style={styles.footnote}>{COPPER_VALIDITY_DISCLAIMER}</Text> : null}
        {hasEquivalent ? <Text style={styles.footnote}>{NOM_EQUIVALENT_DISCLAIMER}</Text> : null}
        <Text style={styles.footnote}>{CFDI_NOTICE}</Text>
      </Page>
    </Document>
  );
}
