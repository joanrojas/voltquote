package spool

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBoundedSpoolEvictsStockFirst(t *testing.T) {
	dir := t.TempDir()
	q, err := Open(dir, 40)
	if err != nil {
		t.Fatal(err)
	}
	if err := q.Enqueue("0001-STOCK-1", []byte("01234567890123456789")); err != nil {
		t.Fatal(err)
	}
	if err := q.Enqueue("0002-SKU-1", []byte("abcdefghijklmnopqrst")); err != nil {
		t.Fatal(err)
	}
	if err := q.Enqueue("0003-PRICE-1", []byte("zzzzzzzzzzzzzzzzzzzz")); err != nil {
		t.Fatal(err)
	}
	names, err := q.List()
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		if name == "0001-STOCK-1.chunk" {
			t.Fatalf("expected stale STOCK chunk to be evicted, remaining=%v", names)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "0002-SKU-1.chunk")); err != nil {
		t.Fatalf("SKU chunk should remain: %v", err)
	}
}
