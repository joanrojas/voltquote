# VoltQuote Windows Sync Agent (Wave 2 scaffold)

Read-only Go agent for Microsip (Firebird), CONTPAQi Comercial (SQL Server), and Aspel SAE (Firebird or SQL Server).

- Outbound HTTPS only (`ingest.voltquote.mx:443`)
- Canonical views: `vw_voltquote_skus`, `vw_voltquote_prices`, `vw_voltquote_stock`, `vw_voltquote_customers`
- `bbolt` SHA-256 delta hashing + nightly FULL reconciliation
- Gzip JSONL chunks, exponential backoff, 500 MB offline spool
- Build: `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -o voltquote-sync.exe ./cmd/voltquote-sync`

Pilot DB verification items are marked in `sql/*.sql`. Live ERP write-back is Phase 2.
