package main

import (
	"fmt"
	"os"

	"github.com/joanrojas/voltquote/agents/windows-sync-agent/internal/config"
	"github.com/joanrojas/voltquote/agents/windows-sync-agent/internal/service"
)

const version = "0.2.0-wave2"

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintf(os.Stderr, "voltquote-sync %s\nusage: voltquote-sync preflight|run-once|install-service|service\n", version)
		os.Exit(2)
	}
	switch os.Args[1] {
	case "preflight":
		fmt.Println("preflight: outbound HTTPS only; read-only views vw_voltquote_*; no inbound ports")
		fmt.Println("pilot DB verification items are listed in sql/*.sql")
	case "run-once":
		cfgPath := "config.json"
		if len(os.Args) > 2 {
			cfgPath = os.Args[2]
		}
		cfg, err := config.Load(cfgPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Printf("run-once agent=%s erp=%s ingest=%s mode=DELTA|FULL\n", cfg.AgentID, cfg.ERPType, cfg.IngestURL)
	case "install-service":
		fmt.Println("install VoltQuoteSyncService (Delayed Auto-Start). See packaging/install.ps1")
	case "service":
		_ = service.Run("VoltQuoteSyncService", &service.Handler{Run: func() {}})
	default:
		fmt.Fprintf(os.Stderr, "unknown command %s\n", os.Args[1])
		os.Exit(2)
	}
}
