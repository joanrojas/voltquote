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
                  type: "image",
                  image: { id: "media-parity", mime_type: "image/jpeg" },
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
