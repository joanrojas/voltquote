import { NextResponse } from "next/server";
import { z } from "zod";
import { requireIdentity } from "@cursor/identity";
import { resolveHostedCookieActor } from "./demo-session";
import { logUnexpectedError } from "./error-log";
import { ApiError, errorEnvelope } from "./errors";
import { clientIpFromHeaders } from "./pin-rate-limit";
import {
  assertOwnerDashboardAccess,
  assertSupervisorMarginOverrideAccess,
  isOwnerDashboardPath,
  isQuoteLinePatchPath,
} from "./roles";
import { resolveTenant, type TenantContext } from "./tenant";
import { withDistributorStore } from "./store";
import {
  actorFromIdentity,
  isHostedViewerMode,
  isPublicWebhookIngressPath,
  localDevActor,
} from "./viewer-identity";

const UNAUTHENTICATED_MESSAGE = "Inicia sesión para continuar";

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
      const ctx = withClientIp(await resolveTenant(actorFromIdentity(identity)), request);
      await assertRoleGates(request, ctx);
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    const cookieActor = resolveHostedCookieActor(request);
    if (cookieActor) {
      const ctx = withClientIp(await resolveTenant(cookieActor), request);
      await assertRoleGates(request, ctx);
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    if (!isHostedViewerMode()) {
      const ctx = withClientIp(await resolveTenant(localDevActor()), request);
      await assertRoleGates(request, ctx);
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    throw new ApiError(401, "UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
  } catch (error) {
    return toErrorResponse(error, request);
  }
}

/** Every API route answers its errors here. Anything but an ApiError is a bug: logged, with a reference for the seller. */
export function toErrorResponse(error: unknown, request: Request): NextResponse {
  if (error instanceof ApiError) {
    const response = NextResponse.json(errorEnvelope(error), { status: error.status });
    if (error.headers) {
      for (const [key, value] of Object.entries(error.headers)) {
        response.headers.set(key, value);
      }
    }
    return response;
  }
  const reference = logUnexpectedError(error, request);
  const message = `Algo falló de nuestro lado. Recarga la página y vuelve a intentarlo. Si sigue igual, repórtalo con la referencia ${reference}.`;
  return NextResponse.json({ error: { code: "INTERNAL_ERROR", message, reference } }, { status: 500 });
}

function withClientIp(ctx: TenantContext, request: Request): TenantContext {
  return { ...ctx, client_ip: clientIpFromHeaders(request.headers) };
}

type MarginOverrideInspection = "present" | "absent" | "unreadable";

async function inspectMarginOverride(request: Request): Promise<MarginOverrideInspection | null> {
  if (request.method !== "PATCH" || !isQuoteLinePatchPath(requestPathname(request))) return null;
  try {
    // request.json() on the line route ignores Content-Type, so inspect the raw body the same way.
    const text = await request.clone().text();
    const body = JSON.parse(text) as unknown;
    if (body && typeof body === "object" && "margin_override" in body && (body as { margin_override?: unknown }).margin_override) {
      return "present";
    }
    return "absent";
  } catch {
    return "unreadable";
  }
}

async function assertRoleGates(request: Request, ctx: TenantContext): Promise<void> {
  if (isOwnerDashboardPath(requestPathname(request))) {
    assertOwnerDashboardAccess(ctx);
  }
  const inspection = await inspectMarginOverride(request);
  if (inspection === "present" || inspection === "unreadable") {
    assertSupervisorMarginOverrideAccess(ctx);
  }
}

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

export function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("idempotency-key");
  if (!key) {
    throw new ApiError(400, "VALIDATION_ERROR", "No se pudo identificar la operación. Recarga la página e inténtalo de nuevo.");
  }
  return key;
}

const ExpectedRevisionSchema = z.object({ expected_revision: z.number().int().positive().optional() }).strict();

/** Optional body of the send, won and PDF routes: the quote revision the user is looking at. */
export async function readExpectedRevision(request: Request): Promise<number | undefined> {
  const text = await request.text();
  if (!text.trim()) return undefined;
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Rejected below with the same message as any other invalid body.
  }
  const parsed = ExpectedRevisionSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Número de revisión inválido");
  return parsed.data.expected_revision;
}
