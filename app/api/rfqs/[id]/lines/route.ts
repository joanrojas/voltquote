import { z } from "zod";
import { spanishZodMessage } from "@/lib/customer-schemas";
import { ApiError } from "@/lib/errors";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { addQuoteLines } from "@/lib/quote-revisions";
import { readRequestBytesWithinCap, requestFromBytes } from "@/lib/upload-limits";

export const runtime = "nodejs";
export const maxDuration = 60;

const expected_quote_version = z.number().int().positive();

const AddLinesSchema = z.discriminatedUnion(
  "source",
  [
    z
      .object({
        expected_quote_version,
        source: z.literal("CATALOG"),
        erp_sku_id: z.string().trim().min(1, "Elige un SKU del catálogo").max(120),
        quantity: z
          .number()
          .finite("La cantidad debe ser un número mayor a cero")
          .positive("La cantidad debe ser un número mayor a cero"),
        uom: z.string().trim().min(1).max(20).optional(),
      })
      .strict(),
    z
      .object({
        expected_quote_version,
        source: z.literal("TEXT"),
        text: z
          .string()
          .max(200_000, "El texto pegado excede el límite permitido")
          .refine((value) => value.trim().length > 0, "Escribe o pega las partidas que quieres agregar"),
      })
      .strict(),
  ],
);

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const capped = requestFromBytes(request, await readRequestBytesWithinCap(request));
    const parsed = AddLinesSchema.safeParse(await capped.json().catch(() => null), {
      errorMap: () => ({ message: "Partidas inválidas" }),
    });
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "Partidas inválidas"));
    }
    return json(await addQuoteLines(tenant, id, parsed.data, idempotency), 201);
  });
}
