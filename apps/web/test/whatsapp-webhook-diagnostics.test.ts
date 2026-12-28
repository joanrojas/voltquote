import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as whatsappPost } from "../../app/api/webhooks/whatsapp/route";
import { GraphMediaFetcher } from "../src/lib/inbound/whatsapp-parser";
import { MAX_UPLOAD_BYTES } from "../src/lib/upload-limits";
import { resetAll } from "./helpers";

const WA_SECRET = "wa-diag-app-secret-value";
const WA_VERIFY = "wa-diag-verify-token-value";
const WA_PHONE = "phone-sandbox-1";
const SENDER = "5215550002222";
const BODY_TEXT = "3 pastillas QO de 20";

const ORIGINAL_ENV = {
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
};

function restoreEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function signature(body: string): string {
  return `sha256=${createHmac("sha256", WA_SECRET).update(body).digest("hex")}`;
}

function payload(id: string) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: WA_PHONE, display_phone_number: "5215550001111" },
              messages: [{ from: SENDER, id, timestamp: "1710000000", type: "text", text: { body: BODY_TEXT } }],
            },
          },
        ],
      },
    ],
  });
}

function loggedEvents(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls
    .map((call) => {
      try {
        return JSON.parse(String(call[0])) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((entry): entry is Record<string, unknown> => Boolean(entry));
}

describe("WhatsApp webhook fail-closed diagnostics", () => {
  beforeEach(() => {
    resetAll();
    process.env.WHATSAPP_APP_SECRET = WA_SECRET;
    process.env.WHATSAPP_VERIFY_TOKEN = WA_VERIFY;
    process.env.WHATSAPP_PHONE_NUMBER_ID = WA_PHONE;
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-diag-access-token-value";
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      restoreEnv(key as keyof typeof ORIGINAL_ENV, value);
    }
    vi.restoreAllMocks();
  });

  it("logs only the error code and status when a POST is rejected", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const body = payload("wamid.DIAG-REJECT");
    const response = await whatsappPost(
      new Request("http://voltquote.local/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    );
    expect(response.status).toBe(401);
    const rejected = loggedEvents(info).filter((entry) => entry.event === "whatsapp_webhook_rejected");
    expect(rejected).toEqual([{ event: "whatsapp_webhook_rejected", code: "WEBHOOK_UNAUTHORIZED", status: 401 }]);
    const serialized = JSON.stringify(info.mock.calls);
    expect(serialized).not.toContain(BODY_TEXT);
    expect(serialized).not.toContain(SENDER);
    expect(serialized).not.toContain(WA_SECRET);
    expect(serialized).not.toContain(WA_VERIFY);
  });

  it("logs the message count after signature verification succeeds", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const body = payload("wamid.DIAG-OK");
    const response = await whatsappPost(
      new Request("http://voltquote.local/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": signature(body) },
        body,
      }),
    );
    expect(response.status).toBe(200);
    const received = loggedEvents(info).filter((entry) => entry.event === "whatsapp_webhook_received");
    expect(received).toEqual([{ event: "whatsapp_webhook_received", message_count: 1 }]);
    const serialized = JSON.stringify(received);
    expect(serialized).not.toContain(BODY_TEXT);
    expect(serialized).not.toContain(SENDER);
    expect(serialized).not.toContain(WA_SECRET);
  });

  it("logs sandbox Graph API media downloads and size-cap rejections without secrets", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN!;
    const fixtures: Array<{ mime: string; body: Buffer }> = [
      { mime: "audio/ogg", body: Buffer.from("OggS-voice-note") },
      { mime: "image/jpeg", body: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("foto")]) },
      {
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        body: Buffer.from("PK\u0003\u0004xlsx"),
      },
      { mime: "application/pdf", body: Buffer.from("%PDF-1.4 sandbox") },
    ];
    const originalFetch = globalThis.fetch;

    try {
      for (const fixture of fixtures) {
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes("graph.facebook.com")) {
            return new Response(
              JSON.stringify({
                url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=sandbox",
                mime_type: fixture.mime,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(fixture.body, { status: 200, headers: { "content-type": fixture.mime } });
        }) as typeof fetch;
        const media = await new GraphMediaFetcher(accessToken).fetchMedia(`media-${fixture.mime}`);
        expect(media.buffer.byteLength).toBe(fixture.body.byteLength);
      }

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("graph.facebook.com")) {
          return new Response(
            JSON.stringify({
              url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=sandbox",
              mime_type: "application/pdf",
              file_size: MAX_UPLOAD_BYTES + 1,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error("oversized media must be rejected before download");
      }) as typeof fetch;
      await expect(new GraphMediaFetcher(accessToken).fetchMedia("media-pdf-too-big")).rejects.toMatchObject({
        status: 413,
        code: "PAYLOAD_TOO_LARGE",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    const downloaded = loggedEvents(info).filter((entry) => entry.event === "whatsapp_media_downloaded");
    expect(downloaded).toHaveLength(4);
    expect(downloaded.map((entry) => entry.mime)).toEqual([
      "audio/ogg",
      "image/jpeg",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/pdf",
    ]);
    for (const entry of downloaded) {
      expect(entry.within_cap).toBe(true);
      expect(entry.size_cap_bytes).toBe(MAX_UPLOAD_BYTES);
      expect(entry.content_length_present).toBe(false);
    }
    const rejected = loggedEvents(info).filter((entry) => entry.event === "whatsapp_media_rejected");
    expect(rejected).toEqual([
      {
        event: "whatsapp_media_rejected",
        reason: "size_cap",
        mime: "application/pdf",
        declared_bytes: MAX_UPLOAD_BYTES + 1,
        content_length_present: false,
        size_cap_bytes: MAX_UPLOAD_BYTES,
      },
    ]);
    const serialized = JSON.stringify(info.mock.calls);
    expect(serialized).not.toContain(accessToken);
    expect(serialized).not.toContain(WA_SECRET);
    expect(serialized).not.toContain(WA_VERIFY);
    expect(serialized).not.toContain("lookaside.fbsbx.com");
    expect(serialized).not.toContain("Bearer ");
  });
});
