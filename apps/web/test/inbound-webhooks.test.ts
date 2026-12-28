import { createHmac } from "node:crypto";
import { deflateRawSync, deflateSync } from "node:zlib";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { priceLine } from "@voltquote/pricing";
import { POST as emailPost } from "../../app/api/webhooks/email/inbound/route";
import { GET as whatsappGet, POST as whatsappPost } from "../../app/api/webhooks/whatsapp/route";
import { parseInboundEmailPayload, extractInboundBom } from "../src/lib/inbound/email-parser";
import { extractPdfTextLayer, inspectZipArchive } from "../src/lib/inbound/limits";
import { resolveInboundDistributor } from "../src/lib/inbound/idempotency";
import {
  resetChannelRouteTable,
  resolveInboundWhatsAppDistributor,
  setChannelRouteTable,
  type ChannelRouteRecord,
} from "../src/lib/inbound/channel-routes";
import {
  GraphMediaFetcher,
  assertAllowedMetaMediaUrl,
  setWhatsAppExtractors,
} from "../src/lib/inbound/whatsapp-parser";
import { setDocumentVisionExtractor } from "../src/lib/inbound/vision-extractor";
import { createCustomer, UNASSIGNED_CUSTOMER } from "../src/lib/customer-service";
import { getWorkspace, listRfqs } from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import { sandboxNow } from "../src/lib/pricing-bridge";
import { MAX_UPLOAD_BYTES } from "../src/lib/upload-limits";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const POSTMARK_SECRET = "postmark-test-secret";
const RESEND_SECRET_BYTES = Buffer.from("resend-test-secret-bytes");
const RESEND_SECRET = `whsec_${RESEND_SECRET_BYTES.toString("base64")}`;
const WA_SECRET = "whatsapp-app-secret";
const WA_VERIFY = "whatsapp-verify-token";
const WA_PHONE = "phone-sandbox-1";
const WA_PHONE_B = "phone-tenant-b";

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const ORIGINAL_ENV = {
  POSTMARK_WEBHOOK_SECRET: process.env.POSTMARK_WEBHOOK_SECRET,
  RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_PHONE_NUMBER_ID_TENANT_B: process.env.WHATSAPP_PHONE_NUMBER_ID_TENANT_B,
  WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
  INBOUND_DEFAULT_DISTRIBUTOR_ID: process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID,
  INBOUND_SENDER_ALLOWLIST: process.env.INBOUND_SENDER_ALLOWLIST,
};

function applyTestEnv() {
  process.env.POSTMARK_WEBHOOK_SECRET = POSTMARK_SECRET;
  process.env.RESEND_WEBHOOK_SECRET = RESEND_SECRET;
  process.env.WHATSAPP_APP_SECRET = WA_SECRET;
  process.env.WHATSAPP_VERIFY_TOKEN = WA_VERIFY;
  process.env.WHATSAPP_PHONE_NUMBER_ID = WA_PHONE;
  process.env.WHATSAPP_PHONE_NUMBER_ID_TENANT_B = WA_PHONE_B;
  delete process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID;
  delete process.env.INBOUND_SENDER_ALLOWLIST;
}

function postmarkSignature(body: string): string {
  return createHmac("sha256", POSTMARK_SECRET).update(body).digest("hex");
}

