import { deflateSync, inflateSync } from "node:zlib";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DISTRIBUTOR_PROFILES_ENV,
  MAX_LOGO_BYTES,
  decodeLogo,
  loadDistributorProfile,
  salespersonFor,
} from "../src/lib/distributor-profile";
import { formatMxn } from "../src/lib/money";
import { renderApprovedQuotePdf } from "../src/lib/pdf/render-quote-pdf";
import { renderSimpleQuotePdf } from "../src/lib/pdf/simple-pdf";
import { creditTerms } from "../src/lib/quote-output";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { TENANT_B_ID, type RfqWorkspaceResponse } from "../src/lib/types";
import { WHATSAPP_MAX_LINES, buildWhatsAppSummary } from "../src/lib/whatsapp-summary";
import { resetAll, sandboxTenant } from "./helpers";

const INTERNAL_TEXT =
  /VoltQuote|PDF pendiente|aprueba|excepciones|descarga|copia|autom[aá]tic|margen|costo|segmento|TABLERISTA|CONTRATISTA|MOSTRADOR|ELECTRICISTA|INDUSTRIAL_MRO|RFQ|undefined|null|NaN|STALE_COPPER|UOM_|LOW_STOCK/i;

function pngChunk(type: string, body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
}

function png(width: number, height: number, pixels?: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", pixels ?? deflateSync(Buffer.alloc((width * 3 + 1) * height))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const PROFILE = {
  trade_name: "Eléctrica Prueba",
  phone: "+52 81 5555 0100",
  email: "ventas@prueba.example",
  address: "Calle Ejemplo 100, Apodaca, N.L.",
  delivery_time: "24 a 48 horas en zona metropolitana",
  bank_accounts: [
    { bank: "Banco Ejemplo", holder: "Prueba SA de CV", clabe: "032180000118359719", currency: "MXN" },
  ],
  salespeople: [{ email: "Ventas@Norte.demo", name: "Alex Prueba", phone: "81 5555 0101" }],
  logo_base64: png(40, 20).toString("base64"),
};

function envWith(profile: unknown, id = SANDBOX_DISTRIBUTOR_ID): NodeJS.ProcessEnv {
  return { [DISTRIBUTOR_PROFILES_ENV]: JSON.stringify({ [id]: profile }) } as unknown as NodeJS.ProcessEnv;
}

/** Joins the kerned glyph runs of each text operator so words can be searched. */
function pdfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  const out: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(match[1]!, "latin1")).toString("latin1");
    } catch {
      continue;
    }
    for (const operator of content.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      const hex = [...operator[1]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((run) => run[1]).join("");
      out.push(Buffer.from(hex, "hex").toString("latin1"));
    }
  }
  return out.join(" ").replace(/\s+/g, " ");
}

async function approvedQuote(key: string, text: string, extra: Record<string, unknown> = {}) {
  const tenant = await sandboxTenant();
  const created = await createRfq(tenant, { pasted_text: text, customer_erp_id: "CLI-0482", ...extra }, `${key}-rfq`);
  let workspace: RfqWorkspaceResponse = created;
  for (const { id } of created.quote_lines) {
    const line = workspace.quote_lines.find((entry) => entry.id === id)!;
    const patches = [
      line.flags.includes("UOM_CONVERTED") && { confirm_uom: true },
      line.flags.includes("STALE_COPPER") && { confirm_stale_copper: true },
      line.traffic_light === "RED" && { status_override: "POR_COTIZAR" as const },
    ].filter((patch) => patch !== false);
    for (const patch of patches) {
      await patchQuoteLine(tenant, created.rfq.id, id, {
        expected_quote_version: workspace.quote.version,
        ...patch,
      });
      workspace = await getWorkspace(tenant, created.rfq.id);
    }
  }
  const approved = await approveQuote(tenant, created.rfq.id, workspace.quote.version, `${key}-approve`);
  return { tenant, rfqId: created.rfq.id, workspace: approved as RfqWorkspaceResponse };
}

function summaryOf(workspace: RfqWorkspaceResponse, overrides: Partial<Parameters<typeof buildWhatsAppSummary>[0]> = {}) {
  return buildWhatsAppSummary({
    folio: workspace.quote.folio,
    distributorName: workspace.distributor.legal_name,
    customerName: workspace.customer?.legal_name ?? "Cliente",
    projectName: null,
    quote: workspace.quote,
    totals: workspace.totals,
    lines: workspace.quote_lines,
    ...overrides,
  });
}

