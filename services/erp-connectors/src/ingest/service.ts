import { createHash, randomUUID } from "node:crypto";
import {
  CanonicalCustomerRecordSchema,
  CanonicalPriceRecordSchema,
  CanonicalSkuRecordSchema,
  CanonicalStockRecordSchema,
  DEFAULT_COPPER_TTL_HOURS,
  type AuditEvent,
  type CanonicalCustomerRecord,
  type CanonicalPriceRecord,
  type CanonicalSkuRecord,
  type CanonicalStockRecord,
  type ChunkReceipt,
  type ColumnMappingProfileConfig,
  type ErpColumnMappingProfile,
  type ErpSyncRun,
  type IngestEntityType,
} from "@voltquote/schema";
import { D } from "@voltquote/pricing";
import {
  computeQtyAvailable,
  detectCableUomMismatch,
  isCopperPriceStale,
  nfc,
  normalizeCurrency,
  normalizeRfc,
} from "../normalizers.js";
import type { AuthPrincipal, CommitResult, LiveCatalog, OpenRunInput, RowIssue, StageChunkInput } from "./types.js";

interface TenantState {
  copper_ttl_hours: number;
  live: LiveCatalog;
  runs: Map<string, ErpSyncRun>;
  receipts: Map<string, ChunkReceipt>;
  stageSku: Map<string, Map<string, CanonicalSkuRecord & { warnings: string[] }>>;
  stagePrice: Map<string, Map<string, CanonicalPriceRecord & { warnings: string[] }>>;
  stageStock: Map<string, Map<string, CanonicalStockRecord & { warnings: string[] }>>;
  stageCustomer: Map<string, Map<string, CanonicalCustomerRecord & { warnings: string[] }>>;
  issues: Map<string, RowIssue[]>;
  audit: AuditEvent[];
  profiles: Map<string, ErpColumnMappingProfile>;
  fullLocks: Set<string>;
}

export class IngestService {
  private readonly tokens = new Map<string, AuthPrincipal>();
  private readonly tenants = new Map<string, TenantState>();

  registerToken(principal: AuthPrincipal) {
    this.tokens.set(principal.token, principal);
    this.ensureTenant(principal.distributor_id);
  }

  authenticate(authorization: string | undefined): AuthPrincipal {
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    const principal = this.tokens.get(token);
    if (!principal) {
      const err = new Error("Unauthorized") as Error & { status: number };
      err.status = 401;
      throw err;
    }
    return principal;
  }

  liveCatalog(principal: AuthPrincipal): LiveCatalog {
    return this.tenant(principal).live;
  }

  /** Seed the in-memory live catalog so DELTA imports can merge field-by-field. */
  hydrateLiveCatalog(principal: AuthPrincipal, live: LiveCatalog): void {
    const tenant = this.tenant(principal);
    tenant.live.skus = new Map(live.skus);
    tenant.live.prices = new Map(live.prices);
    tenant.live.stock = new Map(live.stock);
    tenant.live.customers = new Map(live.customers);
    tenant.live.stock_by_branch = new Map(live.stock_by_branch);
  }

  openRun(principal: AuthPrincipal, input: OpenRunInput): ErpSyncRun {
    this.assertScope(principal, "ingest");
    const tenant = this.tenant(principal);
    const run: ErpSyncRun = {
      id: randomUUID(),
      distributor_id: principal.distributor_id,
      tier: input.tier,
      erp_type: input.erp_type,
      sync_mode: input.sync_mode,
      entity_types: input.entity_types,
      status: "OPEN",
      source_metadata: input.source_metadata ?? {},
      inserted: 0,
      updated: 0,
      unchanged: 0,
      deactivated: 0,
      rejected: 0,
      started_at: new Date().toISOString(),
      committed_at: null,
    };
    tenant.runs.set(run.id, run);
    tenant.stageSku.set(run.id, new Map());
    tenant.stagePrice.set(run.id, new Map());
    tenant.stageStock.set(run.id, new Map());
    tenant.stageCustomer.set(run.id, new Map());
    tenant.issues.set(run.id, []);
    return run;
  }

