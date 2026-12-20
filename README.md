# VoltQuote MX — Wave 1 Foundation + Wave 2 vertical slice

AI-native B2B quoting copilot for Mexican electrical distributors (*casas de material eléctrico*). Wave 1 remains the backend / data / eval foundation. Wave 2 adds the Next.js review workspace in `apps/web` and the ERP connector / ingest pipeline.

Working tenant for demos and evals: **Distribuidora Eléctrica del Norte — Demo**.

## Architectural rules

1. **Zero LLM math.** List prices, customer discount tiers, USD/MXN FX, 16% IVA, UoM conversions (`M` / `RLL100` / `CAR1000` / `PZA` / `CJA10` / `TRM3M`), 48h copper-price freshness, branch stock, and margin floors run only in `@voltquote/pricing` using `decimal.js`.
2. **One-hop enrichment.** Each distributor ERP SKU is enriched in place into the canonical tenant-scoped schema. There is no scraped global master SKU table. Cross-references live in a surgical `BrandEquivalent` seed (~400–550 high-velocity Mexican pairs) with physical mounting flags (a Siemens QP breaker is **not** a drop-in for a Square D QO panel).
3. **Canonical ingestion.** CSV/Excel today, Windows agents and SAP B1/Odoo later, all emit `CanonicalSkuRecord`, `CanonicalPriceRecord`, `CanonicalStockRecord`, and `CanonicalCustomerRecord`.

## Repo layout

```
packages/schema          Locked TypeScript contracts, Zod validators, Postgres + pgvector migrations (RLS by distributor_id)
packages/pricing         Deterministic decimal pricing, UoM, copper TTL, stock, margin-floor engine
packages/sandbox         Seed generator: 2,500 SKUs, equivalents, 55+ Golden RFQs, ERP CSV/Excel fixtures
services/ai-matching     One-hop enrichment, slang dictionary, BM25/trigram hybrid matcher, eval harness
services/erp-connectors  Canonical ingest API, Tier 1 CSV/Excel/Microsip mapper, outbound ERP quote templates
agents/windows-sync-agent  Tier 2 Go Windows sync agent scaffold (read-only views, HTTPS push)
apps/web                 Next.js App Router: intake queue, Traffic-Light workspace, BFF, es-MX PDF
data/sandbox             Generated artifacts (`npm run seed`)
```

## Setup

```bash
cp .env.example .env
npm ci
npm run dev:bootstrap
```

`dev:bootstrap` starts Postgres 16 + pgvector (`voltquote` / `voltquote` on port 5432), applies migrations `001`–`004`, and runs `npm run seed`.

```bash
npm run db:up        # start Postgres
npm run db:migrate   # apply packages/schema/migrations in order
npm run db:down      # stop Postgres
```

Set `DATABASE_URL` before running migrations or RLS tests. RLS tests use that URL when it is set.

## Tests, seed, eval

```bash
# Typecheck every workspace
npm run typecheck

# Unit + integration tests (fast non-DB suite + Postgres RLS + Go)
npm test

# Fast unit tests only (no Postgres, no Go)
npm run test:fast

# Postgres RLS tests (requires DATABASE_URL and psql)
npm run test:db

# Playwright E2E against a local Next.js server (or VOLTQUOTE_E2E_URL)
npm run test:e2e

# Generate the sandbox ERP + Golden RFQs (single command)
npm run seed

# Run the automated eval harness against 55+ Golden RFQs
npm run eval

# Lint SQL migrations for pgvector / RLS coverage
npm run lint:migrations

# Lint AGENTS.md, Cursor rule, and PR template contract markers
npm run lint:agents

# Tier 2 Go agent unit tests + windows/amd64 static build
npm run test:go
```

`npm run seed` writes:

- `data/sandbox/skus.jsonl` — 2,500 messy ALL-CAPS Mexican electrical SKUs (~5% duplicates, mixed UoMs, 3 branches)
- `data/sandbox/prices.jsonl` / `stock.jsonl` / `customers.jsonl`
- `data/sandbox/brand_equivalents.json` — 400–550 curated pairs
- `data/sandbox/golden_rfqs.json` + `data/sandbox/golden_rfqs/*.xlsx`
- `data/sandbox/erp_exports/` — CSV and Excel files for the Tier 1 connector

