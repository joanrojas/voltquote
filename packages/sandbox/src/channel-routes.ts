import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";

/** Resend-managed receiving domain for the $0 demo tenant. */
export const DEMO_RESEND_RECEIVING_DOMAIN = "ziantuuyun.resend.app";

/**
 * Catch-all channel_routes key. Resend delivers every local-part on the
 * receiving domain, so `<anything>@ziantuuyun.resend.app` maps to the demo tenant.
 */
export const DEMO_RESEND_CATCH_ALL_ALIAS = `*@${DEMO_RESEND_RECEIVING_DOMAIN}`;

export const DEMO_EMAIL_CHANNEL_ROUTE_ID = "00000000-0000-4000-8000-00000000e001";

export interface DemoChannelRoute {
  id: string;
  distributor_id: string;
  channel: "email" | "whatsapp";
  address_or_phone_id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

const SEEDED_AT = "2026-01-15T09:00:00-06:00";

/** Demo tenant email routes. Swap the alias later without changing the webhook. */
export function demoChannelRoutes(): DemoChannelRoute[] {
  return [
    {
      id: DEMO_EMAIL_CHANNEL_ROUTE_ID,
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      channel: "email",
      address_or_phone_id: DEMO_RESEND_CATCH_ALL_ALIAS,
      active: true,
      created_at: SEEDED_AT,
      updated_at: SEEDED_AT,
    },
  ];
}
