# VoltQuote MX engineering and agent operating contract

This file is the source of truth for humans and agents working in `joanrojas/voltquote`. Re-read it in full at the start of every task and every PR review. Do not weaken these rules in application code, migrations, evals, CI, or agent workflows.

Live app: https://voltquote-hazel.vercel.app

## Repo & Architecture Map

| Path | Responsibility |
| --- | --- |
| `packages/schema` | Canonical TypeScript contracts, Zod validators, Postgres + pgvector migrations, RLS lint. Tenant tables live in `packages/schema/migrations/`. |
| `packages/pricing` | Deterministic Decimal/centavos engine: list prices, discounts, USD/MXN FX, 16% IVA, UoM, 48h copper TTLs, stock, margin floors, discount ceilings. |
| `packages/sandbox` | Seed generator for the demo tenant: SKUs, curated `BrandEquivalent` pairs, Golden RFQs, ERP CSV/Excel fixtures. Output lands in `data/sandbox/` via `npm run seed`. |
| `services/ai-matching` | One-hop enrichment, slang dictionary, BM25/trigram matcher, eval harness. LLMs may extract or rank text only. The AI reader (`src/reader.ts`) stays in shadow; see Zero LLM Math. |
| `services/erp-connectors` | Read-only canonical ingest API, Tier 1 CSV/Excel/Microsip mapper, outbound ERP quote templates. CFDI fields are pass-through metadata. |
| `agents/windows-sync-agent` | Tier 2 Go Windows sync agent: read-only ERP views, HTTPS push. Currently a scaffold: its ERP views are not yet verified against a pilot ERP database (see its README). Run Go tests and the `windows/amd64` build when this tree changes. |
| `app/` | Next.js App Router pages and route handlers (`app/api/**` including `app/api/catalog/refresh/**`, `app/rfqs/**` including `app/rfqs/[id]/preview`, `app/clientes/**`, `app/perdidas/**`, `app/catalog/import/**`, `app/tablero` read-only owner dashboard, `app/entrar` signed-out demo entry, public `app/privacy` and `app/data-deletion`, `app/api/webhooks/**`). SSR pages must render; they must never return HTTP 401. |
| `src/` | Shared web libraries and UI (`src/lib/**`, `src/components/**`): tenant/viewer identity, PIN lockout, upload caps, BFF quote service, PDF, money display helpers, signed inbound email & WhatsApp Cloud API intake (`src/lib/inbound/**`), customer directory (`customer-service.ts`), lost-sale tracking (`lost-sales.ts`), ERP order export (`erp-order-export.ts`), and catalog import (`catalog-import.ts`). |
| `apps/web` | Workspace wrapper. `apps/web/app` and `apps/web/src` symlink to the root `app/` and `src/` trees. Vitest lives in `apps/web/test/`. |
| `scripts/` | Deterministic repo scripts (`db-migrate.sh`, `dev-bootstrap.sh`, `check-agents-md.mjs`, `ci-path-filter.mjs`, `roadmap.mjs`, `dev-board.mjs`, `copy-workspace-rows.mjs`). Prefer scripts over prose-only checks. |
| `roadmap/` | Structured backlog source of truth (`BACKLOG.json`, `BACKLOG.schema.json`) and the offline viewer `Mapa_VoltQuote.html`. |
| `tests/` | Playwright E2E (`tests/e2e/`), roadmap unit tests (`tests/roadmap.test.mjs`), and `tests/dev-board.test.ts`. Production-parity runs use `npm run build` + `next start`, not `next dev`. |
| `.github/workflows/` | CI (`ci.yml`), QA-approved auto-merge (`auto-merge.yml`) and PR scope/label guardrails (`pr-factory-guardrails.yml`). `.github/CODEOWNERS` assigns `.github/**` and `scripts/pr-factory-guard.mjs` to `@joanrojas`. |
| Live app | https://voltquote-hazel.vercel.app — hosted Next.js production surface used for Fresh-Eyes audits. |

Working demo tenant: **Distribuidora Eléctrica del Norte — Demo**.

