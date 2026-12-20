# VoltQuote MX — Wave 1 Foundation + Wave 2 vertical slice

AI-native B2B quoting copilot for Mexican electrical distributors (*casas de material eléctrico*). Wave 1 remains the backend / data / eval foundation. Wave 2 adds the Next.js review workspace in `apps/web`.

Working tenant for demos and evals: **Distribuidora Eléctrica del Norte — Demo**.

## Architectural rules

1. **Zero LLM math.** List prices, customer discount tiers, USD/MXN FX, 16% IVA, UoM conversions (`M` / `RLL100` / `CAR1000` / `PZA` / `CJA10` / `TRM3M`), 48h copper-price freshness, branch stock, and margin floors run only in `@voltquote/pricing` using `decimal.js`.
2. **One-hop enrichment.** Each distributor ERP SKU is enriched in place into the canonical tenant-scoped schema. There is no scraped global master SKU table. Cross-references live in a surgical `BrandEquivalent` seed (~300–500 high-velocity Mexican pairs) with physical mounting flags (a Siemens QP breaker is **not** a drop-in for a Square D QO panel).
3. **Canonical ingestion.** CSV/Excel today, Windows agents and SAP B1/Odoo later, all emit `CanonicalSkuRecord`, `CanonicalPriceRecord`, `CanonicalStockRecord`, and `CanonicalCustomerRecord`.

## Repo layout

```
packages/schema          Locked TypeScript contracts, Zod validators, Postgres + pgvector migrations (RLS by distributor_id)
packages/pricing         Deterministic decimal pricing, UoM, copper TTL, stock, margin-floor engine
packages/sandbox         Seed generator: 2,500 SKUs, equivalents, 50+ Golden RFQs, ERP CSV/Excel fixtures
services/ai-matching     One-hop enrichment, slang dictionary, BM25/trigram hybrid matcher, eval harness
services/erp-connectors  Canonical ErpConnector interface + Tier 1 CSV/Excel mapper with saved profiles
apps/web                 Next.js App Router: intake queue, Traffic-Light workspace, BFF, es-MX PDF
data/sandbox             Generated artifacts (`npm run seed`)
```

## Setup

```bash
npm install
npm run build
```

## Tests, seed, eval

```bash
# Typecheck every workspace
npm run typecheck

# Unit + integration tests
npm test

# Generate the sandbox ERP + Golden RFQs (single command)
npm run seed

# Run the automated eval harness against 50+ Golden RFQs
npm run eval

# Lint SQL migrations for pgvector / RLS coverage
npm run lint:migrations
```

`npm run seed` writes:

- `data/sandbox/skus.jsonl` — 2,500 messy ALL-CAPS Mexican electrical SKUs (~5% duplicates, mixed UoMs, 3 branches)
- `data/sandbox/prices.jsonl` / `stock.jsonl` / `customers.jsonl`
- `data/sandbox/brand_equivalents.json` — 300–500 curated pairs
- `data/sandbox/golden_rfqs.json` + `data/sandbox/golden_rfqs/*.xlsx`
- `data/sandbox/erp_exports/` — CSV and Excel files for the Tier 1 connector

The eval scorecard reports line recall, Top-1 / Top-3 SKU accuracy, UoM error rate, traffic-light precision, and **fails if the deterministic pricing engine UoM/arithmetic error rate is not 0%**.

## Canonical contracts

See `packages/schema/src/types.ts`. SQL lives in `packages/schema/migrations/`:

1. `001_extensions.sql` — `pgcrypto`, `pg_trgm`, `vector`
2. `002_canonical_tables.sql` — tenant tables, FTS/trigram/vector indexes
3. `003_rls.sql` — Row-Level Security by `distributor_id` (`SET app.distributor_id`)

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

Open `http://localhost:3000`. The BFF uses an in-memory sandbox repository (no Postgres credentials required). Supervisor PIN for margin-floor overrides in sandbox: `2468`.

Guardrails enforced in this slice: zero LLM/client financial math, human Traffic-Light approval before export, NOM-001-SEDE non-guarantee on equivalents, CFDI 4.0 stays in the ERP, official WhatsApp Cloud API only (copy-ready summary in MVP).

## Out of scope for Wave 1

WhatsApp Cloud API send, Tier 2 Go Windows sync agent, Tier 3 SAP B1/Odoo adapters, and live LLM extraction.
