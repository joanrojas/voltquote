import { approveQuote } from "@/lib/quote-service";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const body = (await request.json()) as { expected_quote_version?: number };
    if (typeof body.expected_quote_version !== "number") {
      throw new ApiError(400, "VALIDATION_ERROR", "expected_quote_version es obligatorio");
    }
    const workspace = await approveQuote(tenant, id, body.expected_quote_version, idempotency);
    return json(workspace);
  });
}
