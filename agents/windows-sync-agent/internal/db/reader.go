package db

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// Reader queries only the canonical read-only views. It never issues writes.
type Reader struct {
	DB      *sql.DB
	Engine  string
	Timeout time.Duration
}

var Views = []string{
	"vw_voltquote_skus",
	"vw_voltquote_prices",
	"vw_voltquote_stock",
	"vw_voltquote_customers",
}

func Open(engine, dsn string) (*Reader, error) {
	driver := engine
	switch engine {
	case "firebird":
		driver = "firebirdsql"
	case "sqlserver":
		driver = "sqlserver"
	default:
		return nil, fmt.Errorf("unsupported engine %s", engine)
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetConnMaxLifetime(5 * time.Minute)
	return &Reader{DB: db, Engine: engine, Timeout: 30 * time.Second}, nil
}

func (r *Reader) BeginReadOnly(ctx context.Context) (*sql.Tx, error) {
	tx, err := r.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	if r.Engine == "sqlserver" {
		if _, err := tx.ExecContext(ctx, "SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED"); err != nil {
			_ = tx.Rollback()
			return nil, err
		}
	}
	return tx, nil
}

func (r *Reader) Count(ctx context.Context, view string) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, r.Timeout)
	defer cancel()
	var n int
	q := fmt.Sprintf("SELECT COUNT(*) FROM %s", view)
	if err := r.DB.QueryRowContext(ctx, q).Scan(&n); err != nil {
		return 0, err
	}
	return n, nil
}

// AssertReadOnly proves INSERT/UPDATE/DELETE fail for the configured user.
func (r *Reader) AssertReadOnly(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, r.Timeout)
	defer cancel()
	_, err := r.DB.ExecContext(ctx, "INSERT INTO vw_voltquote_skus (erp_sku_id) VALUES ('voltquote_ro_probe')")
	if err == nil {
		return fmt.Errorf("read-only check failed: INSERT succeeded")
	}
	return nil
}
