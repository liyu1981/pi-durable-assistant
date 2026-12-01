package wasm

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
)

// Manifest is the validated contract for one loaded .wasm module.
type Manifest struct {
	Name          string
	Description   string
	AbiVersion    int
	Capabilities  []string
	Parameters    map[string]any // JSON Schema; nil means the default empty object
	Replay        string         // "safe" or "unsafe"
	MaxOutputChars int
	TimeoutMs     int
}

var nameRe = regexp.MustCompile(`^[a-z0-9_]+$`)

var knownCapabilities = map[string]bool{
	"artifacts": true,
	"knowledge": true,
	"tasks":     true,
}

// LoadManifest reads and validates <path>/<name>.json, where <name> is the
// basename of the .wasm binary it describes. Pass expectedName to enforce
// the basename match; pass "" to skip that check.
func LoadManifest(path string, expectedName string) (*Manifest, error) {
	data, err := readFile(path)
	if err != nil {
		return nil, err
	}
	return ParseManifest(data, expectedName)
}

// ParseManifest validates manifest bytes against expectedName.
func ParseManifest(data []byte, expectedName string) (*Manifest, error) {
	var raw map[string]any
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("manifest: invalid JSON: %w", err)
	}
	if len(raw) == 0 {
		return nil, fmt.Errorf("manifest: empty object")
	}
	for key := range raw {
		switch key {
		case "name", "description", "abiVersion", "capabilities", "parameters", "replay", "maxOutputChars", "timeoutMs":
		default:
			return nil, fmt.Errorf("manifest: unknown field %q", key)
		}
	}
	name, _ := raw["name"].(string)
	if name == "" {
		return nil, fmt.Errorf("manifest: missing name")
	}
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("manifest: name %q must be [a-z0-9_]+", name)
	}
	if expectedName != "" && name != expectedName {
		return nil, fmt.Errorf("manifest: name %q does not match module basename %q", name, expectedName)
	}
	desc, _ := raw["description"].(string)
	if desc == "" || len(desc) > 200 {
		return nil, fmt.Errorf("manifest: description must be 1..200 characters")
	}
	abis, ok := raw["abiVersion"].(float64)
	if !ok || abis != 1 {
		return nil, fmt.Errorf("manifest: abiVersion must be 1")
	}
	capsRaw, ok := raw["capabilities"].([]any)
	if !ok || len(capsRaw) == 0 {
		return nil, fmt.Errorf("manifest: capabilities must be a non-empty list")
	}
	capabilities := make([]string, 0, len(capsRaw))
	seen := map[string]bool{}
	for _, entry := range capsRaw {
		cap, ok := entry.(string)
		if !ok {
			return nil, fmt.Errorf("manifest: capability must be a string")
		}
		if !knownCapabilities[cap] {
			return nil, fmt.Errorf("manifest: unknown capability %q", cap)
		}
		if seen[cap] {
			return nil, fmt.Errorf("manifest: duplicate capability %q", cap)
		}
		seen[cap] = true
		capabilities = append(capabilities, cap)
	}
	replay := "safe"
	if v, ok := raw["replay"]; ok {
		r, ok := v.(string)
		if !ok || (r != "safe" && r != "unsafe") {
			return nil, fmt.Errorf("manifest: replay must be \"safe\" or \"unsafe\"")
		}
		replay = r
	}
	m := &Manifest{
		Name:         name,
		Description:  desc,
		AbiVersion:   1,
		Capabilities: capabilities,
		Replay:       replay,
		MaxOutputChars: 0,
		TimeoutMs:    0,
	}
	if v, ok := raw["maxOutputChars"]; ok {
		n, ok := v.(float64)
		if !ok || n < 0 {
			return nil, fmt.Errorf("manifest: maxOutputChars must be a non-negative number")
		}
		m.MaxOutputChars = int(n)
	}
	if v, ok := raw["timeoutMs"]; ok {
		n, ok := v.(float64)
		if !ok || n < 0 {
			return nil, fmt.Errorf("manifest: timeoutMs must be a non-negative number")
		}
		m.TimeoutMs = int(n)
	}
	if v, ok := raw["parameters"]; ok {
		schema, ok := v.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("manifest: parameters must be an object")
		}
		if err := validateParameters(schema); err != nil {
			return nil, fmt.Errorf("manifest: parameters invalid: %w", err)
		}
		m.Parameters = schema
	}
	return m, nil
}

