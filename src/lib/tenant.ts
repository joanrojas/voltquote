import { ApiError } from "./errors";
import { TENANT_B_ID, type AppUser } from "./types";
import { ensureTeamDirectoryLoaded, publicDirectoryUser, resolveDirectoryMember } from "./user-directory";
import { isHostedViewerMode, localDevActor, type ViewerActor } from "./viewer-identity";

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
  if (!viewer && isHostedViewerMode()) {
    throw new ApiError(401, "UNAUTHENTICATED", "Inicia sesión para continuar");
  }
  const actor = viewer ?? localDevActor();
  await ensureTeamDirectoryLoaded();
  const member = publicDirectoryUser(resolveDirectoryMember(actor));

  return {
    distributor_id: member.distributor_id,
    user: publicActor(member),
    actor_id: actor.actor_id,
    viewer_mode: actor.viewer_mode,
  };
}

export { TENANT_B_ID };
