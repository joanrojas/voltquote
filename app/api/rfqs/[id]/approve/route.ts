import { z } from "zod";
import { approveQuote } from "@/lib/quote-service";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";

export const runtime = "nodejs";
export const maxDuration = 60;

const ApproveQuoteSchema = z.object({
  expected_quote_version: z.number(),
  acknowledged_credit_status: z.string().min(1).max(40).optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const parsed = ApproveQuoteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "Falta la versión de la cotización. Recarga la página e inténtalo de nuevo.",
      );
    }
    const workspace = await approveQuote(
      tenant,
      id,
      parsed.data.expected_quote_version,
      idempotency,
      parsed.data.acknowledged_credit_status,
    );
    return json(workspace);
  });
}
