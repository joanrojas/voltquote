import type { CanonicalCustomerRecord } from "@voltquote/schema";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import {
  customerTierMaxDiscountPct,
  DiscountCeilingError,
  evaluateDiscountCeiling,
  parseDiscountPct,
  toNumber,
} from "@voltquote/pricing";
import { ApiError } from "./errors";
import { newId } from "./ids";
import { loadSandboxCatalog } from "./sandbox-data";
import { getStore, hydrateStore, persistStore } from "./store";
import type { TenantContext } from "./tenant";
import type {
  CommercialTerms,
  CustomerDetailView,
  CustomerView,
  RfqListItem,
  StoredCustomer,
} from "./types";
import { COMMERCIAL_TERMS } from "./types";

export function customerIdForErp(erpId: string): string {
  return `cust-${erpId}`;
}

export const UNASSIGNED_CUSTOMER_LABEL = "Cliente sin asignar";

/** Prices a quote without a buyer: list price, no contract discount. Never stored as a customer. */
export const UNASSIGNED_CUSTOMER: CanonicalCustomerRecord = {
  erp_customer_id: "",
  rfc: "",
  legal_name: UNASSIGNED_CUSTOMER_LABEL,
  segment: "MOSTRADOR",
  price_list_code: "TIER_MOSTRADOR",
  default_discount_pct: 0,
  brand_discounts: {},
  credit_status: "CASH_ONLY",
  payment_terms_days: 0,
};

/** Every step that turns a draft into something the buyer receives calls this. */
export function assertCustomerAssigned(customerId: string | null): void {
  if (customerId) return;
  throw new ApiError(
    422,
    "CUSTOMER_UNASSIGNED",
    "La cotización tiene «Cliente sin asignar». Asigna un cliente antes de aprobarla, enviarla o exportarla.",
  );
}

/**
 * E.164 or null. Without "+" only Mexican numbers are accepted: 10 national
 * digits or 52 plus those digits. WhatsApp still sends the retired mobile
 * prefix (+52 1 ...), so that "1" is dropped.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  let digits = trimmed.replace(/\D/g, "");
  if (!trimmed.startsWith("+")) {
    if (/^[1-9]\d{9}$/.test(digits)) digits = `52${digits}`;
    else if (!/^521?\d{10}$/.test(digits)) return null;
  }
  if (/^521\d{10}$/.test(digits)) digits = `52${digits.slice(3)}`;
  if (digits.startsWith("52") && digits.length !== 12) return null;
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  const email = raw?.trim().toLowerCase() ?? "";
  return /^[^\s@<>]+@[^\s@<>]+$/.test(email) ? email : null;
}

/** Exact contact match inside one tenant. None or several matches return null: never guess a buyer. */
export function findCustomerByContact(
  distributorId: string,
  contact: { phone?: string | null; email?: string | null },
): StoredCustomer | null {
  const phone = normalizePhone(contact.phone);
  const email = normalizeEmail(contact.email);
  if (!phone && !email) return null;
  const matches = [...getStore(distributorId).customers.values()].filter(
    (customer) =>
      customer.distributor_id === distributorId &&
      ((phone !== null && normalizePhone(customer.whatsapp_phone) === phone) ||
        (email !== null && normalizeEmail(customer.email) === email)),
  );
  return matches.length === 1 ? matches[0]! : null;
}

export function toCanonicalCustomer(customer: StoredCustomer): CanonicalCustomerRecord {
  return {
    erp_customer_id: customer.erp_customer_id,
    rfc: customer.rfc ?? "",
    legal_name: customer.commercial_name,
    segment: customer.segment,
    price_list_code: customer.price_list_code,
    default_discount_pct: customer.default_discount_pct,
    brand_discounts: { ...customer.brand_discounts },
    credit_status: customer.credit_status,
    payment_terms_days: customer.payment_terms_days,
  };
}

function termsFromSandbox(customer: CanonicalCustomerRecord): CommercialTerms {
  if (customer.payment_terms_days <= 0) return "CONTADO";
  if (customer.payment_terms_days <= 15) return "CREDITO_15D";
  return "CREDITO_30D";
}

