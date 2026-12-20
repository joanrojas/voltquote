package hash

import "testing"

func TestRecordIgnoresSnapshotAt(t *testing.T) {
	a, err := Record(map[string]any{"erp_sku_id": "QO120", "qty_on_hand": "1.0000", "snapshot_at": "t1"})
	if err != nil {
		t.Fatal(err)
	}
	b, err := Record(map[string]any{"erp_sku_id": "QO120", "qty_on_hand": "1.0000", "snapshot_at": "t2"})
	if err != nil {
		t.Fatal(err)
	}
	if a != b {
		t.Fatalf("snapshot_at must not affect delta hash")
	}
	c, err := Record(map[string]any{"erp_sku_id": "QO120", "qty_on_hand": "2.0000", "snapshot_at": "t2"})
	if err != nil {
		t.Fatal(err)
	}
	if a == c {
		t.Fatalf("qty change must produce a new hash")
	}
}
