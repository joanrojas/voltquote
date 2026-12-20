import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { resetCatalogImportRuntime } from "../src/lib/catalog-import";
import { resetCatalogOverlay } from "../src/lib/catalog-overlay";
import { invalidateMergedCatalog, loadSandboxCatalog } from "../src/lib/sandbox-data";
import { resetStore } from "../src/lib/store";
import { publicActor } from "../src/lib/tenant";
import { SANDBOX_REP_ID, TENANT_B_ID, type AppUser } from "../src/lib/types";
import type { TenantContext } from "../src/lib/tenant";

export async function sandboxTenant(): Promise<TenantContext> {
  const catalog = await loadSandboxCatalog();
  const user = catalog.users.find((u) => u.id === SANDBOX_REP_ID)!;
  return { distributor_id: SANDBOX_DISTRIBUTOR_ID, user: publicActor(user) };
}

export function tenantB(): TenantContext {
  const user: AppUser = {
    id: "00000000-0000-4000-8000-000000000199",
    distributor_id: TENANT_B_ID,
    email: "otro@tenant.demo",
    full_name: "Usuario Tenant B",
    role: "REP",
    max_discount_override_pct: 0,
  };
  return { distributor_id: TENANT_B_ID, user };
}

export function resetAll() {
  resetStore();
  resetCatalogOverlay();
  resetCatalogImportRuntime();
  invalidateMergedCatalog();
}
