## Summary

<!-- What changed and why. One track per PR. Rebase onto latest main before the final push. Open as Draft while iterating. When CI Gate is green, mark Ready for review and post a PR comment containing `/ready-for-qa`. -->

## AGENTS.md compliance

- [ ] Re-read `AGENTS.md` in full before editing and again before requesting review
- [ ] Zero LLM math: prices, discounts, USD/MXN FX, 16% IVA, UoM (`M` / `RLL100` / `CAR1000` / `PZA`), 48h copper TTL, stock, and margin floors stay in `packages/pricing` with Decimal/centavos arithmetic
- [ ] One-hop enrichment into tenant-scoped `Sku`; no scraped global master SKU table; `BrandEquivalent` seed only
- [ ] Tenant isolation: Postgres RLS by `distributor_id` via `voltquote_app` + `SET app.distributor_id`; fail-closed auth; PIN lockout keyed by distributor+viewer; 5 MB upload cap even without `Content-Length`; `actor_id` separate from ERP UUID; no PII/secrets in logs
- [ ] Hard electrical safety: 0% unsafe mount/series swaps (Square D QO vs Siemens QP / ABB SH200 / Eaton BR); no NOM-001-SEDE guarantee on substitutes
- [ ] ERP & channels: read-only ingest while quoting; `price_updated_at` never overwritten by `synced_at`; ERP write/export only on buyer-confirmed `WON` quotes; CFDI 4.0 stays in the ERP; official Meta WhatsApp Business Cloud API only
- [ ] Zod validation on touched API routes and webhooks; SSR pages never return 401
- [ ] Spanish actionable error states/toasts for any user-visible failure
- [ ] If this PR fixes a bug: added a unit or Playwright regression test that would have caught it (1-Bug = 1-Regression Test)

## Verification

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run lint:migrations`
- [ ] `npm run lint:agents` (`node scripts/check-agents-md.mjs`)
- [ ] `npm run eval` (line recall ≥ 98.5%, Top-1 ≥ 85.0%, Top-3 ≥ 95.0%, matcher UoM errors 0.0%, pricing UoM/arithmetic errors 0.0%, unsafe mount swaps 0.0%, traffic-light precision 100%)
- [ ] `npm run test:e2e`
- [ ] `npm run roadmap:check`
- [ ] If `agents/windows-sync-agent` changed: `go test ./...` and `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./cmd/voltquote-sync`
- [ ] UI/routing checked against `npm run build` + production server (`next start`), not only `next dev`

## Human review

- [ ] This PR does **not** touch sensitive boundaries, **or** it has the `needs-human-review` label
- Sensitive boundaries (never auto-merged unattended): Postgres RLS/schema migrations, auth/PIN/session/tenant code, `packages/pricing` math, `AGENTS.md`, contract lint/rules, `.github/workflows/`
- Auto-merge requires `@VoltQuote QA & Reviewer` sign-off, the `qa-approved` label, passing CI (`Fast Checks`, `CI Gate`), and no `needs-human-review` / `do-not-merge` label
- After `CI Gate` is green, mark Ready for review and post one PR comment containing `/ready-for-qa`. If QA applies `changes-requested`, batch fixes, wait for `CI Gate`, then post a single `/ready-for-qa` comment for re-review.
