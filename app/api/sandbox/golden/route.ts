import { listGoldenRfqs } from "@/lib/quote-service";
import { json, withTenant } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return withTenant(request, async () => {
    const items = await listGoldenRfqs();
    return json({ items });
  });
}
