import { createRfq, listRfqs } from "@/lib/quote-service";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import {
  assertDeclaredFileSizes,
  readRequestBytesWithinCap,
  requestFromBytes,
} from "@/lib/upload-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    const url = new URL(request.url);
    const items = await listRfqs(tenant, {
      status: url.searchParams.get("status") ?? undefined,
      channel: url.searchParams.get("channel") ?? undefined,
      q: url.searchParams.get("q") ?? undefined,
    });
    return json({ items, sandbox: true });
  });
}

export async function POST(request: Request) {
  return withTenant(request, async (tenant) => {
    const idempotency = requireIdempotencyKey(request);
    const capped = requestFromBytes(request, await readRequestBytesWithinCap(request));
    const contentType = capped.headers.get("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      const form = await capped.formData();
      const incoming = form.getAll("files").filter((value): value is File => value instanceof File);
      assertDeclaredFileSizes(incoming);
      const files = [];
      for (const value of incoming) {
        files.push({
          name: value.name,
          mime: value.type || "application/octet-stream",
          buffer: Buffer.from(await value.arrayBuffer()),
        });
      }
      const workspace = await createRfq(
        tenant,
        {
          pasted_text: String(form.get("pasted_text") ?? "") || undefined,
          customer_erp_id: String(form.get("customer_erp_id") ?? "") || undefined,
          golden_rfq_id: String(form.get("golden_rfq_id") ?? "") || undefined,
          files,
        },
        idempotency,
      );
      return json(workspace, 201);
    }

    const body = (await capped.json()) as {
      golden_rfq_id?: string;
      pasted_text?: string;
      customer_erp_id?: string;
    };
    if (!body || typeof body !== "object") {
      throw new ApiError(400, "VALIDATION_ERROR", "JSON inválido");
    }
    const workspace = await createRfq(tenant, body, idempotency);
    return json(workspace, 201);
  });
}