beforeEach(() => {
  resetAll();
  vi.stubEnv(DISTRIBUTOR_PROFILES_ENV, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("WhatsApp text for the buyer", () => {
  it("lists each line with server amounts and never carries internal text", async () => {
    const { workspace } = await approvedQuote("wa-lines", "3 pastillas QO 1P 20A\nxyzsku-desconocido-999");
    const text = workspace.whatsapp_summary!;
    const priced = workspace.quote_lines[0]!;
    expect(text).toContain(`1. ${priced.quoted_qty} ${priced.quoted_uom} · ${priced.sku!.raw_description.slice(0, 40)}`);
    expect(text).toContain(formatMxn(priced.line_total));
    expect(text).toContain("xyzsku-desconocido-999: por cotizar");
    expect(text).toContain(`Subtotal: ${formatMxn(workspace.totals.subtotal)}`);
    expect(text).toContain(`IVA (16%): ${formatMxn(workspace.totals.iva_amount)}`);
    expect(text).toContain(`*Total: ${formatMxn(workspace.totals.grand_total)}*`);
    expect(text).toContain("Moneda: MXN");
    expect(text).toMatch(/Vigencia: \d+ de \p{L}+ de \d{4}/u);
    expect(text).not.toMatch(INTERNAL_TEXT);
    expect(text).not.toContain("BORRADOR");
  });

  it("never shows the internal intake title as the buyer's project", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" }, "wa-title");
    expect(created.title).toBe("Solicitud web");
    expect(created.whatsapp_summary).not.toContain("Solicitud web");
    expect(created.whatsapp_summary).not.toContain("Obra / Proyecto");
  });

  it("marks an unapproved quote as a draft and never says the PDF is attached", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" }, "wa-draft");
    for (const quote of [
      created.quote,
      { ...created.quote, status: "APPROVED" as const, approved_by_user_id: null },
    ]) {
      const text = summaryOf(created, { quote, pdfAttached: true });
      expect(text).toContain("BORRADOR");
      expect(text).toContain("No es una cotización final");
      expect(text).not.toMatch(/Cotización COT-|Adjuntamos/);
      expect(text).not.toMatch(INTERNAL_TEXT);
    }
  });

  it("caps long quotes, skips discarded lines and keeps full totals", async () => {
    const { workspace } = await approvedQuote("wa-cap", "3 pastillas QO 1P 20A");
    const base = workspace.quote_lines[0]!;
    const lines = Array.from({ length: WHATSAPP_MAX_LINES + 4 }, (_, i) => ({
      ...base,
      id: `line-${i}`,
      line_number: i + 1,
      status_override: i === 0 ? ("DISCARDED" as const) : base.status_override,
    }));
    const text = summaryOf(workspace, { lines });
    expect(text.match(/^\d+\. /gm)).toHaveLength(WHATSAPP_MAX_LINES);
    expect(text).not.toMatch(/^1\. /m);
    expect(text).toContain("y 3 partidas más, ver PDF");
    expect(text).toContain(formatMxn(workspace.totals.grand_total));
  });
});

describe("PDF for the buyer", () => {
  it("renders cleanly without a profile and excludes segment, revision and placeholders", async () => {
    const { tenant, rfqId, workspace } = await approvedQuote("pdf-plain", "3 pastillas QO 1P 20A");
    expect(workspace.customer?.segment).toBeTruthy();
    const pdf = await renderApprovedQuotePdf(tenant, rfqId, "pdf-plain-export");
    expect(pdf.buffer.toString("latin1")).toContain("(react-pdf)");
    const text = pdfText(pdf.buffer);
    expect(text).toContain(workspace.quote.folio);
    expect(text).toContain(formatMxn(workspace.totals.grand_total));
    expect(text).not.toContain(workspace.customer!.segment);
    expect(text).not.toMatch(/ v\d+ /);
    expect(text).not.toMatch(
      /undefined|null|por confirmar|Atendido por|Datos bancarios|Tiempo de entrega|Obra \/ Proyecto|Tel\./i,
    );
  });

  it("prints every configured field and the real project", async () => {
    vi.stubEnv(DISTRIBUTOR_PROFILES_ENV, envWith(PROFILE)[DISTRIBUTOR_PROFILES_ENV]!);
    const { tenant, rfqId } = await approvedQuote("pdf-full", "3 pastillas QO 1P 20A", {
      project_name: "Nave Apodaca",
    });
    const pdf = await renderApprovedQuotePdf(tenant, rfqId, "pdf-full-export");
    const text = pdfText(pdf.buffer);
    for (const expected of [
      PROFILE.trade_name,
      PROFILE.phone,
      PROFILE.email,
      PROFILE.address,
      PROFILE.delivery_time,
      PROFILE.bank_accounts[0]!.clabe,
      "Banco Ejemplo",
      "Alex Prueba",
      "81 5555 0101",
      "Nave Apodaca",
    ]) {
      expect(text).toContain(expected);
    }
    expect(pdf.buffer.toString("latin1")).toContain("/Subtype /Image");
  });

  it("prints the delivery time of an out-of-stock line next to its price", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "5 pastillas Eaton BR120", customer_erp_id: "CLI-0482" },
      "pdf-delivery-rfq",
    );
    const line = created.quote_lines[0]!;
    const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      delivery_time: "Sobre pedido, 3 a 5 días hábiles",
    });
    await approveQuote(tenant, created.rfq.id, patched.quote_version, "pdf-delivery-approve");
    const pdf = await renderApprovedQuotePdf(tenant, created.rfq.id, "pdf-delivery-export");
    expect(pdf.buffer.toString("latin1")).toContain("(react-pdf)");
    const text = pdfText(pdf.buffer);
    expect(text).toContain("Entrega: Sobre pedido, 3 a 5 días hábiles");
    expect(text).toContain(formatMxn(line.line_total));
    expect(pdf.whatsapp_summary).toContain("Entrega: Sobre pedido, 3 a 5 días hábiles");
  });

  it("keeps the fallback PDF to the same buyer fields", async () => {
    const { workspace } = await approvedQuote("pdf-simple", "3 pastillas QO 1P 20A");
    const profile = loadDistributorProfile(SANDBOX_DISTRIBUTOR_ID, envWith(PROFILE));
    const model = {
      distributor: workspace.distributor,
      profile,
      salesperson: salespersonFor(profile, "ventas@norte.demo"),
      customer: { ...workspace.customer!, segment: "TABLERISTA" },
      projectName: "Nave Apodaca",
      quote: workspace.quote,
      totals: workspace.totals,
      lines: workspace.quote_lines,
      issuedAt: "22 de diciembre de 2026",
    };
    const full = renderSimpleQuotePdf(model).toString("latin1");
    for (const expected of ["Electrica Prueba", "Alex Prueba", "Nave Apodaca", "032180000118359719", "24 a 48 horas"]) {
      expect(full).toContain(expected);
    }
    expect(full).not.toContain("TABLERISTA");
    const plain = renderSimpleQuotePdf({ ...model, profile: null, salesperson: null, projectName: null }).toString("latin1");
    expect(plain).not.toMatch(/undefined|null|Datos bancarios|Atendido por|Tiempo de entrega/);
  });

  it("prints credit terms only while the credit is active", async () => {
    const { workspace } = await approvedQuote("pdf-credit", "3 pastillas QO 1P 20A");
    const customer = { ...workspace.customer!, payment_terms_days: 30, credit_status: "ACTIVE" };
    expect(creditTerms(customer)).toBe("Crédito 30 días");
    expect(creditTerms({ ...customer, credit_status: "HOLD" })).toBeNull();
    expect(creditTerms({ ...customer, payment_terms_days: 0 })).toBeNull();
    expect(creditTerms(null)).toBeNull();
  });
});

