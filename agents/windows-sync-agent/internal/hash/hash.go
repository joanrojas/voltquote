package hash

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// Record hashes canonical JSON with snapshot_at stripped so stock capture
// timestamps do not create false deltas.
func Record(entity map[string]any) (string, error) {
	clone := make(map[string]any, len(entity))
	for k, v := range entity {
		if k == "snapshot_at" {
			continue
		}
		clone[k] = v
	}
	payload, err := json.Marshal(clone)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:]), nil
}
