# Inbound email routing (EM-01)

Zero-cost demo inbound mail uses Resend receiving. The signed webhook contract stays `POST /api/webhooks/email/inbound`. Tenant selection is a `channel_routes` lookup, so the receiving domain can change without a webhook change.

## Provider (`$0/mo`)

| Item | Value |
| --- | --- |
| Provider | Resend free tier |
| Receiving domain | `ziantuuyun.resend.app` |
| Demo addresses | `<anything>@ziantuuyun.resend.app` |
| Webhook event | `email.received` |
| Webhook URL | `https://voltquote-hazel.vercel.app/api/webhooks/email/inbound` |
| Signature | Resend/Svix (`svix-id`, `svix-timestamp`, `svix-signature`) with `RESEND_WEBHOOK_SECRET` |
| Fetch after ack | `RESEND_API_KEY` against the Received Emails API |

Setup:

1. In the Resend dashboard, open Emails → Receiving and copy the managed address `*@ziantuuyun.resend.app`.
2. Add a webhook for `email.received` that posts to `POST /api/webhooks/email/inbound`.
3. Store `RESEND_WEBHOOK_SECRET` and `RESEND_API_KEY` in the host environment. Do not commit them.
4. Keep `channel_routes` as the only alias → tenant map.

No custom domain or paid mailbox is required for the demo.

## `channel_routes` mapping contract

Canonical row (`packages/schema` `ChannelRoute`):

- `channel = email`
- `address_or_phone_id` is trimmed and lowercased
- unique on `(channel, address_or_phone_id)`
- `active = true` to accept mail
- `distributor_id` is the tenant key used by RLS (`SET app.distributor_id`)

Resolver (`src/lib/inbound/channel-routes.ts`):

1. Parse recipient headers (`To`, `Cc`, `Delivered-To`, `X-Original-To`, Resend `to` / `received_for`).
2. Normalize display names and case to a mailbox.
3. Match an exact alias, otherwise a catch-all `*@domain`.
4. Return the active route’s `distributor_id`.
5. Fail closed on unknown, disabled, malformed, or multi-tenant routes.

The webhook handler stays domain-agnostic: it never branches on `resend.app` vs `voltquote.mx`.

## Demo tenant seed

Working demo tenant: **Distribuidora Eléctrica del Norte — Demo**  
`distributor_id`: `00000000-0000-4000-8000-000000000001`

| channel | address_or_phone_id | distributor_id | active |
| --- | --- | --- | --- |
| email | `*@ziantuuyun.resend.app` | `00000000-0000-4000-8000-000000000001` | true |

Sandbox seed writes the same row to `data/sandbox/channel_routes.json`.

## Custom domain cutover (zero webhook change)

Use this checklist when `cotizaciones@voltquote.mx` (or another branded alias) is ready:

1. Verify the custom domain in Resend and publish the inbound MX record (prefer a subdomain if the root domain already has mail).
2. Insert an **exact** `channel_routes` row: `email` + `cotizaciones@voltquote.mx` → demo `distributor_id`, `active = true`.
3. Point the same Resend `email.received` webhook at `POST /api/webhooks/email/inbound`. Do not add a second handler.
4. Send a test message to `cotizaciones@voltquote.mx` and confirm the alias resolves to the demo tenant.
5. Disable the Resend catch-all row (`active = false`) after the custom alias is confirmed.
6. Leave application webhook code unchanged.

Rollback: re-enable `*@ziantuuyun.resend.app` and keep RFQ intake on paste/upload if mail must stop.
