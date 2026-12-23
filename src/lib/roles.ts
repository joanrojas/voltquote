import type { UserRole } from "@voltquote/schema";
import { isDemoActorId } from "./demo-session";
import { ApiError } from "./errors";
import type { TenantContext } from "./tenant";

export const SELLER_ROLE: UserRole = "REP";
export const SUPERVISOR_ROLES: readonly UserRole[] = ["SUPERVISOR", "OWNER", "ADMIN"];
export const OWNER_ROLES: readonly UserRole[] = ["OWNER", "ADMIN"];

export function isSellerRole(role: UserRole): boolean {
  return role === SELLER_ROLE;
}

export function requireRole(tenant: TenantContext, allowed: readonly UserRole[], message: string): void {
  if (!allowed.includes(tenant.user.role)) {
    throw new ApiError(403, "FORBIDDEN", message);
  }
}

export function requireSupervisorRole(tenant: TenantContext): void {
  requireRole(
    tenant,
    SUPERVISOR_ROLES,
    "Solo un supervisor o el dueño puede hacer esta acción.",
  );
}

export function requireOwnerRole(tenant: TenantContext): void {
  requireRole(tenant, OWNER_ROLES, "Solo el dueño de la distribuidora puede ver estos indicadores.");
}

/**
 * Demo access-code sessions and local development keep the current demo screens.
 * Verified hosted people are role-checked. Demo identity never applies to a real tenant.
 */
export function assertOwnerDashboardAccess(tenant: TenantContext): void {
  if (tenant.viewer_mode === "local_dev" || isDemoActorId(tenant.actor_id)) return;
  requireOwnerRole(tenant);
}

/** Unusual catalog refreshes wait for the owner. Hosted sellers cannot confirm them. */
export function assertOwnerCatalogRefreshAccess(tenant: TenantContext): void {
  if (tenant.viewer_mode === "local_dev" || isDemoActorId(tenant.actor_id)) return;
  requireRole(tenant, OWNER_ROLES, "Solo el dueño puede confirmar cambios grandes del catálogo.");
}

/**
 * Shared PIN stays until WA-07. Hosted sellers still cannot use it.
 * Demo access-code sessions and local development keep the current demo PIN flow
 * on the demo tenant only.
 */
export function assertSupervisorMarginOverrideAccess(tenant: TenantContext): void {
  if (tenant.viewer_mode === "local_dev" || isDemoActorId(tenant.actor_id)) return;
  requireSupervisorRole(tenant);
}

/** Match App Router paths, including a trailing slash the router still accepts. */
export function normalizeApiPath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.replace(/\/+$/, "");
  }
  return pathname;
}

export function isOwnerDashboardPath(pathname: string): boolean {
  const path = normalizeApiPath(pathname);
  return path === "/api/analytics" || path.startsWith("/api/analytics/");
}

export function isQuoteLinePatchPath(pathname: string): boolean {
  return /^\/api\/rfqs\/[^/]+\/lines\/[^/]+$/.test(normalizeApiPath(pathname));
}
