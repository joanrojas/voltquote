import { handleResendReceivedEmail, parseResendWebhookDecision } from "@/lib/inbound/email-intake";
import { handleInboundEmail } from "@/lib/inbound/intake";
import { verifyEmailWebhook } from "@/lib/inbound/verify";
import { json, toErrorResponse } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import { readRequestBytesWithinCap } from "@/lib/upload-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const rawBody = await readRequestBytesWithinCap(request);
    const provider = verifyEmailWebhook(rawBody, request.headers);
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(rawBody).toString("utf8"));
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "JSON inválido");
    }

    if (provider === "resend") {
      const decision = parseResendWebhookDecision(payload);
      if (decision.kind === "ignored") {
        return json({ ok: true, ignored: true }, 200);
      }
      if (decision.kind === "received") {
        const summary = await handleResendReceivedEmail(decision.event);
        return json(summary, 200);
      }
    }

    const result = await handleInboundEmail(payload, provider);
    return json(result, 200);
  } catch (error) {
    return toErrorResponse(error);
  }
}
