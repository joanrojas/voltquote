//go:build !windows

package config

func ProtectToken(token string) ([]byte, error) {
	return []byte(token), nil
}

func UnprotectToken(blob []byte) (string, error) {
	return string(blob), nil
}
