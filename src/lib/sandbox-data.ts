import { accessSync, constants, existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  BrandEquivalent,
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalStockRecord,
  GoldenRfq,
} from "@voltquote/schema";
import {
  DEFAULT_COPPER_TTL_HOURS,
  DEFAULT_FX_USD_MXN,
  SANDBOX_DISTRIBUTOR_ID,
  SANDBOX_LEGAL_NAME,
  SANDBOX_SLUG,
} from "@voltquote/schema";
import { generateSandbox, type CatalogSku } from "@voltquote/sandbox";
import { enrichCatalog, HybridSkuMatcher } from "@voltquote/ai-matching";
import type { EnrichedSkuRecord } from "@voltquote/schema";
import {
  SANDBOX_REP_ID,
  SANDBOX_SUPERVISOR_ID,
  TENANT_B_ID,
  type AppUser,
} from "./types";
import { SANDBOX_OWNER_ID, TENANT_B_REP_ID } from "./user-directory";
import type { Distributor } from "@voltquote/schema";
import { applyCatalogOverlay, refreshCatalogOverlay, type CatalogOverlay } from "./catalog-overlay";

export interface SandboxCatalog {
  dataDir: string;
  distributor: Distributor;
  tenantB: Distributor;
  users: AppUser[];
  customers: CanonicalCustomerRecord[];
  skus: CatalogSku[];
  enriched: EnrichedSkuRecord[];
  prices: CanonicalPriceRecord[];
  stock: CanonicalStockRecord[];
  equivalents: BrandEquivalent[];
  goldens: GoldenRfq[];
  matcher: HybridSkuMatcher;
  skuById: Map<string, CatalogSku>;
  enrichedById: Map<string, EnrichedSkuRecord>;
  priceBySku: Map<string, CanonicalPriceRecord>;
  stockBySku: Map<string, CanonicalStockRecord[]>;
  customerByErpId: Map<string, CanonicalCustomerRecord>;
}

let cached: { overlay: CatalogOverlay; catalog: SandboxCatalog } | null = null;
let baseCached: SandboxCatalog | null = null;

