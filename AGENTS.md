# VoltQuote MX agent guardrails

These invariants are non-negotiable. Do not weaken them in application code, migrations, evals, or agent workflows.

## Zero LLM math

All list prices, discounts, USD/MXN FX, 16% IVA, UoM (`M` / `RLL100` / `CAR1000` / `PZA`), 48h copper TTLs, stock, and margin floors run in `packages/pricing` using exact Decimal/centavos arithmetic. LLMs may extract or rank text. They must never compute money, quantities, tax, FX, or eligibility.

## One-hop enrichment

Enrich each distributor's ERP catalog directly into tenant-scoped `Sku`. There is no scraped global master SKU table. Cross-references stay in the curated `BrandEquivalent` seed.

## Tenant isolation

Postgres RLS by `distributor_id` is required on every tenant table. Application connections must `SET app.distributor_id` and use the `voltquote_app` role. Never bypass RLS.

## Hard electrical safety

Never auto-swap incompatible mounts or series (for example Square D QO vs Siemens QP / ABB SH200 / Eaton BR). Never guarantee NOM-001-SEDE compliance on substitutes.

## ERP and channel boundaries

- ERP ingestion is read-only in the MVP. `price_updated_at` is never overwritten by `synced_at`.
- CFDI 4.0 timbrado stays inside the ERP.
- Use the official Meta WhatsApp Business Cloud API only. No personal-WhatsApp QR scrapers.

## Required verification before opening a PR

Run and pass:

- `npm run typecheck`
- `npm test`
- `npm run lint:migrations`
- `npm run eval`
- If `agents/windows-sync-agent` changed: `go test ./...` and `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./cmd/voltquote-sync` in that directory
