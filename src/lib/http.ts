import { NextResponse } from "next/server";
import { z } from "zod";
import { requireIdentity } from "@cursor/identity";
import { resolveDemoSessionActor } from "./demo-session";
import { ApiError, errorEnvelope } from "./errors";
import { clientIpFromHeaders } from "./pin-rate-limit";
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
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    const demoActor = resolveDemoSessionActor(request);
    if (demoActor) {
      const ctx = withClientIp(await resolveTenant(demoActor), request);
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    if (!isHostedViewerMode()) {
      const ctx = withClientIp(await resolveTenant(localDevActor()), request);
      return await withDistributorStore(ctx.distributor_id, () => handler(ctx));
    }

    throw new ApiError(401, "UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
  } catch (error) {
    return toErrorResponse(error, request);
  }
}

const SAFE_ERROR_TYPE = /^[A-Za-z][A-Za-z0-9_.]{0,63}$/;

function unexpectedErrorType(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name?.trim() || error.constructor?.name || "Error";
    return SAFE_ERROR_TYPE.test(name) ? name : "Error";
  }
  if (error === null) return "null";
  return typeof error;
}

/** Keep stack frames only. The first line of a Node stack is `Name: message`. */
function unexpectedErrorStack(error: unknown): string {
  if (!(error instanceof Error) || typeof error.stack !== "string") return "";
  return error.stack
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => /^\s*at\s/.test(line))
    .join("\n");
}

function logUnexpectedError(error: unknown, route: string, reference: string): void {
  console.error(
    JSON.stringify({
      event: "unexpected_api_error",
      route,
      error_type: unexpectedErrorType(error),
      stack: unexpectedErrorStack(error),
      reference,
    }),
  );
}

export function toErrorResponse(error: unknown, request?: Request): NextResponse {
  if (error instanceof ApiError) {
    const response = NextResponse.json(errorEnvelope(error), { status: error.status });
    if (error.headers) {
      for (const [key, value] of Object.entries(error.headers)) {
        response.headers.set(key, value);
      }
    }
    return response;
  }

  const reference = crypto.randomUUID();
  const route = request ? requestPathname(request) : "";
  logUnexpectedError(error, route, reference);
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: `Error interno. Referencia: ${reference}`,
        reference,
      },
    },
    { status: 500 },
  );
}

function withClientIp(ctx: TenantContext, request: Request): TenantContext {
  return { ...ctx, client_ip: clientIpFromHeaders(request.headers) };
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
