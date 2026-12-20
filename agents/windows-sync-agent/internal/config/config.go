package config

import (
	"encoding/json"
	"os"
)

type Config struct {
	DistributorID string `json:"distributor_id"`
	AgentID       string `json:"agent_id"`
	IngestURL     string `json:"ingest_url"`
	Token         string `json:"token"`
	ERPType       string `json:"erp_type"`
	DSN           string `json:"dsn"`
	Engine        string `json:"engine"` // firebird | sqlserver
	StatePath     string `json:"state_path"`
	SpoolDir      string `json:"spool_dir"`
	AutoUpdate    bool   `json:"auto_update"`
}

func Load(path string) (*Config, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, err
	}
	if cfg.IngestURL == "" {
		cfg.IngestURL = "https://ingest.voltquote.mx"
	}
	if cfg.StatePath == "" {
		cfg.StatePath = `C:\ProgramData\VoltQuoteSync\state.db`
	}
	if cfg.SpoolDir == "" {
		cfg.SpoolDir = `C:\ProgramData\VoltQuoteSync\spool`
	}
	return &cfg, nil
}
