import { markQuoteSent } from "@/lib/lost-sales";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const payload = await markQuoteSent(tenant, id, idempotency);
    return json(payload);
  });
}
