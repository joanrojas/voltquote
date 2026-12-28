import { z } from "zod";
import { spanishZodMessage } from "@/lib/customer-schemas";
import {
  assertOtpAttemptsAllowed,
  assertPersonalAuthConfigured,
  otpAttemptKeys,
  otpSendKeys,
  recordOtpSend,
  sendPersonalOtp,
} from "@/lib/demo-session";
import { logUnexpectedError } from "@/lib/error-log";
import { ApiError } from "@/lib/errors";
import { json, toErrorResponse } from "@/lib/http";
import { ensureTeamDirectoryLoaded, findDirectoryPersonByEmail, normalizeIdentityEmail } from "@/lib/user-directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const StartSchema = z
  .object({
    email: z
      .string({ required_error: "Ingresa tu correo" })
      .trim()
      .min(3, "Ingresa tu correo")
      .max(160, "El correo es demasiado largo")
      .email("Ingresa un correo válido"),
  })
  .strict();

const GENERIC_SENT = "Si el correo está en el equipo, te enviamos un código. Revisa tu bandeja.";

export async function POST(request: Request) {
  try {
    assertPersonalAuthConfigured();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
    }
    const parsed = StartSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "Ingresa tu correo"), parsed.error.flatten());
    }

    const email = normalizeIdentityEmail(parsed.data.email);
    const keys = otpAttemptKeys(request, email);
    const sendKeys = otpSendKeys(request, email);
    assertOtpAttemptsAllowed(keys);
    assertOtpAttemptsAllowed(sendKeys);

    await ensureTeamDirectoryLoaded();
    const person = findDirectoryPersonByEmail(email);
    if (person?.active) {
      try {
        await sendPersonalOtp(email);
      } catch (error) {
        logUnexpectedError(error, request);
      }
    }
    recordOtpSend(sendKeys);

    return json({ ok: true, message: GENERIC_SENT });
  } catch (error) {
    return toErrorResponse(error, request);
  }
}
