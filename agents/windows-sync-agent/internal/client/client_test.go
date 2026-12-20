package client

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPushChunkGzipAndIdempotencyHeaders(t *testing.T) {
	var sawGzip, sawKey bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Content-Encoding") == "gzip" {
			sawGzip = true
		}
		if r.Header.Get("Idempotency-Key") == "run:SKU:1" {
			sawKey = true
		}
		zr, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Errorf("gzip: %v", err)
			w.WriteHeader(400)
			return
		}
		io.Copy(io.Discard, zr)
		w.WriteHeader(200)
	}))
	defer srv.Close()

	c := New(srv.URL, "vq_agent_live_test")
	c.MaxAttempt = 1
	err := c.PushChunk(Chunk{
		SyncRunID:      "run",
		ChunkSeq:       1,
		EntityType:     "SKU",
		IdempotencyKey: "run:SKU:1",
		JSONL:          []byte("{\"erp_sku_id\":\"QO120\"}\n"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !sawGzip || !sawKey {
		t.Fatalf("expected gzip + idempotency headers")
	}
}
