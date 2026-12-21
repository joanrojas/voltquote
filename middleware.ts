import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

function isPublicWebhookIngressPath(pathname: string): boolean {
  return pathname === "/api/webhooks" || pathname.startsWith("/api/webhooks/");
}

function isPublicHealthPath(pathname: string): boolean {
  return pathname === "/api/health";
}

/**
 * Hosted viewer auth stays in route handlers (`withTenant`).
 * This middleware never returns HTTP 401: SSR pages must render signed-out,
 * `/api/webhooks/*` must remain reachable by providers without a viewer cookie,
 * and `/api/health` stays reachable for host probes.
 */
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isPublicWebhookIngressPath(pathname) || isPublicHealthPath(pathname)) {
    return NextResponse.next();
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"],
};