## Non-Negotiable Domain Invariants

### Zero LLM Math

All list prices, discounts, USD/MXN FX, 16% IVA, UoM (`M` / `RLL100` / `CAR1000` / `PZA`), 48h copper TTLs, stock, and margin floors run in `packages/pricing` using exact Decimal/centavos arithmetic. `caja` / `cajas` convert with the catalog pack size (`Piezas por caja`); never assume a box holds 10, and a missing pack size is a seller question that leaves the line unpriced. LLMs may extract or rank text. They must never compute money, quantities, tax, FX, or eligibility. Client UI and BFF helpers may format values that `packages/pricing` already computed; they must not recompute them.

The AI reader (`services/ai-matching/src/reader.ts`) runs in shadow only: `npm run eval` compares it with the rules (and scores the 150-message counter set in `COUNTER_BASELINE.md`), `src/index.ts` does not export it, and no quote uses it. Every extracted value must be a supported span of the buyer message. Do not wire the AI reader into quoting without an explicit roadmap task and human review. Scorecard: `services/ai-matching/READER_SCORECARD.md`.

### One-Hop Enrichment

Enrich each distributor's ERP catalog directly into tenant-scoped `Sku`. There is no scraped global master SKU table. Cross-references stay in the curated `BrandEquivalent` seed.

### Tenant Isolation & Security Baseline

- Postgres RLS by `distributor_id` is required on every tenant table. Application connections must `SET app.distributor_id` and use the `voltquote_app` role. Never bypass RLS.
- Auth is fail-closed. Hosted viewer identity is required; missing or invalid identity is unauthenticated. Supervisor PIN lockout is always keyed by `distributor_id` (`src/lib/pin-rate-limit.ts`), never by ephemeral `demo:<uuid>` actor IDs or spoofable `X-Forwarded-For`. A trusted edge client IP bucket (`x-vercel-forwarded-for` / `x-real-ip`) may be recorded alongside the distributor bucket.
- Resolve `distributor_id`, ERP person, and role from the verified viewer (`src/lib/user-directory.ts`), never from the request body or spoofable tenant headers. Unknown or inactive people fail closed: SSR pages render signed-out and APIs reject them. Demo access-code sessions stay on the demo tenant only.
- Excel/CSV uploads are capped at 5 MB. Enforce the cap even when `Content-Length` is absent (chunked bodies included). See `src/lib/upload-limits.ts`.
- `actor_id` is the opaque viewer identity key. It is separate from the ERP `app_user` UUID. Persist `actor_id` on audit events; do not overload ERP user ids.
- Never write PII, secrets, PINs, tokens, or raw identity headers to logs.
- API routes answer errors through `toErrorResponse(error, request)`. An unexpected error gets one log entry from `src/lib/error-log.ts` and a reference the seller also sees. Never log an error's message: Postgres, JSON and Zod messages can quote customer data.
- Inbound webhooks (`app/api/webhooks/email/inbound/route.ts`, `app/api/webhooks/whatsapp/route.ts`) are fail-closed. They must verify signatures with `crypto.timingSafeEqual` (`src/lib/inbound/verify.ts`: Postmark HMAC/shared-secret, Resend/Svix replay-window, Meta `X-Hub-Signature-256`), enforce 5 MB attachment and spreadsheet zip-bomb/row-expansion caps (`src/lib/inbound/limits.ts`), and deduplicate deliveries (`src/lib/inbound/idempotency.ts`).
- Photo and 1-page PDF intake (`src/lib/inbound/document-intake.ts`) checks the magic bytes, rejects encrypted, multi-page or active PDFs and, when `MALWARE_SCAN_URL` is set, scans fail-closed. The vision model returns text only. Any doubt about quantity, unit or legibility sets `reading_note`, which keeps the line out of green and blocks approval until a person confirms it.
- Original photos and PDFs live in `rfq_source_file`, never in `workspace_snapshot`. The insert shares the snapshot transaction, and the app role cannot update or delete it. Scan and inspect originals (`src/lib/original-document.ts`) before persist or serve; `GET /api/rfqs/[id]/source` re-runs those checks. Unsafe originals are omitted and named in `source_preview.warnings`.