describe("distributor profile config", () => {
  it("is optional and never leaks another tenant's profile", () => {
    expect(loadDistributorProfile(SANDBOX_DISTRIBUTOR_ID, {} as NodeJS.ProcessEnv)).toBeNull();
    expect(loadDistributorProfile(SANDBOX_DISTRIBUTOR_ID, envWith(PROFILE, TENANT_B_ID))).toBeNull();
    expect(loadDistributorProfile("constructor", envWith(PROFILE))).toBeNull();
  });

  it.each([
    ["phone", { phone: "llámame" }],
    ["bank_accounts.0.clabe", { bank_accounts: [{ ...PROFILE.bank_accounts[0], clabe: "032180000118359710" }] }],
    ["perfil tiene campos desconocidos", { logo_url: "https://example.com/logo.png" }],
    ["logo_base64", { logo_base64: "https://example.com/logo.png" }],
  ])("rejects an invalid %s without echoing its value", (field, profile) => {
    try {
      loadDistributorProfile(SANDBOX_DISTRIBUTOR_ID, envWith(profile));
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ status: 500, code: "DISTRIBUTOR_PROFILE_INVALID" });
      const { message } = error as Error;
      expect(message).toContain(field);
      expect(message).not.toMatch(/llámame|032180000118359710|example\.com/);
    }
  });

  it("accepts only small, well-formed PNG or JPEG logos", () => {
    const accepts = (data: Buffer) => decodeLogo(data.toString("base64"))?.format ?? null;
    const jpeg = Buffer.from("ffd8ffc0001108001400280301110002110003110affd9".replace("0affd9", "00ffd9"), "hex");
    expect(accepts(png(40, 20))).toBe("png");
    expect(accepts(jpeg)).toBe("jpg");
    expect(accepts(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(accepts(Buffer.from("GIF89a"))).toBeNull();
    expect(accepts(png(5000, 5000, deflateSync(Buffer.alloc(10))))).toBeNull();
    expect(accepts(png(40, 20, deflateSync(Buffer.alloc(10))))).toBeNull();
    expect(accepts(png(40, 20, Buffer.from("damaged")))).toBeNull();
    expect(accepts(png(40, 20).subarray(0, 60))).toBeNull();
    expect(accepts(Buffer.concat([png(40, 20), Buffer.alloc(MAX_LOGO_BYTES)]))).toBeNull();
  });
});
