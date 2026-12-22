import { z } from "zod";
import { patchQuoteLine } from "@/lib/quote-service";
import { json, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import type { PatchQuoteLineRequest } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

const PatchQuoteLineSchema = z
  .object({
    expected_quote_version: z.number().int().positive(),
    matched_sku_id: z.string().nullable().optional(),
    match_type: z.enum(["EXACT", "EQUIVALENT", "MANUAL", "UNMATCHED"]).optional(),
    status_override: z.enum(["ACTIVE", "POR_COTIZAR", "DISCARDED"]).optional(),
    quoted_qty: z.number().finite().positive().optional(),
    quoted_uom: z.string().min(1).optional(),
    requested_qty: z.number().finite().positive().optional(),
    requested_uom: z.string().min(1).optional(),
    discount_pct: z.number().finite().min(0).lt(100).optional(),
    discard_line: z.boolean().optional(),
    confirm_uom: z.boolean().optional(),
    confirm_reading: z.boolean().optional(),
    confirm_review: z.boolean().optional(),
    confirm_equivalent_nom_disclaimer: z.boolean().optional(),
    confirm_stale_copper: z.boolean().optional(),
    copper_confirm_note: z.string().optional(),
    margin_override: z
      .object({
        reason_code: z.enum(["COMPETITOR_MATCH", "STRATEGIC_ACCOUNT", "VOLUME_BUNDLE", "CLEARANCE"]),
        note: z.string().optional(),
        supervisor_pin: z.string().optional(),
      })
      .optional(),
  })
  .strict();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; lineId: string }> },
) {
  return withTenant(request, async (tenant) => {
    const { id, lineId } = await context.params;
    const parsed = PatchQuoteLineSchema.safeParse(await request.json());
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "Payload de línea inválido", parsed.error.flatten());
    }
    const result = await patchQuoteLine(tenant, id, lineId, parsed.data as PatchQuoteLineRequest);
    return json(result);
  });
}
