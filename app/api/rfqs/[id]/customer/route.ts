import { AssignCustomerSchema, spanishZodMessage } from "@/lib/customer-schemas";
import { ApiError } from "@/lib/errors";
import { json, withTenant } from "@/lib/http";
import { assignQuoteCustomer } from "@/lib/quote-service";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
    }
    const parsed = AssignCustomerSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        spanishZodMessage(parsed.error, "Datos del cliente inválidos"),
        parsed.error.flatten(),
      );
    }
    return json(await assignQuoteCustomer(tenant, id, parsed.data));
  });
}