  stageChunk(principal: AuthPrincipal, input: StageChunkInput): ChunkReceipt {
    this.assertScope(principal, "ingest");
    const tenant = this.tenant(principal);
    const run = tenant.runs.get(input.sync_run_id);
    if (!run || run.distributor_id !== principal.distributor_id) {
      const err = new Error("Sync run not found") as Error & { status: number };
      err.status = 404;
      throw err;
    }
    if (run.status === "COMMITTED") {
      const err = new Error("Sync run already committed") as Error & { status: number };
      err.status = 409;
      throw err;
    }
    const existing = tenant.receipts.get(input.idempotency_key);
    if (existing) return existing;

    let accepted = 0;
    let rejected = 0;
    input.records.forEach((raw, idx) => {
      try {
        this.stageRecord(tenant, run, input.entity_type, raw);
        accepted++;
      } catch (err) {
        rejected++;
        tenant.issues.get(run.id)!.push({
          row_number: idx + 1,
          column: "",
          raw_value: JSON.stringify(raw),
          error_code: "ROW_REJECTED",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });

    run.status = "STAGING";
    run.rejected += rejected;
    const receipt: ChunkReceipt = {
      sync_run_id: run.id,
      entity_type: input.entity_type,
      chunk_seq: input.chunk_seq,
      idempotency_key: input.idempotency_key,
      accepted,
      rejected,
      received_at: new Date().toISOString(),
    };
    tenant.receipts.set(input.idempotency_key, receipt);
    return receipt;
  }

  commit(principal: AuthPrincipal, syncRunId: string): CommitResult {
    this.assertScope(principal, "ingest");
    const tenant = this.tenant(principal);
    const run = tenant.runs.get(syncRunId);
    if (!run || run.distributor_id !== principal.distributor_id) {
      const err = new Error("Sync run not found") as Error & { status: number };
      err.status = 404;
      throw err;
    }
    if (run.status === "COMMITTED") {
      return { run, stock_by_branch_refreshed: tenant.live.stock_by_branch.size };
    }

    const lockKeys =
      run.sync_mode === "FULL" ? run.entity_types.map((e) => `${principal.distributor_id}:${e}`) : [];
    for (const key of lockKeys) {
      if (tenant.fullLocks.has(key)) {
        const err = new Error("FULL reconciliation already in progress") as Error & { status: number };
        err.status = 409;
        throw err;
      }
    }
    for (const key of lockKeys) tenant.fullLocks.add(key);

    try {
      const nowIso = new Date().toISOString();
      this.mergeSkus(tenant, run, nowIso);
      this.mergePrices(tenant, run, nowIso);
      this.mergeStock(tenant, run);
      this.mergeCustomers(tenant, run, nowIso);
      const refreshed = this.refreshStockByBranch(tenant);
      run.status = "COMMITTED";
      run.committed_at = nowIso;
      tenant.audit.push({
        id: randomUUID(),
        distributor_id: principal.distributor_id,
        user_id: null,
        entity_type: "ErpSyncRun",
        entity_id: run.id,
        action: "SYNC_CATALOG",
        payload: {
          sync_run_id: run.id,
          inserted: run.inserted,
          updated: run.updated,
          unchanged: run.unchanged,
          deactivated: run.deactivated,
          rejected: run.rejected,
        },
        created_at: nowIso,
      });
      return { run, stock_by_branch_refreshed: refreshed };
    } finally {
      for (const key of lockKeys) tenant.fullLocks.delete(key);
    }
  }

  getRun(principal: AuthPrincipal, syncRunId: string) {
    const tenant = this.tenant(principal);
    const run = tenant.runs.get(syncRunId);
    if (!run || run.distributor_id !== principal.distributor_id) {
      const err = new Error("Sync run not found") as Error & { status: number };
      err.status = 404;
      throw err;
    }
    return { run, errors: tenant.issues.get(syncRunId) ?? [], audit: tenant.audit.filter((a) => a.entity_id === syncRunId) };
  }

  saveProfile(principal: AuthPrincipal, name: string, config: ColumnMappingProfileConfig): ErpColumnMappingProfile {
    const tenant = this.tenant(principal);
    const now = new Date().toISOString();
    const profile: ErpColumnMappingProfile = {
      id: randomUUID(),
      distributor_id: principal.distributor_id,
      name,
      erp_type: config.erp_type,
      entity_type: config.entity_type,
      version: 1,
      is_default: false,
      config,
      created_at: now,
      updated_at: now,
    };
    tenant.profiles.set(profile.id, profile);
    return profile;
  }

  listProfiles(principal: AuthPrincipal): ErpColumnMappingProfile[] {
    return [...this.tenant(principal).profiles.values()];
  }

  getProfile(principal: AuthPrincipal, id: string): ErpColumnMappingProfile | undefined {
    const profile = this.tenant(principal).profiles.get(id);
    if (profile && profile.distributor_id !== principal.distributor_id) return undefined;
    return profile;
  }

  recordExport(
    principal: AuthPrincipal,
    quoteId: string,
    artifact: { format: string; sha256: string; filename: string },
  ) {
    this.tenant(principal).audit.push({
      id: randomUUID(),
      distributor_id: principal.distributor_id,
      user_id: null,
      entity_type: "Quote",
      entity_id: quoteId,
      action: "EXPORT_ERP",
      payload: { format: artifact.format, quote_id: quoteId, file_sha256: artifact.sha256, filename: artifact.filename },
      created_at: new Date().toISOString(),
    });
  }

  auditEvents(principal: AuthPrincipal): AuditEvent[] {
    return this.tenant(principal).audit;
  }

  copperFreshness(principal: AuthPrincipal, now = new Date()) {
    const tenant = this.tenant(principal);
    const out: Array<{ erp_sku_id: string; is_stale_copper: boolean; price_updated_at: string; synced_at: string }> = [];
    for (const [key, price] of tenant.live.prices) {
      const sku = tenant.live.skus.get(price.erp_sku_id);
      out.push({
        erp_sku_id: price.erp_sku_id,
        price_updated_at: price.price_updated_at,
        synced_at: price.synced_at,
        is_stale_copper: isCopperPriceStale({
          is_copper_indexed: sku?.is_copper_indexed ?? false,
          price_updated_at: price.price_updated_at,
          now,
          copper_ttl_hours: tenant.copper_ttl_hours ?? DEFAULT_COPPER_TTL_HOURS,
        }),
      });
      void key;
    }
    return out;
  }

  private stageRecord(tenant: TenantState, run: ErpSyncRun, entity: IngestEntityType, raw: unknown) {
    if (entity === "SKU") {
      const rec = this.normalizeSku(raw);
      tenant.stageSku.get(run.id)!.set(rec.erp_sku_id, rec);
      return;
    }
    if (entity === "PRICE") {
      const rec = this.normalizePrice(raw);
      tenant.stagePrice.get(run.id)!.set(`${rec.erp_sku_id}::${rec.price_list_code}`, rec);
      return;
    }
    if (entity === "STOCK") {
      const rec = this.normalizeStock(raw);
      tenant.stageStock.get(run.id)!.set(`${rec.erp_sku_id}::${rec.branch_code}`, rec);
      return;
    }
    const rec = this.normalizeCustomer(raw);
    tenant.stageCustomer.get(run.id)!.set(rec.erp_customer_id, rec);
  }

  private normalizeSku(raw: unknown): CanonicalSkuRecord & { warnings: string[] } {
    const input = raw as Record<string, unknown>;
    const parsed = CanonicalSkuRecordSchema.parse({
      ...input,
      raw_description: nfc(String(input.raw_description ?? "")),
      manufacturer_part_number: String(input.manufacturer_part_number || input.erp_code || input.erp_sku_id),
      brand_raw: String(input.brand_raw || "SIN MARCA"),
      category_raw: String(input.category_raw || "SIN CATEGORIA"),
      sat_clave_prod_serv: String(input.sat_clave_prod_serv || "00000000"),
      pack_conversion_factor: Number(input.pack_conversion_factor),
    });
    if (D(parsed.pack_conversion_factor).lte(0)) throw new Error("pack_conversion_factor must be > 0");
    const warnings: string[] = [];
    const mismatch = detectCableUomMismatch(parsed);
    if (mismatch) warnings.push(mismatch.code);
    return { ...parsed, warnings };
  }

  private normalizePrice(raw: unknown): CanonicalPriceRecord & { warnings: string[] } {
    const input = { ...(raw as Record<string, unknown>) };
    const currency = normalizeCurrency(String(input.currency ?? ""));
    if (!currency.currency) throw new Error("UNSUPPORTED_CURRENCY");
    input.currency = currency.currency;
    if (input.unit_cost === undefined || input.unit_cost === null || input.unit_cost === "") input.unit_cost = 0;
    if (input.min_margin_pct === undefined || input.min_margin_pct === null || input.min_margin_pct === "") {
      input.min_margin_pct = 0;
    }
    const parsed = CanonicalPriceRecordSchema.parse({
      ...input,
      list_price: Number(input.list_price),
      unit_cost: Number(input.unit_cost),
      min_margin_pct: Number(input.min_margin_pct),
    });
    if (!parsed.price_updated_at) throw new Error("price_updated_at is required");
    return { ...parsed, warnings: [] };
  }

  private normalizeStock(raw: unknown): CanonicalStockRecord & { warnings: string[] } {
    const input = raw as Record<string, unknown>;
    const qty = computeQtyAvailable(
      Number(input.qty_on_hand ?? 0),
      Number(input.qty_committed ?? 0),
      input.qty_available === undefined || input.qty_available === null || input.qty_available === ""
        ? null
        : Number(input.qty_available),
    );
    const parsed = CanonicalStockRecordSchema.parse({
      ...input,
      qty_on_hand: Number(input.qty_on_hand ?? 0),
      qty_committed: Number(input.qty_committed ?? 0),
      qty_available: qty.qty_available.toNumber(),
    });
    return { ...parsed, warnings: qty.warning ? [qty.warning.code] : [] };
  }

  private normalizeCustomer(raw: unknown): CanonicalCustomerRecord & { warnings: string[] } {
    const input = { ...(raw as Record<string, unknown>) };
    const rfc = normalizeRfc(input.rfc === undefined || input.rfc === null ? null : String(input.rfc));
    input.rfc = rfc.rfc ?? "XAXX010101000";
    if (input.default_discount_pct === undefined) input.default_discount_pct = 0;
    if (input.brand_discounts === undefined) input.brand_discounts = {};
    if (input.payment_terms_days === undefined) input.payment_terms_days = 0;
    if (input.segment === undefined || input.segment === "") input.segment = "OTHER";
    if (input.price_list_code === undefined || input.price_list_code === "") input.price_list_code = "LISTA_BASE";
    if (input.credit_status === undefined || input.credit_status === "") input.credit_status = "ACTIVE";
    const parsed = CanonicalCustomerRecordSchema.parse(input);
    return { ...parsed, warnings: rfc.warning ? [rfc.warning.code] : [] };
  }

  private mergeSkus(tenant: TenantState, run: ErpSyncRun, nowIso: string) {
    const staged = tenant.stageSku.get(run.id)!;
    if (staged.size === 0 && !run.entity_types.includes("SKU")) return;
    for (const rec of staged.values()) {
      const prev = tenant.live.skus.get(rec.erp_sku_id);
      const merged = mergeSkuFields(prev, rec);
      if (!prev) run.inserted++;
      else if (skuEqual(prev, merged)) run.unchanged++;
      else run.updated++;
      tenant.live.skus.set(rec.erp_sku_id, merged);
    }
    if (run.sync_mode === "FULL" && run.entity_types.includes("SKU")) {
      for (const [id, sku] of tenant.live.skus) {
        if (!staged.has(id) && sku.is_active) {
          tenant.live.skus.set(id, { ...sku, is_active: false, updated_at: nowIso });
          run.deactivated++;
        }
      }
    }
  }

  private mergePrices(tenant: TenantState, run: ErpSyncRun, nowIso: string) {
    const staged = tenant.stagePrice.get(run.id)!;
    for (const [key, rec] of staged) {
      const prev = tenant.live.prices.get(key);
      const valueChanged =
        !prev ||
        !D(prev.list_price).eq(rec.list_price) ||
        !D(prev.unit_cost).eq(rec.unit_cost) ||
        prev.currency !== rec.currency;
      if (!prev) run.inserted++;
      else if (!valueChanged) run.unchanged++;
      else run.updated++;
      tenant.live.prices.set(key, {
        ...mergePriceFields(prev, rec),
        // Copper TTL uses price_updated_at. Keep the previous observation when
        // the list/cost values did not change, and never copy synced_at into it.
        price_updated_at: valueChanged || !prev ? rec.price_updated_at : prev.price_updated_at,
        last_price_value_changed_at: valueChanged
          ? rec.price_updated_at
          : (prev?.last_price_value_changed_at ?? rec.price_updated_at),
        synced_at: nowIso,
      });
    }
  }

  private mergeStock(tenant: TenantState, run: ErpSyncRun) {
    const staged = tenant.stageStock.get(run.id)!;
    for (const [key, rec] of staged) {
      const prev = tenant.live.stock.get(key);
      if (!prev) run.inserted++;
      else if (stockEqual(prev, rec)) run.unchanged++;
      else run.updated++;
      tenant.live.stock.set(key, rec);
    }
    if (run.sync_mode === "FULL" && run.entity_types.includes("STOCK")) {
      for (const key of [...tenant.live.stock.keys()]) {
        if (!staged.has(key)) tenant.live.stock.delete(key);
      }
    }
  }

  private mergeCustomers(tenant: TenantState, run: ErpSyncRun, _nowIso: string) {
    const staged = tenant.stageCustomer.get(run.id)!;
    for (const rec of staged.values()) {
      const prev = tenant.live.customers.get(rec.erp_customer_id);
      if (!prev) run.inserted++;
      else run.updated++;
      tenant.live.customers.set(rec.erp_customer_id, rec);
    }
  }

  private refreshStockByBranch(tenant: TenantState): number {
    tenant.live.stock_by_branch.clear();
    for (const row of tenant.live.stock.values()) {
      const current = tenant.live.stock_by_branch.get(row.erp_sku_id) ?? {};
      current[row.branch_code] = row.qty_available;
      tenant.live.stock_by_branch.set(row.erp_sku_id, current);
    }
    return tenant.live.stock_by_branch.size;
  }

  private tenant(principal: AuthPrincipal): TenantState {
    return this.ensureTenant(principal.distributor_id);
  }

  private ensureTenant(distributorId: string): TenantState {
    let tenant = this.tenants.get(distributorId);
    if (!tenant) {
      tenant = {
        copper_ttl_hours: DEFAULT_COPPER_TTL_HOURS,
        live: {
          skus: new Map(),
          prices: new Map(),
          stock: new Map(),
          customers: new Map(),
          stock_by_branch: new Map(),
        },
        runs: new Map(),
        receipts: new Map(),
        stageSku: new Map(),
        stagePrice: new Map(),
        stageStock: new Map(),
        stageCustomer: new Map(),
        issues: new Map(),
        audit: [],
        profiles: new Map(),
        fullLocks: new Set(),
      };
      this.tenants.set(distributorId, tenant);
    }
    return tenant;
  }

  private assertScope(principal: AuthPrincipal, scope: string) {
    if (!principal.scopes.includes(scope) && !principal.scopes.includes("*")) {
      const err = new Error("Forbidden") as Error & { status: number };
      err.status = 403;
      throw err;
    }
  }
}

function keepText(next: string | null | undefined, prev: string | null | undefined): string {
  const incoming = (next ?? "").trim();
  if (incoming) return incoming;
  return (prev ?? "").trim();
}

function mergeSkuFields(
  prev: (CanonicalSkuRecord & { warnings?: string[] }) | undefined,
  rec: CanonicalSkuRecord & { warnings?: string[] },
): CanonicalSkuRecord & { warnings?: string[] } {
  if (!prev) return rec;
  return {
    ...prev,
    ...rec,
    erp_code: keepText(rec.erp_code, prev.erp_code),
    manufacturer_part_number: keepText(rec.manufacturer_part_number, prev.manufacturer_part_number),
    raw_description: keepText(rec.raw_description, prev.raw_description),
    brand_raw: keepText(rec.brand_raw, prev.brand_raw),
    category_raw: keepText(rec.category_raw, prev.category_raw),
    selling_uom: keepText(rec.selling_uom, prev.selling_uom),
    base_uom: keepText(rec.base_uom, prev.base_uom),
    sat_clave_prod_serv: keepText(rec.sat_clave_prod_serv, prev.sat_clave_prod_serv),
    sat_clave_unidad: rec.sat_clave_unidad ?? prev.sat_clave_unidad ?? null,
    pack_conversion_factor: rec.pack_conversion_factor || prev.pack_conversion_factor,
    is_copper_indexed: rec.is_copper_indexed,
    is_active: rec.is_active,
    updated_at: rec.updated_at || prev.updated_at,
  };
}

function mergePriceFields(
  prev: (CanonicalPriceRecord & { last_price_value_changed_at: string; synced_at: string }) | undefined,
  rec: CanonicalPriceRecord & { warnings?: string[] },
): CanonicalPriceRecord {
  if (!prev) {
    return {
      erp_sku_id: rec.erp_sku_id,
      price_list_code: rec.price_list_code,
      currency: rec.currency,
      list_price: rec.list_price,
      unit_cost: rec.unit_cost,
      min_margin_pct: rec.min_margin_pct,
      price_updated_at: rec.price_updated_at,
    };
  }
  return {
    erp_sku_id: rec.erp_sku_id || prev.erp_sku_id,
    price_list_code: rec.price_list_code || prev.price_list_code,
    currency: rec.currency || prev.currency,
    list_price: rec.list_price,
    unit_cost: rec.unit_cost,
    min_margin_pct: rec.min_margin_pct ?? prev.min_margin_pct,
    price_updated_at: rec.price_updated_at || prev.price_updated_at,
  };
}

function skuEqual(a: CanonicalSkuRecord, b: CanonicalSkuRecord): boolean {
  return (
    a.erp_code === b.erp_code &&
    a.raw_description === b.raw_description &&
    a.selling_uom === b.selling_uom &&
    a.pack_conversion_factor === b.pack_conversion_factor &&
    a.is_active === b.is_active
  );
}

function stockEqual(a: CanonicalStockRecord, b: CanonicalStockRecord): boolean {
  return (
    D(a.qty_on_hand).eq(b.qty_on_hand) &&
    D(a.qty_committed).eq(b.qty_committed) &&
    D(a.qty_available).eq(b.qty_available)
  );
}

export function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}
