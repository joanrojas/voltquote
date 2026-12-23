import { parseWebhookJson, readSignedWebhookBytes } from "@/lib/inbound/ingress";
import { handleInboundWhatsApp } from "@/lib/inbound/intake";
import { verifyWhatsAppChallenge, verifyWhatsAppSignature } from "@/lib/inbound/verify";
import { parseWhatsAppWebhook } from "@/lib/inbound/whatsapp-parser";
import { json, toErrorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
    parseWhatsAppWebhook(payload);
    const result = await handleInboundWhatsApp(payload);
    return json(result, 200);
  } catch (error) {
    return toErrorResponse(error, request);
  }
}