var knownSchemas = map[string]bool{
	"type": true, "properties": true, "required": true, "additionalProperties": true,
	"description": true, "enum": true, "const": true, "title": true, "default": true,
	"minimum": true, "maximum": true, "exclusiveMinimum": true, "exclusiveMaximum": true,
	"pattern": true, "minLength": true, "maxLength": true, "minItems": true, "maxItems": true,
	"uniqueItems": true,
}

func validateParameters(schema map[string]any) error {
	if schema["type"] != "object" {
		return fmt.Errorf("type must be \"object\"")
	}
	for key := range schema {
		if !knownSchemas[key] {
			return fmt.Errorf("unknown field %q", key)
		}
	}
	if ap, ok := schema["additionalProperties"]; !ok || ap != false {
		return fmt.Errorf("additionalProperties must be explicitly false")
	}
	props, _ := schema["properties"].(map[string]any)
	required, _ := schema["required"].([]any)
	if len(props) == 0 && len(required) > 0 {
		return fmt.Errorf("required names properties that do not exist")
	}
	if len(props) == 0 && len(required) == 0 {
		// Tool takes no arguments: an empty schema is valid.
		return nil
	}
	for key, frag := range props {
		if err := validateFragment(key, frag); err != nil {
			return err
		}
	}
	for _, entry := range required {
		name, ok := entry.(string)
		if !ok {
			return fmt.Errorf("required must be a list of strings")
		}
		if _, exists := props[name]; !exists {
			return fmt.Errorf("required names unknown property %q", name)
		}
	}
	for _, meta := range []string{"description"} {
		if v, ok := schema[meta]; ok {
			if _, ok := v.(string); !ok {
				return fmt.Errorf("%s must be a string", meta)
			}
		}
	}
	return nil
}

var fragmentTypes = map[string]bool{
	"string": true, "number": true, "integer": true, "boolean": true, "object": true,
}

func validateFragment(name string, frag any) error {
	schema, ok := frag.(map[string]any)
	if !ok {
		return fmt.Errorf("property %q: must be an object", name)
	}
	for key := range schema {
		if !knownSchemas[key] {
			return fmt.Errorf("property %q: unknown field %q", name, key)
		}
	}
	t, _ := schema["type"].(string)
	if t == "" {
		return fmt.Errorf("property %q: missing type", name)
	}
	if !fragmentTypes[t] {
		return fmt.Errorf("property %q: unsupported type %q", name, t)
	}
	if t == "object" {
		sub, ok := schema["properties"].(map[string]any)
		if !ok {
			return fmt.Errorf("property %q: object type needs a properties map", name)
		}
		for key, subFrag := range sub {
			if err := validateFragment(name+"."+key, subFrag); err != nil {
				return err
			}
		}
	}
	for _, numField := range []string{"minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems"} {
		if v, ok := schema[numField]; ok {
			if _, ok := v.(float64); !ok {
				return fmt.Errorf("property %q: %s must be a number", name, numField)
			}
		}
	}
	if v, ok := schema["description"]; ok {
		if _, ok := v.(string); !ok {
			return fmt.Errorf("property %q: description must be a string", name)
		}
	}
	if v, ok := schema["enum"]; ok {
		lst, ok := v.([]any)
		if !ok || len(lst) == 0 {
			return fmt.Errorf("property %q: enum must be a non-empty list", name)
		}
		for _, item := range lst {
			switch item.(type) {
			case string, float64, bool:
			default:
				return fmt.Errorf("property %q: enum item must be a scalar (got %T)", name, item)
			}
		}
	}
	return nil
}

func readFile(path string) ([]byte, error) {
	return os.ReadFile(path)
}
