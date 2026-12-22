import { createHmac } from "node:crypto";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as emailPost } from "../../../app/api/webhooks/email/inbound/route";
import {
  handleResendReceivedEmail,
  normalizeInboundEmailRfq,
  stripQuotedEmailReply,
} from "../../../src/lib/inbound/email-intake";
import {
  HttpResendReceivingClient,
  readResponseBytesWithinCap,
  resetResendReceivingClient,
  setResendReceivingClient,
} from "../../../src/lib/inbound/resend-client";
import { MAX_UPLOAD_BYTES } from "../../../src/lib/upload-limits";
import { resetAll } from "./helpers";

const RESEND_SECRET_BYTES = Buffer.from("resend-test-secret-bytes");
const RESEND_SECRET = `whsec_${RESEND_SECRET_BYTES.toString("base64")}`;
const RESEND_API_KEY = "re_test_inbound_email_key";
const EMAIL_ID = "56761188-7520-42d8-8898-ff6fc54ce618";
const ATTACHMENT_ID = "2a0c9ce0-3112-4728-976e-47ddcd16a318";
const SANDBOX_RECIPIENT = "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx";

const ORIGINAL_ENV = {
  RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  POSTMARK_WEBHOOK_SECRET: process.env.POSTMARK_WEBHOOK_SECRET,
  INBOUND_SENDER_ALLOWLIST: process.env.INBOUND_SENDER_ALLOWLIST,
  INBOUND_DEFAULT_DISTRIBUTOR_ID: process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID,
};

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function svixHeaders(body: string, timestamp = Math.floor(Date.now() / 1000), id = "msg_em02_1") {
  const signed = `${id}.${timestamp}.${body}`;
  const digest = createHmac("sha256", RESEND_SECRET_BYTES).update(signed).digest("base64");
  return {
    "svix-id": id,
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,${digest}`,
  };
}

function jsonRequest(body: string, headers: Record<string, string> = {}): Request {
  return new Request("http://voltquote.local/api/webhooks/email/inbound", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function receivedEvent(overrides: Record<string, unknown> = {}) {
  return {
    type: "email.received",
    created_at: "2026-02-22T23:41:12.126Z",
    data: {
      email_id: EMAIL_ID,
      from: "compras@cliente.mx",
      to: [SANDBOX_RECIPIENT],
      subject: "RFQ obra",
      message_id: "<rfq-em02@cliente.mx>",
      attachments: [],
      ...overrides,
    },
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

function chunkedStream(totalBytes: number, chunkSize = 64 * 1024): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkSize, totalBytes - sent);
      controller.enqueue(new Uint8Array(size).fill(65));
      sent += size;
    },
  });
}

function mockResendFetch(options: {
  text?: string | null;
  html?: string | null;
  attachments?: Array<{ id: string; filename: string; content_type: string; size?: number }>;
  downloadUrl?: (id: string) => string;
  download?: (filename: string) => Response | Promise<Response>;
}) {
  const originalFetch = globalThis.fetch;
  const seen: Array<{ url: string; authorization: string | null }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("authorization");
    seen.push({ url, authorization });
    if (url.startsWith("https://api.resend.com/")) {
      expect(authorization).toBe(`Bearer ${RESEND_API_KEY}`);
    }
    if (url === `https://api.resend.com/emails/receiving/${EMAIL_ID}`) {
      return new Response(
        JSON.stringify({
          object: "email",
          id: EMAIL_ID,
          from: "compras@cliente.mx",
          to: [SANDBOX_RECIPIENT],
          subject: "RFQ obra",
          text: options.text ?? null,
          html: options.html ?? null,
          message_id: "<rfq-em02@cliente.mx>",
          attachments: options.attachments ?? [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    const attachmentMatch = url.match(
      new RegExp(`^https://api\\.resend\\.com/emails/receiving/${EMAIL_ID}/attachments/([^/?]+)$`),
    );
    if (attachmentMatch) {
      const id = attachmentMatch[1]!;
      const meta = (options.attachments ?? []).find((item) => item.id === id);
      return new Response(
        JSON.stringify({
          object: "attachment",
          id,
          filename: meta?.filename ?? "adjunto.bin",
          size: meta?.size ?? 32,
          content_type: meta?.content_type ?? "application/octet-stream",
          download_url:
            options.downloadUrl?.(id) ?? `https://cdn.resend.app/${EMAIL_ID}/attachments/${id}?signature=sig-test`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.startsWith("https://cdn.resend.app/") || url.includes(".cloudfront.net/")) {
      expect(authorization).toBeNull();
      const filename = (options.attachments ?? [])[0]?.filename ?? "adjunto.bin";
      if (options.download) return options.download(filename);
      return new Response(Buffer.from("unused"), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return {
    seen,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

function expectMinimalAck(json: unknown, deduplicated: boolean) {
  expect(json).toEqual({ ok: true, id: EMAIL_ID, deduplicated });
  const serialized = JSON.stringify(json);
  expect(serialized).not.toContain("compras@cliente.mx");
  expect(serialized).not.toContain(SANDBOX_RECIPIENT);
  expect(serialized).not.toContain("RFQ obra");
  expect(serialized).not.toContain("pastillas QO");
  expect(serialized).not.toContain(RESEND_API_KEY);
}

describe("EM-02 Resend inbound email fetcher and RFQ intake", () => {
  beforeEach(() => {
    resetAll();
    resetResendReceivingClient();
    process.env.RESEND_WEBHOOK_SECRET = RESEND_SECRET;
    process.env.RESEND_API_KEY = RESEND_API_KEY;
    process.env.POSTMARK_WEBHOOK_SECRET = "postmark-test-secret";
    delete process.env.INBOUND_SENDER_ALLOWLIST;
    delete process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID;
  });

  afterEach(() => {
    resetResendReceivingClient();
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      restoreEnv(key, value);
    }
  });

  it("rejects a missing Svix signature with 401 WEBHOOK_UNAUTHORIZED", async () => {
    const body = JSON.stringify(receivedEvent());
    const response = await emailPost(jsonRequest(body));
    expect(response.status).toBe(401);
    const json = (await response.json()) as { error: { code: string } };
    expect(json.error.code).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("rejects an invalid Svix signature with 401 WEBHOOK_UNAUTHORIZED", async () => {
    const body = JSON.stringify(receivedEvent());
    const response = await emailPost(
      jsonRequest(body, {
        "svix-id": "msg_bad",
        "svix-timestamp": String(Math.floor(Date.now() / 1000)),
        "svix-signature": "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      }),
    );
    expect(response.status).toBe(401);
    const json = (await response.json()) as { error: { code: string } };
    expect(json.error.code).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("ignores non-email.received Resend events with 200", async () => {
    const body = JSON.stringify({
      type: "email.delivered",
      data: { email_id: EMAIL_ID, from: "compras@cliente.mx", to: ["cotizaciones@inbound.voltquote.mx"] },
    });
    const response = await emailPost(jsonRequest(body, svixHeaders(body)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ignored: true });
  });

  it("returns 400 for malformed JSON", async () => {
    const body = "{no-es-json";
    const response = await emailPost(jsonRequest(body, svixHeaders(body)));
    expect(response.status).toBe(400);
    const json = (await response.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("VALIDATION_ERROR");
    expect(json.error.message).toMatch(/JSON/i);
  });

  it("returns 400 when email.received fails Zod validation", async () => {
    const body = JSON.stringify({
      type: "email.received",
      data: { email_id: EMAIL_ID, from: 123, to: ["cotizaciones@inbound.voltquote.mx"] },
    });
    const response = await emailPost(jsonRequest(body, svixHeaders(body)));
    expect(response.status).toBe(400);
    const json = (await response.json()) as { error: { code: string } };
    expect(json.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects webhook bodies over 5 MB when Content-Length is present", async () => {
    const request = new Request("http://voltquote.local/api/webhooks/email/inbound", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(MAX_UPLOAD_BYTES + 10),
      },
      body: "{}",
    });
    const response = await emailPost(request);
    expect(response.status).toBe(413);
  });

  it("rejects webhook bodies over 5 MB without Content-Length", async () => {
    const request = new Request("http://voltquote.local/api/webhooks/email/inbound", {
      method: "POST",
      body: chunkedStream(MAX_UPLOAD_BYTES + 1),
      duplex: "half",
    } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();
    const response = await emailPost(request);
    expect(response.status).toBe(413);
  });

  it("normalizes a verified email.received event with a plain-text BOM", async () => {
    const mock = mockResendFetch({
      text: "3 pastillas QO de 20\n100 metros del cable 12 negro THW Condumex",
    });
    try {
      const body = JSON.stringify(receivedEvent());
      const response = await emailPost(jsonRequest(body, svixHeaders(body)));
      expect(response.status).toBe(200);
      expectMinimalAck(await response.json(), false);

      const fetched = await new HttpResendReceivingClient({ apiKey: RESEND_API_KEY }).fetchReceivedEmail({
        email_id: EMAIL_ID,
      });
      const intake = await normalizeInboundEmailRfq(fetched);
      expect(intake.channel).toBe("EMAIL");
      expect(intake.raw_text).toContain("pastillas QO");
      expect(intake.stripped_text).toContain("cable 12");
    } finally {
      mock.restore();
    }
  });

  it("strips quoted reply chains while keeping the original raw text", async () => {
    const raw = [
      "3 pastillas QO de 20",
      "",
      "El mar 12 mar 2026, Juan Pérez escribió:",
      "> 9 pastillas QO de 20",
      "> cable viejo",
    ].join("\n");
    expect(stripQuotedEmailReply(raw)).toBe("3 pastillas QO de 20");

    const mock = mockResendFetch({ text: raw });
    try {
      const fetched = await new HttpResendReceivingClient({ apiKey: RESEND_API_KEY }).fetchReceivedEmail({
        email_id: EMAIL_ID,
      });
      const intake = await normalizeInboundEmailRfq(fetched);
      expect(intake.raw_text).toContain("cable viejo");
      expect(intake.stripped_text).toBe("3 pastillas QO de 20");
      expect(intake.stripped_text).not.toContain("cable viejo");
    } finally {
      mock.restore();
    }
  });

  it("parses a supported .xlsx attachment from the Receiving API", async () => {
    const xlsx = await bomXlsx();
    const mock = mockResendFetch({
      text: "Adjunto lista de obra",
      attachments: [
        {
          id: ATTACHMENT_ID,
          filename: "lista.xlsx",
          content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          size: xlsx.byteLength,
        },
      ],
      download: () => new Response(xlsx, { status: 200 }),
    });
    try {
      const body = JSON.stringify(
        receivedEvent({
          attachments: [
            {
              id: ATTACHMENT_ID,
              filename: "lista.xlsx",
              content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            },
          ],
        }),
      );
      const response = await emailPost(jsonRequest(body, svixHeaders(body)));
      expect(response.status).toBe(200);
      expectMinimalAck(await response.json(), false);

      const fetched = await new HttpResendReceivingClient({ apiKey: RESEND_API_KEY }).fetchReceivedEmail({
        email_id: EMAIL_ID,
        attachments: [
          {
            id: ATTACHMENT_ID,
            filename: "lista.xlsx",
            content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          },
        ],
      });
      const intake = await normalizeInboundEmailRfq(fetched);
      expect(intake.raw_text).toContain("Adjunto lista de obra");
      expect(intake.spreadsheet?.kind).toBe("xlsx");
      expect(intake.spreadsheet?.rows.some((row) => /QO/i.test(row.raw_text))).toBe(true);
    } finally {
      mock.restore();
    }
  });

  it("parses a supported .csv attachment from the Receiving API", async () => {
    const csv = Buffer.from("Cantidad,U.M.,Descripcion\n3,PZA,pastilla QO 20A\n100,M,cable 12 negro THW Condumex\n");
    const mock = mockResendFetch({
      text: "",
      html: "<p>Ver CSV adjunto</p>",
      attachments: [{ id: ATTACHMENT_ID, filename: "lista.csv", content_type: "text/csv", size: csv.byteLength }],
      download: () => new Response(csv, { status: 200 }),
    });
    try {
      const fetched = await new HttpResendReceivingClient({ apiKey: RESEND_API_KEY }).fetchReceivedEmail({
        email_id: EMAIL_ID,
        attachments: [{ id: ATTACHMENT_ID, filename: "lista.csv", content_type: "text/csv" }],
      });
      const intake = await normalizeInboundEmailRfq(fetched);
      expect(intake.raw_text).toContain("Ver CSV adjunto");
      expect(intake.spreadsheet?.kind).toBe("csv");
      expect(intake.spreadsheet?.rows.some((row) => /cable 12/i.test(row.raw_text))).toBe(true);
    } finally {
      mock.restore();
    }
  });

  it("omits Authorization on CDN and CloudFront attachment downloads", async () => {
    const csv = Buffer.from("Cantidad,U.M.,Descripcion\n3,PZA,pastilla QO 20A\n");
    const mock = mockResendFetch({
      text: "lista adjunta",
      attachments: [{ id: ATTACHMENT_ID, filename: "lista.csv", content_type: "text/csv", size: csv.byteLength }],
      downloadUrl: (id) => `https://d111111abcdef8.cloudfront.net/${EMAIL_ID}/attachments/${id}?signature=sig-test`,
      download: () => new Response(csv, { status: 200 }),
    });
    try {
      await new HttpResendReceivingClient({ apiKey: RESEND_API_KEY }).fetchReceivedEmail({
        email_id: EMAIL_ID,
        attachments: [{ id: ATTACHMENT_ID, filename: "lista.csv", content_type: "text/csv" }],
      });
      const apiCalls = mock.seen.filter((entry) => entry.url.startsWith("https://api.resend.com/"));
      const cdnCalls = mock.seen.filter((entry) => entry.url.includes(".cloudfront.net/"));
      expect(apiCalls.length).toBeGreaterThan(0);
      expect(apiCalls.every((entry) => entry.authorization === `Bearer ${RESEND_API_KEY}`)).toBe(true);
      expect(cdnCalls).toHaveLength(1);
      expect(cdnCalls[0]?.authorization).toBeNull();
    } finally {
      mock.restore();
    }
  });

  it("rejects a chunked attachment over 5 MB without Content-Length", async () => {
    const mock = mockResendFetch({
      text: "3 pastillas QO de 20",
      attachments: [
        {
          id: ATTACHMENT_ID,
          filename: "lista.xlsx",
          content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      ],
      download: () =>
        new Response(chunkedStream(MAX_UPLOAD_BYTES + 1), {
          status: 200,
        }),
    });
    try {
      const body = JSON.stringify(
        receivedEvent({
          attachments: [
            {
              id: ATTACHMENT_ID,
              filename: "lista.xlsx",
              content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            },
          ],
        }),
      );
      const response = await emailPost(jsonRequest(body, svixHeaders(body)));
      expect(response.status).toBe(413);
      const json = (await response.json()) as { error: { code: string; message: string } };
      expect(json.error.code).toBe("ATTACHMENT_TOO_LARGE");
      expect(json.error.message).toMatch(/5 MB/);
    } finally {
      mock.restore();
    }
  });

  it("aborts a streamed attachment as soon as it exceeds 5 MB", async () => {
    const response = new Response(chunkedStream(MAX_UPLOAD_BYTES + 128 * 1024), { status: 200 });
    expect(response.headers.get("content-length")).toBeNull();
    await expect(readResponseBytesWithinCap(response, "lista.xlsx")).rejects.toMatchObject({
      status: 413,
      code: "ATTACHMENT_TOO_LARGE",
    });
  });

  it("warns in Spanish for unsupported .pdf/.png attachments and still extracts the body", async () => {
    const mock = mockResendFetch({
      text: "3 pastillas QO de 20",
      attachments: [
        { id: "pdf-1", filename: "lista.pdf", content_type: "application/pdf", size: 1200 },
        { id: "img-1", filename: "foto.png", content_type: "image/png", size: 800 },
      ],
    });
    try {
      const fetched = await new HttpResendReceivingClient({ apiKey: RESEND_API_KEY }).fetchReceivedEmail({
        email_id: EMAIL_ID,
        attachments: [
          { id: "pdf-1", filename: "lista.pdf", content_type: "application/pdf" },
          { id: "img-1", filename: "foto.png", content_type: "image/png" },
        ],
      });
      const intake = await normalizeInboundEmailRfq(fetched);
      expect(intake.raw_text).toContain("pastillas QO");
      expect(intake.spreadsheet).toBeUndefined();
      expect(intake.warnings.join(" ")).toMatch(/lista\.pdf/);
      expect(intake.warnings.join(" ")).toMatch(/foto\.png/);
      expect(intake.warnings.join(" ")).toMatch(/xlsx|CSV/i);
      expect(mock.seen.some((entry) => entry.url.includes("/attachments/"))).toBe(false);
    } finally {
      mock.restore();
    }
  });

  it("fails closed when RESEND_API_KEY is missing and does not leak secrets", async () => {
    delete process.env.RESEND_API_KEY;
    const body = JSON.stringify(receivedEvent());
    const response = await emailPost(jsonRequest(body, svixHeaders(body)));
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).toMatch(/RESEND_API_KEY|clave de Resend/i);
    expect(text).not.toContain(RESEND_API_KEY);
    expect(text).not.toMatch(/Bearer /i);
    const json = JSON.parse(text) as { error: { code: string } };
    expect(json.error.code).toBe("RESEND_API_KEY_MISSING");
  });

  it("uses an injected Resend client for email.received intake", async () => {
    setResendReceivingClient({
      async fetchReceivedEmail() {
        return {
          email_id: EMAIL_ID,
          message_id: "<injected@cliente.mx>",
          from: "compras@cliente.mx",
          to: [SANDBOX_RECIPIENT],
          subject: "RFQ inyectado",
          text: "2 pastillas QO de 20",
          html: "",
          plain_text: "2 pastillas QO de 20",
          attachments: [],
        };
      },
    });
    const body = JSON.stringify(receivedEvent());
    const response = await emailPost(jsonRequest(body, svixHeaders(body)));
    expect(response.status).toBe(200);
    expectMinimalAck(await response.json(), false);
  });

  it("rejects a sender excluded by INBOUND_SENDER_ALLOWLIST", async () => {
    process.env.INBOUND_SENDER_ALLOWLIST = "autorizado@cliente.mx";
    const body = JSON.stringify(receivedEvent({ from: "bloqueado@cliente.mx" }));
    const response = await emailPost(jsonRequest(body, svixHeaders(body)));
    expect(response.status).toBe(403);
    const json = (await response.json()) as { error: { code: string } };
    expect(json.error.code).toBe("SENDER_FORBIDDEN");
  });

  it("fails closed when the recipient is unmapped or maps to two tenants", async () => {
    const unmapped = JSON.stringify(receivedEvent({ to: ["nadie@example.com"] }));
    const unmappedResponse = await emailPost(jsonRequest(unmapped, svixHeaders(unmapped, undefined, "msg_unmap")));
    expect(unmappedResponse.status).toBe(404);
    expect(((await unmappedResponse.json()) as { error: { code: string } }).error.code).toBe("TENANT_UNMAPPED");

    const multi = JSON.stringify(
      receivedEvent({
        to: [SANDBOX_RECIPIENT, "cotizaciones+otro-tenant-demo@inbound.voltquote.mx"],
      }),
    );
    const multiResponse = await emailPost(jsonRequest(multi, svixHeaders(multi, undefined, "msg_multi")));
    expect(multiResponse.status).toBe(403);
    expect(((await multiResponse.json()) as { error: { code: string } }).error.code).toBe("TENANT_UNMAPPED");
  });

  it("deduplicates a repeated email.received delivery without refetching", async () => {
    let fetches = 0;
    setResendReceivingClient({
      async fetchReceivedEmail() {
        fetches += 1;
        return {
          email_id: EMAIL_ID,
          message_id: "<rfq-em02@cliente.mx>",
          from: "compras@cliente.mx",
          to: [SANDBOX_RECIPIENT],
          subject: "RFQ obra",
          text: "3 pastillas QO de 20",
          html: "",
          plain_text: "3 pastillas QO de 20",
          attachments: [],
        };
      },
    });
    const body = JSON.stringify(receivedEvent());
    const first = await emailPost(jsonRequest(body, svixHeaders(body, undefined, "msg_dup_1")));
    expect(first.status).toBe(200);
    expectMinimalAck(await first.json(), false);
    const second = await emailPost(jsonRequest(body, svixHeaders(body, undefined, "msg_dup_2")));
    expect(second.status).toBe(200);
    expectMinimalAck(await second.json(), true);
    expect(fetches).toBe(1);
  });

  it("strips HTML to plain text when Resend returns a null text body", async () => {
    const client = new HttpResendReceivingClient({
      apiKey: RESEND_API_KEY,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith(`/emails/receiving/${EMAIL_ID}`)) {
          return new Response(
            JSON.stringify({
              id: EMAIL_ID,
              from: "compras@cliente.mx",
              to: ["cotizaciones@inbound.voltquote.mx"],
              subject: "RFQ html",
              text: null,
              html: "<p>3 pastillas <strong>QO</strong> de 20</p>",
              message_id: "<html@cliente.mx>",
              attachments: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error(`unexpected ${url}`);
      }) as typeof fetch,
    });
    const fetched = await client.fetchReceivedEmail({ email_id: EMAIL_ID });
    expect(fetched.plain_text).toContain("pastillas");
    expect(fetched.plain_text).toContain("QO");
    expect(fetched.plain_text).not.toContain("<p>");
  });

  it("keeps handleResendReceivedEmail injectable for unit tests", async () => {
    const ack = await handleResendReceivedEmail(
      {
        email_id: EMAIL_ID,
        from: "compras@cliente.mx",
        to: [SANDBOX_RECIPIENT],
        message_id: "<direct@cliente.mx>",
      },
      {
        async fetchReceivedEmail() {
          return {
            email_id: EMAIL_ID,
            message_id: "<direct@cliente.mx>",
            from: "compras@cliente.mx",
            to: [SANDBOX_RECIPIENT],
            subject: "RFQ",
            text: "3 pastillas QO de 20",
            html: "",
            plain_text: "3 pastillas QO de 20",
            attachments: [],
          };
        },
      },
    );
    expect(ack).toEqual({ ok: true, id: EMAIL_ID, deduplicated: false });
  });
});
