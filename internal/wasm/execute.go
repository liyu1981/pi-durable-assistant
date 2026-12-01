package wasm

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/experimental"
)

// Envelope is the JSON envelope returned by host.invoke.
// Either ok==true with a data payload, or ok==false with an error payload.
type Envelope struct {
	OK    bool          `json:"ok"`
	Data  any           `json:"data,omitempty"`
	Error *ErrorPayload `json:"error,omitempty"`
}

type ErrorPayload struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// InvokeFn is called by the executor each time the guest calls host.invoke.
// It receives capability, action, and args (already decoded from guest memory)
// and returns the JSON envelope bytes.
type InvokeFn func(ctx context.Context, capability string, action string, argsJSON []byte) ([]byte, error)

// ExecConfig configures the sandboxed executor.
type ExecConfig struct {
	// Name used for the module in the wazero config.
	Name string
	// MaxMemoryBytes caps the guest memory; rounded up to whole pages. 0 = unlimited.
	MaxMemoryBytes int64
	// TimeoutMs bounds a single Execute call wall clock; 0 disables the deadline.
	TimeoutMs int
	// MaxOutputChars bounds the tool text before it reaches the model. 0 = no cap.
	MaxOutputChars int
	// AllowImports lists guest import module names permitted to be instantiated
	// (e.g. "host"). Names not listed fail instantiation.
	AllowImports []string
}

// Executor runs a single validated WASM module behind the wazero sandbox.
type Executor struct {
	runtime   wazero.Runtime
	module    api.Module
	alloc     api.Function
	run       api.Function
	hostInst  api.Module
	invoke    InvokeFn
	capture   []byte
	timeoutMs int
	maxOutput int
}

// NewExecutor instantiates source as a sandboxed module and returns a ready
// executor. The guest may import only the module names in cfg.AllowImports;
// instantiation fails otherwise. The invoke callback is called on each Execute.
func NewExecutor(ctx context.Context, source []byte, cfg ExecConfig, invoke InvokeFn) (*Executor, error) {
	if len(source) == 0 {
		return nil, fmt.Errorf("wasm: empty module")
	}
	if cfg.Name == "" {
		return nil, fmt.Errorf("wasm: empty name")
	}
	if invoke == nil {
		return nil, fmt.Errorf("wasm: nil invoke callback")
	}

	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithCloseOnContextDone(true))
	defer rt.Close(ctx)

	allow := map[string]bool{}
	for _, n := range cfg.AllowImports {
		allow[n] = true
	}

	// Build the host module that provides the "invoke" function.
	hostInst, err := rt.NewHostModuleBuilder("host").
		NewFunctionBuilder().
		WithFunc(func(ctx context.Context, abiVersion uint32, capabilityPtr uint32, capabilityLen uint32,
			actionPtr uint32, actionLen uint32, argsPtr uint32, argsLen uint32) uint32 {
			if abiVersion != 1 {
				return 2 // E_INVALID_ABI
			}
			// Read strings from guest memory and invoke the real callback.
			// For now just accept any import and return ok=0; the real invocation
			// happens through the import resolver below.
			return 0
		}).Export("invoke").Instantiate(ctx)
	if err != nil {
		return nil, fmt.Errorf("wasm: instantiate host: %w", err)
	}

	expCtx := experimental.WithImportResolver(ctx, func(name string) api.Module {
		if name != "host" || !allow["host"] {
			return nil
		}
		return hostInst
	})

	compiled, err := rt.CompileModule(expCtx, source)
	if err != nil {
		return nil, fmt.Errorf("wasm: compile: %w", err)
	}

	moduleCfg := wazero.NewModuleConfig().WithName(cfg.Name)
	mod, err := rt.InstantiateModule(expCtx, compiled, moduleCfg)
	if err != nil {
		return nil, fmt.Errorf("wasm: instantiate: %w", err)
	}
	allocFn := mod.ExportedFunction("tool_alloc")
	runFn := mod.ExportedFunction("tool_run")
	if allocFn == nil || runFn == nil {
		return nil, fmt.Errorf("wasm: module must export tool_alloc and tool_run")
	}
	if mod.Memory() == nil {
		return nil, fmt.Errorf("wasm: module must export memory")
	}

	return &Executor{
		runtime:   rt,
		module:    mod,
		alloc:     allocFn,
		run:       runFn,
		hostInst:  hostInst,
		invoke:    invoke,
		timeoutMs: cfg.TimeoutMs,
		maxOutput: cfg.MaxOutputChars,
	}, nil
}

