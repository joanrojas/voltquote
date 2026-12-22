import { buildFollowUp, copperExpiresAt, type FollowUpResponse, type FollowUpSource } from "./follow-up";
import { quoteLabel } from "./quote-revision-view";
import { listRfqs } from "./quote-service";
import { loadSandboxCatalog } from "./sandbox-data";
import { getStore } from "./store";
import type { TenantContext } from "./tenant";
import type { StoredRfq } from "./types";

function sentAt(tenant: TenantContext, stored: StoredRfq): string | null {
  if (stored.sent_at) return stored.sent_at;
  // Quotes sent before `sent_at` existed. The audit list is capped, so this can miss old ones.
  const event = [...getStore(tenant.distributor_id).audit]
    .reverse()
    .find(
      (entry) =>
        entry.distributor_id === tenant.distributor_id &&
        entry.action === "MARK_SENT" &&
        entry.entity_id === stored.quote.id,
    );
  return event?.created_at ?? null;
}

export async function loadFollowUp(
  tenant: TenantContext,
  filters: { customer_id?: string; project?: string } = {},
  now = new Date(),
): Promise<FollowUpResponse> {
  const items = await listRfqs(tenant, filters);
  const catalog = await loadSandboxCatalog();
  const store = getStore(tenant.distributor_id);
  const sources: FollowUpSource[] = [];
  for (const item of items) {
    const stored = store.rfqs.get(item.rfq.id);
    if (!stored || (stored.quote.status !== "SENT" && stored.quote.status !== "APPROVED")) continue;
    const copperLines = stored.quote_lines.filter(
      (line) => line.is_copper_indexed && line.status_override === "ACTIVE" && line.matched_sku_id,
    );
    sources.push({
      rfq_id: stored.rfq.id,
      folio: quoteLabel(stored.quote.folio, stored.revision),
      customer_name: item.customer_name,
      project_name: item.project_name,
      total: stored.quote.grand_total,
      currency: stored.quote.currency,
      status: stored.quote.status,
      sent_at: stored.quote.status === "SENT" ? sentAt(tenant, stored) : null,
      approved_at: stored.quote.approved_at,
      received_at: stored.rfq.received_at,
      valid_until: stored.quote.valid_until,
      copper_expires_at: copperExpiresAt(
        copperLines.map((line) => ({
          confirmed_at: line.copper_price_confirmed_at,
          price_updated_at: catalog.priceBySku.get(line.matched_sku_id!)?.price_updated_at ?? null,
        })),
        stored.quote.approved_at,
        catalog.distributor.copper_ttl_hours,
      ),
    });
  }
  return { ...buildFollowUp(sources, now), generated_at: now.toISOString() };
}
