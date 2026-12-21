import { NextResponse } from "next/server";
import { requireIdentity } from "@cursor/identity";
import { resolveDemoSessionActor } from "./demo-session";
import { ApiError, errorEnvelope } from "./errors";
import { resolveTenant, type TenantContext } from "./tenant";
import { withDistributorStore } from "./store";
import {
  actorFromIdentity,
  isHostedViewerMode,
  isPublicWebhookIngressPath,
  localDevActor,
} from "./viewer-identity";

const UNAUTHENTICATED_MESSAGE = "Se requiere identidad del viewer autenticado";

export function requestPathname(request: Request): string {
  try {
    return new URL(request.url).pathname;
  } catch {
    return "";
  }
}

/**
 * Hosted viewer auth for BFF routes. `/api/webhooks/*` must never call this:
 * those routes authenticate with provider signatures only.
 */
export async function withTenant(
  request: Request,
  handler: (ctx: TenantContext) => Promise<Response>,
): Promise<Response> {
  try {
    if (isPublicWebhookIngressPath(requestPathname(request))) {
      throw new ApiError(401, "UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
    }

    const identity = await requireIdentity(request);
    if (!(identity instanceof Response)) {
      const ctx = await resolveTenant(actorFromIdentity(identity));
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    const demoActor = resolveDemoSessionActor(request);
    if (demoActor) {
      const ctx = await resolveTenant(demoActor);
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    if (!isHostedViewerMode()) {
      const ctx = await resolveTenant(localDevActor());
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    throw new ApiError(401, "UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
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
