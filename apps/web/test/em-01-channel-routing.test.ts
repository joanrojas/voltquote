import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { POST as emailPost } from "../../app/api/webhooks/email/inbound/route";
import { ApiError, errorEnvelope } from "../src/lib/errors";
import {
  DEMO_RESEND_CATCH_ALL_ALIAS,
  DEMO_RESEND_RECEIVING_DOMAIN,
  INBOUND_EMAIL_WEBHOOK_PATH,
  loadDemoChannelRoutes,
  normalizeInboundEmailAlias,
  parseInboundRecipientAddresses,
  resetChannelRouteTable,
  resolveInboundEmailDistributor,
  setChannelRouteTable,
  setKnownChannelRouteTenants,
  type ChannelRouteRecord,
} from "../src/lib/inbound/channel-routes";
import { TENANT_B_ID } from "../src/lib/types";

const CUSTOM_DOMAIN_ALIAS = "cotizaciones@voltquote.mx";
const SECRET_MARKERS = [
  "whsec_",
  "re_live_",
  "RESEND_API_KEY",
  "RESEND_WEBHOOK_SECRET",
  "pin=",
  "Bearer ",
];

function emailRoute(overrides: Partial<ChannelRouteRecord> = {}): ChannelRouteRecord {
  return {
    id: "00000000-0000-4000-8000-00000000e101",
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    channel: "email",
    address_or_phone_id: DEMO_RESEND_CATCH_ALL_ALIAS,
    active: true,
    ...overrides,
  };
}

function serializedError(error: unknown): string {
  if (error instanceof ApiError) {
    return JSON.stringify({
      name: error.name,
      status: error.status,
      code: error.code,
      message: error.message,
      details: error.details,
      envelope: errorEnvelope(error),
    });
  }
  return JSON.stringify(error);
}

function assertNoSensitiveLeak(blob: string, extras: string[] = []): void {
  const lowered = blob.toLowerCase();
  for (const marker of [...SECRET_MARKERS, ...extras]) {
    expect(lowered).not.toContain(marker.toLowerCase());
  }
}