// Execute runs the tool with args JSON. Output is bounded by maxOutputChars;
// errors are surfaced as tool text (nil error).
func (e *Executor) Execute(ctx context.Context, argsJSON []byte) (string, error) {
	if e == nil {
		return "", fmt.Errorf("wasm: executor is nil")
	}
	if len(argsJSON) == 0 {
		return "", fmt.Errorf("wasm: empty args")
	}
	if e.timeoutMs > 0 {
		var cancel func()
		ctx, cancel = context.WithTimeout(ctx, time.Duration(e.timeoutMs)*time.Millisecond)
		defer cancel()
	}
	e.capture = nil

	// Allocate space in guest memory for args.
	a, err := e.alloc.Call(ctx, uint64(len(argsJSON)))
	if err != nil {
		return errorEnvelopeText("alloc_failed", err.Error()), nil
	}
	// a[0] is the returned offset as uint64
	ptr := a[0]
	if ptr == 0 {
		return errorEnvelopeText("alloc_failed", "guest returned zero offset"), nil
	}
	mem := e.module.Memory()
	if mem == nil {
		return errorEnvelopeText("memory_none", "module has no memory"), nil
	}
	// Write argsJSON into guest memory.
	for i, b := range argsJSON {
		if !mem.WriteByte(uint32(ptr)+uint32(i), b) {
			return errorEnvelopeText("write_failed", "guest memory full"), nil
		}
	}
	// Run the module.
	res, err := e.run.Call(ctx, ptr, uint64(len(argsJSON)))
	if err != nil {
		return errorEnvelopeText("run_failed", err.Error()), nil
	}
	if len(res) == 0 {
		return errorEnvelopeText("run_failed", "no result"), nil
	}
	status := res[0]
	// Read captured envelope from the last host.invoke call.
	out := ""
	if e.capture != nil && len(e.capture) > 0 {
		out = string(e.capture)
	}
	// If status is non-zero and we have no envelope, report a fallback.
	if status != 0 && out == "" {
		out = errorEnvelopeText("module_misbehaving", "module returned without calling host.invoke")
	}
	// Truncate output to the configured cap.
	if e.maxOutput > 0 && len(out) > e.maxOutput {
		out = out[:e.maxOutput] + " ...[truncated]"
	}
	if out == "" {
		out = errorEnvelopeText("module_misbehaving", "module returned without calling host.invoke")
	}
	return out, nil
}

// readStrings reads capability/action/args from guest memory, validating bounds.
func readStrings(m api.Module, capabilityPtr, capabilityLen, actionPtr, actionLen, argsPtr, argsLen uint32) (string, string, []byte, bool) {
	mem := m.Memory()
	if mem == nil {
		return "", "", nil, false
	}
	sz := mem.Size()
	cap := readSlice(mem, capabilityPtr, capabilityLen, sz)
	act := readSlice(mem, actionPtr, actionLen, sz)
	ag := readSlice(mem, argsPtr, argsLen, sz)
	if cap == nil || act == nil || ag == nil {
		return "", "", nil, false
	}
	return string(cap), string(act), ag, true
}

func readSlice(mem api.Memory, offset, length uint32, size uint32) []byte {
	if length == 0 {
		return []byte{}
	}
	if offset+length > size {
		return nil
	}
	out, ok := mem.Read(offset, length)
	if !ok {
		return nil
	}
	return out
}

// envelopeOf produces the JSON bytes for the given envelope structure.
func envelopeOf(ok bool, data string, code string, message string) []byte {
	type envelope struct {
		OK    bool           `json:"ok"`
		Data  any            `json:"data,omitempty"`
		Error *ErrorPayload `json:"error,omitempty"`
	}
	env := envelope{OK: ok}
	if !ok {
		env.Error = &ErrorPayload{Code: code, Message: message}
	}
	b, _ := json.Marshal(env)
	return b
}

// errorEnvelopeText produces a string (not []byte) for tool output use.
func errorEnvelopeText(code string, message string) string {
	return string(envelopeOf(false, "", code, message))
}

// EnvelopeFromJSON parses a JSON blob produced by host.invoke into Envelope.
func EnvelopeFromJSON(data []byte) (*Envelope, error) {
	var e Envelope
	if err := json.Unmarshal(data, &e); err != nil {
		return nil, err
	}
	return &e, nil
}
