## Summary

<!-- What changed and why. -->

## Verification

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run lint:migrations`
- [ ] `npm run eval` (line recall ≥ 98.5%, Top-1 ≥ 85.0%, Top-3 ≥ 95.0%, matcher UoM errors 0.0%, pricing UoM/arithmetic errors 0.0%, unsafe mount swaps 0.0%, traffic-light precision 100%)
- [ ] If `agents/windows-sync-agent` changed: `go test ./...` and `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./cmd/voltquote-sync`

## Invariants

- [ ] Zero LLM math: prices, discounts, FX, 16% IVA, UoM, 48h copper TTL, stock, and margin floors stay in `packages/pricing` with Decimal/centavos arithmetic
- [ ] One-hop enrichment into tenant-scoped `Sku`; no scraped global master SKU table
- [ ] Postgres RLS by `distributor_id` on every tenant table; RLS is never bypassed
- [ ] No auto-swap of incompatible mounts/series (Square D QO vs Siemens QP / ABB SH200 / Eaton BR); no NOM-001-SEDE guarantee on substitutes
- [ ] Read-only ERP ingestion; `price_updated_at` is never overwritten by `synced_at`; CFDI 4.0 timbrado stays in the ERP; official Meta WhatsApp Business Cloud API only