describe("EM-01 inbound channel routing", () => {
  const logs: string[] = [];

  beforeEach(() => {
    resetChannelRouteTable();
    logs.length = 0;
    vi.spyOn(console, "info").mockImplementation((message?: unknown) => {
      logs.push(String(message ?? ""));
    });
  });

  afterEach(() => {
    resetChannelRouteTable();
    vi.restoreAllMocks();
  });

  it("keeps POST /api/webhooks/email/inbound as the signed webhook contract", async () => {
    expect(INBOUND_EMAIL_WEBHOOK_PATH).toBe("/api/webhooks/email/inbound");
    const response = await emailPost(
      new Request(`http://voltquote.local${INBOUND_EMAIL_WEBHOOK_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "email.received", data: { email_id: "em01-unsigned" } }),
      }),
    );
    expect(response.status).toBeGreaterThanOrEqual(401);
    expect(response.status).not.toBe(200);
    const body = await response.text();
    assertNoSensitiveLeak(body, ["em01-unsigned"]);
  });

  it("maps any Resend receiving-domain alias through channel_routes to the demo tenant", () => {
    const aliases = [
      `cotizaciones@${DEMO_RESEND_RECEIVING_DOMAIN}`,
      `RFQ@${DEMO_RESEND_RECEIVING_DOMAIN}`,
      `anything.else+obra@${DEMO_RESEND_RECEIVING_DOMAIN}`,
      `  Pedidos Demo <LISTAS@${DEMO_RESEND_RECEIVING_DOMAIN.toUpperCase()}>  `,
    ];
    for (const alias of aliases) {
      const resolved = resolveInboundEmailDistributor(alias);
      expect(resolved.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
      expect(resolved.match).toBe("catch_all");
    }
    expect(loadDemoChannelRoutes()[0]?.address_or_phone_id).toBe(DEMO_RESEND_CATCH_ALL_ALIAS);
  });

  it("normalizes case and parses recipient headers, display names, and Resend to/received_for", () => {
    expect(normalizeInboundEmailAlias(`Cotizaciones <Cotizaciones@${DEMO_RESEND_RECEIVING_DOMAIN}>`)).toBe(
      `cotizaciones@${DEMO_RESEND_RECEIVING_DOMAIN}`,
    );

    const parsed = parseInboundRecipientAddresses({
      to: [`"Mesa, RFQ" <Mesa@${DEMO_RESEND_RECEIVING_DOMAIN}>`, `obra@${DEMO_RESEND_RECEIVING_DOMAIN}`],
      received_for: [`Entrega <obra@${DEMO_RESEND_RECEIVING_DOMAIN}>`],
      headers: [
        { Name: "Delivered-To", Value: `Almacen <almacen@${DEMO_RESEND_RECEIVING_DOMAIN}>` },
        { name: "X-Original-To", value: `Original@${DEMO_RESEND_RECEIVING_DOMAIN}` },
      ],
    });
    expect(parsed).toEqual([
      `mesa@${DEMO_RESEND_RECEIVING_DOMAIN}`,
      `obra@${DEMO_RESEND_RECEIVING_DOMAIN}`,
      `almacen@${DEMO_RESEND_RECEIVING_DOMAIN}`,
      `original@${DEMO_RESEND_RECEIVING_DOMAIN}`,
    ]);

    const resolved = resolveInboundEmailDistributor({
      to: `Compras <COMPRAS@${DEMO_RESEND_RECEIVING_DOMAIN}>`,
      headers: { "Delivered-To": `compras@${DEMO_RESEND_RECEIVING_DOMAIN}` },
    });
    expect(resolved.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
  });

  it("swaps to a custom domain such as cotizaciones@voltquote.mx without changing the contract", () => {
    setChannelRouteTable([
      emailRoute({
        id: "00000000-0000-4000-8000-00000000e202",
        address_or_phone_id: CUSTOM_DOMAIN_ALIAS,
      }),
    ]);

    const resolved = resolveInboundEmailDistributor({
      to: [`Cotizaciones Norte <COTIZACIONES@VoltQuote.MX>`],
      received_for: [CUSTOM_DOMAIN_ALIAS],
    });
    expect(resolved).toMatchObject({
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      match: "exact",
    });
    expect(INBOUND_EMAIL_WEBHOOK_PATH).toBe("/api/webhooks/email/inbound");

    expect(() =>
      resolveInboundEmailDistributor(`cotizaciones@${DEMO_RESEND_RECEIVING_DOMAIN}`),
    ).toThrowError(ApiError);
  });

  it("fails closed on unknown, disabled, or malformed routes and tenants", () => {
    expect(() => resolveInboundEmailDistributor("nadie@example.com")).toThrowError(
      expect.objectContaining({ status: 404, code: "TENANT_UNMAPPED" }),
    );

    setChannelRouteTable([emailRoute({ active: false })]);
    expect(() =>
      resolveInboundEmailDistributor(`cotizaciones@${DEMO_RESEND_RECEIVING_DOMAIN}`),
    ).toThrowError(expect.objectContaining({ status: 404, code: "TENANT_UNMAPPED" }));

    setChannelRouteTable([emailRoute({ address_or_phone_id: "not-an-email" })]);
    expect(() =>
      resolveInboundEmailDistributor(`cotizaciones@${DEMO_RESEND_RECEIVING_DOMAIN}`),
    ).toThrowError(expect.objectContaining({ status: 400, code: "VALIDATION_ERROR" }));

    setChannelRouteTable([emailRoute({ distributor_id: "tenant-demo" })]);
    expect(() =>
      resolveInboundEmailDistributor(`cotizaciones@${DEMO_RESEND_RECEIVING_DOMAIN}`),
    ).toThrowError(expect.objectContaining({ status: 400, code: "VALIDATION_ERROR" }));

    setChannelRouteTable([
      emailRoute({ distributor_id: "00000000-0000-4000-8000-00000000ffff" }),
    ]);
    expect(() =>
      resolveInboundEmailDistributor(`cotizaciones@${DEMO_RESEND_RECEIVING_DOMAIN}`),
    ).toThrowError(expect.objectContaining({ status: 404, code: "TENANT_UNMAPPED" }));

    resetChannelRouteTable();
    expect(() => resolveInboundEmailDistributor("esto no es un correo")).toThrowError(
      expect.objectContaining({ status: 400, code: "VALIDATION_ERROR" }),
    );
    expect(() => resolveInboundEmailDistributor("")).toThrowError(
      expect.objectContaining({ status: 404, code: "TENANT_UNMAPPED" }),
    );

    setChannelRouteTable([
      emailRoute({
        id: "00000000-0000-4000-8000-00000000e301",
        distributor_id: SANDBOX_DISTRIBUTOR_ID,
        address_or_phone_id: CUSTOM_DOMAIN_ALIAS,
      }),
      emailRoute({
        id: "00000000-0000-4000-8000-00000000e302",
        distributor_id: TENANT_B_ID,
        address_or_phone_id: `*@voltquote.mx`,
      }),
    ]);
    const exactWins = resolveInboundEmailDistributor(CUSTOM_DOMAIN_ALIAS);
    expect(exactWins.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    expect(exactWins.match).toBe("exact");

    setKnownChannelRouteTenants([SANDBOX_DISTRIBUTOR_ID, TENANT_B_ID]);
    setChannelRouteTable([
      emailRoute({
        id: "00000000-0000-4000-8000-00000000e401",
        distributor_id: SANDBOX_DISTRIBUTOR_ID,
        address_or_phone_id: "cotizaciones@voltquote.mx",
      }),
      emailRoute({
        id: "00000000-0000-4000-8000-00000000e402",
        distributor_id: TENANT_B_ID,
        address_or_phone_id: "rfq@voltquote.mx",
      }),
    ]);
    expect(() =>
      resolveInboundEmailDistributor(["cotizaciones@voltquote.mx", "rfq@voltquote.mx"]),
    ).toThrowError(expect.objectContaining({ status: 403, code: "TENANT_UNMAPPED" }));
  });

  it("does not leak PII or secrets in structured logs or error objects", () => {
    const piiRecipient = `cliente.secreto+obra@${DEMO_RESEND_RECEIVING_DOMAIN}`;
    const resolved = resolveInboundEmailDistributor({
      to: [`Cliente Secreto <${piiRecipient}>`],
    });
    expect(resolved.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);

    let thrown: unknown;
    try {
      resolveInboundEmailDistributor("Cliente Secreto <cliente.secreto@example.com>");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ApiError);

    const logBlob = logs.join("\n");
    const errorBlob = serializedError(thrown);
    assertNoSensitiveLeak(logBlob, [
      piiRecipient,
      "cliente.secreto",
      "Cliente Secreto",
      "example.com",
      DEMO_RESEND_RECEIVING_DOMAIN,
    ]);
    assertNoSensitiveLeak(errorBlob, [
      "cliente.secreto@example.com",
      "Cliente Secreto",
      "example.com",
    ]);
    expect(logBlob).toContain("inbound_channel_route_resolved");
    expect(logBlob).toContain(SANDBOX_DISTRIBUTOR_ID);
    expect(logBlob).not.toContain("@");
  });
});
