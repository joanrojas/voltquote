import type { ColumnMappingProfileConfig } from "@voltquote/schema";
import { loadBuiltinPreset } from "@voltquote/erp-connectors";
import { z } from "zod";
import {
  CATALOG_CURRENCIES,
  CATALOG_FIELDS,
  CATALOG_UOMS,
  catalogFieldLabel,
  type CatalogFieldKey,
  type CatalogImportPreview,
  type CatalogMapping,
} from "./catalog-fields";
import type { CatalogTable } from "./catalog-table";
import { ApiError } from "./errors";

const FIELD_KEYS: CatalogFieldKey[] = CATALOG_FIELDS.map((field) => field.key);
const columnName = z.string().min(1).max(200);

function enumOf<T extends string>(rows: ReadonlyArray<{ value: T }>) {
  return z.enum(rows.map((row) => row.value) as [T, ...T[]]);
}

export const CatalogMappingSchema = z
  .object({
    columns: z
      .object(
        Object.fromEntries(FIELD_KEYS.map((key) => [key, columnName.optional()])) as Record<
          CatalogFieldKey,
          z.ZodOptional<typeof columnName>
        >,
      )
      .strict(),
    currency: enumOf(CATALOG_CURRENCIES).optional(),
    selling_uom: enumOf(CATALOG_UOMS).optional(),
  })
  .strict();

/** A saved choice applies only to files with exactly the same headers. */
export const SavedCatalogMappingSchema = z.object({
  headers: z.array(z.string()),
  mapping: CatalogMappingSchema,
});

export type SavedCatalogMapping = z.infer<typeof SavedCatalogMappingSchema>;

export function parseCatalogMapping(raw: string | null): CatalogMapping | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = undefined;
  }
  const parsed = CatalogMappingSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "La selección de columnas no es válida. Vuelve a elegirlas.");
  }
  return parsed.data;
}

const PRESET_LABELS: Record<string, string> = {
  microsip_articulos_txt: "Microsip",
  contpaqi_productos_xlsx: "CONTPAQi Comercial",
  aspel_sae_inve_xlsx: "Aspel SAE",
};

/** Other names distributors give each column. They only prefill the form. */
const SUGGESTIONS: Record<CatalogFieldKey, string[]> = {
  erp_sku_id: [
    "sku",
    "clave",
    "codigo",
    "codigoarticulo",
    "clavearticulo",
    "codigoproducto",
    "claveproducto",
    "codigointerno",
    "claveinterna",
    "articulo",
    "idproducto",
    "item",
  ],
  raw_description: [
    "descripcion",
    "descripcionarticulo",
    "descripcionproducto",
    "descripciondelproducto",
    "nombreproducto",
    "nombre",
    "producto",
    "concepto",
    "detalle",
  ],
  list_price: [
    "preciolista",
    "preciodelista",
    "precio",
    "preciounitario",
    "precioventa",
    "preciopublico",
    "punitario",
  ],
  currency: ["moneda", "divisa"],
  selling_uom: ["unidad", "unidadventa", "unidaddeventa", "unidadmedida", "unidaddemedida", "udm", "um", "uom"],
  pack_size: [
    "piezascaja",
    "piezasporcaja",
    "pzascaja",
    "pzasporcaja",
    "packsize",
    "empaque",
    "cantidadempaque",
    "factor",
    "factorconversion",
    "piezasempaque",
  ],
  brand_raw: ["marca", "fabricante"],
  manufacturer_part_number: [
    "codigofabricante",
    "codigodefabricante",
    "numerodeparte",
    "noparte",
    "nodeparte",
    "mpn",
    "modelo",
  ],
  unit_cost: ["costo", "costounitario", "ultimocosto", "costopromedio", "preciocosto"],
  qty_on_hand: ["existencia", "existencias", "stock", "inventario", "disponible"],
  branch_code: ["sucursal", "almacen", "bodega"],
  price_updated_at: ["fechaprecio", "fechadeprecio", "fechadelprecio", "fechaactualizacion", "ultimaactualizacion"],
};

/** Plain spellings the canonical unit table does not list. */
const EXTRA_UOMS = { PZAS: "PZA", PZS: "PZA", PIEZAS: "PZA", METRO: "M", METROS: "M" };

/** Box units never inherit a default of 10 pieces. Size comes from Piezas por caja. */
const BOX_UOMS: Record<string, { selling_uom: string; base_uom: string; pack_conversion_factor: string }> = {
  CJA: { selling_uom: "CJA10", base_uom: "PZA", pack_conversion_factor: "1.0000" },
  CJA10: { selling_uom: "CJA10", base_uom: "PZA", pack_conversion_factor: "1.0000" },
  CJA25: { selling_uom: "CJA10", base_uom: "PZA", pack_conversion_factor: "1.0000" },
  CAJA: { selling_uom: "CJA10", base_uom: "PZA", pack_conversion_factor: "1.0000" },
  CAJAS: { selling_uom: "CJA10", base_uom: "PZA", pack_conversion_factor: "1.0000" },
};

