import { markQuoteWon } from "@/lib/erp-order-export";
import { json, readExpectedRevision, requireIdempotencyKey, withTenant } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const payload = await markQuoteWon(tenant, id, idempotency, await readExpectedRevision(request));
    return json(payload);
  });
}