### Buyer & Intake Integrity

- Never default the buyer. `rfq.customer_id = null` means "Cliente sin asignar": list price, no discount, and no approval, sending or export (`assertCustomerAssigned`). Inbound contacts match only by one exact normalized phone or email in the same tenant.
- Changing the buyer (`assignQuoteCustomer`) reprices every line through `packages/pricing` and drops negotiated discounts and price approvals.
- A quote has one `StoredRfq` entry with one current version. Reopening an approved or sent quote, by the rep or for expired copper, goes through `openDraftRevision` (`src/lib/quote-revisions.ts`), which archives the approved version unchanged in `stored.revisions`. Never edit that archive or count it in the inbox, follow-up or analytics. `WON`, `LOST` and ERP-exported quotes cannot be revised.
- Every attached source goes through `src/lib/inbound/rfq-sources.ts`. Whatever cannot be used is named in `source_preview.warnings`, never dropped silently.
- Not-carried lines (`not_carried`, "No lo manejamos") resolve approval gates like Por Cotizar, stay out of the RED lane, carry no price in PDF or preview, and stay in the WhatsApp text past the 15-line limit. Gates, totals, losses and analytics must use shared `isLiveLine` (`src/lib/exception-review.ts`).

### Postgres BFF Persistence Invariant

- Every new Postgres BFF table must align tenant keying with `006_workspace_snapshot.sql` (never add `REFERENCES distributor(id)` unless `db:migrate` + `seed` guarantees Postgres `distributor` rows).
- Wrap append-only event/audit inserts + `workspace_snapshot` optimistic-lock updates in a **single atomic Postgres transaction**, mutating in-memory state only after commit so `409 STALE_STORE_REVISION` rolls back cleanly without deadlocking retries.
- Production (`NODE_ENV=production` or `VERCEL=1`) without `DATABASE_URL` fails closed: store reads and writes return 503 and `/api/health` is unhealthy. Only an explicit `VOLTQUOTE_STORE=file` opts into the temp-file store.
- Hosted Postgres TLS always verifies certificates. Supabase hosts trust the bundled root in `src/lib/supabase-ca.ts`; `DATABASE_CA_CERT` or `PGSSLROOTCERT` override it. `sslmode` in a connection string overwrites the `ssl` option in `pg`, so build pool config with `poolConfigForUrl`.
- Imported catalogs live in `catalog_import_sku` and `catalog_import_state` (`src/lib/catalog-store.ts`), never in `workspace_snapshot`. `loadSandboxCatalog` checks the saved revision on every call and fails closed; do not cache around it. Reads that may run inside an open tenant transaction use `withAmbientClient`, because the pool has two clients. Work that many requests start at once (catalog refresh, inbox seed) goes through `createRunSharer` (`src/lib/share-run.ts`): waiting requests hold no connection and never join a run that started before they asked.
- Add a `npm run test:db` conflict-rollback regression test for every new Postgres BFF write path.
- `scripts/copy-workspace-rows.mjs` idempotently copies `workspace_snapshot` into the tenant-keyed RLS tables from `013_workspace_rows.sql` and compares. The app still reads and writes `workspace_snapshot`; those tables are not the source of truth. The script runs per tenant as `voltquote_app` with `app.distributor_id` set, keeps audit append-only, and rejects a missing or flag-like `--distributor-id`. Do not auto-apply `013_workspace_rows.sql` to production.

### Hard Electrical Safety

Never auto-swap incompatible mounts or series (for example Square D QO vs Siemens QP / ABB SH200 / Eaton BR). Target **0% unsafe mount/series swaps**. Never guarantee NOM-001-SEDE compliance on substitutes.

### ERP & Channel Boundaries

