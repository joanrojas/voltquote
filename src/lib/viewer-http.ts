import { requireIdentity } from "@cursor/identity";
import { toErrorResponse } from "./http";
import { resolveTenant, type TenantContext } from "./tenant";
import type { ViewerIdentity } from "./viewer-audit";

export async function withViewerTenant(
  request: Request,
  handler: (ctx: TenantContext, identity: ViewerIdentity) => Promise<Response>,
): Promise<Response> {
  try {
    const identity = await requireIdentity(request);
    if (identity instanceof Response) return identity;
    // Tenant is resolved only from the server session. Client-supplied
    // distributor / user headers are ignored.
    const ctx = await resolveTenant();
    return await handler(ctx, identity);
  } catch (error) {
    return toErrorResponse(error);
  }
}
