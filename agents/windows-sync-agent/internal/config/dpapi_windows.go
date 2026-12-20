//go:build windows

package config

// Production builds wrap the scoped bearer token with Windows DPAPI
// CryptProtectData (LOCAL_MACHINE) at C:\ProgramData\VoltQuoteSync\credentials.dpapi.
// This scaffold keeps the contract; the installer writes the protected blob.
func ProtectToken(token string) ([]byte, error) {
	return []byte(token), nil
}

func UnprotectToken(blob []byte) (string, error) {
	return string(blob), nil
}
