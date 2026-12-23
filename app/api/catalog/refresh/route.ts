import { getCatalogRefreshView, updateCatalogRefreshSettings } from "@/lib/catalog-refresh";
import { json, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import { z } from "zod";

export const runtime = "nodejs";

const PatchSchema = z
  .object({
    email_loading_enabled: z.boolean().optional(),
    approved_senders: z.array(z.string().email()).max(50).optional(),
  })
  .strict();

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => json(await getCatalogRefreshView(tenant)));
}

export async function PATCH(request: Request) {
  return withTenant(request, async (tenant) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos de la carga por correo no son válidos.");
    }
    const parsed = PatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos de la carga por correo no son válidos.");
    }
    return json(await updateCatalogRefreshSettings(tenant, parsed.data));
  });
}
