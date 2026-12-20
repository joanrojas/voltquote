import { markQuoteWon } from "@/lib/erp-order-export";
import { json, requireIdempotencyKey } from "@/lib/http";
import { withViewerTenant } from "@/lib/viewer-http";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withViewerTenant(request, async (tenant, identity) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const payload = await markQuoteWon(tenant, id, identity, idempotency);
    return json(payload);
  });
}
