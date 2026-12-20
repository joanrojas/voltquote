package syncer

import (
	"encoding/json"

	"github.com/joanrojas/voltquote/agents/windows-sync-agent/internal/hash"
	"github.com/joanrojas/voltquote/agents/windows-sync-agent/internal/state"
)

type Mode string

const (
	Delta Mode = "DELTA"
	Full  Mode = "FULL"
)

func SelectChanged(store *state.Store, entityType string, pkField string, rows []map[string]any, mode Mode) ([]map[string]any, error) {
	if mode == Full {
		out := make([]map[string]any, 0, len(rows))
		for _, row := range rows {
			h, err := hash.Record(row)
			if err != nil {
				return nil, err
			}
			pk, _ := row[pkField].(string)
			if err := store.Put(entityType, pk, h); err != nil {
				return nil, err
			}
			out = append(out, row)
		}
		return out, nil
	}
	var changed []map[string]any
	for _, row := range rows {
		h, err := hash.Record(row)
		if err != nil {
			return nil, err
		}
		pk, _ := row[pkField].(string)
		delta, err := store.Changed(entityType, pk, h)
		if err != nil {
			return nil, err
		}
		if delta {
			changed = append(changed, row)
			if err := store.Put(entityType, pk, h); err != nil {
				return nil, err
			}
		}
	}
	return changed, nil
}

func JSONL(rows []map[string]any) ([]byte, error) {
	var buf []byte
	for _, row := range rows {
		line, err := json.Marshal(row)
		if err != nil {
			return nil, err
		}
		buf = append(buf, line...)
		buf = append(buf, '\n')
	}
	return buf, nil
}
