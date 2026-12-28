import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as whatsappPost } from "../../app/api/webhooks/whatsapp/route";
import { extractRawHandwrittenPhotoLines, extractRawVoiceNoteLines } from "@voltquote/ai-matching";
import { priceLine } from "@voltquote/pricing";
import { readDocumentIntake } from "../src/lib/inbound/document-intake";
import { setWhatsAppExtractors } from "../src/lib/inbound/whatsapp-parser";
import {
  parseVisionReaderPayload,
  setDocumentVisionExtractor,
  type ExtractedDocumentLine,
} from "../src/lib/inbound/vision-extractor";
import { createRfq, getWorkspace } from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import { resetAll, sandboxTenant } from "./helpers";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("foto paridad")]);
const WA_SECRET = "whatsapp-app-secret";
const WA_PHONE = "phone-sandbox-1";

const ORIGINAL_ENV = {
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
};

function restoreEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function line(patch: Partial<ExtractedDocumentLine> & { rawLine: string }): ExtractedDocumentLine {
  return { description: patch.rawLine, quantity: null, unit: null, confidence: 0.98, region: null, ...patch };
}

function stubVision(lines: ExtractedDocumentLine[]) {
  setDocumentVisionExtractor({ extract: async () => lines });
}

function whatsappSignature(body: string): string {
  return `sha256=${createHmac("sha256", WA_SECRET).update(body).digest("hex")}`;
}

