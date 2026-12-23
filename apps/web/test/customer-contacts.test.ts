import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { GET as getCustomerRoute, PATCH as patchCustomerRoute } from "../../app/api/customers/[id]/route";
import { POST as createCustomerRoute } from "../../app/api/customers/route";
import {
  createCustomer,
  ensureSeededCustomers,
  findCustomerByContact,
  updateCustomerContact,
} from "../src/lib/customer-service";
import { createInboundRfq, createRfq, getAuditTrail, getWorkspace } from "../src/lib/quote-service";
import * as storeModule from "../src/lib/store";
import { getStore, hydrateStore, persistStore } from "../src/lib/store";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const TEXT = "3 pastillas QO de 20";
const DEMO_CUSTOMER = "cust-CLI-0482";
const PHONE = "+528112345678";
const EMAIL = "compras@obra.mx";

interface Body {
  whatsapp_phone?: string | null;
  email?: string | null;
  contact_name?: string | null;
  default_discount_pct?: number;
  contact_warnings?: string[];
  error?: { code: string; message: string };
}

async function patch(body: unknown, id = DEMO_CUSTOMER) {
  const response = await patchCustomerRoute(
    new Request(`http://voltquote.local/api/customers/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
  return { status: response.status, body: (await response.json()) as Body };
}

function other(contact: { whatsapp_phone?: string; email?: string }) {
  return sandboxTenant().then((tenant) =>
    createCustomer(tenant, {
      commercial_name: "Segundo Comprador",
      commercial_terms: "CONTADO",
      default_discount_pct: 0,
      ...contact,
    }),
  );
}

const contactAudits = () =>
  getAuditTrail(SANDBOX_DISTRIBUTOR_ID).filter((event) => event.action === "UPDATE_CUSTOMER_CONTACT");

beforeEach(() => resetAll());
afterEach(() => vi.restoreAllMocks());

describe("editing the contact of an existing customer", () => {
  it("lets later inbound quotes match the customer by WhatsApp or email", async () => {
    const tenant = await sandboxTenant();
    const inbound = (contact: { phone?: string; email?: string }, key: string) =>
      createInboundRfq(tenant, { pasted_text: TEXT, contact }, key, contact.phone ? "WHATSAPP" : "EMAIL");
    const early = await inbound({ phone: "5218112345678" }, "early");
    expect(early.rfq.customer_id).toBeNull();

    const saved = await patch({ contact_name: " Ana Ruiz ", whatsapp_phone: "81 1234 5678", email: "Compras@Obra.MX" });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      contact_name: "Ana Ruiz",
      whatsapp_phone: PHONE,
      email: EMAIL,
      contact_warnings: [],
    });

    expect((await inbound({ phone: "5218112345678" }, "wa")).rfq.customer_id).toBe(DEMO_CUSTOMER);
    expect((await inbound({ email: "compras@OBRA.mx" }, "mail")).rfq.customer_id).toBe(DEMO_CUSTOMER);
    expect((await getWorkspace(tenant, early.rfq.id)).rfq.customer_id).toBeNull();
  });

  it("warns about a shared contact, saves it, and leaves inbound quotes unassigned", async () => {
    const tenant = await sandboxTenant();
    const second = await other({ whatsapp_phone: "8112345678", email: EMAIL });
    const saved = await patch({ whatsapp_phone: PHONE, email: EMAIL });
    expect(saved.status).toBe(200);
    expect(saved.body.contact_warnings).toHaveLength(2);
    for (const warning of saved.body.contact_warnings!) {
      expect(warning).toContain("«Segundo Comprador»");
      expect(warning).toContain("«Cliente sin asignar»");
    }
    const rfq = await createInboundRfq(tenant, { pasted_text: TEXT, contact: { phone: PHONE } }, "shared", "WHATSAPP");
    expect(rfq.rfq.customer_id).toBeNull();

    const detail = await getCustomerRoute(new Request(`http://voltquote.local/api/customers/${second.id}`), {
      params: Promise.resolve({ id: second.id }),
    });
    expect(((await detail.json()) as Body).contact_warnings).toHaveLength(2);

    await updateCustomerContact(tenant, second.id, { whatsapp_phone: null, email: null });
    expect(findCustomerByContact(SANDBOX_DISTRIBUTOR_ID, { phone: PHONE })?.id).toBe(DEMO_CUSTOMER);
  });

  it("changes only the fields sent and clears them with null", async () => {
    await patch({ contact_name: "Ana", whatsapp_phone: PHONE, email: EMAIL });
    expect((await patch({ email: null })).body).toMatchObject({ contact_name: "Ana", whatsapp_phone: PHONE, email: null });
    expect((await patch({ whatsapp_phone: "" })).body).toMatchObject({ contact_name: "Ana", whatsapp_phone: null });
  });

  it("rejects invalid contacts and every other field in Spanish without saving", async () => {
    const cases: Array<[unknown, RegExp]> = [
      [{ whatsapp_phone: "12345" }, /WhatsApp no es válido/],
      [{ whatsapp_phone: "ochenta y uno" }, /WhatsApp no es válido/],
      [{ whatsapp_phone: 8112345678 }, /WhatsApp no es válido/],
      [{ email: "compras" }, /correo no es válido/],
      [{ email: "compras@obra" }, /correo no es válido/],
      [{ contact_name: "x".repeat(161) }, /demasiado largo/],
      [{}, /al menos un dato/],
      ["{", /Los datos enviados no son válidos/],
      ...["default_discount_pct", "credit_status", "price_list_code", "erp_customer_id", "distributor_id"].map(
        (field): [unknown, RegExp] => [{ contact_name: "Ana", [field]: 1 }, /solo se pueden editar/],
      ),
    ];
    for (const [body, message] of cases) {
      const response = await patch(body);
      expect(response.status).toBe(400);
      expect(response.body.error?.message).toMatch(message);
    }
    expect(contactAudits()).toHaveLength(0);
    expect(getStore(SANDBOX_DISTRIBUTOR_ID).customers.get(DEMO_CUSTOMER)?.contact_name ?? null).toBeNull();
  });

  it("refuses another tenant's customer", async () => {
    await patch({ whatsapp_phone: PHONE });
    await expect(
      updateCustomerContact(tenantB(), DEMO_CUSTOMER, { whatsapp_phone: "+528100000000" }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await patch({ email: EMAIL }, "no-existe")).status).toBe(404);
    expect(getStore(SANDBOX_DISTRIBUTOR_ID).customers.get(DEMO_CUSTOMER)?.whatsapp_phone).toBe(PHONE);
  });

  it("audits the actor and field names, never the values", async () => {
    const tenant = { ...(await sandboxTenant()), actor_id: "demo:actor-1" };
    await updateCustomerContact(tenant, DEMO_CUSTOMER, {
      contact_name: "Ana Ruiz",
      whatsapp_phone: PHONE,
      email: EMAIL,
    });
    await updateCustomerContact(tenant, DEMO_CUSTOMER, { email: "otra@obra.mx", whatsapp_phone: PHONE });
    await updateCustomerContact(tenant, DEMO_CUSTOMER, { email: "otra@obra.mx" });

    const events = contactAudits();
    expect(events.map((event) => event.payload.changed_fields)).toEqual([
      ["contact_name", "whatsapp_phone", "email"],
      ["email"],
    ]);
    expect(events[0]).toMatchObject({ actor_id: "demo:actor-1", entity_id: DEMO_CUSTOMER });
    const text = JSON.stringify(events);
    for (const value of ["8112345678", "@", "Ana Ruiz"]) expect(text).not.toContain(value);
  });

  it("keeps existing quotes and the contact when seeding runs again", async () => {
    const tenant = await sandboxTenant();
    const quote = await createRfq(tenant, { pasted_text: TEXT, customer_id: DEMO_CUSTOMER }, "existing");
    await patch({ whatsapp_phone: PHONE, email: EMAIL });
    const after = await getWorkspace(tenant, quote.rfq.id);
    expect(after.quote).toEqual(quote.quote);
    expect(after.customer).toEqual(quote.customer);
    expect(after.totals).toEqual(quote.totals);

    getStore(SANDBOX_DISTRIBUTOR_ID).customersSeeded = false;
    await persistStore(SANDBOX_DISTRIBUTOR_ID);
    await ensureSeededCustomers(tenant);
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    expect(getStore(SANDBOX_DISTRIBUTOR_ID).customersSeeded).toBe(true);
    expect(getStore(SANDBOX_DISTRIBUTOR_ID).customers.get(DEMO_CUSTOMER)).toMatchObject({
      whatsapp_phone: PHONE,
      email: EMAIL,
    });
  });

  it("keeps neither the contact nor the audit in memory when the save fails", async () => {
    const tenant = await sandboxTenant();
    await ensureSeededCustomers(tenant);
    const commit = storeModule.commitStoreWith;
    vi.spyOn(storeModule, "commitStoreWith").mockImplementationOnce(async (id, next, extra) => {
      next.revision += 5;
      return commit(id, next, extra);
    });
    await expect(updateCustomerContact(tenant, DEMO_CUSTOMER, { email: EMAIL })).rejects.toMatchObject({
      status: 409,
      code: "STALE_STORE_REVISION",
    });
    expect(findCustomerByContact(SANDBOX_DISTRIBUTOR_ID, { email: EMAIL })).toBeNull();
    expect(contactAudits()).toHaveLength(0);
    expect((await updateCustomerContact(tenant, DEMO_CUSTOMER, { email: EMAIL })).email).toBe(EMAIL);
  });
});

describe("creating a customer with contact data", () => {
  it("normalizes the contact, warns when shared and rejects an unusable phone", async () => {
    const create = async (contact: object) => {
      const response = await createCustomerRoute(
        new Request("http://voltquote.local/api/customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            commercial_name: "Obra Nueva",
            commercial_terms: "CONTADO",
            default_discount_pct: 0,
            ...contact,
          }),
        }),
      );
      return { status: response.status, body: (await response.json()) as Body };
    };
    const first = await create({ whatsapp_phone: "81.1234.5678", email: "Compras@Obra.mx" });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ whatsapp_phone: PHONE, email: EMAIL, contact_warnings: [] });
    expect((await create({ email: EMAIL })).body.contact_warnings).toHaveLength(1);
    const invalid = await create({ whatsapp_phone: "12345" });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error?.message).toMatch(/WhatsApp no es válido/);
  });
});
