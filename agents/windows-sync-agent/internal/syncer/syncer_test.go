package syncer

import (
	"path/filepath"
	"testing"

	"github.com/joanrojas/voltquote/agents/windows-sync-agent/internal/state"
)

func TestDeltaThenFull(t *testing.T) {
	store, err := state.Open(filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	rows := []map[string]any{
		{"erp_sku_id": "QO120", "list_price": "185.50"},
		{"erp_sku_id": "QO230", "list_price": "240.00"},
	}
	first, err := SelectChanged(store, "PRICE", "erp_sku_id", rows, Delta)
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 2 {
		t.Fatalf("first delta should emit all new rows, got %d", len(first))
	}
	second, err := SelectChanged(store, "PRICE", "erp_sku_id", rows, Delta)
	if err != nil {
		t.Fatal(err)
	}
	if len(second) != 0 {
		t.Fatalf("unchanged rows must not be pushed, got %d", len(second))
	}
	rows[0]["list_price"] = "190.00"
	third, err := SelectChanged(store, "PRICE", "erp_sku_id", rows, Delta)
	if err != nil {
		t.Fatal(err)
	}
	if len(third) != 1 {
		t.Fatalf("expected one changed price, got %d", len(third))
	}
	full, err := SelectChanged(store, "PRICE", "erp_sku_id", rows, Full)
	if err != nil {
		t.Fatal(err)
	}
	if len(full) != 2 {
		t.Fatalf("FULL reconciliation pushes every row, got %d", len(full))
	}
}
