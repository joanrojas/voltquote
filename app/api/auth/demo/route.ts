import { z } from "zod";
import { spanishZodMessage } from "@/lib/customer-schemas";
import {
  assertDemoAuthConfigured,
  assertDemoLoginAllowed,
  demoLoginAttemptKey,
  newDemoActorId,
  recordDemoLoginFailure,
  recordDemoLoginSuccess,
  serializeClearedDemoSessionCookie,
  serializeDemoSessionCookie,
  signDemoSession,
  verifyDemoAccessCode,
} from "@/lib/demo-session";
import { ApiError } from "@/lib/errors";
import { json, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DemoLoginSchema = z
  .object({
    access_code: z
      .string({ required_error: "Ingresa el código de acceso" })
      .trim()
      .min(1, "Ingresa el código de acceso")
      .max(200, "El código de acceso es demasiado largo"),
  })
  .strict();

export async function POST(request: Request) {
  try {
    assertDemoAuthConfigured();
    const attemptKey = demoLoginAttemptKey(request);
    assertDemoLoginAllowed(attemptKey);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
    }

    const parsed = DemoLoginSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        spanishZodMessage(parsed.error, "Ingresa el código de acceso"),
        parsed.error.flatten(),
      );
    }

    if (!verifyDemoAccessCode(parsed.data.access_code)) {
      recordDemoLoginFailure(attemptKey);
      assertDemoLoginAllowed(attemptKey);
      throw new ApiError(401, "UNAUTHENTICATED", "Código de acceso incorrecto. Revisa el código e inténtalo de nuevo.");
    }

    recordDemoLoginSuccess(attemptKey);
    const actorId = newDemoActorId();
    const cookie = signDemoSession(actorId);
    const response = json({
      ok: true,
      actor: {
        actor_id: actorId,
        full_name: "Demo VoltQuote",
      },
    });
    response.headers.append("Set-Cookie", serializeDemoSessionCookie(cookie));
    return response;
  } catch (error) {
    return toErrorResponse(error, request);
  }
}

export async function DELETE() {
  const response = json({ ok: true });
  response.headers.append("Set-Cookie", serializeClearedDemoSessionCookie());
  return response;
}
