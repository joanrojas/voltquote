import type {
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
} from "@voltquote/schema";
import {
  CanonicalCustomerRecordSchema,
  CanonicalPriceRecordSchema,
  CanonicalSkuRecordSchema,
  CanonicalStockRecordSchema,
} from "@voltquote/schema";
import { asBool, asNumber, readCsvFile, readXlsxFile } from "./parse.js";
import type { ColumnMappingProfile, ConnectorHealth, ErpConnector, IngestSnapshot } from "./types.js";

export interface Tier1Sources {
  skuPath: string;
  pricePath?: string;
  stockPath?: string;
  customerPath?: string;
}

export class MemoryMappingStore {
  private readonly profiles = new Map<string, ColumnMappingProfile>();

  save(profile: ColumnMappingProfile) {
    this.profiles.set(profileKey(profile.distributor_id, profile.name), profile);
  }

  get(distributorId: string, name: string): ColumnMappingProfile | undefined {
    return this.profiles.get(profileKey(distributorId, name));
  }

  list(distributorId: string): ColumnMappingProfile[] {
    return [...this.profiles.values()].filter((p) => p.distributor_id === distributorId);
  }
}

function profileKey(distributorId: string, name: string) {
  return `${distributorId}::${name}`;
}

export class Tier1FileConnector implements ErpConnector {
  readonly tier = 1 as const;
  readonly erp_type = "CSV_EXCEL";

  constructor(
    private readonly distributorId: string,
    private readonly profile: ColumnMappingProfile,
    private readonly sources: Tier1Sources,
  ) {}

  async health(): Promise<ConnectorHealth> {
    return {
      ok: true,
      tier: 1,
      erp_type: this.erp_type,
      detail: `Tier 1 file connector using profile ${this.profile.name}`,
    };
  }

  async ingestSkus(): Promise<CanonicalSkuRecord[]> {
    const rows = await this.readTable(this.sources.skuPath);
    const map = this.profile.sku_columns;
    return rows.map((row) =>
      CanonicalSkuRecordSchema.parse({
        erp_sku_id: required(row, map.erp_sku_id),
        erp_code: required(row, map.erp_code),
        manufacturer_part_number: required(row, map.manufacturer_part_number),
        raw_description: required(row, map.raw_description),
        brand_raw: required(row, map.brand_raw),
        category_raw: required(row, map.category_raw),
        selling_uom: required(row, map.selling_uom),
        base_uom: required(row, map.base_uom),
        pack_conversion_factor: asNumber(required(row, map.pack_conversion_factor)),
        is_copper_indexed: asBool(required(row, map.is_copper_indexed)),
        is_active: asBool(row[map.is_active ?? ""] ?? "SI"),
        sat_clave_prod_serv: required(row, map.sat_clave_prod_serv),
        updated_at: required(row, map.updated_at),
      }),
    );
  }

  async ingestPrices(): Promise<CanonicalPriceRecord[]> {
    if (!this.sources.pricePath || !this.profile.price_columns) return [];
    const rows = await this.readTable(this.sources.pricePath);
    const map = this.profile.price_columns;
    return rows.map((row) =>
      CanonicalPriceRecordSchema.parse({
        erp_sku_id: required(row, map.erp_sku_id),
        price_list_code: required(row, map.price_list_code),
        currency: required(row, map.currency),
        list_price: asNumber(required(row, map.list_price)),
        unit_cost: asNumber(required(row, map.unit_cost)),
        min_margin_pct: asNumber(required(row, map.min_margin_pct)),
        price_updated_at: required(row, map.price_updated_at),
      }),
    );
  }

  async ingestStock(): Promise<CanonicalStockRecord[]> {
    if (!this.sources.stockPath || !this.profile.stock_columns) return [];
    const rows = await this.readTable(this.sources.stockPath);
    const map = this.profile.stock_columns;
    return rows.map((row) =>
      CanonicalStockRecordSchema.parse({
        erp_sku_id: required(row, map.erp_sku_id),
        branch_code: required(row, map.branch_code),
        branch_name: required(row, map.branch_name),
        qty_on_hand: asNumber(required(row, map.qty_on_hand)),
        qty_committed: asNumber(required(row, map.qty_committed)),
        qty_available: asNumber(required(row, map.qty_available)),
        snapshot_at: required(row, map.snapshot_at),
      }),
    );
  }

