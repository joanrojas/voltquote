import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { POST as assignRoute } from "../../app/api/rfqs/[id]/customer/route";
import { POST as exportPdfRoute } from "../../app/api/rfqs/[id]/export/pdf/route";
import { POST as createRfqRoute } from "../../app/api/rfqs/route";
import { POST as whatsappPost } from "../../app/api/webhooks/whatsapp/route";
import {
  createCustomer,
  findCustomerByContact,
  normalizeEmail,
  normalizePhone,
} from "../src/lib/customer-service";
import { exportWonOrder } from "../src/lib/erp-order-export";
import { markQuoteSent } from "../src/lib/lost-sales";
import {
  approveQuote,
  assignQuoteCustomer,
  createInboundRfq,
  createRfq,
  ensureSeededInbox,
  getAuditTrail,
  getWorkspace,
  listRfqs,
  patchQuoteLine,
} from "../src/lib/quote-service";
import * as storeModule from "../src/lib/store";
import { getStore, hydrateStore, persistStore } from "../src/lib/store";
import type { TenantContext } from "../src/lib/tenant";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const TEXT = "3 pastillas QO de 20";
const DEMO_CUSTOMER = "cust-CLI-0482";

function postRfq(body: unknown) {
  return createRfqRoute(
    new Request("http://voltquote.local/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID(), "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

function unassigned(tenant: TenantContext) {
  return createRfq(tenant, { pasted_text: TEXT, customer_unassigned: true }, crypto.randomUUID());
}

function buyer(tenant: TenantContext, contact: { whatsapp_phone?: string; email?: string }, name = "Comprador Prueba") {
  return createCustomer(tenant, {
    commercial_name: name,
    commercial_terms: "CONTADO",
    default_discount_pct: 5,
    ...contact,
  });
}

beforeEach(() => resetAll());
afterEach(() => vi.restoreAllMocks());

describe("web intake never guesses the buyer", () => {
  it("requires a customer or the explicit unassigned choice", async () => {
    const missing = await postRfq({ pasted_text: TEXT });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { message: string } }).error.message).toMatch(/Elige el cliente/);
    expect((await postRfq({ pasted_text: TEXT, customer_id: DEMO_CUSTOMER, customer_unassigned: true })).status).toBe(400);
    expect((await postRfq({ pasted_text: TEXT, customer_unassigned: true })).status).toBe(201);
  });

  it("rejects an unknown ERP customer instead of using another one", async () => {
    await expect(
      createRfq(await sandboxTenant(), { pasted_text: TEXT, customer_erp_id: "CLI-NOPE" }, "unknown"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("prices an unassigned quote at list price and refuses discounts", async () => {
    const tenant = await sandboxTenant();
    const quote = await unassigned(tenant);
    const line = quote.quote_lines[0]!;
    expect(quote.rfq.customer_id).toBeNull();
    expect(quote.customer).toBeNull();
    expect(quote.whatsapp_summary).toBeNull();
    expect(line.discount_pct).toBe(0);
    expect(line.unit_net_price).toBe(line.unit_list_price);
    const named = await createRfq(tenant, { pasted_text: TEXT, customer_id: DEMO_CUSTOMER }, "named");
    expect(named.quote_lines[0]!.unit_net_price).toBeLessThan(line.unit_net_price);
    await expect(
      patchQuoteLine(tenant, quote.rfq.id, line.id, {
        expected_quote_version: quote.quote.version,
        discount_pct: 1,
      }),
    ).rejects.toMatchObject({ status: 422, code: "CUSTOMER_UNASSIGNED" });
    const listed = (await listRfqs(tenant, {})).find((item) => item.rfq.id === quote.rfq.id);
    expect(listed).toMatchObject({ customer_id: null, customer_name: null });
  });

  it("blocks approve, PDF, send and ERP export on the server", async () => {
    const tenant = await sandboxTenant();
    const quote = await unassigned(tenant);
    const id = quote.rfq.id;
    expect(quote.approval_gates.find((gate) => gate.code === "UNASSIGNED_CUSTOMER")?.blocked).toBe(true);
    await expect(approveQuote(tenant, id, quote.quote.version, "approve")).rejects.toMatchObject({
      status: 422,
      code: "CUSTOMER_UNASSIGNED",
      message: expect.stringContaining("Asigna un cliente"),
    });
    expect(getStore(tenant.distributor_id).rfqs.get(id)!.quote.status).toBe("DRAFT");

    // Even a quote that reached a later status without a buyer stays blocked.
    const force = async (status: "APPROVED" | "WON") => {
      const stored = getStore(tenant.distributor_id).rfqs.get(id)!;
      stored.quote = { ...stored.quote, status, approved_by_user_id: tenant.user.id };
      await persistStore(tenant.distributor_id);
    };
    await force("APPROVED");
    await expect(markQuoteSent(tenant, id, "send")).rejects.toMatchObject({ code: "CUSTOMER_UNASSIGNED" });
    const pdf = await exportPdfRoute(
      new Request(`http://voltquote.local/api/rfqs/${id}/export/pdf`, {
        method: "POST",
        headers: { "Idempotency-Key": "pdf" },
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(pdf.status).toBe(422);
    await force("WON");
    await expect(exportWonOrder(tenant, id, "MICROSIP", "export")).rejects.toMatchObject({
      status: 422,
      code: "CUSTOMER_NOT_RESOLVED",
    });
  });

  it("keeps the explicit customers of seeds and golden RFQs", async () => {
    const tenant = await sandboxTenant();
    await ensureSeededInbox(tenant);
    expect((await listRfqs(tenant, {})).every((item) => item.customer_id && item.customer_name)).toBe(true);
    const golden = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-01" }, "golden");
    expect(golden.rfq.customer_id).toMatch(/^cust-CLI-/);
  });
});

describe("inbound contact matching", () => {
  it("normalises Mexican and international phones to E.164", () => {
    for (const raw of ["+52 1 81 1234 5678", "+528112345678", "5218112345678", "528112345678", "81-1234-5678", "(81) 1234 5678"]) {
      expect(normalizePhone(raw)).toBe("+528112345678");
    }
    expect(normalizePhone("+1 (512) 555-0100")).toBe("+15125550100");
    for (const raw of [null, "", "12345", "81 1234 5678 ext 4", "+52 81 1234", "0181123456", "15125550100"]) {
      expect(normalizePhone(raw)).toBeNull();
    }
    expect(normalizeEmail(" Compras@Obra.MX ")).toBe("compras@obra.mx");
    expect(normalizeEmail("compras")).toBeNull();
  });

  it("assigns only one exact match in the same tenant", async () => {
    const tenant = await sandboxTenant();
    const first = await buyer(tenant, { whatsapp_phone: "81 1234 5678", email: "Compras@Obra.mx" });
    const find = (contact: { phone?: string; email?: string }) =>
      findCustomerByContact(SANDBOX_DISTRIBUTOR_ID, contact)?.id ?? null;
    expect(find({ phone: "+5218112345678" })).toBe(first.id);
    expect(find({ email: "compras@obra.mx" })).toBe(first.id);
    expect(find({ phone: "+5218112345679" })).toBeNull();
    expect(find({ email: "compras@obra.mx.co" })).toBeNull();
    expect(find({ email: "otro@obra.mx" })).toBeNull();
    expect(findCustomerByContact(tenantB().distributor_id, { phone: "+5218112345678" })).toBeNull();

    await buyer(tenant, { whatsapp_phone: "+52 81 1234 5678" }, "Segundo Comprador");
    expect(find({ phone: "+5218112345678" })).toBeNull();
  });

  it("creates inbound RFQs with the matched buyer, or unassigned", async () => {
    const tenant = await sandboxTenant();
    const customer = await buyer(tenant, { email: "compras@obra.mx" });
    const matched = await createInboundRfq(
      tenant,
      { pasted_text: TEXT, contact: { email: "COMPRAS@obra.mx" } },
      "in-1",
      "EMAIL",
    );
    expect(matched.rfq.customer_id).toBe(customer.id);
    expect(matched.quote_lines[0]!.discount_pct).toBe(5);
    const unknown = await createInboundRfq(
      tenant,
      { pasted_text: TEXT, contact: { email: "nadie@obra.mx" } },
      "in-2",
      "EMAIL",
    );
    expect(unknown.rfq.customer_id).toBeNull();
    expect(unknown.quote_lines[0]!.discount_pct).toBe(0);
  });

  it("matches the sender of a signed WhatsApp webhook", async () => {
    const names = ["WHATSAPP_APP_SECRET", "WHATSAPP_PHONE_NUMBER_ID"] as const;
    const previous = names.map((name) => process.env[name]);
    process.env.WHATSAPP_APP_SECRET = "test-app-secret";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone-1";
    try {
      const tenant = await sandboxTenant();
      const customer = await buyer(tenant, { whatsapp_phone: "81 1234 5678" });
      const send = async (id: string, from: string) => {
        const body = JSON.stringify({
          object: "whatsapp_business_account",
          entry: [
            {
              changes: [
                {
                  value: {
                    messaging_product: "whatsapp",
                    metadata: { phone_number_id: "phone-1" },
                    messages: [{ from, id, type: "text", text: { body: TEXT } }],
                  },
                },
              ],
            },
          ],
        });
        const response = await whatsappPost(
          new Request("http://voltquote.local/api/webhooks/whatsapp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": `sha256=${createHmac("sha256", "test-app-secret").update(body).digest("hex")}`,
            },
            body,
          }),
        );
        expect(response.status).toBe(200);
        const { results } = (await response.json()) as { results: Array<{ rfq_id: string }> };
        return (await getWorkspace(tenant, results[0]!.rfq_id)).rfq.customer_id;
      };
      expect(await send("wamid.A", "5218112345678")).toBe(customer.id);
      expect(await send("wamid.B", "5218100000000")).toBeNull();
    } finally {
      names.forEach((name, idx) => {
        if (previous[idx] === undefined) delete process.env[name];
        else process.env[name] = previous[idx];
      });
    }
  });
});

describe("assigning or changing the customer of a draft", () => {
  const assign = (id: string, body: unknown) =>
    assignRoute(
      new Request(`http://voltquote.local/api/rfqs/${id}/customer`, { method: "POST", body: JSON.stringify(body) }),
      { params: Promise.resolve({ id }) },
    );

  it("reprices every line exactly as if the buyer had been chosen first", async () => {
    const tenant = await sandboxTenant();
    const text = `${TEXT}\n100 metros del cable 12 negro THW Condumex rollo 100m`;
    const draft = await createRfq(tenant, { pasted_text: text, customer_unassigned: true }, "draft");
    const expected = await createRfq(tenant, { pasted_text: text, customer_id: DEMO_CUSTOMER }, "expected");
    const response = await assign(draft.rfq.id, {
      expected_quote_version: draft.quote.version,
      customer_id: DEMO_CUSTOMER,
    });
    expect(response.status).toBe(200);
    const assigned = await getWorkspace(tenant, draft.rfq.id);
    expect(assigned.rfq.customer_id).toBe(DEMO_CUSTOMER);
    expect(assigned.totals.grand_total).toBe(expected.totals.grand_total);
    const view = (workspace: typeof assigned) =>
      workspace.quote_lines.map((line) => [
        line.unit_net_price,
        line.discount_pct,
        line.traffic_light,
        [...line.flags].sort(),
        line.candidate_alternatives,
      ]);
    expect(view(assigned)).toEqual(view(expected));
    expect(assigned.quote.version).toBe(draft.quote.version + 1);
    expect(assigned.approval_gates.find((gate) => gate.code === "UNASSIGNED_CUSTOMER")?.blocked).toBe(false);
    expect(assigned.whatsapp_summary).toBeTruthy();
    const event = getAuditTrail(tenant.distributor_id).find((entry) => entry.action === "ASSIGN_CUSTOMER")!;
    expect(event.actor_id).toBeTruthy();
    expect(event.payload).toMatchObject({ previous_customer_id: null, customer_id: DEMO_CUSTOMER });
  });

  it("drops negotiated discounts and green confirmations when the buyer changes", async () => {
    const tenant = await sandboxTenant();
    const next = await buyer(tenant, {});
    const draft = await createRfq(tenant, { pasted_text: TEXT, customer_id: DEMO_CUSTOMER }, "negotiated");
    const line = draft.quote_lines[0]!;
    const discounted = await patchQuoteLine(tenant, draft.rfq.id, line.id, {
      expected_quote_version: draft.quote.version,
      discount_pct: line.discount_pct + 1,
    });
    expect(discounted.updated_line.discount_is_manual).toBe(true);
    getStore(tenant.distributor_id).rfqs.get(draft.rfq.id)!.quote_lines[0]!.green_confirmed_by_user_id = "u";
    await persistStore(tenant.distributor_id);
    const changed = await assignQuoteCustomer(tenant, draft.rfq.id, {
      expected_quote_version: discounted.quote_version,
      customer_id: next.id,
    });
    expect(changed.quote_lines[0]).toMatchObject({
      discount_pct: 5,
      discount_is_manual: false,
      green_confirmed_by_user_id: null,
      margin_approved_by_user_id: null,
    });
    const event = getAuditTrail(tenant.distributor_id).find((entry) => entry.action === "ASSIGN_CUSTOMER")!;
    expect(event.payload).toMatchObject({
      previous_customer_id: DEMO_CUSTOMER,
      dropped_manual_discount_line_ids: [line.id],
    });
  });

  it("validates the body, version, status and tenant", async () => {
    const tenant = await sandboxTenant();
    const draft = await unassigned(tenant);
    const id = draft.rfq.id;
    const version = draft.quote.version;
    expect((await assign(id, { customer_id: DEMO_CUSTOMER })).status).toBe(400);
    expect((await assign(id, { expected_quote_version: version, customer_id: "" })).status).toBe(400);
    expect((await assign(id, { expected_quote_version: version, customer_id: "nope" })).status).toBe(404);
    expect((await assign(id, { expected_quote_version: version + 1, customer_id: DEMO_CUSTOMER })).status).toBe(409);
    const input = { expected_quote_version: version, customer_id: DEMO_CUSTOMER };
    await expect(assignQuoteCustomer(tenantB(), id, input)).rejects.toMatchObject({ status: 404 });
    const foreign = await buyer(tenantB(), {});
    await expect(assignQuoteCustomer(tenant, id, { ...input, customer_id: foreign.id })).rejects.toMatchObject({
      status: 404,
    });
    const stored = getStore(tenant.distributor_id).rfqs.get(id)!;
    stored.quote = { ...stored.quote, status: "APPROVED" };
    await persistStore(tenant.distributor_id);
    await expect(assignQuoteCustomer(tenant, id, input)).rejects.toMatchObject({
      status: expect.any(Number),
    });
    expect(getStore(tenant.distributor_id).rfqs.get(id)!.rfq.customer_id).toBeNull();
  });

  it("restores the draft when the write fails", async () => {
    const tenant = await sandboxTenant();
    const draft = await unassigned(tenant);
    const lines = structuredClone(getStore(tenant.distributor_id).rfqs.get(draft.rfq.id)!.quote_lines);
    const spy = vi.spyOn(storeModule, "persistStore").mockRejectedValueOnce(new Error("disk"));
    await expect(
      assignQuoteCustomer(tenant, draft.rfq.id, {
        expected_quote_version: draft.quote.version,
        customer_id: DEMO_CUSTOMER,
      }),
    ).rejects.toThrow("disk");
    spy.mockRestore();
    const stored = getStore(tenant.distributor_id).rfqs.get(draft.rfq.id)!;
    expect(stored.rfq.customer_id).toBeNull();
    expect(stored.quote.version).toBe(draft.quote.version);
    expect(stored.quote_lines).toEqual(lines);
    expect(getAuditTrail(tenant.distributor_id).some((entry) => entry.action === "ASSIGN_CUSTOMER")).toBe(false);
  });

  it("still loads quotes and customers stored before this change", async () => {
    const tenant = await sandboxTenant();
    const quote = await createRfq(tenant, { pasted_text: TEXT, customer_id: DEMO_CUSTOMER }, "old");
    for (const customer of getStore(tenant.distributor_id).customers.values()) delete customer.email;
    await persistStore(tenant.distributor_id);
    await hydrateStore(tenant.distributor_id);
    const loaded = await getWorkspace(tenant, quote.rfq.id);
    expect(loaded.rfq.customer_id).toBe(DEMO_CUSTOMER);
    expect(loaded.source_preview.warnings).toBeUndefined();
    expect(findCustomerByContact(tenant.distributor_id, { email: "x@y.mx" })).toBeNull();
  });
});