- ERP ingestion is read-only during quoting. `price_updated_at` is never overwritten by `synced_at` or by catalog reimports.
- Repeat catalog price and stock loads may arrive by upload or at a private per-distributor address. Resolve that address from every `distributor_id` in `listDirectoryPeople()` (`VOLTQUOTE_USER_DIRECTORY` included); never fall back to the sandbox tenant. Only approved senders are accepted; unapproved files are rejected and recorded. Turn off email loading with `CATALOG_EMAIL_LOADING=off` and keep manual upload.
- ERP write/export happens ONLY on buyer-confirmed `WON` quotes.
- CFDI 4.0 timbrado stays inside the ERP.
- Use the official Meta WhatsApp Business Cloud API only. No personal-WhatsApp QR scrapers.
- Seller send of an approved quote opens the buyer's WhatsApp through official `wa.me` or the phone share menu. VoltQuote cannot see that send; the quote becomes `SENT` only when the seller confirms.

## Engineering & Quality Rules

- Prefer deterministic scripts and code mode over prose-only checks. If a rule can be linted, lint it (`npm run lint:agents`, `npm run lint:migrations`).
- Quote PDF export uses `@react-pdf/renderer` + `pdfkit` 0.21. Keep `pdfkit`, `@react-pdf/font`, and `@react-pdf/renderer` in `serverExternalPackages`, trace `node_modules/pdfkit/js/standard-fonts/**` (and `js/data/**`) with `outputFileTracingIncludes`, and import `src/lib/pdf/register-pdfkit-standard-fonts.ts` before `@react-pdf/renderer`. pdfkit loads Helvetica via `createRequire("./standard-fonts/*.cjs")`, which Next.js output file tracing does not follow; missing those files crash `POST /api/rfqs/[id]/export/pdf` on Vercel.
- Typed API boundaries: Zod-validate every API route and webhook body/query. Reject invalid input with 400 and a Spanish error envelope. Never return HTTP 401 on SSR pages (`app/**/page.tsx`, layouts). Unauthenticated hosted viewers see a rendered signed-out state; API routes may return 401.
- **1-Bug = 1-Regression Test.** Every bug fix adds a unit or Playwright regression test that would have caught the bug.
- Production parity: verify UI and routing against a production build (`next start` / `npm start`). Playwright boots the production server unless `VOLTQUOTE_E2E_URL` is set. Use the targeted local checks below and let CI run the full suite.
- Local Node is pinned by `.node-version` to 22 to match CI. `t3.json` gives new T3 threads a worktree and runs `npm ci` on create.
- Zero silent UI failures. Surface actionable Spanish error states and toasts. Do not swallow API errors in the client.

### Local commands

- `npm run db:up` / `npm run db:down` — start or stop local Postgres with Docker Compose.
- `npm run dev:bootstrap` — write `.env` from `.env.example` if needed, install if needed, then `db:up`, `db:migrate`, and `seed`.
- `npm run test:go` — Go tests and the `windows/amd64` build for `agents/windows-sync-agent`.
- `npm run roadmap:render` — regenerate `roadmap/Mapa_VoltQuote.html`.

## PR, Merge Train & QA-Approved Auto-Merge Protocol

1. Scope each PR to one track (schema, pricing, matching, connectors, web, agent, or docs/CI). Do not mix unrelated work.
2. Rebase onto the latest `main` before the final push.
3. Fill `.github/pull_request_template.md`. Keep the AGENTS.md compliance checklist honest.

### Fast Local Verification vs. CI Gate

On Cloud Agents and T3 worktrees, run only `npm run typecheck`, `npm run test:fast` and targeted checks for the layers changed.

- For contract or roadmap changes, run `npm run lint:agents` (`node scripts/check-agents-md.mjs`) or `npm run roadmap:check` as applicable.
- Only for migrations or RLS, run `npm run lint:migrations` and `npm run test:db`.
- Only for UI or E2E changes, run one relevant Playwright spec against production mode.
- Only for `services/ai-matching` or `packages/sandbox`, run `npm run eval`.
- Only for `agents/windows-sync-agent`, run `go test ./...` and `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./cmd/voltquote-sync` there.

