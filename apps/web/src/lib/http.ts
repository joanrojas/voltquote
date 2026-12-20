import { NextResponse } from "next/server";
import { requireIdentity } from "../../../../cursor/identity.js";
import { ApiError, errorEnvelope } from "./errors";
import { resolveTenant, type TenantContext } from "./tenant";

export async function withTenant(
  request: Request,
  handler: (ctx: TenantContext) => Promise<Response>,
): Promise<Response> {
  try {
    const identity = await requireIdentity(request);
    if (identity instanceof Response) return identity;
    const ctx = await resolveTenant();
    return await handler(ctx);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    return NextResponse.json(errorEnvelope(error), { status: error.status });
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
