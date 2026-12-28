import { z } from "zod";
import { spanishZodMessage } from "@/lib/customer-schemas";
import {
  assertOtpAttemptsAllowed,
  assertPersonalAuthConfigured,
  otpAttemptKeys,
  recordOtpFailure,
  recordOtpSuccess,
  serializePersonalSessionCookie,
  signPersonalSession,
  verifyPersonalOtp,
} from "@/lib/demo-session";
import { ApiError } from "@/lib/errors";
import { json, toErrorResponse } from "@/lib/http";
import {
  bindTeamIdentitySub,
  ensureTeamDirectoryLoaded,
  findDirectoryPersonByEmail,
  normalizeIdentityEmail,
} from "@/lib/user-directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VerifySchema = z
  .object({
    email: z
      .string({ required_error: "Ingresa tu correo" })
      .trim()
      .min(3, "Ingresa tu correo")
      .max(160, "El correo es demasiado largo")
      .email("Ingresa un correo válido"),
    token: z
      .string({ required_error: "Ingresa el código" })
      .trim()
      .min(4, "Ingresa el código")
      .max(12, "El código es demasiado largo"),
  })
  .strict();

export async function POST(request: Request) {
  try {
    assertPersonalAuthConfigured();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
    }
    const parsed = VerifySchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "Ingresa el código"), parsed.error.flatten());
    }

    const email = normalizeIdentityEmail(parsed.data.email);
    const keys = otpAttemptKeys(request, email);
    assertOtpAttemptsAllowed(keys);

    await ensureTeamDirectoryLoaded();
    const person = findDirectoryPersonByEmail(email);
    if (!person?.active) {
      recordOtpFailure(keys);
      assertOtpAttemptsAllowed(keys);
      throw new ApiError(401, "UNAUTHENTICATED", "Código incorrecto o vencido. Pide uno nuevo e inténtalo de nuevo.");
    }

    try {
      const verified = await verifyPersonalOtp(email, parsed.data.token);
      await bindTeamIdentitySub(verified.email, verified.actor_id);
      recordOtpSuccess(keys);
      const cookie = signPersonalSession(verified.actor_id, verified.email);
      const response = json({
        ok: true,
        actor: {
          full_name: person.full_name,
          email: person.email,
          role: person.role,
        },
        actor_id: verified.actor_id,
      });
      response.headers.append("Set-Cookie", serializePersonalSessionCookie(cookie));
      return response;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        recordOtpFailure(keys);
        assertOtpAttemptsAllowed(keys);
      }
      throw error;
    }
  } catch (error) {
    return toErrorResponse(error, request);
  }
}