function mappingForTerms(terms: CommercialTerms): {
  payment_terms_days: number;
  credit_status: string;
  segment: string;
  price_list_code: string;
} {
  if (terms === "CONTADO") {
    return {
      payment_terms_days: 0,
      credit_status: "CASH_ONLY",
      segment: "MOSTRADOR",
      price_list_code: "TIER_MOSTRADOR",
    };
  }
  if (terms === "CREDITO_15D") {
    return {
      payment_terms_days: 15,
      credit_status: "ACTIVE",
      segment: "CONTRATISTA",
      price_list_code: "TIER_CONTRATISTA",
    };
  }
  if (terms === "CREDITO_30D") {
    return {
      payment_terms_days: 30,
      credit_status: "ACTIVE",
      segment: "CONTRATISTA",
      price_list_code: "TIER_CONTRATISTA",
    };
  }
  return {
    payment_terms_days: 0,
    credit_status: "HOLD",
    segment: "CONTRATISTA",
    price_list_code: "TIER_CONTRATISTA",
  };
}

function discountCeilingFor(customer: StoredCustomer): number {
  const probe: CanonicalCustomerRecord = {
    ...toCanonicalCustomer(customer),
    default_discount_pct: 0,
    brand_discounts: {},
  };
  return toNumber(customerTierMaxDiscountPct(probe));
}

function toView(customer: StoredCustomer): CustomerView {
  return {
    id: customer.id,
    erp_customer_id: customer.erp_customer_id,
    commercial_name: customer.commercial_name,
    rfc: customer.rfc,
    commercial_terms: customer.commercial_terms,
    default_discount_pct: customer.default_discount_pct,
    discount_ceiling_pct: discountCeilingFor(customer),
    contact_name: customer.contact_name,
    whatsapp_phone: customer.whatsapp_phone,
    email: customer.email ?? null,
    payment_terms_days: customer.payment_terms_days,
    credit_status: customer.credit_status,
    source: customer.source,
  };
}

function assertDiscountAgainstPricingCeiling(customer: StoredCustomer, requested: number): number {
  try {
    const parsed = parseDiscountPct(requested);
    const probe: CanonicalCustomerRecord = {
      ...toCanonicalCustomer(customer),
      default_discount_pct: 0,
      brand_discounts: {},
    };
    const check = evaluateDiscountCeiling({
      customer: probe,
      requested_pct: toNumber(parsed),
    });
    if (!check.ok) {
      throw new DiscountCeilingError(check.requested_pct, check.max_discount_pct);
    }
    return check.requested_pct;
  } catch (error) {
    if (error instanceof DiscountCeilingError) {
      throw new ApiError(422, error.code, error.message, {
        requested_pct: error.requested_pct,
        max_discount_pct: error.max_discount_pct,
      });
    }
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      error instanceof Error ? error.message : "Descuento inválido",
    );
  }
}

export async function ensureSeededCustomers(
  tenant: TenantContext,
  options?: { persist?: boolean; hydrate?: boolean },
): Promise<void> {
  if (options?.hydrate !== false) await hydrateStore(tenant.distributor_id);
  const store = getStore(tenant.distributor_id);
  if (store.customersSeeded && store.customers.size > 0) return;
  if (tenant.distributor_id !== SANDBOX_DISTRIBUTOR_ID) {
    store.customersSeeded = true;
    return;
  }
  const catalog = await loadSandboxCatalog();
  for (const customer of catalog.customers) {
    const id = customerIdForErp(customer.erp_customer_id);
    if (store.customers.has(id)) continue;
    store.customers.set(id, {
      id,
      distributor_id: tenant.distributor_id,
      erp_customer_id: customer.erp_customer_id,
      commercial_name: customer.legal_name,
      rfc: customer.rfc || null,
      commercial_terms: termsFromSandbox(customer),
      default_discount_pct: customer.default_discount_pct,
      contact_name: null,
      whatsapp_phone: null,
      segment: String(customer.segment),
      price_list_code: customer.price_list_code,
      brand_discounts: { ...customer.brand_discounts },
      credit_status: String(customer.credit_status),
      payment_terms_days: customer.payment_terms_days,
      created_at: "2026-01-15T09:00:00-06:00",
      source: "SANDBOX",
    });
  }
  store.customersSeeded = true;
  if (options?.persist !== false) await persistStore(tenant.distributor_id);
}

export function resolveStoredCustomer(
  distributorId: string,
  customerId: string | null,
): StoredCustomer | null {
  if (!customerId) return null;
  const store = getStore(distributorId);
  const direct = store.customers.get(customerId);
  if (direct && direct.distributor_id === distributorId) return direct;
  for (const customer of store.customers.values()) {
    if (customer.distributor_id !== distributorId) continue;
    if (customer.erp_customer_id === customerId || customerIdForErp(customer.erp_customer_id) === customerId) {
      return customer;
    }
  }
  return null;
}

