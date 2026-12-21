import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { loadSandboxCatalog } from "./sandbox-data";
import { SANDBOX_REP_ID, TENANT_B_ID, type AppUser } from "./types";
import type { ViewerActor } from "./viewer-identity";

export interface TenantContext {
  distributor_id: string;
  user: AppUser;
  actor_id: string;
  viewer_mode: ViewerActor["viewer_mode"];
  /** Present on HTTP requests when a proxy forwards the caller IP. */
  client_ip?: string | null;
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

export async function resolveTenant(viewer?: ViewerActor): Promise<TenantContext> {
  const catalog = await loadSandboxCatalog();
  const sandboxRep = catalog.users.find((entry) => entry.id === SANDBOX_REP_ID) ?? catalog.users[0]!;
  const actor = viewer ?? {
    actor_id: sandboxRep.id,
    email: sandboxRep.email,
    full_name: sandboxRep.full_name,
    viewer_mode: "local_dev" as const,
    simulated: true,
  };

  const user = publicActor({
    ...sandboxRep,
    email: actor.email,
    full_name: actor.full_name,
  });

  return {
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    user,
    actor_id: actor.actor_id,
    viewer_mode: actor.viewer_mode,
  };
}

export { TENANT_B_ID };
