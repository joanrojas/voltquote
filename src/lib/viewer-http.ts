import { requireIdentity } from "@cursor/identity";
import { toErrorResponse } from "./http";
import { resolveTenant, type TenantContext } from "./tenant";
import {
  actorFromIdentity,
  isHostedViewerMode,
  localDevActor,
  type VerifiedViewer,
} from "./viewer-identity";
import type { ViewerIdentity } from "./viewer-audit";

export async function withViewerTenant(
  request: Request,
  handler: (ctx: TenantContext, identity: ViewerIdentity) => Promise<Response>,
): Promise<Response> {
  try {
    const identity = await requireIdentity(request);
    if (identity instanceof Response) {
      if (!isHostedViewerMode()) {
        const actor = localDevActor();
        const ctx = await resolveTenant(actor);
        return await handler(ctx, {
          verified: true,
          sub: actor.actor_id,
          email: actor.email,
          name: actor.full_name,
          kind: "person",
          simulated: true,
        });
      }
      return identity;
    }
    const verified = identity as VerifiedViewer;
    const ctx = await resolveTenant(actorFromIdentity(verified));
    return await handler(ctx, verified);
  } catch (error) {
    return toErrorResponse(error);
  }
}
