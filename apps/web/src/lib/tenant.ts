import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { ApiError } from "./errors";
import { loadSandboxCatalog } from "./sandbox-data";
import { SANDBOX_REP_ID, TENANT_B_ID, type AppUser } from "./types";

export interface TenantContext {
  distributor_id: string;
  user: AppUser;
}

export async function resolveTenant(headers: Headers): Promise<TenantContext> {
  const catalog = await loadSandboxCatalog();
  const distributorHeader = headers.get("x-voltquote-distributor-id") ?? SANDBOX_DISTRIBUTOR_ID;
  const userHeader = headers.get("x-voltquote-user-id") ?? SANDBOX_REP_ID;

  if (distributorHeader === TENANT_B_ID) {
    return {
      distributor_id: TENANT_B_ID,
      user: {
        id: "00000000-0000-4000-8000-000000000199",
        distributor_id: TENANT_B_ID,
        email: "otro@tenant.demo",
        full_name: "Usuario Tenant B",
        role: "REP",
        max_discount_override_pct: 0,
      },
    };
  }

  if (distributorHeader !== SANDBOX_DISTRIBUTOR_ID) {
    throw new ApiError(403, "TENANT_FORBIDDEN", "Tenant no autorizado");
  }

  const user = catalog.users.find((u) => u.id === userHeader) ?? catalog.users[0]!;
  return { distributor_id: SANDBOX_DISTRIBUTOR_ID, user };
}
