-- VoltQuote MX — CONTPAQi Comercial Premium (SQL Server) read-only views
-- PILOT DB VERIFICATION REQUIRED:
--   * Active fiscal exercise/period columns in admExistenciaCosto (CEXISTENCIA1..12)
--   * Which CPRECIO1..10 columns map to distributor tiers
--   * Brand discounts in admDescuentos / custom fields
--   * CIDUNIDADBASE vs CIDUNIDADVENTA
-- Views project canonical aliases only. Agent is read-only.

CREATE OR ALTER VIEW dbo.vw_voltquote_skus AS
SELECT
  CAST(p.CIDPRODUCTO AS NVARCHAR(128)) AS erp_sku_id,
  CAST(p.CCODIGOPRODUCTO AS NVARCHAR(128)) AS erp_code,
  CAST(p.CCODIGOPRODUCTO AS NVARCHAR(128)) AS manufacturer_part_number,
  CAST(p.CNOMBREPRODUCTO AS NVARCHAR(1000)) AS raw_description,
  CAST(p.CCLAVESAT AS NVARCHAR(16)) AS brand_raw,
  CAST(p.CIDVALORCLASIF1 AS NVARCHAR(128)) AS category_raw,
  CAST(u.CNOMBREUNIDAD AS NVARCHAR(32)) AS selling_uom_raw,
  CAST(u.CNOMBREUNIDAD AS NVARCHAR(32)) AS base_uom_raw,
  CAST(1 AS DECIMAL(10,4)) AS pack_conversion_factor,
  CASE WHEN p.CSTATUSPRODUCTO = 1 THEN 1 ELSE 0 END AS is_active,
  CAST(p.CCLAVESAT AS NVARCHAR(16)) AS sat_clave_prod_serv,
  CAST(p.CCLAVESATUNIDAD AS NVARCHAR(8)) AS sat_clave_unidad,
  SYSUTCDATETIME() AS updated_at
FROM dbo.admProductos p
LEFT JOIN dbo.admUnidadesMedidaPeso u ON u.CIDUNIDAD = p.CIDUNIDADVENTA;

CREATE OR ALTER VIEW dbo.vw_voltquote_prices AS
SELECT
  CAST(p.CIDPRODUCTO AS NVARCHAR(128)) AS erp_sku_id,
  CAST('LISTA_BASE' AS NVARCHAR(64)) AS price_list_code,
  CAST(m.CCLAVESAT AS NVARCHAR(16)) AS currency_raw,
  CAST(p.CPRECIO1 AS DECIMAL(14,4)) AS list_price,
  CAST(p.CCOSTOESTANDAR AS DECIMAL(14,4)) AS unit_cost,
  SYSUTCDATETIME() AS price_updated_at -- VERIFY audit column on pilot DB
FROM dbo.admProductos p
LEFT JOIN dbo.admMonedas m ON m.CIDMONEDA = p.CIDMONEDA;

CREATE OR ALTER VIEW dbo.vw_voltquote_stock AS
SELECT
  CAST(e.CIDPRODUCTO AS NVARCHAR(128)) AS erp_sku_id,
  CAST(a.CCODIGOALMACEN AS NVARCHAR(64)) AS branch_code,
  CAST(a.CNOMBREALMACEN AS NVARCHAR(128)) AS branch_name,
  CAST(e.CEXISTENCIA1 AS DECIMAL(14,4)) AS qty_on_hand, -- VERIFY period column
  CAST(0 AS DECIMAL(14,4)) AS qty_committed,
  CAST(e.CEXISTENCIA1 AS DECIMAL(14,4)) AS qty_available,
  SYSUTCDATETIME() AS snapshot_at
FROM dbo.admExistenciaCosto e
JOIN dbo.admAlmacenes a ON a.CIDALMACEN = e.CIDALMACEN;

CREATE OR ALTER VIEW dbo.vw_voltquote_customers AS
SELECT
  CAST(c.CIDCLIENTEPROVEEDOR AS NVARCHAR(128)) AS erp_customer_id,
  CAST(c.CRFC AS NVARCHAR(16)) AS rfc,
  CAST(c.CRAZONSOCIAL AS NVARCHAR(255)) AS legal_name,
  CAST(c.CIDVALORCLASIF1 AS NVARCHAR(64)) AS segment_raw,
  CAST(c.CIDMONEDA AS NVARCHAR(64)) AS price_list_code,
  CAST(c.CDESCUENTOMOVTO AS DECIMAL(5,2)) AS default_discount_pct,
  CAST(c.CBANCREDITO AS NVARCHAR(32)) AS credit_status_raw,
  CAST(c.CDIASCREDITO AS INT) AS payment_terms_days,
  CAST(c.CUSOCFDI AS NVARCHAR(8)) AS uso_cfdi,
  CAST(c.CREGIMFISC AS NVARCHAR(8)) AS regimen_fiscal
FROM dbo.admClientes c;

/*
CREATE LOGIN [voltquote_ro] WITH PASSWORD = '<STRONG_GENERATED_PASSWORD>', CHECK_POLICY = ON;
USE [<ERP_DATABASE_NAME>];
CREATE USER [voltquote_ro] FOR LOGIN [voltquote_ro];
GRANT SELECT ON OBJECT::dbo.vw_voltquote_skus TO [voltquote_ro];
GRANT SELECT ON OBJECT::dbo.vw_voltquote_prices TO [voltquote_ro];
GRANT SELECT ON OBJECT::dbo.vw_voltquote_stock TO [voltquote_ro];
GRANT SELECT ON OBJECT::dbo.vw_voltquote_customers TO [voltquote_ro];
DENY INSERT, UPDATE, DELETE, ALTER, EXECUTE ON DATABASE::[<ERP_DATABASE_NAME>] TO [voltquote_ro];
*/