Push a Draft PR and let GitHub Actions run the Linux matrix in parallel under `CI Gate`. Do not run or repeat the full local gate after a rebase. Leave `npm test`, standalone `next build`, full `npm run test:e2e` and checks for untouched layers to CI.

CI job names that auto-merge requires:

- `Fast Checks`
- `CI Gate`

Path-filtered CI jobs (`Postgres & RLS`, `Playwright E2E`, `Go Windows Sync Agent`) may be skipped on a PR when `scripts/ci-path-filter.mjs` reports they are out of scope. `CI Gate` still fails if any of those jobs fails or is cancelled. A change to `apps/web/test/*-pg.test.ts` triggers `Postgres & RLS`. Pushes to `main` and `workflow_dispatch` runs always run the full suite.

### Draft-first PR & batched QA review protocol

The GitHub QA listener supports `pr-opened` and `pr-comment`. It does not support `ready_for_review` or `labeled` events.

1. Open PRs as Draft while iterating and batching commits.
2. Once local verification and `CI Gate` are green, mark the PR Ready for review **and** post a PR comment containing `/ready-for-qa` to wake `@VoltQuote QA & Reviewer` once.
3. If QA applies `changes-requested`, convert back to Draft (or batch all fixes before commenting), wait for `CI Gate` to pass, and post a single `/ready-for-qa` PR comment to trigger one clean re-review round.

Do not drip-feed commits or repeat `/ready-for-qa` while a review round is in flight.

### Auto-merge flow

When `@VoltQuote QA & Reviewer` signs off and adds the `qa-approved` label **and** all required CI checks pass **and** no `needs-human-review` or `do-not-merge` label is present, `.github/workflows/auto-merge.yml` deterministically squash-merges the PR and deletes the branch.

Auto-merge also refuses `changes-requested`, draft PRs, and PRs that do not target `main`.

Merge-gate hardening rules:

- `auto-merge.yml` runs on `pull_request_target` from `main` with a write token. It must never check out, install, build or run PR head code. It calls the GitHub API and runs `scripts/pr-factory-guard.mjs` from a `main` checkout only.
- `qa-approved` and `allow-auto-merge` count only when the account that applied the label last is in `TRUSTED_LABEL_ACTORS` in `scripts/pr-factory-guard.mjs` (`--check-label-actors`). A label from any other account is ignored. Adding an account to that list is a human-reviewed change.
- Any new commit (`synchronize`) removes `qa-approved` and `allow-auto-merge`. An approval covers the reviewed head only, so a new review and a new label are required.
- A merge made with `GITHUB_TOKEN` does not start `push` workflows. After each auto-merge the workflow dispatches `ci.yml` on `main` (`workflow_dispatch`) so the full suite still runs.

### Human-review boundaries

These changes require the `needs-human-review` label and are never auto-merged unattended:

- Postgres RLS, `packages/schema/**`, `packages/pricing/**` and `packages/sandbox/**`
- Persistence and quoting core: `src/lib/store.ts` and `src/lib/quote-service.ts`
- Build and dependency manifests: `package.json` and `next.config.*`
- Auth, PIN, session and tenant code including `src/lib/viewer-identity.ts`, `src/lib/demo-session.ts`, `src/lib/pin-rate-limit.ts`, `src/lib/tenant.ts`, `src/lib/http.ts`, `src/lib/approval-gates.ts`, `src/lib/upload-limits.ts`, `src/lib/pricing-bridge.ts`, `app/api/session/**`, `app/api/auth/**`, `middleware.*` and `cursor/identity*`
- `app/api/webhooks/**`, `src/lib/inbound/**` and corresponding web paths under `apps/web/`
- `AGENTS.md`, `.github/**` (workflows, `CODEOWNERS`, PR template), `.cursor/rules/**`, `scripts/check-agents-md.mjs`, `scripts/ci-path-filter.mjs` and `scripts/pr-factory-guard.mjs`
- Playwright configs (`playwright.config.*` and `playwright.*.config.*`)

### PR metadata, scope and watchdog

End each PR body with the assigned owner, run identifier and repository-relative scope.