The eval scorecard reports line recall, Top-1 / Top-3 SKU accuracy, UoM error rate, traffic-light precision, and **fails CI** unless line recall ≥ 98.5%, Top-1 ≥ 85.0%, Top-3 ≥ 95.0%, matcher UoM errors = 0.0%, pricing UoM/arithmetic errors = 0.0%, unsafe mount swaps = 0.0%, and traffic-light precision = 100%.

## Canonical contracts

See `packages/schema/src/types.ts`. SQL lives in `packages/schema/migrations/`:

1. `001_extensions.sql` — `pgcrypto`, `pg_trgm`, `vector`
2. `002_canonical_tables.sql` — tenant tables, FTS/trigram/vector indexes
3. `003_rls.sql` — Row-Level Security by `distributor_id` (`SET app.distributor_id`)
4. `004_wave2_connectors.sql` — ingest staging, ERP connection tables, and Wave 2 RLS

Agent and PR guardrails live in `AGENTS.md`, `.cursor/rules/agents-md-always.mdc`, and `.github/pull_request_template.md`.

## Pricing engine guarantees

Covered by unit tests:

- **100× cable UoM blowup:** 100 m of a `RLL100` SKU quotes `1` roll, never `100 ×` roll price
- **Stale copper:** `is_copper_indexed` prices older than 48h downgrade to Yellow (`STALE_COPPER`)
- **Margin floor:** lines below `min_margin_pct` lock Red (`BELOW_MARGIN_FLOOR`)
- USD→MXN FX, brand discount tiers, 16% IVA, quote send-gate (no Red lines, requires approver)

## Wave 2 vertical slice (`apps/web`)

```bash
npm run seed
npm run dev -w @voltquote/web
```

Open `http://localhost:3000`. The BFF uses an in-memory sandbox repository (no Postgres credentials required). Margin-floor overrides require `VOLTQUOTE_SUPERVISOR_PIN` in the server environment. Discount overrides are capped by customer-tier ceilings in `@voltquote/pricing`. Supervisor PIN attempts lock after 5 failures (`429` + `Retry-After`). Excel/CSV uploads are capped at 5 MB.

Guardrails enforced in this slice: zero LLM/client financial math, human Traffic-Light approval before export, NOM-001-SEDE non-guarantee on equivalents, CFDI 4.0 stays in the ERP, official WhatsApp Cloud API only (copy-ready summary in MVP).

Onboarding and close-the-loop flows:

- `/catalog/import` — guided CSV / `.xlsx` / Microsip `.txt` catalog upload (5 MB cap) with column-mapping preview, then canonical one-hop ingest. Imported SKUs become searchable and matchable immediately. `price_updated_at` is preserved.
- `/rfqs/[id]/preview` — after approval, mark the quote **Ganada** and download a Pedido de Venta for Microsip, CONTPAQi Comercial, or Aspel SAE. Unpriced / Por Cotizar lines are omitted. VoltQuote never writes ERP tables or timbra CFDI 4.0.

## Wave 2 connectors

- Read-only canonical ingestion (`POST /v1/ingest/runs`, `/v1/ingest/snapshots`, `/commit`) with tenant isolation, idempotent chunks, 48h copper TTL (`price_updated_at` is never overwritten by `synced_at`), and atomic `SkuStockSnapshot` → `stock_by_branch` refresh.
- Hardened Tier 1 mapper: UTF-8 → CP1252 → Latin-1, Microsip `.txt` preamble/tabs, saved `ColumnMappingProfile`, `/v1/tier1/preview`, and presets for Microsip, CONTPAQi, Aspel SAE, and generic distributor Excel.
- Outbound one-click ERP import files for Microsip, CONTPAQi, Aspel SAE, SAP B1 DTW, and Odoo. CFDI 4.0 fields are pass-through metadata only.

## Out of scope

WhatsApp Cloud API send, Tier 3 SAP B1/Odoo live adapters, live ERP write-back, and CFDI timbrado.
