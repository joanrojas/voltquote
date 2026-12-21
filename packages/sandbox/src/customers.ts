import type { CanonicalCustomerRecord } from "@voltquote/schema";

/**
 * Sandbox discounts are calibrated against catalog cost ratios so clean lines
 * stay above the margin floor (Green), while a dedicated trap customer still
 * produces below-floor Red lines for supervisor PIN workflows.
 *
 * Cable cost ≈ 80% of list, min margin 12% → discount must stay ≤ ~9%.
 * Breaker cost ≈ 72% of list, min margin 18% → discount must stay ≤ ~12%.
 */
export const CUSTOMER_TIERS = [
  {
    price_list_code: "TIER_MOSTRADOR",
    segment: "MOSTRADOR",
    default_discount_pct: 4,
    brand_discounts: { SCHNEIDER: 6, SIEMENS: 6, VIAKON: 3, CONDUMEX: 3 },
  },
  {
    price_list_code: "TIER_ELECTRICISTA",
    segment: "ELECTRICISTA",
    default_discount_pct: 6,
    brand_discounts: { SCHNEIDER: 8, SIEMENS: 8, VIAKON: 5, CONDUMEX: 5 },
  },
  {
    price_list_code: "TIER_CONTRATISTA",
    segment: "CONTRATISTA",
    default_discount_pct: 8,
    brand_discounts: { SCHNEIDER: 10, SIEMENS: 10, VIAKON: 6, CONDUMEX: 6 },
  },
  {
    price_list_code: "TIER_TABLERISTA_A",
    segment: "TABLERISTA",
    default_discount_pct: 8,
    brand_discounts: { SCHNEIDER: 10, SIEMENS: 10, ABB: 10, VIAKON: 7, CONDUMEX: 7 },
  },
  {
    price_list_code: "TIER_INDUSTRIAL_MRO",
    segment: "INDUSTRIAL_MRO",
    default_discount_pct: 8,
    brand_discounts: { SCHNEIDER: 10, SIEMENS: 10, EATON: 9, VIAKON: 6, CONDUMEX: 6 },
  },
  {
    price_list_code: "TIER_TRAP_MARGIN",
    segment: "TABLERISTA",
    default_discount_pct: 28,
    brand_discounts: { SCHNEIDER: 32, SIEMENS: 30, ABB: 28, VIAKON: 18, CONDUMEX: 18 },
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
  ["CLI-0900", "IER850315RN4", "Instalaciones Eléctricas Regiomontanas S.A. de C.V.", 5],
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
