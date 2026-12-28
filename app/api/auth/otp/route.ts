import { json } from "@/lib/http";
import { serializeClearedPersonalSessionCookie } from "@/lib/demo-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE() {
  const response = json({ ok: true });
  response.headers.append("Set-Cookie", serializeClearedPersonalSessionCookie());
  return response;
}
