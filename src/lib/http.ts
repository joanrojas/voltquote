import { NextResponse } from "next/server";
import { requireIdentity } from "@cursor/identity";
import { ApiError, errorEnvelope } from "./errors";
import { resolveTenant, type TenantContext } from "./tenant";
import { withDistributorStore } from "./store";
import { actorFromIdentity, isHostedViewerMode, localDevActor } from "./viewer-identity";

export async function withTenant(
  request: Request,
  handler: (ctx: TenantContext) => Promise<Response>,
): Promise<Response> {
  try {
    const identity = await requireIdentity(request);
    if (identity instanceof Response) {
      if (!isHostedViewerMode()) {
        const ctx = await resolveTenant(localDevActor());
        return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
      }
      return identity;
    }
    const ctx = await resolveTenant(actorFromIdentity(identity));
    return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
  } catch (error) {
    return toErrorResponse(error);
  }
}

export function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    const response = NextResponse.json(errorEnvelope(error), { status: error.status });
    if (error.headers) {
      for (const [key, value] of Object.entries(error.headers)) {
        response.headers.set(key, value);
      }
    }
    return response;
  }
  return NextResponse.json(
    { error: { code: "INTERNAL_ERROR", message: "Error interno" } },
    { status: 500 },
  );
}

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

export function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("idempotency-key");
  if (!key) {
    throw new ApiError(400, "VALIDATION_ERROR", "Idempotency-Key es obligatorio");
  }
  return key;
}