function svixHeaders(body: string, timestamp = Math.floor(Date.now() / 1000), id = "msg_test_1") {
  const signed = `${id}.${timestamp}.${body}`;
  const digest = createHmac("sha256", RESEND_SECRET_BYTES).update(signed).digest("base64");
  return {
    "svix-id": id,
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,${digest}`,
  };
}

function whatsappSignature(body: string): string {
  return `sha256=${createHmac("sha256", WA_SECRET).update(body).digest("hex")}`;
}

function jsonRequest(url: string, body: string, headers: Record<string, string>): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function postmarkPayload(overrides: Record<string, unknown> = {}) {
  return {
    From: "compras@cliente.mx",
    FromFull: { Email: "compras@cliente.mx" },
    To: "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
    OriginalRecipient: "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
    Subject: "RFQ obra",
    MessageID: "<rfq-1@cliente.mx>",
    TextBody: "3 pastillas QO de 20\n100 metros del cable 12 negro THW Condumex rollo 100m",
    HtmlBody: "",
    Headers: [
      { Name: "Message-ID", Value: "<rfq-1@cliente.mx>" },
      { Name: "In-Reply-To", Value: "" },
    ],
    Attachments: [],
    ...overrides,
  };
}

function whatsappTextPayload(overrides: Record<string, unknown> = {}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: WA_PHONE, display_phone_number: "5215550001111" },
              messages: [
                {
                  from: "5215550002222",
                  id: "wamid.TEXT1",
                  timestamp: "1710000000",
                  type: "text",
                  text: { body: "3 pastillas QO de 20" },
                  ...overrides,
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

async function bomXlsx(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("BOM");
  sheet.addRow(["Cantidad", "U.M.", "Descripcion"]);
  sheet.addRow([3, "PZA", "pastilla QO 20A"]);
  sheet.addRow([100, "M", "cable 12 negro THW Condumex"]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function simplePdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  return Buffer.from(`%PDF-1.4\n${objects.join("")}trailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
}

function flatePdf(text: string): Buffer {
  const stream = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, "latin1"));
  const header = Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n4 0 obj << /Filter /FlateDecode /Length ${stream.length} >> stream\n`,
    "latin1",
  );
  const footer = Buffer.from(
    `\nendstream\nendobj\n5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`,
    "latin1",
  );
  return Buffer.concat([header, stream, footer]);
}

function storedZip(name: string, data: Buffer, declaredUncompressed = data.byteLength): Buffer {
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(data.byteLength, 18);
  local.writeUInt32LE(data.byteLength, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const localFull = Buffer.concat([local, nameBuf, data]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(data.byteLength, 20);
  central.writeUInt32LE(declaredUncompressed, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  const centralFull = Buffer.concat([central, nameBuf]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralFull.length, 12);
  eocd.writeUInt32LE(localFull.length, 16);
  return Buffer.concat([localFull, centralFull, eocd]);
}

function forgedDeflateZip(uncompressed: Buffer, declaredUncompressed: number): Buffer {
  const name = Buffer.from("xl/workbook.xml");
  const compressed = deflateRawSync(uncompressed);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(declaredUncompressed, 22);
  local.writeUInt16LE(name.length, 26);
  const localFull = Buffer.concat([local, name, compressed]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(declaredUncompressed, 24);
  central.writeUInt16LE(name.length, 28);
  const centralFull = Buffer.concat([central, name]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralFull.length, 12);
  eocd.writeUInt32LE(localFull.length, 16);
  return Buffer.concat([localFull, centralFull, eocd]);
}

function zipBombBuffer(): Buffer {
  const name = Buffer.from("xl/workbook.xml");
  const compressed = deflateRawSync(Buffer.from("tiny"));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(50 * 1024 * 1024, 22);
  local.writeUInt16LE(name.length, 26);
  const localFull = Buffer.concat([local, name, compressed]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(50 * 1024 * 1024, 24);
  central.writeUInt16LE(name.length, 28);
  const centralFull = Buffer.concat([central, name]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralFull.length, 12);
  eocd.writeUInt32LE(localFull.length, 16);
  return Buffer.concat([localFull, centralFull, eocd]);
}

function whatsappRoute(overrides: Partial<ChannelRouteRecord> = {}): ChannelRouteRecord {
  return {
    id: "00000000-0000-4000-8000-00000000a101",
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    channel: "whatsapp",
    address_or_phone_id: WA_PHONE,
    active: true,
    ...overrides,
  };
}

function chunkedBytes(total: number, fill = 65): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const chunk = 64 * 1024;
      let sent = 0;
      while (sent < total) {
        const size = Math.min(chunk, total - sent);
        controller.enqueue(new Uint8Array(size).fill(fill));
        sent += size;
      }
      controller.close();
    },
  });
}

function mockGraphMedia(args: {
  mime: string;
  body: Buffer | ReadableStream<Uint8Array>;
  fileSize?: number;
  contentLength?: string | null;
  token?: string;
}) {
  const originalFetch = globalThis.fetch;
  const token = args.token ?? "graph-media-test-token";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("graph.facebook.com")) {
      return new Response(
        JSON.stringify({
          url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=sandbox",
          mime_type: args.mime,
          ...(args.fileSize !== undefined ? { file_size: args.fileSize } : {}),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("lookaside.fbsbx.com")) {
      const headers = new Headers({ "content-type": args.mime });
      if (args.contentLength) headers.set("content-length", args.contentLength);
      return new Response(args.body, { status: 200, headers });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return {
    token,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

describe("signed inbound email and WhatsApp webhooks", () => {
  beforeEach(() => {
    resetAll();
    resetChannelRouteTable();
    applyTestEnv();
  });

  afterEach(() => {
    resetChannelRouteTable();
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      restoreEnv(key, value);
    }
  });

  it("fails closed with 401 when the Postmark secret is missing", async () => {
    delete process.env.POSTMARK_WEBHOOK_SECRET;
    const body = JSON.stringify(postmarkPayload());
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": postmarkSignature(body),
      }),
    );
    expect(response.status).toBe(401);
    const envelope = (await response.json()) as { error?: { message?: string } };
    expect(envelope.error?.message).toMatch(/no configurado/i);
    expect(JSON.stringify(envelope)).not.toMatch(
      /POSTMARK_WEBHOOK_SECRET|RESEND_WEBHOOK_SECRET|WHATSAPP_APP_SECRET|WHATSAPP_VERIFY_TOKEN/,
    );
  });

  it("rejects an invalid Postmark HMAC with 401", async () => {
    const body = JSON.stringify(postmarkPayload());
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": "00".repeat(32),
      }),
    );
    expect(response.status).toBe(401);
  });

  it("accepts a valid Postmark payload and creates an EMAIL RFQ", async () => {
    const body = JSON.stringify(postmarkPayload());
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": postmarkSignature(body),
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { rfq_id: string; duplicate: boolean; channel: string };
    expect(json.duplicate).toBe(false);
    expect(json.channel).toBe("EMAIL");
    const tenant = await sandboxTenant();
    const workspace = await getWorkspace(tenant, json.rfq_id);
    expect(workspace.rfq.channel).toBe("EMAIL");
    expect(workspace.rfq_lines.length).toBeGreaterThan(0);
    expect(workspace.quote.iva_amount).toBeGreaterThan(0);
  });

  it("accepts a Resend/Svix signed payload", async () => {
    const payload = {
      type: "email.received",
      data: {
        from: "compras@cliente.mx",
        to: ["cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx"],
        subject: "RFQ",
        message_id: "<resend-1@cliente.mx>",
        text: "3 pastillas QO de 20",
        headers: { "In-Reply-To": "" },
        attachments: [],
      },
    };
    const body = JSON.stringify(payload);
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, svixHeaders(body)),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { channel: string; duplicate: boolean };
    expect(json.channel).toBe("EMAIL");
    expect(json.duplicate).toBe(false);
  });

  it("rejects a Resend signature outside the replay window", async () => {
    const payload = {
      type: "email.received",
      data: {
        from: "compras@cliente.mx",
        to: ["cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx"],
        message_id: "<resend-old@cliente.mx>",
        text: "3 pastillas QO de 20",
      },
    };
    const body = JSON.stringify(payload);
    const stale = Math.floor(Date.now() / 1000) - 1_000;
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, svixHeaders(body, stale)),
    );
    expect(response.status).toBe(401);
  });

  it("returns 200 duplicate:true for a repeated Message-ID", async () => {
    const body = JSON.stringify(postmarkPayload());
    const headers = { "x-postmark-signature": postmarkSignature(body) };
    const first = await emailPost(jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, headers));
    const firstJson = (await first.json()) as { rfq_id: string };
    const second = await emailPost(jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, headers));
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { duplicate: boolean; rfq_id: string };
    expect(secondJson.duplicate).toBe(true);
    expect(secondJson.rfq_id).toBe(firstJson.rfq_id);
  });

  it("links In-Reply-To to the original RFQ without creating a colliding tenant record", async () => {
    const firstBody = JSON.stringify(postmarkPayload());
    const first = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", firstBody, {
        "x-postmark-signature": postmarkSignature(firstBody),
      }),
    );
    const firstJson = (await first.json()) as { rfq_id: string };
    const reply = postmarkPayload({
      MessageID: "<rfq-2@cliente.mx>",
      Headers: [
        { Name: "Message-ID", Value: "<rfq-2@cliente.mx>" },
        { Name: "In-Reply-To", Value: "<rfq-1@cliente.mx>" },
      ],
    });
    const replyBody = JSON.stringify(reply);
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", replyBody, {
        "x-postmark-signature": postmarkSignature(replyBody),
      }),
    );
    const json = (await response.json()) as { thread_rfq_id: string | null; rfq_id: string };
    expect(json.thread_rfq_id).toBe(firstJson.rfq_id);
    expect(json.rfq_id).not.toBe(firstJson.rfq_id);
  });

  it("rejects inbound bodies over 5 MB even without Content-Length", async () => {
    const payload = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 65);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload);
        controller.close();
      },
    });
    const request = new Request("http://voltquote.local/api/webhooks/email/inbound", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();
    const response = await emailPost(request);
    expect(response.status).toBe(413);
  });

  it("rejects a zip-bomb spreadsheet before Excel expansion", async () => {
    expect(() => inspectZipArchive(zipBombBuffer())).toThrow(/expande|bomba|5 MB|límite/i);
    const bomb = zipBombBuffer().toString("base64");
    const payload = postmarkPayload({
      MessageID: "<bomb@cliente.mx>",
      TextBody: "",
      Attachments: [
        {
          Name: "bomba.xlsx",
          Content: bomb,
          ContentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      ],
    });
    const body = JSON.stringify(payload);
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": postmarkSignature(body),
      }),
    );
    expect(response.status).toBe(413);
  });

  it("extracts CSV, XLSX, TXT and PDF text-layer attachments into the matching pipeline", async () => {
    const xlsx = await bomXlsx();
    const parsed = parseInboundEmailPayload(
      postmarkPayload({
        TextBody: "",
        Attachments: [
          {
            Name: "lista.xlsx",
            Content: xlsx.toString("base64"),
            ContentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          },
        ],
      }),
    );
    const bom = await extractInboundBom(parsed);
    expect(bom.files[0]?.name).toBe("lista.xlsx");

    const pdfParsed = parseInboundEmailPayload(
      postmarkPayload({
        MessageID: "<pdf@cliente.mx>",
        TextBody: "",
        Attachments: [{ Name: "lista.pdf", Content: simplePdf("3 pastillas QO de 20").toString("base64"), ContentType: "application/pdf" }],
      }),
    );
    const pdfBom = await extractInboundBom(pdfParsed);
    expect(pdfBom.files[0]?.text).toContain("pastillas QO");

    const flateText = extractPdfTextLayer(flatePdf("3 pastillas QO de 20"));
    expect(flateText).toContain("pastillas QO");
  });

  it("maps recipient aliases and fails closed when the tenant is unmapped", async () => {
    await expect(
      resolveInboundDistributor({
        recipients: ["cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx"],
      }),
    ).resolves.toBe(SANDBOX_DISTRIBUTOR_ID);
    await expect(
      resolveInboundDistributor({
        recipients: ["cotizaciones+otro-tenant-demo@inbound.voltquote.mx"],
      }),
    ).resolves.toBe(TENANT_B_ID);
    await expect(resolveInboundDistributor({ recipients: ["nadie@example.com"] })).rejects.toMatchObject({
      status: 404,
      code: "TENANT_UNMAPPED",
    });
  });

  it("keeps tenant B inbound RFQs out of the sandbox inbox", async () => {
    const payload = postmarkPayload({
      To: "cotizaciones+otro-tenant-demo@inbound.voltquote.mx",
      OriginalRecipient: "cotizaciones+otro-tenant-demo@inbound.voltquote.mx",
      MessageID: "<tenant-b@cliente.mx>",
    });
    const body = JSON.stringify(payload);
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": postmarkSignature(body),
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { rfq_id: string };
    const sandboxItems = await listRfqs(await sandboxTenant(), { channel: "EMAIL" });
    expect(sandboxItems.some((item) => item.rfq.id === json.rfq_id)).toBe(false);
    const tenantBItems = await listRfqs(tenantB(), { channel: "EMAIL" });
    expect(tenantBItems.some((item) => item.rfq.id === json.rfq_id)).toBe(true);
  });

  it("verifies the Meta GET challenge in constant time and rejects a bad token", async () => {
    const ok = await whatsappGet(
      new Request(
        `http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WA_VERIFY}&hub.challenge=abc123`,
      ),
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("abc123");

    const bad = await whatsappGet(
      new Request(
        "http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123",
      ),
    );
    expect(bad.status).toBe(403);

    const invalidQuery = await whatsappGet(
      new Request("http://voltquote.local/api/webhooks/whatsapp?hub.mode=unsubscribe&hub.verify_token=x"),
    );
    expect(invalidQuery.status).toBe(400);
    const invalidJson = (await invalidQuery.json()) as { error?: { code?: string; message?: string } };
    expect(invalidJson.error?.code).toBe("VALIDATION_ERROR");
    expect(invalidJson.error?.message).toMatch(/verificación de WhatsApp inválida/i);
  });

  it("fails closed on missing or invalid WhatsApp POST signatures", async () => {
    const body = JSON.stringify(whatsappTextPayload());
    const missing = await whatsappPost(jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {}));
    expect(missing.status).toBe(401);
    const invalid = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
        "x-hub-signature-256": `sha256=${"ab".repeat(32)}`,
      }),
    );
    expect(invalid.status).toBe(401);
  });

  it("creates a WHATSAPP RFQ from a signed text payload and deduplicates message.id", async () => {
    const body = JSON.stringify(whatsappTextPayload());
    const headers = { "x-hub-signature-256": whatsappSignature(body) };
    const first = await whatsappPost(jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, headers));
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { results: Array<{ rfq_id: string; duplicate: boolean }> };
    expect(firstJson.results[0]?.duplicate).toBe(false);
    const tenant = await sandboxTenant();
    const workspace = await getWorkspace(tenant, firstJson.results[0]!.rfq_id);
    expect(workspace.rfq.channel).toBe("WHATSAPP");

    const second = await whatsappPost(jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, headers));
    const secondJson = (await second.json()) as { results: Array<{ duplicate: boolean; rfq_id: string }> };
    expect(secondJson.results[0]?.duplicate).toBe(true);
    expect(secondJson.results[0]?.rfq_id).toBe(firstJson.results[0]?.rfq_id);
  });

  it("transcribes voice notes and extracts handwritten photos through injected hooks only", async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("foto de prueba")]);
    setWhatsAppExtractors({
      mediaFetcher: {
        async fetchMedia(mediaId: string) {
          return { buffer: mediaId.includes("img") ? jpeg : Buffer.from(`media:${mediaId}`), mime: mediaId.includes("img") ? "image/jpeg" : "audio/ogg" };
        },
      },
      audioTranscriber: {
        async transcribe() {
          return "3 pastillas QO de 20";
        },
      },
    });
    setDocumentVisionExtractor({
      async extract() {
        return [
          {
            description: "cable 12 THW Condumex",
            quantity: 100,
            unit: "metros",
            rawLine: "100 metros cable 12 THW Condumex",
            confidence: 0.98,
            region: null,
          },
        ];
      },
    });

    const audioPayload = {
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
                    id: "wamid.AUDIO1",
                    type: "audio",
                    audio: { id: "media-audio", mime_type: "audio/ogg", voice: true },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const audioBody = JSON.stringify(audioPayload);
    const audioResponse = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", audioBody, {
        "x-hub-signature-256": whatsappSignature(audioBody),
      }),
    );
    expect(audioResponse.status).toBe(200);
    const audioJson = (await audioResponse.json()) as { results: Array<{ rfq_id: string }> };
    const audioWorkspace = await getWorkspace(await sandboxTenant(), audioJson.results[0]!.rfq_id);
    expect(audioWorkspace.rfq.raw_message).toContain("pastillas QO");

    const imagePayload = {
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
                    id: "wamid.IMG1",
                    type: "image",
                    image: { id: "media-img", mime_type: "image/jpeg", caption: "lista obra" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const imageBody = JSON.stringify(imagePayload);
    const imageResponse = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", imageBody, {
        "x-hub-signature-256": whatsappSignature(imageBody),
      }),
    );
    expect(imageResponse.status).toBe(200);
    const imageJson = (await imageResponse.json()) as { results: Array<{ rfq_id: string }> };
    const imageWorkspace = await getWorkspace(await sandboxTenant(), imageJson.results[0]!.rfq_id);
    expect(imageWorkspace.rfq_lines.some((line) => /cable 12/i.test(line.raw_text))).toBe(true);
  });

  it("creates a WHATSAPP RFQ from a signed CSV document payload", async () => {
    setWhatsAppExtractors({
      mediaFetcher: {
        async fetchMedia() {
          return {
            buffer: Buffer.from("Cantidad,U.M.,Descripcion\n3,PZA,pastilla QO 20A\n"),
            mime: "text/csv",
            filename: "lista.csv",
          };
        },
      },
      audioTranscriber: {
        async transcribe() {
          throw new Error("audio hook should not run for documents");
        },
      },
      imageExtractor: {
        async extractText() {
          throw new Error("image hook should not run for CSV documents");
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
                    id: "wamid.DOC1",
                    type: "document",
                    document: {
                      id: "media-doc",
                      mime_type: "text/csv",
                      filename: "lista.csv",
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
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
        "x-hub-signature-256": whatsappSignature(body),
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { results: Array<{ rfq_id: string }> };
    const workspace = await getWorkspace(await sandboxTenant(), json.results[0]!.rfq_id);
    expect(workspace.rfq.channel).toBe("WHATSAPP");
    expect(workspace.rfq_lines.length).toBeGreaterThan(0);
  });

  it("keeps Zero LLM Math: inbound totals match packages/pricing and never swap QO to QP", async () => {
    const body = JSON.stringify(
      postmarkPayload({
        TextBody: "3 pastillas QO de 20\n2 pastillas QP Siemens 20A",
        MessageID: "<safety@cliente.mx>",
      }),
    );
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": postmarkSignature(body),
      }),
    );
    const json = (await response.json()) as { rfq_id: string };
    const workspace = await getWorkspace(await sandboxTenant(), json.rfq_id);
    const catalog = await loadSandboxCatalog();
    expect(workspace.rfq.customer_id).toBeNull();
    const customer = UNASSIGNED_CUSTOMER;
    for (const line of workspace.quote_lines) {
      if (!line.matched_sku_id || !line.sku) continue;
      const priced = priceLine(
        {
          sku: catalog.skuById.get(line.matched_sku_id)!,
          price: catalog.priceBySku.get(line.matched_sku_id)!,
          customer,
          stock: catalog.stockBySku.get(line.matched_sku_id) ?? [],
          requested_qty: line.requested_qty,
          requested_uom: line.requested_uom,
          category: line.sku.category,
          match_confidence: line.match_confidence,
          match_type: line.match_type,
        },
        {
          fx_usd_mxn: catalog.distributor.fx_usd_mxn,
          copper_ttl_hours: catalog.distributor.copper_ttl_hours,
          now: sandboxNow(),
        },
      );
      expect(line.unit_net_price).toBe(priced.unit_net_price);
    }
    const qoLine = workspace.quote_lines.find((line) => /\bQO\b/i.test(line.raw_text));
    if (qoLine?.sku) {
      expect(qoLine.sku.raw_description.toUpperCase()).not.toMatch(/\bQP\b/);
    }
  });

  it("rejects Meta media URLs that are not HTTPS official hosts and refuses redirects", async () => {
    expect(() => assertAllowedMetaMediaUrl("http://lookaside.fbsbx.com/media")).toThrow(/HTTPS/);
    expect(() => assertAllowedMetaMediaUrl("https://169.254.169.254/latest/meta-data")).toThrow(/no permitido/);
    expect(() => assertAllowedMetaMediaUrl("https://evil.example/steal")).toThrow(/no permitido/);
    expect(assertAllowedMetaMediaUrl("https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1").hostname).toBe(
      "lookaside.fbsbx.com",
    );

    const originalFetch = globalThis.fetch;
    const seen: Array<{ url: string; redirect?: RequestRedirect }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, redirect: init?.redirect });
      if (url.includes("graph.facebook.com")) {
        return new Response(JSON.stringify({ url: "https://evil.example/media", mime_type: "audio/ogg" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error("media fetch should not run for disallowed hosts");
    }) as typeof fetch;
    try {
      await expect(new GraphMediaFetcher("token").fetchMedia("media-1")).rejects.toMatchObject({
        status: 422,
        code: "MEDIA_FETCH_FAILED",
      });
      expect(seen.every((entry) => entry.redirect === "error")).toBe(true);

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seen.push({ url, redirect: init?.redirect });
        if (url.includes("graph.facebook.com")) {
          return new Response(
            JSON.stringify({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1", mime_type: "audio/ogg" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new TypeError("redirect");
      }) as typeof fetch;
      await expect(new GraphMediaFetcher("token").fetchMedia("media-2")).rejects.toMatchObject({
        status: 422,
        code: "MEDIA_FETCH_FAILED",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rejects a forged ZIP central-directory size and maps corrupt OOXML to 400", async () => {
    const bomb = forgedDeflateZip(Buffer.alloc(21 * 1024 * 1024, 0), 10);
    expect(() => inspectZipArchive(bomb)).toThrow(/expande|límite|bomba/i);

    const corrupt = storedZip("[Content_Types].xml", Buffer.from("not-ooxml"));
    const payload = postmarkPayload({
      MessageID: "<corrupt-xlsx@cliente.mx>",
      TextBody: "",
      Attachments: [
        {
          Name: "corrupto.xlsx",
          Content: corrupt.toString("base64"),
          ContentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      ],
    });
    const body = JSON.stringify(payload);
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": postmarkSignature(body),
      }),
    );
    expect(response.status).toBe(400);
  });

  it("does not route inbound email from a spoofed To domain or attacker-controlled recipient order", async () => {
    await expect(
      resolveInboundDistributor({
        recipients: [
          "cotizaciones+otro-tenant-demo@evil.com",
          "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
        ],
      }),
    ).resolves.toBe(SANDBOX_DISTRIBUTOR_ID);

    const payload = postmarkPayload({
      OriginalRecipient: "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
      To: "cotizaciones+otro-tenant-demo@evil.com, cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
      MessageID: "<spoof-to@cliente.mx>",
    });
    const body = JSON.stringify(payload);
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": postmarkSignature(body),
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { rfq_id: string };
    const sandboxItems = await listRfqs(await sandboxTenant(), { channel: "EMAIL" });
    expect(sandboxItems.some((item) => item.rfq.id === json.rfq_id)).toBe(true);
    const tenantBItems = await listRfqs(tenantB(), { channel: "EMAIL" });
    expect(tenantBItems.some((item) => item.rfq.id === json.rfq_id)).toBe(false);
  });

  it("acknowledges unsupported WhatsApp events with 200 and still processes mixed batches", async () => {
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
                    id: "wamid.TEXT-MIX",
                    type: "text",
                    text: { body: "3 pastillas QO de 20" },
                  },
                  {
                    id: "wamid.REACTION1",
                    type: "reaction",
                    reaction: { message_id: "wamid.TEXT-MIX", emoji: "👍" },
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
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
        "x-hub-signature-256": whatsappSignature(body),
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { results: Array<{ rfq_id: string }>; ignored: number };
    expect(json.results).toHaveLength(1);
    expect(json.ignored).toBeGreaterThan(0);
    const workspace = await getWorkspace(await sandboxTenant(), json.results[0]!.rfq_id);
    expect(workspace.rfq.channel).toBe("WHATSAPP");
  });

  it("routes a registered receiving phone_number_id through channel_routes and ignores unregistered numbers", async () => {
    setChannelRouteTable([
      whatsappRoute(),
      whatsappRoute({
        id: "00000000-0000-4000-8000-00000000a102",
        distributor_id: TENANT_B_ID,
        address_or_phone_id: WA_PHONE_B,
      }),
    ]);
    expect(resolveInboundWhatsAppDistributor(WA_PHONE).distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    expect(resolveInboundWhatsAppDistributor(WA_PHONE_B).distributor_id).toBe(TENANT_B_ID);
    expect(() => resolveInboundWhatsAppDistributor("phone-unregistered")).toThrow(/no está mapeado/);

    process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID = SANDBOX_DISTRIBUTOR_ID;
    const sandboxBefore = (await listRfqs(await sandboxTenant(), { channel: "WHATSAPP" })).map((item) => item.rfq.id);
    const tenantBBefore = (await listRfqs(tenantB(), { channel: "WHATSAPP" })).map((item) => item.rfq.id);
    const unknownBody = JSON.stringify(
      whatsappTextPayload({
        id: "wamid.UNREG1",
      }),
    ).replace(WA_PHONE, "phone-unregistered");
    const unknown = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", unknownBody, {
        "x-hub-signature-256": whatsappSignature(unknownBody),
      }),
    );
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { error?: { code?: string } }).error?.code).toBe("TENANT_UNMAPPED");
    expect((await listRfqs(await sandboxTenant(), { channel: "WHATSAPP" })).map((item) => item.rfq.id)).toEqual(
      sandboxBefore,
    );
    expect((await listRfqs(tenantB(), { channel: "WHATSAPP" })).map((item) => item.rfq.id)).toEqual(tenantBBefore);
  });

  it("opens an unknown WhatsApp sender as Cliente sin asignar and never leaks into another tenant", async () => {
    const tenant = await sandboxTenant();
    await createCustomer(tenant, {
      commercial_name: "Comprador Norte",
      commercial_terms: "CONTADO",
      default_discount_pct: 5,
      contact_name: "Ana",
      whatsapp_phone: "81 1234 5678",
    });
    setChannelRouteTable([
      whatsappRoute(),
      whatsappRoute({
        id: "00000000-0000-4000-8000-00000000a102",
        distributor_id: TENANT_B_ID,
        address_or_phone_id: WA_PHONE_B,
      }),
    ]);

    const unknownPayload = whatsappTextPayload({
      from: "5218100000000",
      id: "wamid.UNKNOWN-SENDER",
    });
    const unknownBody = JSON.stringify(unknownPayload);
    const unknownResponse = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", unknownBody, {
        "x-hub-signature-256": whatsappSignature(unknownBody),
      }),
    );
    expect(unknownResponse.status).toBe(200);
    const unknownJson = (await unknownResponse.json()) as { results: Array<{ rfq_id: string }> };
    const unknownWorkspace = await getWorkspace(tenant, unknownJson.results[0]!.rfq_id);
    expect(unknownWorkspace.rfq.customer_id).toBeNull();
    expect(unknownWorkspace.rfq.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    expect(UNASSIGNED_CUSTOMER.legal_name).toBe("Cliente sin asignar");

    const tenantBPayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: WA_PHONE_B },
                messages: [
                  {
                    from: "5218112345678",
                    id: "wamid.TENANT-B-UNKNOWN",
                    type: "text",
                    text: { body: "3 pastillas QO de 20" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const tenantBBody = JSON.stringify(tenantBPayload);
    const tenantBResponse = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", tenantBBody, {
        "x-hub-signature-256": whatsappSignature(tenantBBody),
      }),
    );
    expect(tenantBResponse.status).toBe(200);
    const tenantBJson = (await tenantBResponse.json()) as { results: Array<{ rfq_id: string }> };
    const tenantBWorkspace = await getWorkspace(tenantB(), tenantBJson.results[0]!.rfq_id);
    expect(tenantBWorkspace.rfq.customer_id).toBeNull();
    expect(tenantBWorkspace.rfq.distributor_id).toBe(TENANT_B_ID);
    const sandboxItems = await listRfqs(tenant, { channel: "WHATSAPP" });
    expect(sandboxItems.some((item) => item.rfq.id === tenantBJson.results[0]!.rfq_id)).toBe(false);
    const tenantBItems = await listRfqs(tenantB(), { channel: "WHATSAPP" });
    expect(tenantBItems.some((item) => item.rfq.id === tenantBJson.results[0]!.rfq_id)).toBe(true);
  });

  it("downloads audio/ogg, image/jpeg, .xlsx, and .pdf from the official Graph API under the 5 MB cap", async () => {
    const xlsx = await bomXlsx();
    const pdf = simplePdf("3 pastillas QO de 20");
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("foto whatsapp")]);
    const ogg = Buffer.from("OggS-voice-note");
    const fixtures: Array<{ mime: string; buffer: Buffer }> = [
      { mime: "audio/ogg", buffer: ogg },
      { mime: "image/jpeg", buffer: jpeg },
      { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: xlsx },
      { mime: "application/pdf", buffer: pdf },
    ];

    for (const fixture of fixtures) {
      const mock = mockGraphMedia({ mime: fixture.mime, body: fixture.buffer, contentLength: null });
      try {
        const media = await new GraphMediaFetcher(mock.token).fetchMedia(`media-${fixture.mime}`);
        expect(media.mime).toBe(fixture.mime);
        expect(media.buffer.equals(fixture.buffer)).toBe(true);
        expect(media.buffer.byteLength).toBeLessThanOrEqual(MAX_UPLOAD_BYTES);
      } finally {
        mock.restore();
      }
    }

    setWhatsAppExtractors({
      audioTranscriber: {
        async transcribe() {
          return "3 pastillas QO de 20";
        },
      },
    });
    setDocumentVisionExtractor({
      async extract() {
        return [
          {
            description: "pastillas QO de 20",
            quantity: 3,
            unit: null,
            rawLine: "3 pastillas QO de 20",
            confidence: 0.98,
            region: null,
          },
        ];
      },
    });
    process.env.WHATSAPP_ACCESS_TOKEN = "graph-media-test-token";

    const cases: Array<{
      id: string;
      type: "audio" | "image" | "document";
      mime: string;
      buffer: Buffer;
      extra: Record<string, unknown>;
    }> = [
      {
        id: "wamid.MEDIA-OGG",
        type: "audio",
        mime: "audio/ogg",
        buffer: ogg,
        extra: { audio: { id: "media-ogg", mime_type: "audio/ogg", voice: true } },
      },
      {
        id: "wamid.MEDIA-JPEG",
        type: "image",
        mime: "image/jpeg",
        buffer: jpeg,
        extra: { image: { id: "media-jpeg", mime_type: "image/jpeg" } },
      },
      {
        id: "wamid.MEDIA-XLSX",
        type: "document",
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: xlsx,
        extra: {
          document: {
            id: "media-xlsx",
            mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            filename: "lista.xlsx",
          },
        },
      },
      {
        id: "wamid.MEDIA-PDF",
        type: "document",
        mime: "application/pdf",
        buffer: pdf,
        extra: { document: { id: "media-pdf", mime_type: "application/pdf", filename: "lista.pdf" } },
      },
    ];

    for (const mediaCase of cases) {
      const mock = mockGraphMedia({ mime: mediaCase.mime, body: mediaCase.buffer, contentLength: null });
      try {
        const payload = {
          object: "whatsapp_business_account",
          entry: [
            {
              changes: [
                {
                  value: {
                    messaging_product: "whatsapp",
                    metadata: { phone_number_id: WA_PHONE },
                    messages: [{ from: "5218100000000", id: mediaCase.id, type: mediaCase.type, ...mediaCase.extra }],
                  },
                },
              ],
            },
          ],
        };
        const body = JSON.stringify(payload);
        const response = await whatsappPost(
          jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
            "x-hub-signature-256": whatsappSignature(body),
          }),
        );
        expect(response.status).toBe(200);
        const json = (await response.json()) as { results: Array<{ rfq_id: string }> };
        const workspace = await getWorkspace(await sandboxTenant(), json.results[0]!.rfq_id);
        expect(workspace.rfq.channel).toBe("WHATSAPP");
        expect(workspace.rfq.customer_id).toBeNull();
        expect(workspace.rfq_lines.length).toBeGreaterThan(0);
      } finally {
        mock.restore();
      }
    }
    delete process.env.WHATSAPP_ACCESS_TOKEN;
  });

  it("rejects Graph API media over 5 MB for audio/ogg, image/jpeg, .xlsx, and .pdf even without Content-Length", async () => {
    const oversized = MAX_UPLOAD_BYTES + 1;
    const mimes = [
      "audio/ogg",
      "image/jpeg",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/pdf",
    ];
    for (const mime of mimes) {
      const declared = mockGraphMedia({
        mime,
        body: Buffer.from("tiny"),
        fileSize: oversized,
        contentLength: null,
      });
      try {
        await expect(new GraphMediaFetcher(declared.token).fetchMedia(`declared-${mime}`)).rejects.toMatchObject({
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
        });
      } finally {
        declared.restore();
      }

      const streamed = mockGraphMedia({
        mime,
        body: chunkedBytes(oversized),
        contentLength: null,
      });
      try {
        await expect(new GraphMediaFetcher(streamed.token).fetchMedia(`stream-${mime}`)).rejects.toMatchObject({
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
        });
      } finally {
        streamed.restore();
      }
    }
  });
});
