import "./register-pdfkit-standard-fonts";
import React from "react";
import { Document, Image, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { CanonicalCustomerRecord, Distributor, Quote } from "@voltquote/schema";
import { CFDI_NOTICE, COPPER_VALIDITY_DISCLAIMER, NOM_EQUIVALENT_DISCLAIMER } from "../approval-gates";
import type { BankAccount, DistributorProfile, Salesperson } from "../distributor-profile";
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
import type { QuoteTotalsView, WorkspaceQuoteLine } from "../types";

const styles = StyleSheet.create({
  page: { padding: 36, paddingBottom: 48, fontSize: 9, fontFamily: "Helvetica", color: "#111827" },
  bold: { fontFamily: "Helvetica-Bold" },
  header: { flexDirection: "row", justifyContent: "space-between", marginBottom: 12 },
  issuer: { flexDirection: "row", width: "62%" },
  logo: { width: 84, height: 56, objectFit: "contain", objectPosition: "left top", marginRight: 10 },
  fill: { flexGrow: 1, flexBasis: 0 },
  title: { fontSize: 14, fontFamily: "Helvetica-Bold", marginBottom: 3 },
  folioBox: { width: "34%", alignItems: "flex-end" },
  muted: { color: "#4b5563", marginBottom: 2 },
  parties: {
    flexDirection: "row",
    borderTop: "0.5 solid #d1d5db",
    borderBottom: "0.5 solid #d1d5db",
    paddingVertical: 7,
    marginBottom: 10,
  },
  party: { flexGrow: 1, flexBasis: 0, paddingRight: 10 },
  label: { fontSize: 7.5, color: "#6b7280", marginBottom: 2 },
  currency: { color: "#4b5563", marginBottom: 6 },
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
  number: { width: "5%" },
  code: { width: "17%", paddingRight: 4 },
  description: { width: "34%", paddingRight: 6 },
  qty: { width: "8%", textAlign: "right" },
  uom: { width: "10%", paddingLeft: 6 },
  money: { width: "13%", textAlign: "right" },
  totals: { marginTop: 12, alignSelf: "flex-end", width: 220 },
  totalLine: { flexDirection: "row", justifyContent: "space-between", marginBottom: 3 },
  grandTotal: {
    flexDirection: "row",
    justifyContent: "space-between",
    fontFamily: "Helvetica-Bold",
    fontSize: 11,
  },
  letra: { marginTop: 8, fontFamily: "Helvetica-Bold" },
  section: { marginTop: 10 },
  footnote: { marginTop: 8, fontSize: 8, color: "#374151" },
  pageNumber: {
    position: "absolute",
    bottom: 24,
    left: 36,
    right: 36,
    textAlign: "right",
    fontSize: 8,
    color: "#6b7280",
  },
});

export interface QuotePdfModel {
  distributor: Pick<Distributor, "legal_name" | "rfc">;
  profile: DistributorProfile | null;
  salesperson: Salesperson | null;
  customer: CanonicalCustomerRecord | null;
  projectName: string | null;
  quote: Quote;
  totals: QuoteTotalsView;
  lines: WorkspaceQuoteLine[];
  issuedAt: string;
}

export function fxNote(model: QuotePdfModel): string {
  const applied = model.lines.some((line) => line.flags.includes("USD_FX_APPLIED"));
  return `Tipo de cambio ${applied ? "aplicado" : "de referencia"}: $${model.totals.fx_rate_applied} MXN/USD`;
}

export function bankAccountText(account: BankAccount): string {
  return [
    account.bank,
    account.holder,
    account.account_number ? `Cuenta ${account.account_number}` : null,
    account.clabe ? `CLABE ${account.clabe}` : null,
    account.currency,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Keeps brands and models whole; only a word too long for the column may break. */
function splitLongWords(word: string): string[] {
  return word.length <= 24 ? [word] : (word.match(/.{1,24}/gu) ?? [word]);
}

export function QuotePdfDocument({ model }: { model: QuotePdfModel }) {
  const { currency } = model.quote;
  const { customer, profile, projectName, salesperson } = model;
  const contact = [profile?.phone ? `Tel. ${profile.phone}` : null, profile?.email].filter(Boolean).join(" · ");
  const terms = creditTerms(customer);

  return (
    <Document title={`Cotización ${model.quote.folio}`} author={profile?.trade_name ?? model.distributor.legal_name}>
      <Page size="LETTER" style={styles.page}>
        <View style={styles.header}>
          <View style={styles.issuer}>
            {profile?.logo_base64 ? <Image style={styles.logo} src={profile.logo_base64} /> : null}
            <View style={styles.fill}>
              <Text style={styles.title}>{profile?.trade_name ?? model.distributor.legal_name}</Text>
              {profile?.trade_name ? <Text style={styles.muted}>{model.distributor.legal_name}</Text> : null}
              <Text style={styles.muted}>RFC {model.distributor.rfc}</Text>
              {profile?.address ? <Text style={styles.muted}>{profile.address}</Text> : null}
              {contact ? <Text style={styles.muted}>{contact}</Text> : null}
            </View>
          </View>
          <View style={styles.folioBox}>
            <Text style={styles.title}>COTIZACIÓN</Text>
            <Text style={styles.bold}>Folio {model.quote.folio}</Text>
            <Text style={styles.muted}>Emisión: {model.issuedAt}</Text>
            <Text style={styles.muted}>Vigencia: {formatDateEsMx(model.quote.valid_until)}</Text>
          </View>
        </View>

        {customer || projectName || salesperson ? (
          <View style={styles.parties}>
            {customer ? (
              <View style={styles.party}>
                <Text style={styles.label}>Cliente</Text>
                <Text style={styles.bold}>{customer.legal_name}</Text>
                {customer.rfc ? <Text style={styles.muted}>RFC {customer.rfc}</Text> : null}
                {terms ? <Text style={styles.muted}>{terms}</Text> : null}
              </View>
            ) : null}
            {projectName ? (
              <View style={styles.party}>
                <Text style={styles.label}>Obra / Proyecto</Text>
                <Text>{projectName}</Text>
              </View>
            ) : null}
            {salesperson ? (
              <View style={styles.party}>
                <Text style={styles.label}>Atendido por</Text>
                <Text>{salesperson.name}</Text>
                {salesperson.phone ? <Text style={styles.muted}>Tel. {salesperson.phone}</Text> : null}
                <Text style={styles.muted}>{salesperson.email}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <Text style={styles.currency}>
          Moneda: {currency} · {fxNote(model)}
        </Text>

        <View>
          <View style={styles.tableHeader} fixed>
            <Text style={styles.number}>#</Text>
            <Text style={styles.code}>Código</Text>
            <Text style={styles.description}>Descripción</Text>
            <Text style={styles.qty}>Cant.</Text>
            <Text style={styles.uom}>U.M.</Text>
            <Text style={styles.money}>P. Neto</Text>
            <Text style={styles.money}>Importe</Text>
          </View>
          {model.lines
            .filter((line) => line.status_override !== "DISCARDED")
            .map((line) => {
              const pending = unpricedLabel(line);
              const label = substitutionLabel(line);
              const delivery = deliveryLabel(line);
              return (
                <View key={line.id} style={styles.row} wrap={false}>
                  <Text style={styles.number}>{line.line_number}</Text>
                  <Text style={styles.code}>{lineCode(line) ?? "—"}</Text>
                  <Text style={styles.description} hyphenationCallback={splitLongWords}>
                    {lineDescription(line)}
                    {label ? ` · ${label}` : ""}
                    {pending ? ` · ${pending}` : ""}
                    {line.conversion_formula ? ` · ${line.conversion_formula}` : ""}
                    {delivery ? ` · ${delivery}` : ""}
                  </Text>
                  <Text style={styles.qty}>{pending ? "—" : line.pack_display ?? formatQty(line.quoted_qty)}</Text>
                  <Text style={styles.uom}>{pending ? line.quoted_uom : line.pack_display ? "" : line.quoted_uom}</Text>
                  <Text style={styles.money}>{pending ? "—" : formatMxn(line.unit_net_price, currency)}</Text>
                  <Text style={styles.money}>{pending ? (isNotCarriedLine(line) ? "—" : "Pendiente") : formatMxn(line.line_total, currency)}</Text>
                </View>
              );
            })}
        </View>

        <View wrap={false}>
          <View style={styles.totals}>
            <View style={styles.totalLine}>
              <Text>Subtotal</Text>
              <Text>{formatMxn(model.totals.subtotal, currency)}</Text>
            </View>
            <View style={styles.totalLine}>
              <Text>IVA (16%)</Text>
              <Text>{formatMxn(model.totals.iva_amount, currency)}</Text>
            </View>
            <View style={styles.grandTotal}>
              <Text>Total {currency}</Text>
              <Text>{formatMxn(model.totals.grand_total, currency)}</Text>
            </View>
          </View>
          <Text style={styles.letra}>{importeConLetra(model.totals.grand_total, currency)}</Text>
        </View>

        {profile?.delivery_time ? (
          <View style={styles.section} wrap={false}>
            <Text style={styles.bold}>Tiempo de entrega</Text>
            <Text>{profile.delivery_time}</Text>
          </View>
        ) : null}
        {profile?.bank_accounts.length ? (
          <View style={styles.section} wrap={false}>
            <Text style={styles.bold}>Datos bancarios</Text>
            {profile.bank_accounts.map((account, index) => (
              <Text key={index}>{bankAccountText(account)}</Text>
            ))}
          </View>
        ) : null}

        {model.totals.has_copper_indexed_lines ? (
          <Text style={styles.footnote}>{COPPER_VALIDITY_DISCLAIMER}</Text>
        ) : null}
        {model.totals.has_equivalent_lines ? <Text style={styles.footnote}>{NOM_EQUIVALENT_DISCLAIMER}</Text> : null}
        <Text style={styles.footnote}>{CFDI_NOTICE}</Text>

        <Text
          style={styles.pageNumber}
          fixed
          render={({ pageNumber, totalPages }) => `${model.quote.folio} · Página ${pageNumber} de ${totalPages}`}
        />
      </Page>
    </Document>
  );
}