function imagePayload(id: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: WA_PHONE },
              messages: [
                {
                  from: "5218100000000",
                  id,
                  type: "image" as const,
                  image: { id: "media-parity", mime_type: "image/jpeg" } as {
                    id: string;
                    mime_type: string;
                    caption?: string;
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

beforeEach(() => {
  resetAll();
  process.env.WHATSAPP_APP_SECRET = WA_SECRET;
  process.env.WHATSAPP_VERIFY_TOKEN = "whatsapp-verify-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = WA_PHONE;
});

afterEach(() => {
  restoreEnv("WHATSAPP_APP_SECRET", ORIGINAL_ENV.WHATSAPP_APP_SECRET);
  restoreEnv("WHATSAPP_VERIFY_TOKEN", ORIGINAL_ENV.WHATSAPP_VERIFY_TOKEN);
  restoreEnv("WHATSAPP_PHONE_NUMBER_ID", ORIGINAL_ENV.WHATSAPP_PHONE_NUMBER_ID);
  setDocumentVisionExtractor(null);
});

describe("WA-03 web and WhatsApp photo parity", () => {
  it("reads a {lines} gateway payload that previously failed WhatsApp as {text}", () => {
    const parsed = parseVisionReaderPayload({
      lines: [line({ rawLine: "3 pastillas QO de 20", quantity: 3 })],
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.rawLine).toBe("3 pastillas QO de 20");
  });

  it("rejects oversized {text} vision payloads through the same line caps", () => {
    expect(() => parseVisionReaderPayload({ text: "10 QO120\n".repeat(201) })).toThrow(/No pudimos leer la lista/);
    expect(() => parseVisionReaderPayload({ text: "x".repeat(501) })).toThrow(/No pudimos leer la lista/);
  });

  it("gives the same lines and reading_note checks for the same photo on web and WhatsApp", async () => {
    const visionLines = [
      line({ rawLine: "3 pastillas QO de 20", quantity: 8, confidence: 0.6 }),
    ];
    stubVision(visionLines);

    const webIntake = await readDocumentIntake({ name: "lista.jpg", buffer: JPEG });
    const tenant = await sandboxTenant();
    const web = await createRfq(
      tenant,
      { files: [{ name: "lista.jpg", mime: "image/jpeg", buffer: JPEG }], customer_erp_id: "CLI-0482" },
      "wa03-web-photo",
    );

    setWhatsAppExtractors({
      mediaFetcher: {
        async fetchMedia() {
          return { buffer: JPEG, mime: "image/jpeg" };
        },
      },
    });
    const body = JSON.stringify(imagePayload("wamid.PARITY1"));
    const response = await whatsappPost(
      new Request("http://voltquote.local/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": whatsappSignature(body) },
        body,
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { results: Array<{ rfq_id: string }> };
    const whatsapp = await getWorkspace(tenant, json.results[0]!.rfq_id);

    expect(webIntake.lines.map((item) => item.raw_text)).toEqual(whatsapp.rfq_lines.map((item) => item.raw_text));
    expect(web.quote_lines.map((item) => item.reading_note)).toEqual(whatsapp.quote_lines.map((item) => item.reading_note));
    expect(whatsapp.quote_lines[0]?.reading_note).toMatch(/cantidad puede ser|se lee con dificultad/);
    expect(whatsapp.quote_lines[0]?.traffic_light).not.toBe("GREEN");
    expect(whatsapp.source_preview.kind).toBe("DOCUMENT");
    expect(web.quote_lines[0]?.sku?.busbar_family).toBe("QO");
    expect(whatsapp.quote_lines[0]?.sku?.busbar_family).toBe("QO");
  });

  it("rejects WhatsApp image/PDF magic-byte spoofing", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n", "latin1");
    setWhatsAppExtractors({
      mediaFetcher: {
        async fetchMedia() {
          return { buffer: pdf, mime: "image/jpeg" };
        },
      },
    });
    const imageBody = JSON.stringify(imagePayload("wamid.SPOOFIMG"));
    const imageResponse = await whatsappPost(
      new Request("http://voltquote.local/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": whatsappSignature(imageBody) },
        body: imageBody,
      }),
    );
    expect(imageResponse.status).toBe(415);

    setWhatsAppExtractors({
      mediaFetcher: {
        async fetchMedia() {
          return { buffer: JPEG, mime: "application/pdf" };
        },
      },
    });
    const pdfPayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: WA_PHONE },
                messages: [
                  {
                    from: "5218100000000",
                    id: "wamid.SPOOFPDF",
                    type: "document",
                    document: { id: "media-pdf", mime_type: "application/pdf", filename: "lista.pdf" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const pdfBody = JSON.stringify(pdfPayload);
    const pdfResponse = await whatsappPost(
      new Request("http://voltquote.local/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": whatsappSignature(pdfBody) },
        body: pdfBody,
      }),
    );
    expect(pdfResponse.status).toBe(415);
  });

  it("keeps a WhatsApp photo caption on the quote and can add caption items", async () => {
    stubVision([line({ rawLine: "3 pastillas QO de 20", quantity: 3 })]);
    setWhatsAppExtractors({
      mediaFetcher: {
        async fetchMedia() {
          return { buffer: JPEG, mime: "image/jpeg" };
        },
      },
    });
    const payload = imagePayload("wamid.CAPTION1");
    payload.entry[0]!.changes[0]!.value.messages[0]!.image = {
      id: "media-parity",
      mime_type: "image/jpeg",
      caption: "Urgente obra Apodaca, agrega 5 rollos THW 12 negro",
    } as { id: string; mime_type: string; caption?: string };
    const body = JSON.stringify(payload);
    const response = await whatsappPost(
      new Request("http://voltquote.local/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": whatsappSignature(body) },
        body,
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { results: Array<{ rfq_id: string }> };
    const workspace = await getWorkspace(await sandboxTenant(), json.results[0]!.rfq_id);
    expect(workspace.source_preview.warnings?.join("\n")).toMatch(/Urgente obra Apodaca/);
    expect(workspace.rfq_lines.some((item) => /5 rollos THW 12 negro/i.test(item.raw_text))).toBe(true);
    expect(workspace.rfq_lines.some((item) => /pastillas QO/i.test(item.raw_text))).toBe(true);
  });

  it("keeps a WhatsApp PDF caption on the quote", async () => {
    const stream = "BT /F1 12 Tf 72 720 Td (3 pastillas QO de 20) Tj ET";
    const pdf = Buffer.from(
      `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream\nendobj\n5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`,
      "latin1",
    );
    setWhatsAppExtractors({
      mediaFetcher: {
        async fetchMedia() {
          return { buffer: pdf, mime: "application/pdf" };
        },
      },
    });
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: WA_PHONE },
                messages: [
                  {
                    from: "5218100000000",
                    id: "wamid.CAPTIONPDF",
                    type: "document",
                    document: {
                      id: "media-pdf",
                      mime_type: "application/pdf",
                      filename: "lista.pdf",
                      caption: "Entregar en obra Apodaca",
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const body = JSON.stringify(payload);
    const response = await whatsappPost(
      new Request("http://voltquote.local/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": whatsappSignature(body) },
        body,
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { results: Array<{ rfq_id: string }> };
    const workspace = await getWorkspace(await sandboxTenant(), json.results[0]!.rfq_id);
    expect(workspace.source_preview.warnings?.join("\n")).toMatch(/Entregar en obra Apodaca/);
    expect(workspace.rfq_lines.some((item) => /pastillas QO/i.test(item.raw_text))).toBe(true);
  });

  it("prices extracted WhatsApp voice qty through packages/pricing", async () => {
    const [raw] = extractRawVoiceNoteLines("3 pastillas QO de 20");
    expect(raw).toMatchObject({ qty: "3", description: expect.stringMatching(/QO de 20/) });
    const [photo] = extractRawHandwrittenPhotoLines("3 pzs pastilla QO120 SQD");
    expect(photo?.qty).toBe("3");

    setWhatsAppExtractors({
      mediaFetcher: {
        async fetchMedia() {
          return { buffer: Buffer.from("OggS-voice"), mime: "audio/ogg" };
        },
      },
      audioTranscriber: {
        async transcribe() {
          return "3 pastillas QO de 20";
        },
      },
    });
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: WA_PHONE },
                messages: [
                  {
                    from: "5218100000000",
                    id: "wamid.VOICEPRICE",
                    type: "audio",
                    audio: { id: "media-voice", mime_type: "audio/ogg", voice: true },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const body = JSON.stringify(payload);
    const response = await whatsappPost(
      new Request("http://voltquote.local/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": whatsappSignature(body) },
        body,
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { results: Array<{ rfq_id: string }> };
    const tenant = await sandboxTenant();
    const workspace = await getWorkspace(tenant, json.results[0]!.rfq_id);
    const quoteLine = workspace.quote_lines[0]!;
    expect(quoteLine.requested_qty).toBe(3);

    const catalog = await loadSandboxCatalog();
    const sku = catalog.skus.find((item) => item.erp_sku_id === quoteLine.matched_sku_id);
    const price = catalog.prices.find((item) => item.erp_sku_id === quoteLine.matched_sku_id);
    expect(sku && price).toBeTruthy();
    const priced = priceLine(
      {
        sku: sku!,
        price: price!,
        customer: catalog.customers.find((item) => item.erp_customer_id === "CLI-0482") ?? catalog.customers[0]!,
        stock: catalog.stock.filter((item) => item.erp_sku_id === sku!.erp_sku_id),
        requested_qty: 3,
        requested_uom: quoteLine.requested_uom,
      },
      { fx_usd_mxn: 17.5 },
    );
    expect(priced.requested_qty).toBe(3);
    expect(priced.line_subtotal).toBeGreaterThan(0);
  });
});
