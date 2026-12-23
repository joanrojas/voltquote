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

export function isOwnerDashboardPath(pathname: string): boolean {
  return pathname === "/api/analytics" || pathname.startsWith("/api/analytics/");
}
