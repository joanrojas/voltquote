/** Shared by the import page and the server. No server-only imports here. */
export const CATALOG_FIELDS = [
  { key: "erp_sku_id", label: "SKU o clave", hint: "El código con el que identificas el producto", required: true },
  { key: "raw_description", label: "Descripción", hint: "", required: true },
  { key: "list_price", label: "Precio de lista", hint: "Sin IVA", required: true },
  { key: "currency", label: "Moneda", hint: "Pesos (MXN) o dólares (USD)", required: true },
  { key: "selling_uom", label: "Unidad de venta", hint: "Pieza, metro, rollo…", required: true },
  { key: "pack_size", label: "Piezas por caja", hint: "Cuántas piezas trae una caja. Sin este dato no cotizamos cajas.", required: false },
  { key: "brand_raw", label: "Marca", hint: "", required: false },
  { key: "manufacturer_part_number", label: "Código de fabricante", hint: "", required: false },
  { key: "unit_cost", label: "Costo", hint: "Sirve para cuidar tu margen", required: false },
  { key: "qty_on_hand", label: "Existencia", hint: "", required: false },
  { key: "branch_code", label: "Sucursal", hint: "", required: false },
  { key: "price_updated_at", label: "Fecha del precio", hint: "Día/mes/año", required: false },
] as const;

export type CatalogFieldKey = (typeof CATALOG_FIELDS)[number]["key"];

export const CATALOG_CURRENCIES = [
  { value: "MXN", label: "Todo el archivo está en pesos (MXN)" },
  { value: "USD", label: "Todo el archivo está en dólares (USD)" },
] as const;

export const CATALOG_UOMS = [
  { value: "PZA", label: "Todo se vende por pieza" },
  { value: "M", label: "Todo se vende por metro" },
  { value: "RLL100", label: "Todo se vende por rollo de 100 m" },
  { value: "CAR1000", label: "Todo se vende por carrete de 1000 m" },
] as const;

/** Column of the file for each field, or one value for the whole file. */
export interface CatalogMapping {
  columns: Partial<Record<CatalogFieldKey, string>>;
  currency?: (typeof CATALOG_CURRENCIES)[number]["value"];
  selling_uom?: (typeof CATALOG_UOMS)[number]["value"];
}

export interface CatalogIssue {
  row_number: number | null;
  erp_sku_id: string | null;
  error_code: string;
  message: string;
}

export interface CatalogPriceChange {
  erp_sku_id: string;
  previous_price: number;
  next_price: number;
  change_pct: number;
}

export interface CatalogRefreshComparison {
  new_skus: string[];
  changed_skus: string[];
  missing_skus: string[];
  largest_price_changes: CatalogPriceChange[];
  needs_confirmation: boolean;
  confirmation_reasons: string[];
}

export interface CatalogImportPreview {
  filename: string;
  /** ERP name when its headers were recognized. */
  format_label: string | null;
  /** RECOGNIZED: known headers. SAVED: the tenant's last choice. MANUAL: this request's choice. */
  mapping_source: "RECOGNIZED" | "SAVED" | "MANUAL" | "NONE";
  needs_mapping: boolean;
  missing_fields: CatalogFieldKey[];
  mapping: CatalogMapping;
  detected_columns: string[];
  sample_rows: Array<Record<string, string>>;
  /** First products as they will be saved. */
  interpreted_rows: Array<{
    erp_sku_id: string;
    raw_description: string;
    brand_raw: string;
    list_price: number | null;
    currency: string | null;
    selling_uom: string;
    pack_size: number | null;
  }>;
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  warning_rows: number;
  errors: CatalogIssue[];
  warnings: CatalogIssue[];
  notices: string[];
  diff_summary: { new_skus: number; updated_skus: number; unchanged_skus: number };
  refresh: CatalogRefreshComparison;
}

export interface CatalogImportSummary {
  skus_created: number;
  skus_updated: number;
  skus_unchanged: number;
  errors_omitted: number;
  /** Sample. The full list would bloat the saved workspace. */
  prices_preserved: Array<{ erp_sku_id: string; price_updated_at: string; synced_at: string }>;
  message: string;
}

export function catalogFieldLabel(key: CatalogFieldKey): string {
  return CATALOG_FIELDS.find((field) => field.key === key)!.label;
}
