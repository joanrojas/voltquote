import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { loadSandboxCatalog } from "./sandbox-data";
import { SANDBOX_REP_ID, TENANT_B_ID, type AppUser } from "./types";

export interface TenantContext {
  distributor_id: string;
  user: AppUser;
}

export function publicActor(user: AppUser): AppUser {
  return {
    id: user.id,
    distributor_id: user.distributor_id,
    email: user.email,
    full_name: user.full_name,
    role: user.role,
    max_discount_override_pct: user.max_discount_override_pct,
  };
}

export async function resolveTenant(): Promise<TenantContext> {
  const catalog = await loadSandboxCatalog();
  const user = catalog.users.find((entry) => entry.id === SANDBOX_REP_ID) ?? catalog.users[0]!;
  return { distributor_id: SANDBOX_DISTRIBUTOR_ID, user: publicActor(user) };
}

export { TENANT_B_ID };
