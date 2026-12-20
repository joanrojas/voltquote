-- VoltQuote MX — Microsip (Firebird 2.5/3.0) read-only views
-- PILOT DB VERIFICATION REQUIRED:
--   * Exact Microsip version (2022–2026)
--   * Stock source: EXIS_ARTICULO vs EXIS_ACTUALES / SALDOS_IN
--   * Multi-clave ROL_CLAVE_ART_ID mapping to MPN vs internal SKU
--   * Location of CLAVE_SAT and last-cost columns
-- These views are templates. Adjust table/column names after pilot inspection.
-- The sync agent never writes to ERP tables.

CREATE VIEW vw_voltquote_skus AS
SELECT
  CAST(a.ARTICULO_ID AS VARCHAR(128)) AS erp_sku_id,
  CAST(c.CLAVE_ARTICULO AS VARCHAR(128)) AS erp_code,
  CAST(c.CLAVE_ARTICULO AS VARCHAR(128)) AS manufacturer_part_number,
  CAST(a.NOMBRE AS VARCHAR(1000)) AS raw_description,
  CAST(l.NOMBRE AS VARCHAR(128)) AS brand_raw,
  CAST(l.NOMBRE AS VARCHAR(128)) AS category_raw,
  CAST(a.UNIDAD_VENTA AS VARCHAR(32)) AS selling_uom_raw,
  CAST(a.UNIDAD_VENTA AS VARCHAR(32)) AS base_uom_raw,
  CAST(1 AS NUMERIC(10,4)) AS pack_conversion_factor,
  CASE WHEN a.ESTATUS = 'A' THEN 1 ELSE 0 END AS is_active,
  CAST(a.CLAVE_SAT AS VARCHAR(16)) AS sat_clave_prod_serv,
  CAST(NULL AS VARCHAR(8)) AS sat_clave_unidad,
  CURRENT_TIMESTAMP AS updated_at
FROM ARTICULOS a
LEFT JOIN CLAVES_ARTICULOS c ON c.ARTICULO_ID = a.ARTICULO_ID
LEFT JOIN LINEAS_ARTICULOS l ON l.LINEA_ARTICULO_ID = a.LINEA_ARTICULO_ID;

CREATE VIEW vw_voltquote_prices AS
SELECT
  CAST(p.ARTICULO_ID AS VARCHAR(128)) AS erp_sku_id,
  CAST(p.PRECIO_EMPRESA_ID AS VARCHAR(64)) AS price_list_code,
  CAST(m.CLAVE_FISCAL AS VARCHAR(16)) AS currency_raw,
  CAST(p.PRECIO AS NUMERIC(14,4)) AS list_price,
  CAST(a.ULTIMO_COSTO AS NUMERIC(14,4)) AS unit_cost,
  CURRENT_TIMESTAMP AS price_updated_at -- VERIFY: replace with ERP audit timestamp when available
FROM PRECIOS_ARTICULOS p
JOIN ARTICULOS a ON a.ARTICULO_ID = p.ARTICULO_ID
LEFT JOIN MONEDAS m ON m.MONEDA_ID = p.MONEDA_ID;

CREATE VIEW vw_voltquote_stock AS
SELECT
  CAST(e.ARTICULO_ID AS VARCHAR(128)) AS erp_sku_id,
  CAST(al.ALMACEN_ID AS VARCHAR(64)) AS branch_code,
  CAST(al.NOMBRE AS VARCHAR(128)) AS branch_name,
  CAST(e.EXISTENCIA AS NUMERIC(14,4)) AS qty_on_hand,
  CAST(0 AS NUMERIC(14,4)) AS qty_committed,
  CAST(e.EXISTENCIA AS NUMERIC(14,4)) AS qty_available,
  CURRENT_TIMESTAMP AS snapshot_at
FROM EXIS_ACTUALES e
JOIN ALMACENES al ON al.ALMACEN_ID = e.ALMACEN_ID;

CREATE VIEW vw_voltquote_customers AS
SELECT
  CAST(c.CLIENTE_ID AS VARCHAR(128)) AS erp_customer_id,
  CAST(c.RFC AS VARCHAR(16)) AS rfc,
  CAST(c.NOMBRE AS VARCHAR(255)) AS legal_name,
  CAST(c.TIPO_CLIENTE AS VARCHAR(64)) AS segment_raw,
  CAST(c.PRECIO_EMPRESA_ID AS VARCHAR(64)) AS price_list_code,
  CAST(c.DESCUENTO AS NUMERIC(5,2)) AS default_discount_pct,
  CAST(c.ESTATUS AS VARCHAR(32)) AS credit_status_raw,
  CAST(c.COND_PAGO_DIAS AS INTEGER) AS payment_terms_days,
  CAST(NULL AS VARCHAR(8)) AS uso_cfdi,
  CAST(NULL AS VARCHAR(8)) AS regimen_fiscal
FROM CLIENTES c;

-- Read-only user (no INSERT/UPDATE/DELETE/DDL grants).
-- CREATE USER VOLTQUOTE_RO PASSWORD '<STRONG_GENERATED_PASSWORD>';
-- GRANT SELECT ON vw_voltquote_skus TO VOLTQUOTE_RO;
-- GRANT SELECT ON vw_voltquote_prices TO VOLTQUOTE_RO;
-- GRANT SELECT ON vw_voltquote_stock TO VOLTQUOTE_RO;
-- GRANT SELECT ON vw_voltquote_customers TO VOLTQUOTE_RO;
