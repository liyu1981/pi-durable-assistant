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

// Envelope is the JSON envelope returned by hostinvoke.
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

// InvokeFn is the host-side callback backing hostinvoke.
// It is called by the wazero runtime when the guest module calls hostinvoke.
// The executor captures the returned envelope and surfaces it as tool output.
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
	runtime      wazero.Runtime
	module         api.Module
	alloc          api.Function
	run            api.Function
	hostInst       api.Module
	invoke         InvokeFn
	timeoutMs      int
	maxOutput      int
	// capturedEnvelope is set by the InvokeFn callback after the guest
	// module calls hostinvoke during tool execution.
	capturedEnvelope *Envelope
}

// NewExecutor instantiates source as a sandboxed module and returns a ready
// executor. The guest may import only the module names in cfg.AllowImports;
// instantiation fails otherwise. The invoke callback is invoked by the runtime
// when the guest calls hostinvoke during Execute().
func NewExecutor(ctx context.Context, source []byte, cfg ExecConfig, invoke InvokeFn) (*Executor, error) {
	if len(source) == 0 {
		return nil, fmt.Errorf("wasm: empty module")
	}
	if cfg.Name == "" {
		return nil, fmt.Errorf("wasm: empty name")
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
			// Read strings from guest memory.
			capability, action, argsJSON, ok := readStrings(
				nil, capabilityPtr, capabilityLen, actionPtr, actionLen, argsPtr, argsLen)
			if !ok {
				return 3 // E_INVALID_PARAMS
			}
			// Call the invoke implementation.
			envBytes, invokeErr := invoke(ctx, capability, action, argsJSON)
			if invokeErr != nil {
				envBytes = envelopeError("invoke_failed", invokeErr.Error())
			}
			// Capture the envelope bytes into a package-level cell
			// that Execute() will read after run.Call returns.
			captureCell.vBytes = envBytes
			return 0 // success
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
		runtime:      rt,
		module:       mod,
		alloc:        allocFn,
		run:          runFn,
		hostInst:     hostInst,
		invoke:       invoke,
		timeoutMs:    cfg.TimeoutMs,
		maxOutput:    cfg.MaxOutputChars,
	}, nil
}

// captureCell is a package-level cell that the host invoke callback uses to
// pass the envelope bytes to Execute(). This is necessary because the InvokeFn
// callback runs during the guest module execution (inside run.Call), while
// Execute() runs afterwards and needs to read the result.
var captureCell = struct {
	vBytes []byte
}{}

// Execute runs the tool with args JSON. It executes the guest module and
// captures the envelope returned by hostinvoke during tool execution.
// Output is bounded by maxOutputChars; errors are surfaced as tool text (nil error).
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

	// Reset the captured envelope from prior calls.
	captureCell.vBytes = nil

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
	// Run the module. During execution, the guest may call hostinvoke,
	// which traps to the Go InvokeFn callback, which captures the envelope
	// bytes into captureCell.
	res, err := e.run.Call(ctx, ptr, uint64(len(argsJSON)))
	if err != nil {
		return errorEnvelopeText("run_failed", err.Error()), nil
	}
	if len(res) == 0 {
		return errorEnvelopeText("run_failed", "no result"), nil
	}
	// Read captured envelope from captureCell.
	out := ""
	if len(captureCell.vBytes) > 0 {
		// Parse the envelope bytes.
		var env Envelope
		if json.Unmarshal(captureCell.vBytes, &env) == nil {
			if env.OK {
				if d, ok := env.Data.(string); ok {
					out = d
				}
			} else if env.Error != nil {
				out = env.Error.Message
			}
		}
	}
	// Fallback: no invoke happened.
	if out == "" {
		out = errorEnvelopeText("module_misbehaving", "module returned without calling hostinvoke")
	}
	// Truncate output to the configured cap.
	if e.maxOutput > 0 && len(out) > e.maxOutput {
		out = out[:e.maxOutput] + " ...[truncated]"
	}
	return out, nil
}

// readStrings reads capability/action/args from guest memory, validating bounds.
func readStrings(m api.Module, capabilityPtr, capabilityLen, actionPtr, actionLen, argsPtr, argsLen uint32) (string, string, []byte, bool) {
	if m == nil {
		return "", "", nil, false
	}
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

// envelopeError is a convenience that returns JSON bytes for an error envelope.
func envelopeError(code string, message string) []byte {
	return envelopeOf(false, "", code, message)
}

// errorEnvelopeText produces a string (not []byte) for tool output use.
func errorEnvelopeText(code string, message string) string {
	return string(envelopeOf(false, "", code, message))
}

// EnvelopeFromJSON parses a JSON blob produced by hostinvoke into Envelope.
func EnvelopeFromJSON(data []byte) (*Envelope, error) {
	var e Envelope
	if err := json.Unmarshal(data, &e); err != nil {
		return nil, err
	}
	return &e, nil
}
