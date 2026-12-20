import { handleInboundWhatsApp } from "@/lib/inbound/intake";
import { verifyWhatsAppChallenge, verifyWhatsAppSignature } from "@/lib/inbound/verify";
import { json, toErrorResponse } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import { readRequestBytesWithinCap } from "@/lib/upload-limits";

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
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const rawBody = await readRequestBytesWithinCap(request);
    verifyWhatsAppSignature(rawBody, request.headers);
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(rawBody).toString("utf8"));
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "JSON inválido");
    }
    const result = await handleInboundWhatsApp(payload);
    return json(result, 200);
  } catch (error) {
    return toErrorResponse(error);
  }
}
