import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { resetCatalogOverlay } from "../src/lib/catalog-overlay";
import { removeCatalogRefreshFiles } from "../src/lib/catalog-refresh-store";
import { sandboxStoreDir } from "../src/lib/store";
import { setDocumentVisionExtractor } from "../src/lib/inbound/vision-extractor";
import { resetWhatsAppExtractors } from "../src/lib/inbound/whatsapp-parser";
import { resetPinRateLimit } from "../src/lib/pin-rate-limit";
import { invalidateMergedCatalog, loadSandboxCatalog } from "../src/lib/sandbox-data";
import { resetPostgresPool, resetStore } from "../src/lib/store";
import { resetSandboxCatalogCache } from "../src/lib/sandbox-data";
import { publicActor } from "../src/lib/tenant";
import { SANDBOX_REP_ID, TENANT_B_ID, type AppUser } from "../src/lib/types";
import type { TenantContext } from "../src/lib/tenant";

export async function sandboxTenant(): Promise<TenantContext> {
  const catalog = await loadSandboxCatalog();
  const user = catalog.users.find((u) => u.id === SANDBOX_REP_ID)!;
  return {
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    user: publicActor(user),
    actor_id: SANDBOX_REP_ID,
    viewer_mode: "local_dev",
  };
}

export function tenantB(): TenantContext {
  const user: AppUser = {
    id: "00000000-0000-4000-8000-000000000199",
    distributor_id: TENANT_B_ID,
    email: "otro@tenant.demo",
    full_name: "Usuario de la otra distribuidora",
    role: "REP",
    max_discount_override_pct: 0,
  };
  return {
    distributor_id: TENANT_B_ID,
    user,
    actor_id: user.id,
    viewer_mode: "local_dev",
  };
}

export function resetAll() {
  resetStore();
  resetStore(TENANT_B_ID);
  void resetPostgresPool();
  resetSandboxCatalogCache();
  resetPinRateLimit();
  resetCatalogOverlay();
  removeCatalogRefreshFiles();
  const seed = join(sandboxStoreDir(), "__sandbox_inbox_seed.json");
  if (existsSync(seed)) {
    try {
      const parsed = JSON.parse(readFileSync(seed, "utf8")) as { audit?: Array<{ action?: string }> };
      if (parsed.audit?.some((event) => event.action === "SYNC_CATALOG")) rmSync(seed, { force: true });
    } catch {
      rmSync(seed, { force: true });
    }
  }
  resetWhatsAppExtractors();
  setDocumentVisionExtractor(null);
  invalidateMergedCatalog();
}