const BLANK_CURRENCY = "SIN MONEDA";
const BLANK_UOM = "SIN UNIDAD";
const FIXED_SOURCE = "__valor_fijo__";

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function detectPreset(headers: string[]): string {
  const upper = headers.map((h) => h.trim().toUpperCase());
  if (upper.includes("ARTICULO_ID") || upper.includes("CLAVE_ARTICULO")) return "microsip_articulos_txt";
  if (upper.includes("CCODIGOPRODUCTO") || upper.includes("CNOMBREPRODUCTO")) return "contpaqi_productos_xlsx";
  if (upper.includes("CVE_ART") || upper.includes("UNI_MED")) return "aspel_sae_inve_xlsx";
  return "generic_distributor_excel";
}

function suggestOptionalColumns(mapping: CatalogMapping, byFold: Map<string, string>): void {
  const taken = new Set(Object.values(mapping.columns));
  for (const key of FIELD_KEYS) {
    if (mapping.columns[key]) continue;
    const header = SUGGESTIONS[key].map((name) => byFold.get(name)).find((name) => name && !taken.has(name));
    if (!header) continue;
    mapping.columns[key] = header;
    taken.add(header);
  }
}

function missingFields(mapping: CatalogMapping): CatalogFieldKey[] {
  return CATALOG_FIELDS.filter((field) => {
    if (!field.required || mapping.columns[field.key]) return false;
    if (field.key === "currency") return !mapping.currency;
    if (field.key === "selling_uom") return !mapping.selling_uom;
    return true;
  }).map((field) => field.key);
}

function assertColumnsUsable(mapping: CatalogMapping, table: CatalogTable): void {
  const usedBy = new Map<string, CatalogFieldKey>();
  const codes: CatalogFieldKey[] = ["erp_sku_id", "manufacturer_part_number"];
  for (const key of FIELD_KEYS) {
    const column = mapping.columns[key];
    if (!column) continue;
    if (!table.headers.includes(column)) {
      throw new ApiError(400, "VALIDATION_ERROR", `El archivo no tiene la columna "${column}". Vuelve a elegirla.`);
    }
    if (table.duplicate_headers.includes(column)) {
      throw new ApiError(
        422,
        "CATALOG_DUPLICATE_COLUMN",
        `El archivo tiene más de una columna "${column}". Cambia el nombre de una y vuelve a subirlo.`,
      );
    }
    const other = usedBy.get(column);
    if (other && !(codes.includes(other) && codes.includes(key))) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `Elegiste "${column}" para ${catalogFieldLabel(other)} y para ${catalogFieldLabel(key)}. Usa columnas distintas.`,
      );
    }
    usedBy.set(column, key);
  }
}

function sameHeaders(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((header, idx) => header === b[idx]);
}

export interface ResolvedMapping {
  source: CatalogImportPreview["mapping_source"];
  preset: string;
  format_label: string | null;
  mapping: CatalogMapping;
  missing: CatalogFieldKey[];
  /** Null until every required field has a column or a fixed value. */
  profile: ColumnMappingProfileConfig | null;
}

export function resolveMapping(
  table: CatalogTable,
  requested: CatalogMapping | null,
  saved: SavedCatalogMapping | null,
): ResolvedMapping {
  const presetName = detectPreset(table.headers);
  const preset = loadBuiltinPreset(presetName);

  if (requested || (saved && sameHeaders(saved.headers, table.headers))) {
    const mapping = requested ?? saved!.mapping;
    assertColumnsUsable(mapping, table);
    return resolved(requested ? "MANUAL" : "SAVED", mapping);
  }

  const byFold = new Map(table.headers.map((header) => [fold(header), header]));
  const mapping: CatalogMapping = { columns: {} };
  for (const key of FIELD_KEYS) {
    const entry = preset.column_map[key];
    const header = entry ? byFold.get(fold(String(entry.source))) : undefined;
    if (header) mapping.columns[key] = header;
  }
  // ERP presets document a default for these columns. Other files must choose.
  if (!mapping.columns.currency && preset.column_map.currency?.default_value === "MXN") mapping.currency = "MXN";
  if (!mapping.columns.selling_uom && preset.column_map.selling_uom?.default_value === "PZA") {
    mapping.selling_uom = "PZA";
  }
  if (missingFields(mapping).length === 0) {
    suggestOptionalColumns(mapping, byFold);
    assertColumnsUsable(mapping, table);
    return resolved("RECOGNIZED", mapping);
  }

  suggestOptionalColumns(mapping, byFold);
  return resolved("NONE", mapping);

  function resolved(source: ResolvedMapping["source"], choice: CatalogMapping): ResolvedMapping {
    const missing = missingFields(choice);
    return {
      source,
      preset: presetName,
      format_label: source === "RECOGNIZED" ? (PRESET_LABELS[presetName] ?? null) : null,
      mapping: choice,
      missing,
      // Suggested columns are never imported before the user confirms them.
      profile: source !== "NONE" && missing.length === 0 ? buildProfile(preset, choice, table) : null,
    };
  }
}

