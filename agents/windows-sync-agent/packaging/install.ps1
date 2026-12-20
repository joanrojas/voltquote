# VoltQuote Sync Agent — Windows Service installer (scaffold)
# Production distribution is an Authenticode-signed WiX MSI. NSSM fallback is included
# for Windows Server 2012 R2 hosts that cannot load the native service wrapper.

param(
  [string]$InstallDir = "$env:ProgramFiles\VoltQuoteSync",
  [string]$DataDir = "$env:ProgramData\VoltQuoteSync"
)

New-Item -ItemType Directory -Force -Path $InstallDir, $DataDir, "$DataDir\spool" | Out-Null
Write-Host "Copy voltquote-sync.exe to $InstallDir and register VoltQuoteSyncService."
Write-Host "Service account: NT SERVICE\VoltQuoteSyncService (Delayed Auto-Start)."
Write-Host "Outbound HTTPS only (ingest.voltquote.mx:443). No inbound firewall ports."

# NSSM fallback:
# nssm install VoltQuoteSyncService "$InstallDir\voltquote-sync.exe" service
# nssm set VoltQuoteSyncService Start SERVICE_DELAYED_AUTO_START