function canWriteDir(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function writableSandboxDir(): string {
  if (process.env.VOLTQUOTE_SANDBOX_DIR) return resolve(process.env.VOLTQUOTE_SANDBOX_DIR);
  return join(tmpdir(), "voltquote-sandbox-data");
}

export function sandboxDataDir(): string {
  if (process.env.VOLTQUOTE_SANDBOX_DIR) return resolve(process.env.VOLTQUOTE_SANDBOX_DIR);
  const candidates = [
    resolve(process.cwd(), "data/sandbox"),
    resolve(process.cwd(), "../../data/sandbox"),
    resolve(process.cwd(), "../data/sandbox"),
    writableSandboxDir(),
  ];
  const existing = candidates.find((dir) => existsSync(join(dir, "golden_rfqs.json")));
  if (existing) return existing;
  const writable = candidates.find((dir) => canWriteDir(dir));
  if (writable) return writable;
  // Hosted app folders are read-only; regenerate the sandbox seed in tmp.
  return resolve(tmpdir(), "voltquote-sandbox");
}

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

function groupStock(stock: CanonicalStockRecord[]): Map<string, CanonicalStockRecord[]> {
  const map = new Map<string, CanonicalStockRecord[]>();
  for (const row of stock) {
    const list = map.get(row.erp_sku_id) ?? [];
    list.push(row);
    map.set(row.erp_sku_id, list);
  }
  return map;
}

export async function loadSandboxCatalog(): Promise<SandboxCatalog> {
  const overlay = await refreshCatalogOverlay(SANDBOX_DISTRIBUTOR_ID);
  if (cached?.overlay === overlay) return cached.catalog;
  const catalog = applyCatalogOverlay(await loadBaseSandboxCatalog(), overlay);
  cached = { overlay, catalog };
  return catalog;
}

export function invalidateMergedCatalog(): void {
  cached = null;
}

async function loadBaseSandboxCatalog(): Promise<SandboxCatalog> {
  if (baseCached) return baseCached;
  let dataDir = sandboxDataDir();
  if (!existsSync(join(dataDir, "golden_rfqs.json"))) {
    if (!canWriteDir(dataDir)) {
      dataDir = writableSandboxDir();
    }
    mkdirSync(dataDir, { recursive: true });
    await generateSandbox({ outDir: dataDir });
  }

  const skus = readJsonl<CatalogSku>(join(dataDir, "skus.jsonl"));
  const prices = readJsonl<CanonicalPriceRecord>(join(dataDir, "prices.jsonl"));
  const stock = readJsonl<CanonicalStockRecord>(join(dataDir, "stock.jsonl"));
  const customers = readJsonl<CanonicalCustomerRecord>(join(dataDir, "customers.jsonl"));
  const equivalents = JSON.parse(readFileSync(join(dataDir, "brand_equivalents.json"), "utf8")) as BrandEquivalent[];
  const goldens = JSON.parse(readFileSync(join(dataDir, "golden_rfqs.json"), "utf8")) as GoldenRfq[];
  const enriched = enrichCatalog(skus, SANDBOX_DISTRIBUTOR_ID);
  const matcher = new HybridSkuMatcher(enriched, equivalents, stock);

  const distributor: Distributor = {
    id: SANDBOX_DISTRIBUTOR_ID,
    slug: SANDBOX_SLUG,
    legal_name: SANDBOX_LEGAL_NAME,
    rfc: "DEN010101DN1",
    erp_type: "SANDBOX",
    fx_usd_mxn: DEFAULT_FX_USD_MXN,
    copper_ttl_hours: DEFAULT_COPPER_TTL_HOURS,
    whatsapp_phone_id: null,
    inbound_email: `cotizaciones@${SANDBOX_SLUG}.voltquote.mx`,
    created_at: "2026-01-15T09:00:00-06:00",
  };

  const tenantB: Distributor = {
    ...distributor,
    id: TENANT_B_ID,
    slug: "otro-tenant-demo",
    legal_name: "Otro Tenant Aislado",
    rfc: "OTR010101XX1",
  };

  const users: AppUser[] = [
    {
      id: SANDBOX_REP_ID,
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      email: "ventas@norte.demo",
      full_name: "Mariana Ventas Internas",
      role: "REP",
      max_discount_override_pct: 3,
    },
    {
      id: SANDBOX_SUPERVISOR_ID,
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      email: "supervisor@norte.demo",
      full_name: "Carlos Supervisor",
      role: "SUPERVISOR",
      max_discount_override_pct: 15,
    },
    {
      id: SANDBOX_OWNER_ID,
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      email: "dueno@norte.demo",
      full_name: "Elena Dueña",
      role: "OWNER",
      max_discount_override_pct: 25,
    },
    {
      id: TENANT_B_REP_ID,
      distributor_id: TENANT_B_ID,
      email: "otro@tenant.demo",
      full_name: "Usuario de la otra distribuidora",
      role: "REP",
      max_discount_override_pct: 0,
    },
  ];

  baseCached = {
    dataDir,
    distributor,
    tenantB,
    users,
    customers,
    skus,
    enriched,
    prices,
    stock,
    equivalents,
    goldens,
    matcher,
    skuById: new Map(skus.map((s) => [s.erp_sku_id, s])),
    enrichedById: new Map(enriched.map((s) => [s.erp_sku_id, s])),
    priceBySku: new Map(prices.map((p) => [p.erp_sku_id, p])),
    stockBySku: groupStock(stock),
    customerByErpId: new Map(customers.map((c) => [c.erp_customer_id, c])),
  };
  return baseCached;
}

export function resetSandboxCatalogCache() {
  cached = null;
  baseCached = null;
}
