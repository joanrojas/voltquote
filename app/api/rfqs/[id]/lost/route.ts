import { recordLostSale } from "@/lib/lost-sales";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
    }
    const payload = await recordLostSale(tenant, id, body, idempotency);
    return json(payload);
  });
}
