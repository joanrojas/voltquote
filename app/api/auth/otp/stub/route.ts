import { z } from "zod";
import { isStubInboxEnabled, peekStubOtp } from "@/lib/demo-session";
import { ApiError } from "@/lib/errors";
import { json, toErrorResponse } from "@/lib/http";
import { normalizeIdentityEmail } from "@/lib/user-directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  email: z.string().trim().email("Ingresa un correo válido"),
});

/** Test-only inbox. Disabled unless VOLTQUOTE_AUTH_STUB=1. Never logs the code. */
export async function GET(request: Request) {
  try {
    if (!isStubInboxEnabled()) {
      throw new ApiError(404, "NOT_FOUND", "No encontrado");
    }
    const url = new URL(request.url);
    const parsed = QuerySchema.safeParse({ email: url.searchParams.get("email") ?? "" });
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "Ingresa un correo válido");
    }
    const code = peekStubOtp(normalizeIdentityEmail(parsed.data.email));
    if (!code) {
      throw new ApiError(404, "NOT_FOUND", "No hay un código pendiente para ese correo.");
    }
    return json({ token: code });
  } catch (error) {
    return toErrorResponse(error, request);
  }
}