```text
Owner-Agent: VoltQuote Lead
Run-ID: build-42
Allowed-Paths: scripts/example.mjs, tests/example/**
```

The scope guard checks every changed path, including both names on renames. Separate paths with commas or continuation lines. Use `*` within one path segment and `**` for recursive segments. A blank or repeated declaration grants no paths. Legacy PRs without `Allowed-Paths:` skip scope validation.

The guard and auto-merge share `scripts/pr-factory-guard.mjs`. The guard adds `needs-human-review` automatically and never removes it. Authors must still verify the label, especially on forks with read-only tokens. Forks are never auto-merged. Only after human review may `allow-auto-merge` override the path check. Blocking labels still take precedence.

Run `node scripts/factory-watchdog.mjs --json` with authenticated `gh` for a read-only report of open non-drafts grouped by stuck CI, idle change requests, stalled auto-merges, human merges and pending QA. Use `--input fixture.json --now 2026-01-01T12:00:00Z` to replay REST pull requests with `checks`, `reviews`, `headCommittedAt` and `changesRequestedAt` offline.

## Structured Roadmap & Gates

`roadmap/BACKLOG.json` is the single source of truth for VoltQuote MX work from the shipped MVP foundation through the first distributor pilot and post-pilot expansion. Agents pick work from that file, not from memory or chat.

- `npm run roadmap -- ready` lists `todo` tasks whose dependencies are `done` and whose gates are `confirmed`, plus tasks unblocked by code but waiting on pending business gates.
- `npm run roadmap -- route <TASK_ID>` prints the predecessor chain, remaining tasks, and pending gates.
- `npm run roadmap -- show <TASK_ID>` prints a self-contained agent brief (context, decision, acceptance, tests, evidence, rollback, and this file).
- `npm run roadmap -- check` validates schema, IDs, cycles, evidence, and HTML sync. It rejects a `done` task that depends on a task that is not `done`. `npm run roadmap:check` also runs `tests/roadmap.test.mjs`.
- `npm run roadmap -- render` regenerates `roadmap/Mapa_VoltQuote.html`.

When a milestone ships, update the matching task in `roadmap/BACKLOG.json` (`status`, `pr_url`, `evidence`) in the same PR and re-render the HTML map. A task marked `done` never authorizes a real distributor, ERP homologation, or WhatsApp Cloud API rollout; those require the matching gate `confirmed` with a `record`.

## Multi-Agent Coordination & Pre-Flight Claim Protocol

- Before launching any CloudAgent, run `node scripts/dev-board.mjs --check-task <ID> --check-files <paths>` (or `gh pr list`) so no two bots claim the same backlog ID or collide on files. Use `--input <fixture.json>` for offline deterministic runs; `--fail-on-overlap` exits 1 when any path is touched by 2+ open PRs.
- Closed-loop QA handoff: when `VoltQuote QA & Reviewer` posts `REQUEST CHANGES`, it also notifies `VoltQuote Lead` with priority + exact blocking bullets so the owning CloudAgent is steered immediately.

## Anti-Drift & Fresh-Eyes Protocols

- Mandatory re-read of `AGENTS.md` at the start of every task and PR review. Cursor sessions load `.cursor/rules/agents-md-always.mdc`; still read this file in full before editing code.
- Update `AGENTS.md` in the same PR whenever a new invariant, script, or gotcha is discovered. Weekly drift audits compare this contract to CI, scripts, and production behavior.
- Fresh-Eyes Audit: periodic zero-context product walkthroughs on https://voltquote-hazel.vercel.app from a first-time Mexican distributor counter-rep perspective, independent of unit tests and code review. Record confusing Spanish copy, silent failures, unsafe substitute suggestions, and quoting dead-ends.

## Required reading before editing

1. This file, in full.
2. The nearest package README or source contract (`packages/schema/src/types.ts`, `packages/pricing`, `src/lib/`).
3. The PR template checklist.

If this contract and the code disagree, stop and fix the drift in the same PR. Do not invent a weaker local rule.
