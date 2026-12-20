package client

import (
	"bytes"
	"compress/gzip"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"math/big"
	"net/http"
	"time"
)

type Client struct {
	BaseURL    string
	Token      string
	HTTP       *http.Client
	MaxAttempt int
}

type Chunk struct {
	SyncRunID      string
	ChunkSeq       int
	EntityType     string
	IdempotencyKey string
	JSONL          []byte
}

func New(baseURL, token string) *Client {
	return &Client{
		BaseURL:    baseURL,
		Token:      token,
		HTTP:       &http.Client{Timeout: 30 * time.Second},
		MaxAttempt: 8,
	}
}

func GzipJSONL(lines [][]byte) ([]byte, error) {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	for _, line := range lines {
		if _, err := zw.Write(line); err != nil {
			return nil, err
		}
		if _, err := zw.Write([]byte("\n")); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func (c *Client) PushChunk(chunk Chunk) error {
	body, err := GzipJSONL(bytes.Split(bytes.TrimSpace(chunk.JSONL), []byte("\n")))
	if err != nil {
		return err
	}
	var last error
	for attempt := 1; attempt <= c.MaxAttempt; attempt++ {
		req, err := http.NewRequest(http.MethodPost, c.BaseURL+"/v1/ingest/snapshots", bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+c.Token)
		req.Header.Set("Content-Encoding", "gzip")
		req.Header.Set("Content-Type", "application/x-ndjson")
		req.Header.Set("X-Sync-Run-Id", chunk.SyncRunID)
		req.Header.Set("X-Chunk-Seq", fmt.Sprintf("%d", chunk.ChunkSeq))
		req.Header.Set("X-Entity-Type", chunk.EntityType)
		req.Header.Set("Idempotency-Key", chunk.IdempotencyKey)
		resp, err := c.HTTP.Do(req)
		if err != nil {
			last = err
			time.Sleep(backoff(attempt))
			continue
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return nil
		}
		last = fmt.Errorf("ingest status %d", resp.StatusCode)
		if resp.StatusCode != 429 && resp.StatusCode < 500 {
			return last
		}
		time.Sleep(backoff(attempt))
	}
	return last
}

func (c *Client) Heartbeat(payload map[string]any) error {
	raw, _ := json.Marshal(payload)
	req, err := http.NewRequest(http.MethodPost, c.BaseURL+"/v1/agents/heartbeat", bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("heartbeat status %d", resp.StatusCode)
	}
	return nil
}

func backoff(attempt int) time.Duration {
	base := 2 * time.Second
	capd := 5 * time.Minute
	exp := float64(base) * math.Pow(2, float64(attempt-1))
	if exp > float64(capd) {
		exp = float64(capd)
	}
	n, err := rand.Int(rand.Reader, big.NewInt(int64(exp)+1))
	if err != nil {
		return time.Duration(exp)
	}
	return time.Duration(n.Int64())
}
