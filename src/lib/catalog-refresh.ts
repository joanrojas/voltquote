import { ApiError } from "./errors";
import { assertOwnerCatalogRefreshAccess, assertOwnerDashboardAccess } from "./roles";
import type { TenantContext } from "./tenant";
import { commitCatalogUpload, previewCatalogUpload } from "./catalog-import";
import { defaultCatalogInboundEmail } from "./catalog-email";
import {
  catalogEmailLoadingGloballyEnabled,
  clearCatalogRefreshPending,
  listCatalogRefreshEvents,
  readCatalogRefreshPending,
  readCatalogRefreshSettings,
  recordCatalogRefreshEvent,
  writeCatalogRefreshSettings,
  type CatalogRefreshSettings,
} from "./catalog-refresh-store";

export async function getCatalogRefreshView(tenant: TenantContext) {
  assertOwnerDashboardAccess(tenant);
  const settings = await ensureSettings(tenant.distributor_id);
  const pending = await readCatalogRefreshPending(tenant.distributor_id);
  const events = await listCatalogRefreshEvents(tenant.distributor_id);
  return {
    email_loading_enabled: settings.email_loading_enabled && catalogEmailLoadingGloballyEnabled(),
    email_loading_locked_off: !catalogEmailLoadingGloballyEnabled(),
    approved_senders: settings.approved_senders,
    catalog_inbound_email: settings.catalog_inbound_email,
    pending: pending
      ? {
          filename: pending.filename,
          comparison: pending.comparison,
          source: pending.source,
          created_at: pending.created_at,
        }
      : null,
    events: events.map((event) => ({
      kind: event.kind,
      filename: event.filename,
      created_at: event.created_at,
    })),
  };
}

export async function updateCatalogRefreshSettings(
  tenant: TenantContext,
  patch: { email_loading_enabled?: boolean; approved_senders?: string[] },
): Promise<CatalogRefreshSettings> {
  assertOwnerDashboardAccess(tenant);
  const current = await ensureSettings(tenant.distributor_id);
  const next: CatalogRefreshSettings = {
    email_loading_enabled: patch.email_loading_enabled ?? current.email_loading_enabled,
    approved_senders: patch.approved_senders ?? current.approved_senders,
    catalog_inbound_email: current.catalog_inbound_email,
  };
  await writeCatalogRefreshSettings(tenant.distributor_id, next);
  return next;
}

export async function confirmPendingCatalogRefresh(
  tenant: TenantContext,
  idempotency: string,
  confirmUnusual: boolean,
) {
  assertOwnerCatalogRefreshAccess(tenant);
  const pending = await readCatalogRefreshPending(tenant.distributor_id);
  if (!pending) {
    throw new ApiError(404, "NOT_FOUND", "No hay una carga de catálogo pendiente.");
  }
  const preview = await previewCatalogUpload(
    tenant,
    { name: pending.filename, bytes: pending.content },
    pending.mapping as never,
  );
  if (preview.refresh.needs_confirmation && !confirmUnusual) {
    throw new ApiError(
      409,
      "CATALOG_CONFIRMATION_REQUIRED",
      "Esta carga tiene cambios grandes. Confírmalos para aplicarlos.",
      { refresh: preview.refresh },
    );
  }
  const summary = await commitCatalogUpload(
    tenant,
    { name: pending.filename, bytes: pending.content },
    idempotency,
    pending.mapping as never,
    true,
  );
  await clearCatalogRefreshPending(tenant.distributor_id);
  await recordCatalogRefreshEvent(tenant.distributor_id, {
    kind: "APPLIED",
    sender: pending.sender,
    filename: pending.filename,
    detail: { source: pending.source },
  });
  return summary;
}

async function ensureSettings(distributorId: string): Promise<CatalogRefreshSettings> {
  const current = await readCatalogRefreshSettings(distributorId);
  if (current.catalog_inbound_email) return current;
  const next = { ...current, catalog_inbound_email: defaultCatalogInboundEmail(distributorId) };
  await writeCatalogRefreshSettings(distributorId, next);
  return next;
}
