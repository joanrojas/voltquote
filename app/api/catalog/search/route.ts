import { searchCatalog } from "@/lib/quote-service";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    const q = new URL(request.url).searchParams.get("q") ?? "";
    const items = await searchCatalog(tenant, q);
    return json({ items });
  });
}
