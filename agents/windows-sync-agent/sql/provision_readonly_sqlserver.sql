-- Read-only SQL Server login for CONTPAQi Comercial / Aspel SAE SQL.
CREATE LOGIN [voltquote_ro] WITH PASSWORD = '<STRONG_GENERATED_PASSWORD>', CHECK_POLICY = ON;
USE [<ERP_DATABASE_NAME>];
CREATE USER [voltquote_ro] FOR LOGIN [voltquote_ro];
GRANT SELECT ON OBJECT::dbo.vw_voltquote_skus TO [voltquote_ro];
GRANT SELECT ON OBJECT::dbo.vw_voltquote_prices TO [voltquote_ro];
GRANT SELECT ON OBJECT::dbo.vw_voltquote_stock TO [voltquote_ro];
GRANT SELECT ON OBJECT::dbo.vw_voltquote_customers TO [voltquote_ro];
DENY INSERT, UPDATE, DELETE, ALTER, EXECUTE ON DATABASE::[<ERP_DATABASE_NAME>] TO [voltquote_ro];
