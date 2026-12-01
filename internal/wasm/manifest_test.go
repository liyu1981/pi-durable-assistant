package wasm

import (
	"encoding/json"
	"strings"
	"testing"
)

func validManifest() map[string]any {
	return map[string]any{
		"name":         "demo",
		"description":  "a demo module",
		"abiVersion":   1,
		"capabilities": []any{"artifacts"},
		"parameters": map[string]any{
			"type": "object",
			"properties": map[string]any{
				"text": map[string]any{"type": "string"},
			},
			"required":             []any{"text"},
			"additionalProperties": false,
		},
	}
}

func encode(t *testing.T, m map[string]any) []byte {
	t.Helper()
	data, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestParseManifestValid(t *testing.T) {
	m, err := ParseManifest(encode(t, validManifest()), "demo")
	if err != nil {
		t.Fatalf("valid manifest rejected: %v", err)
	}
	if m.Name != "demo" || m.AbiVersion != 1 || m.Replay != "safe" {
		t.Errorf("unexpected manifest: %+v", m)
	}
	if len(m.Capabilities) != 1 || m.Capabilities[0] != "artifacts" {
		t.Errorf("unexpected capabilities: %+v", m.Capabilities)
	}
	if m.Parameters == nil {
		t.Error("expected parameters to be kept")
	}
}

func TestParseManifestInvalid(t *testing.T) {
	cases := []struct {
		name    string
		mutate  func(map[string]any)
		wantErr string
	}{
		{"name mismatch", func(m map[string]any) { m["name"] = "other" }, "does not match"},
		{"bad name", func(m map[string]any) { m["name"] = "Bad Name" }, "[a-z0-9_]+"},
		{"missing description", func(m map[string]any) { delete(m, "description") }, "description"},
		{"bad abiVersion", func(m map[string]any) { m["abiVersion"] = 2 }, "abiVersion"},
		{"unknown capability", func(m map[string]any) { m["capabilities"] = []any{"bogus"} }, "unknown capability"},
		{"empty capabilities", func(m map[string]any) { m["capabilities"] = []any{} }, "non-empty"},
		{"duplicate capability", func(m map[string]any) { m["capabilities"] = []any{"artifacts", "artifacts"} }, "duplicate"},
		{"bad replay", func(m map[string]any) { m["replay"] = "maybe" }, "replay"},
		{"unknown field", func(m map[string]any) { m["extra"] = true }, "unknown field"},
		{"missing additionalProperties", func(m map[string]any) { delete(m["parameters"].(map[string]any), "additionalProperties") }, "additionalProperties"},
		{"required unknown property", func(m map[string]any) { m["parameters"].(map[string]any)["required"] = []any{"nope"} }, "unknown property"},
		{"array type rejected", func(m map[string]any) { m["parameters"].(map[string]any)["properties"] = map[string]any{"items": map[string]any{"type": "array"}} }, "unsupported type"},
		{"no items support", func(m map[string]any) { m["parameters"].(map[string]any)["properties"] = map[string]any{"items": map[string]any{"type": "object", "items": map[string]any{"type": "string"}}} }, "unknown field"},
		{"no $ref", func(m map[string]any) { m["parameters"].(map[string]any)["$ref"] = "#/definitions/x" }, "unknown field"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m := validManifest()
			tc.mutate(m)
			_, err := ParseManifest(encode(t, m), "demo")
			if err == nil {
				t.Fatal("expected error")
			}
			if tc.wantErr != "" && !contains(err.Error(), tc.wantErr) {
				t.Errorf("error %q does not contain %q", err, tc.wantErr)
			}
		})
	}
}

func contains(s, sub string) bool {
	return strings.Contains(s, sub)
}

func TestParametersSkippedWhenAbsent(t *testing.T) {
	m := validManifest()
	delete(m, "parameters")
	p, err := ParseManifest(encode(t, m), "demo")
	if err != nil {
		t.Fatalf("manifest without parameters rejected: %v", err)
	}
	if p.Parameters != nil {
		t.Errorf("expected nil parameters, got %+v", p.Parameters)
	}
}

func TestEmptyArgsSchemaValid(t *testing.T) {
	m := validManifest()
	m["parameters"] = map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": false}
	p, err := ParseManifest(encode(t, m), "demo")
	if err != nil {
		t.Fatalf("empty-args schema rejected: %v", err)
	}
	if p.Parameters == nil {
		t.Error("expected parameters to be kept")
	}
}