  async ingestCustomers(): Promise<CanonicalCustomerRecord[]> {
    if (!this.sources.customerPath || !this.profile.customer_columns) return [];
    const rows = await this.readTable(this.sources.customerPath);
    const map = this.profile.customer_columns;
    return rows.map((row) => {
      const discountsRaw = row[map.brand_discounts ?? ""] ?? "{}";
      let brand_discounts: Record<string, number> = {};
      try {
        brand_discounts = JSON.parse(discountsRaw.replace(/'/g, '"')) as Record<string, number>;
      } catch {
        brand_discounts = {};
      }
      return CanonicalCustomerRecordSchema.parse({
        erp_customer_id: required(row, map.erp_customer_id),
        rfc: required(row, map.rfc),
        legal_name: required(row, map.legal_name),
        segment: required(row, map.segment),
        price_list_code: required(row, map.price_list_code),
        default_discount_pct: asNumber(required(row, map.default_discount_pct)),
        brand_discounts,
        credit_status: required(row, map.credit_status),
        payment_terms_days: asNumber(required(row, map.payment_terms_days)),
      });
    });
  }

  async ingestAll(): Promise<IngestSnapshot> {
    const [skus, prices, stock, customers] = await Promise.all([
      this.ingestSkus(),
      this.ingestPrices(),
      this.ingestStock(),
      this.ingestCustomers(),
    ]);
    return {
      distributor_id: this.distributorId,
      skus,
      prices,
      stock,
      customers,
      source: this.sources.skuPath,
      ingested_at: new Date().toISOString(),
    };
  }

  private async readTable(path: string): Promise<Array<Record<string, string>>> {
    if (path.toLowerCase().endsWith(".xlsx") || path.toLowerCase().endsWith(".xls")) {
      return readXlsxFile(path, this.profile.header_row);
    }
    return readCsvFile(path, this.profile.delimiter ?? ",");
  }
}

function required(row: Record<string, string>, column: string | undefined): string {
  if (!column) throw new Error("Columna de mapeo faltante");
  const value = row[column];
  if (value === undefined || value === "") {
    throw new Error(`Valor faltante para columna ${column}`);
  }
  return value;
}

/** Placeholders for later waves — contract only. */
export class Tier2WindowsAgentStub implements ErpConnector {
  readonly tier = 2 as const;
  constructor(readonly erp_type: string) {}
  async health(): Promise<ConnectorHealth> {
    return { ok: false, tier: 2, erp_type: this.erp_type, detail: "Tier 2 Go agent ships in Wave 3" };
  }
  async ingestSkus(): Promise<CanonicalSkuRecord[]> {
    throw new Error("Tier 2 not implemented in Wave 1");
  }
  async ingestPrices(): Promise<CanonicalPriceRecord[]> {
    throw new Error("Tier 2 not implemented in Wave 1");
  }
  async ingestStock(): Promise<CanonicalStockRecord[]> {
    throw new Error("Tier 2 not implemented in Wave 1");
  }
  async ingestCustomers(): Promise<CanonicalCustomerRecord[]> {
    throw new Error("Tier 2 not implemented in Wave 1");
  }
  async ingestAll(): Promise<IngestSnapshot> {
    throw new Error("Tier 2 not implemented in Wave 1");
  }
}

export class Tier3CloudAdapterStub implements ErpConnector {
  readonly tier = 3 as const;
  constructor(readonly erp_type: string) {}
  async health(): Promise<ConnectorHealth> {
    return { ok: false, tier: 3, erp_type: this.erp_type, detail: "Tier 3 SAP B1/Odoo adapters ship in Wave 3" };
  }
  async ingestSkus(): Promise<CanonicalSkuRecord[]> {
    throw new Error("Tier 3 not implemented in Wave 1");
  }
  async ingestPrices(): Promise<CanonicalPriceRecord[]> {
    throw new Error("Tier 3 not implemented in Wave 1");
  }
  async ingestStock(): Promise<CanonicalStockRecord[]> {
    throw new Error("Tier 3 not implemented in Wave 1");
  }
  async ingestCustomers(): Promise<CanonicalCustomerRecord[]> {
    throw new Error("Tier 3 not implemented in Wave 1");
  }
  async ingestAll(): Promise<IngestSnapshot> {
    throw new Error("Tier 3 not implemented in Wave 1");
  }
}
