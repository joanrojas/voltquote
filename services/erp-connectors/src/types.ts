import type {
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
  MappingTemplate,
} from "@voltquote/schema";

export type ConnectorTier = 1 | 2 | 3;

export interface IngestSnapshot {
  distributor_id: string;
  skus: CanonicalSkuRecord[];
  prices: CanonicalPriceRecord[];
  stock: CanonicalStockRecord[];
  customers: CanonicalCustomerRecord[];
  source: string;
  ingested_at: string;
}

export interface ConnectorHealth {
  ok: boolean;
  tier: ConnectorTier;
  erp_type: string;
  detail: string;
}

/**
 * Canonical read-only ERP connector. Every tier (CSV/Excel, Windows agent,
 * SAP B1/Odoo) MUST emit the same four canonical entities.
 */
export interface ErpConnector {
  readonly tier: ConnectorTier;
  readonly erp_type: string;
  health(): Promise<ConnectorHealth>;
  ingestSkus(): Promise<CanonicalSkuRecord[]>;
  ingestPrices(): Promise<CanonicalPriceRecord[]>;
  ingestStock(): Promise<CanonicalStockRecord[]>;
  ingestCustomers(): Promise<CanonicalCustomerRecord[]>;
  ingestAll(): Promise<IngestSnapshot>;
}

export interface ColumnMappingProfile extends MappingTemplate {}

export const SANDBOX_CSV_PROFILE: ColumnMappingProfile = {
  id: "sandbox-csv-default",
  distributor_id: "00000000-0000-4000-8000-000000000001",
  name: "Sandbox CSV canónico",
  source_kind: "CSV",
  delimiter: ",",
  encoding: "utf-8",
  header_row: 1,
  sku_columns: {
    erp_sku_id: "erp_sku_id",
    erp_code: "erp_code",
    manufacturer_part_number: "manufacturer_part_number",
    raw_description: "raw_description",
    brand_raw: "brand_raw",
    category_raw: "category_raw",
    selling_uom: "selling_uom",
    base_uom: "base_uom",
    pack_conversion_factor: "pack_conversion_factor",
    is_copper_indexed: "is_copper_indexed",
    is_active: "is_active",
    sat_clave_prod_serv: "sat_clave_prod_serv",
    updated_at: "updated_at",
  },
  price_columns: {
    erp_sku_id: "erp_sku_id",
    price_list_code: "price_list_code",
    currency: "currency",
    list_price: "list_price",
    unit_cost: "unit_cost",
    min_margin_pct: "min_margin_pct",
    price_updated_at: "price_updated_at",
  },
  stock_columns: {
    erp_sku_id: "erp_sku_id",
    branch_code: "branch_code",
    branch_name: "branch_name",
    qty_on_hand: "qty_on_hand",
    qty_committed: "qty_committed",
    qty_available: "qty_available",
    snapshot_at: "snapshot_at",
  },
  customer_columns: {
    erp_customer_id: "erp_customer_id",
    rfc: "rfc",
    legal_name: "legal_name",
    segment: "segment",
    price_list_code: "price_list_code",
    default_discount_pct: "default_discount_pct",
    brand_discounts: "brand_discounts",
    credit_status: "credit_status",
    payment_terms_days: "payment_terms_days",
  },
};

/** Typical messy Spanish ERP export headers used by the demo Excel catalog. */
export const SANDBOX_XLSX_PROFILE: ColumnMappingProfile = {
  id: "sandbox-xlsx-spanish",
  distributor_id: "00000000-0000-4000-8000-000000000001",
  name: "Sandbox Excel encabezados ES",
  source_kind: "XLSX",
  header_row: 1,
  sku_columns: {
    erp_sku_id: "Clave",
    erp_code: "Codigo",
    manufacturer_part_number: "MPN",
    raw_description: "Descripcion",
    brand_raw: "Marca",
    category_raw: "Categoria",
    selling_uom: "UDM",
    base_uom: "UDM_BASE",
    pack_conversion_factor: "Factor",
    is_copper_indexed: "Cobre",
    is_active: "Activo",
    sat_clave_prod_serv: "SAT",
    updated_at: "Actualizado",
  },
  price_columns: {
    erp_sku_id: "Clave",
    price_list_code: "Lista",
    currency: "Moneda",
    list_price: "Precio",
    unit_cost: "Costo",
    min_margin_pct: "MargenMin",
    price_updated_at: "FechaPrecio",
  },
};
