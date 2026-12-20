import type { CanonicalCustomerRecord } from "@voltquote/schema";

export const CUSTOMER_TIERS = [
  {
    price_list_code: "TIER_MOSTRADOR",
    segment: "MOSTRADOR",
    default_discount_pct: 5,
    brand_discounts: { SCHNEIDER: 8, SIEMENS: 8, VIAKON: 4, CONDUMEX: 4 },
  },
  {
    price_list_code: "TIER_ELECTRICISTA",
    segment: "ELECTRICISTA",
    default_discount_pct: 12,
    brand_discounts: { SCHNEIDER: 18, SIEMENS: 16, VIAKON: 10, CONDUMEX: 10 },
  },
  {
    price_list_code: "TIER_CONTRATISTA",
    segment: "CONTRATISTA",
    default_discount_pct: 18,
    brand_discounts: { SCHNEIDER: 25, SIEMENS: 24, VIAKON: 14, CONDUMEX: 14 },
  },
  {
    price_list_code: "TIER_TABLERISTA_A",
    segment: "TABLERISTA",
    default_discount_pct: 22,
    brand_discounts: { SCHNEIDER: 32, SIEMENS: 30, ABB: 28, VIAKON: 16, CONDUMEX: 16 },
  },
  {
    price_list_code: "TIER_INDUSTRIAL_MRO",
    segment: "INDUSTRIAL_MRO",
    default_discount_pct: 20,
    brand_discounts: { SCHNEIDER: 28, SIEMENS: 27, EATON: 22, VIAKON: 15, CONDUMEX: 15 },
  },
] as const;

const NAMES = [
  ["CLI-0101", "XAXX010101000", "Mostrador Público Demo", 0],
  ["CLI-0204", "ELEC850101AB1", "Servicios Eléctricos Garza", 1],
  ["CLI-0310", "CONS900215CD2", "Constructora Valle del Norte SA de CV", 2],
  ["CLI-0482", "TEI180512AB9", "Tableros Eléctricos Industriales del Norte S.A. de C.V.", 3],
  ["CLI-0550", "MINR760330EF3", "MRO Plantas Industriales Apodaca", 4],
  ["CLI-0612", "CONT880101GH4", "Contratistas MEP del Bajío", 2],
  ["CLI-0708", "TABL920404IJ5", "Tableros y Controles Regios", 3],
  ["CLI-0815", "ELEC770707KL6", "Instalaciones Eléctricas Vallejo", 1],
] as const;

export function generateCustomers(): CanonicalCustomerRecord[] {
  return NAMES.map(([id, rfc, name, tierIdx]) => {
    const tier = CUSTOMER_TIERS[tierIdx]!;
    return {
      erp_customer_id: id,
      rfc,
      legal_name: name,
      segment: tier.segment,
      price_list_code: tier.price_list_code,
      default_discount_pct: tier.default_discount_pct,
      brand_discounts: { ...tier.brand_discounts },
      credit_status: "ACTIVE",
      payment_terms_days: tier.segment === "MOSTRADOR" ? 0 : 30,
    };
  });
}
