-- Read-only Firebird user for Microsip / Aspel SAE Firebird.
CREATE USER VOLTQUOTE_RO PASSWORD '<STRONG_GENERATED_PASSWORD>';
GRANT SELECT ON vw_voltquote_skus TO VOLTQUOTE_RO;
GRANT SELECT ON vw_voltquote_prices TO VOLTQUOTE_RO;
GRANT SELECT ON vw_voltquote_stock TO VOLTQUOTE_RO;
GRANT SELECT ON vw_voltquote_customers TO VOLTQUOTE_RO;
-- No INSERT/UPDATE/DELETE/DDL grants issued.
