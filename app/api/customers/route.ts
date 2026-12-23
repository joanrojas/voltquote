import { createCustomer, listCustomers } from "@/lib/customer-service";
import { CreateCustomerSchema, ListCustomersQuerySchema, spanishZodMessage } from "@/lib/customer-schemas";
import { ApiError } from "@/lib/errors";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    const url = new URL(request.url);
    const parsed = ListCustomersQuerySchema.safeParse({
      q: url.searchParams.get("q") ?? undefined,
    });
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "Filtro de compradores inválido"));
    }
    const items = await listCustomers(tenant, parsed.data);
    return json({ items });
  });
}

export async function POST(request: Request) {
  return withTenant(request, async (tenant) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
    }
    const parsed = CreateCustomerSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        spanishZodMessage(parsed.error, "Datos de comprador inválidos"),
        parsed.error.flatten(),
      );
    }
    const customer = await createCustomer(tenant, parsed.data);
    return json(customer, 201);
  });
}
