import { createRfq, listRfqs } from "@/lib/quote-service";
import {
  CreateRfqJsonSchema,
  ListRfqsQuerySchema,
  spanishZodMessage,
} from "@/lib/customer-schemas";
import { json, requireIdempotencyKey, withTenant } from "@/lib/http";
import { ApiError } from "@/lib/errors";
import {
  assertDeclaredFileSizes,
  readRequestBytesWithinCap,
  requestFromBytes,
} from "@/lib/upload-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    const url = new URL(request.url);
    const parsed = ListRfqsQuerySchema.safeParse({
      status: url.searchParams.get("status") ?? undefined,
      quote_status: url.searchParams.get("quote_status") ?? undefined,
      channel: url.searchParams.get("channel") ?? undefined,
      q: url.searchParams.get("q") ?? undefined,
      customer_id: url.searchParams.get("customer_id") ?? undefined,
      project: url.searchParams.get("project") ?? undefined,
    });
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "El filtro de solicitudes no es válido"));
    }
    const items = await listRfqs(tenant, parsed.data);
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
      const parsed = CreateRfqJsonSchema.safeParse({
        pasted_text: String(form.get("pasted_text") ?? "") || undefined,
        customer_erp_id: String(form.get("customer_erp_id") ?? "") || undefined,
        customer_id: String(form.get("customer_id") ?? "") || undefined,
        customer_unassigned: form.get("customer_unassigned") === "true" || undefined,
        golden_rfq_id: String(form.get("golden_rfq_id") ?? "") || undefined,
        project_name: String(form.get("project_name") ?? "") || undefined,
      });
      if (!parsed.success) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          spanishZodMessage(parsed.error, "Los datos de la solicitud no son válidos"),
          parsed.error.flatten(),
        );
      }
      const workspace = await createRfq(tenant, { ...parsed.data, files }, idempotency);
      return json(workspace, 201);
    }

    let body: unknown;
    try {
      body = await capped.json();
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
    }
    const parsed = CreateRfqJsonSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        spanishZodMessage(parsed.error, "Los datos de la solicitud no son válidos"),
        parsed.error.flatten(),
      );
    }
    const workspace = await createRfq(tenant, parsed.data, idempotency);
    return json(workspace, 201);
  });
}