export async function listCustomers(
  tenant: TenantContext,
  query: { q?: string } = {},
): Promise<CustomerView[]> {
  await ensureSeededCustomers(tenant);
  const needle = query.q?.trim().toLowerCase() ?? "";
  return [...getStore(tenant.distributor_id).customers.values()]
    .filter((customer) => customer.distributor_id === tenant.distributor_id)
    .filter((customer) => {
      if (!needle) return true;
      const haystack = `${customer.commercial_name} ${customer.erp_customer_id} ${customer.rfc ?? ""}`.toLowerCase();
      return haystack.includes(needle);
    })
    .sort((a, b) => a.commercial_name.localeCompare(b.commercial_name, "es-MX"))
    .map(toView);
}

export async function createCustomer(
  tenant: TenantContext,
  input: {
    commercial_name: string;
    rfc?: string | null;
    commercial_terms: CommercialTerms;
    default_discount_pct: number;
    contact_name?: string | null;
    whatsapp_phone?: string | null;
    email?: string | null;
  },
): Promise<CustomerView> {
  await ensureSeededCustomers(tenant);
  if (!COMMERCIAL_TERMS.includes(input.commercial_terms)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Las condiciones comerciales no son válidas");
  }
  const name = input.commercial_name.trim();
  if (name.length < 2) {
    throw new ApiError(400, "VALIDATION_ERROR", "El nombre comercial es obligatorio");
  }
  const mapped = mappingForTerms(input.commercial_terms);
  const id = newId();
  const stored: StoredCustomer = {
    id,
    distributor_id: tenant.distributor_id,
    erp_customer_id: `MAN-${id.slice(0, 8).toUpperCase()}`,
    commercial_name: name,
    rfc: input.rfc?.trim() ? input.rfc.trim().toUpperCase() : null,
    commercial_terms: input.commercial_terms,
    default_discount_pct: 0,
    contact_name: input.contact_name?.trim() ? input.contact_name.trim() : null,
    whatsapp_phone: input.whatsapp_phone?.trim() ? input.whatsapp_phone.trim() : null,
    email: normalizeEmail(input.email),
    segment: mapped.segment,
    price_list_code: mapped.price_list_code,
    brand_discounts: {},
    credit_status: mapped.credit_status,
    payment_terms_days: mapped.payment_terms_days,
    created_at: new Date().toISOString(),
    source: "MANUAL",
  };
  stored.default_discount_pct = assertDiscountAgainstPricingCeiling(stored, input.default_discount_pct);
  getStore(tenant.distributor_id).customers.set(id, stored);
  await persistStore(tenant.distributor_id);
  return toView(stored);
}

export async function getCustomerDetail(
  tenant: TenantContext,
  customerId: string,
  listBuyerRfqs: (tenant: TenantContext, customerId: string) => Promise<RfqListItem[]>,
): Promise<CustomerDetailView> {
  await ensureSeededCustomers(tenant);
  const stored = resolveStoredCustomer(tenant.distributor_id, customerId);
  if (!stored) throw new ApiError(404, "NOT_FOUND", "Comprador no encontrado");
  const rfqs = await listBuyerRfqs(tenant, stored.id);
  const status_breakdown = {
    draft: rfqs.filter((item) => item.quote_status === "DRAFT").length,
    approved: rfqs.filter((item) => item.quote_status === "APPROVED").length,
    sent: rfqs.filter((item) => item.quote_status === "SENT").length,
    won: rfqs.filter((item) => item.quote_status === "WON").length,
    lost: rfqs.filter((item) => item.quote_status === "LOST").length,
    total: rfqs.length,
  };
  const closed = status_breakdown.won + status_breakdown.lost;
  return {
    ...toView(stored),
    rfqs,
    status_breakdown,
    close_rate: closed === 0 ? null : status_breakdown.won / closed,
  };
}

export async function resolveCustomerRecord(
  tenant: TenantContext,
  catalogCustomers: {
    customers: CanonicalCustomerRecord[];
    customerByErpId: Map<string, CanonicalCustomerRecord>;
  },
  customerId: string | null,
): Promise<CanonicalCustomerRecord | null> {
  const stored = resolveStoredCustomer(tenant.distributor_id, customerId);
  if (stored) return toCanonicalCustomer(stored);
  if (!customerId) return null;
  return (
    catalogCustomers.customers.find((c) => customerIdForErp(c.erp_customer_id) === customerId) ??
    catalogCustomers.customerByErpId.get(customerId) ??
    null
  );
}
