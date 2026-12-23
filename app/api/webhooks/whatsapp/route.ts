import { parseWebhookJson, readSignedWebhookBytes } from "@/lib/inbound/ingress";
import { handleInboundWhatsApp } from "@/lib/inbound/intake";
import { verifyWhatsAppChallenge, verifyWhatsAppSignature } from "@/lib/inbound/verify";
import { parseWhatsAppWebhook } from "@/lib/inbound/whatsapp-parser";
import { ApiError } from "@/lib/errors";
import { json, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function logWhatsAppWebhookRejected(error: unknown) {
  const status = error instanceof ApiError ? error.status : 500;
  const code = error instanceof ApiError ? error.code : "INTERNAL_ERROR";
  console.info(JSON.stringify({ event: "whatsapp_webhook_rejected", code, status }));
}

export async function GET(request: Request) {
  try {
    const challenge = verifyWhatsAppChallenge(new URL(request.url));
    return new Response(challenge, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  } catch (error) {
    return toErrorResponse(error, request);
  }
}

export async function POST(request: Request) {
  try {
    const rawBody = await readSignedWebhookBytes(request);
    verifyWhatsAppSignature(rawBody, request.headers);
    const payload = parseWebhookJson(rawBody);
    const parsed = parseWhatsAppWebhook(payload);
    console.info(JSON.stringify({ event: "whatsapp_webhook_received", message_count: parsed.messages.length }));
    const result = await handleInboundWhatsApp(payload);
    return json(result, 200);
  } catch (error) {
    logWhatsAppWebhookRejected(error);
    return toErrorResponse(error, request);
  }
}
