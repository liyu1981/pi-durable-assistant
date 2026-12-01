// Package wasm loads and runs WebAssembly modules as agent tools.
//
// Modules are loaded from the configured tools directory (WASM_TOOLS_DIR)
// with a sibling JSON manifest next to the .wasm file. Validation,
// sandboxing and host-API integration land in later phases; see
// doc/WASM_TOOLS_PLAN.md.
package wasm
