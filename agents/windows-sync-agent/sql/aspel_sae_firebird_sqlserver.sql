-- VoltQuote MX — Aspel SAE 8.0/9.0 read-only views (Firebird or SQL Server)
-- Replace {{EMPRESA}} with the company suffix (01 default).
-- PILOT DB VERIFICATION REQUIRED:
--   * Company number suffix
--   * Firebird Dialect 1 vs 3 date/numeric types
--   * Committed stock column APART / COMPROMETIDA
--   * CVE_PRODSERV / CVE_UNIDAD names in SAE 8 vs 9

-- SQL Server form (duplicate for Firebird with dialect-specific casts as needed).

CREATE OR ALTER VIEW dbo.vw_voltquote_skus AS
SELECT
  CAST(i.CVE_ART AS NVARCHAR(128)) AS erp_sku_id,
  CAST(i.CVE_ART AS NVARCHAR(128)) AS erp_code,
  CAST(i.CVE_ART AS NVARCHAR(128)) AS manufacturer_part_number,
  CAST(i.DESCR AS NVARCHAR(1000)) AS raw_description,
  CAST(i.LIN_PROD AS NVARCHAR(128)) AS brand_raw,
  CAST(i.LIN_PROD AS NVARCHAR(128)) AS category_raw,
  CAST(i.UNI_MED AS NVARCHAR(32)) AS selling_uom_raw,
  CAST(i.UNI_MED AS NVARCHAR(32)) AS base_uom_raw,
  CAST(1 AS DECIMAL(10,4)) AS pack_conversion_factor,
  CASE WHEN i.STATUS = 'A' THEN 1 ELSE 0 END AS is_active,
  CAST(i.CVE_PRODSERV AS NVARCHAR(16)) AS sat_clave_prod_serv,
  CAST(i.CVE_UNIDAD AS NVARCHAR(8)) AS sat_clave_unidad,
  SYSUTCDATETIME() AS updated_at
FROM dbo.INVE{{EMPRESA}} i;

CREATE OR ALTER VIEW dbo.vw_voltquote_prices AS
SELECT
  CAST(p.CVE_ART AS NVARCHAR(128)) AS erp_sku_id,
  CAST(p.NUM_PRECIO AS NVARCHAR(64)) AS price_list_code,
  CAST('1' AS NVARCHAR(16)) AS currency_raw,
  CAST(p.PRECIO AS DECIMAL(14,4)) AS list_price,
  CAST(i.ULT_COSTO AS DECIMAL(14,4)) AS unit_cost,
  SYSUTCDATETIME() AS price_updated_at -- VERIFY
FROM dbo.PRECIO_X_PROD{{EMPRESA}} p
JOIN dbo.INVE{{EMPRESA}} i ON i.CVE_ART = p.CVE_ART;

CREATE OR ALTER VIEW dbo.vw_voltquote_stock AS
SELECT
  CAST(m.CVE_ART AS NVARCHAR(128)) AS erp_sku_id,
  CAST(m.CVE_ALM AS NVARCHAR(64)) AS branch_code,
  CAST(a.DESCR AS NVARCHAR(128)) AS branch_name,
  CAST(m.EXIST AS DECIMAL(14,4)) AS qty_on_hand,
  CAST(ISNULL(m.APART, 0) AS DECIMAL(14,4)) AS qty_committed, -- VERIFY APART vs COMPROMETIDA
  CAST(m.EXIST - ISNULL(m.APART, 0) AS DECIMAL(14,4)) AS qty_available,
  SYSUTCDATETIME() AS snapshot_at
FROM dbo.MULT{{EMPRESA}} m
JOIN dbo.ALMACENES{{EMPRESA}} a ON a.CVE_ALM = m.CVE_ALM;

CREATE OR ALTER VIEW dbo.vw_voltquote_customers AS
SELECT
  CAST(c.CLAVE AS NVARCHAR(128)) AS erp_customer_id,
  CAST(c.RFC AS NVARCHAR(16)) AS rfc,
  CAST(c.NOMBRE AS NVARCHAR(255)) AS legal_name,
  CAST(c.CLASIFIC AS NVARCHAR(64)) AS segment_raw,
  CAST(c.LISTA_PREC AS NVARCHAR(64)) AS price_list_code,
  CAST(c.DESCUENTO AS DECIMAL(5,2)) AS default_discount_pct,
  CAST(c.STATUS AS NVARCHAR(32)) AS credit_status_raw,
  CAST(c.DIASCRED AS INT) AS payment_terms_days,
  CAST(c.USO_CFDI AS NVARCHAR(8)) AS uso_cfdi,
  CAST(c.REGIMEN AS NVARCHAR(8)) AS regimen_fiscal
FROM dbo.CLIE{{EMPRESA}} c;

-- Firebird grants:
-- CREATE USER VOLTQUOTE_RO PASSWORD '<STRONG_GENERATED_PASSWORD>';
-- GRANT SELECT ON vw_voltquote_skus TO VOLTQUOTE_RO;
-- GRANT SELECT ON vw_voltquote_prices TO VOLTQUOTE_RO;
-- GRANT SELECT ON vw_voltquote_stock TO VOLTQUOTE_RO;
-- GRANT SELECT ON vw_voltquote_customers TO VOLTQUOTE_RO;
