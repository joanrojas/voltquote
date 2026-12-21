import { parseWebhookJson, readSignedWebhookBytes } from "@/lib/inbound/ingress";
import { handleResendReceivedEmail, parseResendWebhookDecision } from "@/lib/inbound/email-intake";
import { handleInboundEmail } from "@/lib/inbound/intake";
import { verifyEmailWebhook } from "@/lib/inbound/verify";
import { json, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const rawBody = await readSignedWebhookBytes(request);
    const provider = verifyEmailWebhook(rawBody, request.headers);
    const payload = parseWebhookJson(rawBody);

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
