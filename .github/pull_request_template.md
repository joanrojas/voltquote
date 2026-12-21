## Summary

<!-- Describe one track, its risk, and how to roll it back. -->

## AGENTS.md compliance

- [ ] Re-read `AGENTS.md` before editing and review. Rebased on latest main.
- [ ] Zero LLM math. Decimal/centavos stay in `packages/pricing`. One-hop enrichment only.
- [ ] RLS by `distributor_id`, fail-closed auth/PIN, separate `actor_id`, no sensitive logs, 5 MB cap even without `Content-Length`.
- [ ] No unsafe swaps or NOM-001-SEDE guarantees. ERP read-only until buyer-confirmed `WON`. CFDI 4.0 stays in ERP. Official WhatsApp Business Cloud API only.
- [ ] Zod at API boundaries, rendered SSR signed-out state, actionable Spanish errors, 1-Bug = 1-Regression Test.
- [ ] Applied `needs-human-review` for sensitive changes including `.github/workflows/` and `AGENTS.md`.

## Verification

<!-- Record local results and link CI. Follow Fast Local Verification vs. CI Gate in AGENTS.md. -->
- Local checks — `npm run typecheck`, `npm run test:fast`
- Targeted checks for changed layers only — e.g. `npm run lint:agents`, `npm run lint:migrations` + `npm run test:db`, one Playwright spec, or `npm run eval`
- CI Gate — leave full-suite coverage (`npm test`, `npm run test:e2e`) to the applicable CI jobs

<!-- Open as Draft. After Fast Checks and CI Gate pass, mark Ready and comment /ready-for-qa once per batch. Auto-merge requires qa-approved and no blocking labels. -->

<!-- Replace these values with the assigned owner, run ID and comma-separated repo-relative globs. -->
Owner-Agent: <name>
Run-ID: <id>
Allowed-Paths: <paths>