function buildProfile(
  preset: ColumnMappingProfileConfig,
  mapping: CatalogMapping,
  table: CatalogTable,
): ColumnMappingProfileConfig {
  const sourceFor = (header: string): string | number =>
    table.format === "XLSX" ? table.column_index[header]! : header;
  const column_map: ColumnMappingProfileConfig["column_map"] = {};

  // ERP-only columns (SAT key, internal code) keep the preset mapping.
  for (const [key, entry] of Object.entries(preset.column_map)) {
    if ((FIELD_KEYS as string[]).includes(key)) continue;
    const header = table.headers.find((name) => fold(name) === fold(String(entry.source)));
    if (header) column_map[key] = { ...entry, source: sourceFor(header) };
  }
  for (const key of FIELD_KEYS) {
    const header = mapping.columns[key];
    if (!header) continue;
    const entry: ColumnMappingProfileConfig["column_map"][string] = { source: sourceFor(header), transforms: ["TRIM"] };
    if (key === "list_price" || key === "unit_cost") entry.transforms = ["TRIM", "STRIP_CURRENCY"];
    // A blank cell must be reported, never assumed to be pesos or pieces.
    if (key === "currency") Object.assign(entry, { transforms: ["TRIM", "UPPER"], default_value: BLANK_CURRENCY });
    if (key === "selling_uom") Object.assign(entry, { transforms: ["TRIM", "UPPER"], default_value: BLANK_UOM });
    column_map[key] = entry;
  }
  column_map.currency ??= { source: FIXED_SOURCE, default_value: mapping.currency };
  column_map.selling_uom ??= { source: FIXED_SOURCE, default_value: mapping.selling_uom };
  column_map.erp_code ??= column_map.erp_sku_id!;

  const uom_map = { ...preset.uom_map };
  for (const [alias, uom] of Object.entries(EXTRA_UOMS)) {
    uom_map[alias] ??= { selling_uom: uom, base_uom: uom, pack_conversion_factor: "1.0000" };
  }
  for (const [alias, mapped] of Object.entries(BOX_UOMS)) {
    uom_map[alias] = mapped;
  }
  return {
    ...preset,
    file_options: {
      ...preset.file_options,
      encoding: "AUTO",
      delimiter: table.delimiter,
      header_row_index: table.header_index,
      skip_preamble: false,
    },
    column_map,
    uom_map,
  };
}

/** Rewrites parser errors, which name internal fields, for the person importing. */
export function explainIssue(code: string, message: string, sku: string | null): string {
  const value = message.includes(":") ? message.slice(message.indexOf(":") + 1).trim() : "";
  if (code === "UNMAPPED_UOM") {
    if (value === BLANK_UOM) return "Falta la unidad de venta.";
    return `No reconocemos la unidad "${value}". Usa PZA, M, RLL100 (rollo de 100 m), CAR1000 (carrete de 1000 m), CAJA, TRM3M, KG o JGO.`;
  }
  if (code === "UNSUPPORTED_CURRENCY") {
    if (value === BLANK_CURRENCY) return "Falta la moneda.";
    return `No reconocemos la moneda "${value}". Usa MXN o USD.`;
  }
  if (code === "DUPLICATE_SKU") return `El SKU ${sku ?? ""} está repetido en el archivo. Deja una sola fila por SKU.`;
  if (code === "UOM_MISMATCH_SUSPECTED") {
    return "La descripción dice rollo o carrete, pero la unidad es metro. Revisa que el precio sea por metro.";
  }
  const missing = /^Valor faltante para (\w+)/.exec(message)?.[1];
  if (missing) {
    const field = CATALOG_FIELDS.find((row) => row.key === missing);
    return field ? `Falta el dato: ${field.label}.` : "Falta un dato obligatorio.";
  }
  if (message.startsWith("Número inválido")) return `"${value}" no es un número válido.`;
  if (message.startsWith("Número vacío")) return "Falta un número.";
  if (message.startsWith("Fecha inválida") || message.startsWith("Mes inválido")) {
    return `La fecha "${value}" no es válida. Usa día/mes/año, por ejemplo 18/12/2026.`;
  }
  if (message.startsWith("AGGREGATE_BRANCH_STOCK")) {
    return `El SKU ${sku ?? ""} aparece en varias filas con distinta descripción o unidad.`;
  }
  return "La fila tiene datos que no pudimos leer.";
}
