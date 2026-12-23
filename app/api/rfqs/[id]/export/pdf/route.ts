import { renderApprovedQuotePdf } from "@/lib/pdf/render-quote-pdf";
import { readExpectedRevision, requireIdempotencyKey, withTenant } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withTenant(request, async (tenant) => {
    const { id } = await context.params;
    const idempotency = requireIdempotencyKey(request);
    const pdf = await renderApprovedQuotePdf(tenant, id, idempotency, await readExpectedRevision(request));
    return new Response(new Uint8Array(pdf.buffer), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${pdf.filename}"`,
        "x-whatsapp-summary": encodeURIComponent(pdf.whatsapp_summary),
      },
    });
  });
}
