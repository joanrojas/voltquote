import type { TenantContext } from "./tenant";

export interface ViewerIdentity {
  verified: true;
  sub: string;
  email: string;
  name: string;
  kind: "person" | "key";
  simulated: boolean;
}

export interface ViewerAudit {
  user_id: string;
  viewer_sub: string;
  viewer_email: string;
  viewer_name: string;
  viewer_simulated: boolean;
}

export function viewerAudit(tenant: TenantContext, identity: ViewerIdentity | null): ViewerAudit {
  if (identity?.verified) {
    return {
      user_id: tenant.user.id,
      viewer_sub: identity.sub || tenant.actor_id,
      viewer_email: identity.email,
      viewer_name: identity.name || tenant.user.full_name,
      viewer_simulated: identity.simulated,
    };
  }
  return {
    user_id: tenant.user.id,
    viewer_sub: tenant.actor_id,
    viewer_email: tenant.user.email,
    viewer_name: tenant.user.full_name,
    viewer_simulated: true,
  };
}
