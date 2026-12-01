// Package config loads the application's environment configuration.
package config

import (
	"os"
	"strconv"
	"strings"
)

// Config is the complete runtime configuration. Secrets are never logged.
type Config struct {
	Port          int
	DataDir       string
	Password      string
	NotifyURL     string
	NotifyKind    string
	NotifyMode    string
	CrashDemo     bool
	Production    bool
	Dev           bool
	HTTPMode      string
	HTTPSPort     int
	CertFile      string
	KeyFile       string
	WasmDir       string
	WasmMaxBytes  int64
	WasmMaxModule int
	WasmTimeoutMs int
	WasmMemBytes  int64
	WasmAllowImm  string
}

func env(name, fallback string) string {
	if v, ok := os.LookupEnv(name); ok && v != "" {
		return v
	}
	return fallback
}

func envInt(name string, fallback int) int {
	v, err := strconv.Atoi(env(name, ""))
	if err != nil || v <= 0 {
		return fallback
	}
	return v
}

// Load reads configuration from the process environment.
func Load() Config {
	return Config{
		Port:          envInt("PORT", 3000),
		DataDir:       env("DATA_DIR", "./data"),
		Password:      os.Getenv("DEMO_PASSWORD"),
		NotifyURL:     os.Getenv("NOTIFY_WEBHOOK_URL"),
		NotifyKind:    env("NOTIFY_WEBHOOK_KIND", "generic"),
		NotifyMode:    env("NOTIFY_MODE", "errors"),
		CrashDemo:     os.Getenv("ENABLE_CRASH_DEMO") == "1",
		Production:    os.Getenv("NODE_ENV") == "production" || os.Getenv("GO_ENV") == "production",
		Dev:           os.Getenv("DEV") == "1" || os.Getenv("GO_ENV") == "development" || os.Getenv("NODE_ENV") == "development",
		HTTPMode:      httpMode(),
		HTTPSPort:     envInt("HTTPS_PORT", 3443),
		CertFile:      env("TLS_CERT_FILE", "certs/localhost.pem"),
		KeyFile:       env("TLS_KEY_FILE", "certs/localhost-key.pem"),
		WasmDir:       env("WASM_TOOLS_DIR", ""),
		WasmMaxBytes:  envBytes("WASM_MAX_MODULE_BYTES", 8*1024*1024),
		WasmMaxModule: envInt("WASM_MAX_MODULES", 32),
		WasmTimeoutMs: envInt("WASM_TIMEOUT_MS", 30000),
		WasmMemBytes:  envBytes("WASM_MAX_MEMORY_BYTES", 64*1024*1024),
		WasmAllowImm:  env("WASM_ALLOW_IMPORTS", ""),
	}
}

func envBytes(name string, fallback int64) int64 {
	return parseBytes(os.Getenv(name), fallback)
}

func parseBytes(value string, fallback int64) int64 {
	value = strings.TrimSpace(value)
	if value == "" {
		return fallback
	}
	multiplier := int64(1)
	for _, suffix := range []struct {
		s string
		m int64
	}{{"KB", 1024}, {"MB", 1024 * 1024}, {"GB", 1024 * 1024 * 1024}, {"B", 1}} {
		if strings.HasSuffix(strings.ToUpper(value), suffix.s) {
			multiplier = suffix.m
			value = strings.TrimSpace(value[:len(value)-len(suffix.s)])
			break
		}
	}
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n < 0 {
		return fallback
	}
	return n * multiplier
}

func httpMode() string {
	if value := os.Getenv("HTTP_MODE"); value != "" {
		return value
	}
	if os.Getenv("DEV") == "1" || os.Getenv("GO_ENV") == "development" || os.Getenv("NODE_ENV") == "development" {
		return "https"
	}
	return "http"
}