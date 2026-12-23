import { spanishZodMessage, UpdateCustomerContactSchema } from "@/lib/customer-schemas";
import { getCustomerDetail, updateCustomerContact } from "@/lib/customer-service";
import { listRfqs } from "@/lib/quote-service";
import { ApiError } from "@/lib/errors";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

async function customerIdFrom(context: RouteContext): Promise<string> {
  const { id } = await context.params;
  if (!id?.trim()) {
    throw new ApiError(400, "VALIDATION_ERROR", "El identificador del comprador es obligatorio");
  }
  return id;
}

export async function GET(request: Request, context: RouteContext) {
  return withTenant(request, async (tenant) => {
    const id = await customerIdFrom(context);
    const detail = await getCustomerDetail(tenant, id, (ctx, customerId) =>
      listRfqs(ctx, { customer_id: customerId }),
    );
    return json(detail);
  });
}

export async function PATCH(request: Request, context: RouteContext) {
  return withTenant(request, async (tenant) => {
    const id = await customerIdFrom(context);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
    }
    const parsed = UpdateCustomerContactSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        spanishZodMessage(parsed.error, "Datos de contacto inválidos"),
        parsed.error.flatten(),
      );
    }
    return json(await updateCustomerContact(tenant, id, parsed.data));
  });
}
