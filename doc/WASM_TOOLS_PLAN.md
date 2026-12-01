# Wasm-based tools: foundation plan

Goal: let the agent call tools implemented as WebAssembly modules, with the
same durability, replay, and sandboxing expectations as the native Go tools.
This note is the foundation plan; it does not assume the runtime is built yet.

## Check (what exists today)

- Tools are registered in `internal/tools`, `internal/artifacts`,
  `internal/personal`, `internal/knowledge`, etc., and installed into a
  `harness.CreateRegistry()` in `internal/runtime/runtime.go` (`Open`).
- Each tool is a `durable.ToolRegistration` (`harness.DefineTool`) with a
  JSON schema, a `Replay` policy (`durable.ReplaySafe`), and an `Execute`
  closure that performs effects through `api durable.ToolExecutionApi`.
- Artifacts live under `DATA_DIR/artifacts` with a global size cap and
  pin/unpin confirmations; the agent reaches them via `artifact_*` tools.
- No WASM support exists. The repo already embeds `.wasm` only as a web
  serving extension, not as a runtime.
- PiG has no WASM extension runtime; WASM here is a project-side concern,
  not a PiG feature. The AGENTS.md rule about "no Wasm" applies to PiG's
  own extension model, not to this project's tool layer.

## Key decisions

1. Runtime: wazero (pure Go, no cgo) — consistent with `CGO_ENABLED=0` builds
   and the existing pure-Go SQLite stack. No Node.js/V8 at runtime.
2. Modules come from a configured directory (`WASM_TOOLS_DIR`, default under
   `DATA_DIR/wasm`). They are not fetched remotely at runtime.
3. Every module is validated at load time and treated as untrusted:
   - magic bytes (`\0asm`), import allowlist, no host imports by default
     except a small explicit set (e.g. a tool-host function).
   - size cap (e.g. `WASM_MAX_MODULE_BYTES`), count cap.
4. Execution is sandboxed per call or per module session: memory limit,
   wall-clock deadline, epoch/interruption, output limit for returned bytes,
   and no filesystem/network access by default (only an explicit host API).
5. Tools surface to the agent through the standard extension mechanism:
   one `durable.ToolRegistration` per discovered module, named
   `wasm__<module>`, with the module's own JSON schema exported via the host.
6. Durability: same pattern as other tools — record effects through
   `api.Commit`, return concise text, and keep replay-safe behavior identical
   across crashes. WASM modules must not perform nondeterministic I/O that
   cannot be replayed; any host capability they use goes through the same
   commitment path as native tools.

## What to lay down (in order)

1. `internal/wasm` package:
   - `Load`/`Validate` (magic, size, imports, schema extraction)
   - sandbox config (memory limit, deadline, interruption)
   - per-call executor returning `durable.ToolExecutionResult` text
   - module registry keyed by name with a load cache and reload hook
2. Config: `WASM_TOOLS_DIR`, `WASM_MAX_MODULE_BYTES`, `WASM_MAX_MODULES`,
   `WASM_TIMEOUT_MS`, `WASM_MAX_MEMORY_BYTES`, `WASM_ALLOW_IMPORTS`
   (documented in `pida config` template + defaults + example config).
3. Runtime wiring in `internal/runtime/runtime.go`: build the WASM
   extension alongside the other extensions, install into the registry,
   and expose status/diagnostics in the same init path (don't crash boot
   because one bad module exists — log and skip it).
4. Host API contract for modules (versioned): e.g. a single host function
   `host.invoke(toolName, jsonArgs) -> jsonResult` or a small, versioned
   ABI. Decide and freeze before writing any module.
5. Tests: loader validation, sandbox limits, replay safety, plus a
   golden module fixture built in-tree (no network fixtures).
6. Docs: this file promoted into the README/config docs; ARCHITECTURE.md
   note on the new extension.

## Explicit non-goals (for now)

- Remote module fetch, module marketplace, or dynamic downloads.
- Sharing PiG's `extensions/sdk` ABI — tools stay ordinary
  `durable.ToolRegistration` entries.
- Browser-side WASM execution (web already ships wasm assets separately).

## Open questions to settle before implementation

- Host API surface: how modules call the artifact store / knowledge store /
  tasks, and whether that is per-module allowlist via config.
- Module schema contract: JSON embedded in the module vs. a sibling
  manifest, and how it validates.
- Replay semantics for modules that write artifacts: does the module get
  to see the same `Tx`/draft machinery as Go tools, or does it talk only
  to host functions that record through the same commit path?

---

# Host API contract (v1)

Modules reach the world only through a versioned host ABI. The host is the
`internal/wasm` package; modules see no filesystem, network, or durable-store
handles. The contract is intentionally small: three capability families.

## ABI shape

- One versioned host function family: `host.invoke(capability, action, argsJson) -> json`.
  The host distinguishes capability by the first argument; modules never
  see raw Go types.
- Versioning: `host.invoke` takes an optional leading schema version
  argument, e.g. `host.invoke(1, "artifacts", "list", "{}")`. Modules
  declare the version they were built against in their manifest. The host
  rejects unknown versions with `unsupported_abi_version`.
- All arguments and results are JSON strings. The capability surface never
  returns a `*delta.Object` or `Tx` to the module; effects are recorded by
  the host on commit, so replay and durable ordering semantics are identical
  to native tools.
- Returned JSON has a uniform envelope: `{"ok": true, "data": ...}` or
  `{"ok": false, "error": {"code": "...", "message": "..."}}`. Error
  codes are stable strings (`not_found`, `invalid_args`, `denied`,
  `limits_exceeded`, `internal`), never Go panics or raw errors.

## Capability families (v1)

### artifacts
Mirrors the native `artifact_*` tools, read/write scoped to a single module:
- `artifacts.create()` -> `{id}`
- `artifacts.read({artifactId, path})` -> `{content, bytes}`
- `artifacts.write({artifactId, path, content})` -> `{id, path, bytes}`
- `artifacts.list({artifactId?})` -> `{artifacts | files}` (same shape as native)
- `artifacts.move({artifactId, from, to})` -> `{id, path}`

Pin confirmation is NOT exposed in v1 — modules may not request pins; that
stays with the model through the native tool. Pinning is human-in-the-loop.

### knowledge
Read/write scoped to vaults, mirroring `knowledge.Extension`:
- `knowledge.listVaults()` -> `{vaults: [{id, name, description, files}]}`
- `knowledge.read({vaultId, name})` -> `{content, bytes}`
- `knowledge.write({vaultId, name, content})` -> `{vaultId, name, bytes}`
- `knowledge.delete({vaultId, name})` -> `{vaultId, name}`
- `knowledge.createVault({name, description})` / `knowledge.updateVault(...)`
  / `knowledge.deleteVault({vaultId})`

Vault creation and deletion are mutations; they record through the same
`api.Commit` path as native tools and are replay-safe (idempotent by call
ID, as elsewhere).

### tasks
Mirrors the `tasks` extension, restricted to what a module may create:
- `tasks.createReminder({text, dueAt})` -> `{taskId}`
- `tasks.createSchedule({...})` -> `{taskId}` (same fields as the native tool)
- `tasks.createBackground({...})` -> `{taskId}`
- `tasks.list({status?})` -> `{tasks: [...]}`

Modules may only create new tasks, never delete/cancel/modify existing
ones. Listing is read-only. Notification/webhook wiring stays native.

## Per-module allowlist

Each loaded module declares in its manifest the capabilities it may use.
The host enforces the declaration: any capability not listed is rejected
with `denied`. The allowlist never grants pin/unpin or notification access.
Defaults deny everything; the manifest must opt in explicitly.

## Host function signature (v1)

```
host.invoke(abiVersion u32, capability string, action string, argsJson string) -> string
```

Implemented as a single imported Go function in wazero with an envelope
error on misuse. The host registers at most one `host.invoke` import per
module instance; everything else is denied at instantiation.

---

# Schema contract (v1)

Every module ships a JSON manifest next to the `.wasm` file (sibling file,
same basename, suffix `.json`). The module binary is deliberately NOT
parsed for metadata — the manifest is authoritative and validated.

## Manifest fields

| field | required | notes |
|---|---|---|
| `name` | yes | lowercase `[a-z0-9_]+`, matches the file basename; names the tool (`wasm__<name>`) |
| `description` | yes | 1–200 chars, surfaced to the model verbatim |
| `abiVersion` | yes | integer, v1 = 1 |
| `capabilities` | yes | subset of `{artifacts, knowledge, tasks}` |
| `parameters` | no | JSON Schema object; must pass structural validation (see below). If absent, the native schema is `{type: object, properties: {}}` |
| `replay` | no | `"safe"` (default) or `"unsafe"`; drives the `Replay` policy of the registration |
| `maxOutputChars` | no | output cap for the tool result (default 4000) |
| `timeoutMs` | no | per-call deadline for this module (default per-config `WASM_TIMEOUT_MS`) |

Validation rules: `abiVersion` must be 1; `name` must match the manifest
basename and the binary basename; `capabilities` non-empty and unknown
capabilities are fatal; `replay` must be `safe` or `unsafe`.

### parameters validation

If `parameters` is present, it must pass structural validation before the
module is ever instantiated; failure is fatal to the manifest (the module
is skipped). Validation checks:

- Valid JSON Schema object: top-level `type` must be `object`; `properties`
  must be a map of schema fragments;
  every declared `properties` entry is a valid schema fragment; `required`
  is a list of strings naming declared properties; no unknown-top-level
  fields that would be silently ignored — anything outside the known JSON
  Schema surface is rejected;
- `additionalProperties` must be explicitly `false` so modules cannot
  accept arbitrary extra args;
- `properties` non-empty unless the tool has no arguments; each property
  must declare a `type` and its own constraints (`enum`, `minimum`, etc.);
- `description` fields are strings; no cyclic references (no `$ref`,
  `$defs`, `items` in v1 — reject them outright rather than chase
  resolution);
- The schema is only consumed by the native validator path
  (`durable.ToolRegistration` schema check before `Execute`), never by
  wazero.

## Tool registration

One `durable.ToolRegistration` per valid module, defined at extension
construction time:

- Schema: `name: "wasm__<name>"`, `description: <manifest description>`,
  `parameters: <manifest parameters>`.
- `Replay`: `durable.ReplaySafe` when the manifest says `safe`.
- `Execute`: instantiates (or reuses a cached instance of) the module in
  the sandbox, invokes the host ABI with `host.invoke`, and returns the
  envelope as text. The module never sees the call ID, Tx, or conversation;
  all commitment happens host-side.
- The output is bounded by `maxOutputChars` before it reaches the model.
- Modules whose instantiation or validation fails at load time are skipped
  with a log line, never crash boot.

## Execution flow

1. Load + validate manifest, load `.wasm` bytes (magic, size cap).
2. Instantiate the module in a fresh wazero runtime with: import allowlist
   (only `host.invoke`), memory limit, `timeoutMs` deadline, and fuel /
   epoch interruption.
3. Call `Execute` with the validated args envelope; the host passes the
   JSON args through to the one host function; modules return a JSON string;
   the host parses the envelope, enforces the output cap, and wraps the
   text for the tool result.
4. On error, the envelope's `ok:false` is surfaced as tool result text
   (not a Go error), matching the native tools' pattern.

## Durability

Native tools record effects inside `api.Commit`. For modules, the same
holds: every mutating host capability call runs inside the tool's
`api.Commit` callback, using the same commitment machinery as the Go tools,
so replay and crash recovery behave identically. The module itself is
stateless within one call; any durable state lives host-side.

---

# Implementation phases

Each phase is small and independently verifiable; a phase should not start
until the ones before it pass `pnpm check`. Anything that changes the host
API contract or the manifest schema lands in its own phase before the code
that consumes it.

## Phase 0 — scaffolding
- New package `internal/wasm` with a `package` doc comment and no behavior.
- `WASM_TOOLS_DIR` and related config keys added to `internal/config`
  (template, defaults, example config) with the file-format documentation.
- Lands as: `go build` green, config parses, no behavior change.

## Phase 1 — manifest validation
- Pure Go loader: read the sibling `<name>.json` manifest; validate
  `name` (basename match, `[a-z0-9_]+`), `abiVersion == 1`, `capabilities`
  subset of {artifacts, knowledge, tasks} with unknown ones fatal, `replay`
  safe|unsafe, `description` 1..200 chars, and the `parameters` structural
  rules from the schema contract (incl. `additionalProperties: false`
  required).
- Unit tests over valid manifests, every invalid manifest case, and the
  parameters validation matrix.
- Lands as: loader unit-tested, nothing wired into the runtime.

## Phase 2 — sandbox executor
- `internal/wasm`: instantiate a validated module in wazero with the import
  allowlist (only `host.invoke`), memory limit, wall-clock deadline, and
  epoch interruption; per-module cached instance; output cap enforcement;
  envelope parse + stable error codes surfaced as tool text.
- Fixture `.wasm` modules built in-tree (no network fixtures) covering a
  trivial passthrough tool and a failing tool.
- Lands as: a module can be loaded and called in-process via Go tests.

## Phase 3 — host API v1
- Implement the three capability families (artifacts, knowledge, tasks)
  over the native stores, one `host.invoke(abiVersion, capability, action,
  argsJson) -> string` entry point with the envelope contract and
  stable error codes, per-module capability allowlist enforcement, and
  access checks against the already-installed native stores.
- Mutations record through the same `api.Commit` path as native tools;
  read-only verbs run outside commit.
- Unit tests per capability per module with an in-tree fixture module.
- Lands as: modules can read/write artifacts, read/write knowledge vaults,
  and create (never mutate or delete) tasks — with replay-safe behavior.

## Phase 4 — runtime wiring
- In `internal/runtime/runtime.go`: build the wasm extension next to the
  existing ones, install into the registry, fail soft (log + skip bad
  modules, boot never crashes because of a module), surface the loaded
  set in startup logging.
- Wire `WASM_TOOLS_DIR`, config defaults, and the `pida config` template
  update; document in README and ARCHITECTURE.md.
- Lands as: `pnpm check` green with the wasm extension installed.

## Phase 5 — frontend and docs
- Settings UI / diagnostics surface for the loaded module list (name,
  description, validation status) — deferred; only add the read-only
  endpoint if the frontend needs it.
- README/config docs updated; remove the "not supported" wasm notes where
  they apply.
- Lands as: docs consistent with the implementation.

## Explicit non-goals carried into every phase
- Remote module fetch, marketplace, or dynamic downloads.
- Sharing PiG's extensions/sdk ABI — tools stay `durable.ToolRegistration`.
- Browser-side WASM execution.

## Contract rules for the phases
- Manifest schema is frozen before Phase 1; changing it afterwards is a
  versioned bump of `abiVersion`, not an edit.
- `host.invoke` signature never changes without an `abiVersion` bump.
- Every phase adds at least one test; no phase ships with red tests.

---

# ABI v1 + execution contract (settled)

Numeric-only host functions mean the module communicates with the host by
calling `host.invoke`, and args flow through guest memory. The v1 contract:

## Module requirements
- exports memory (wasm32, minimum 1 page)
- exports `tool_alloc(n i32) -> i32`: returns an offset in guest memory for
  `n` bytes (bump allocator is valid); returns 0 on failure
- exports `tool_run(args_ptr i32, args_len i32) -> i32 status`: guest copies
  args out of the given region, does work through `host.invoke`, returns 0 on
  success (nonzero = failure; the envelope is still produced)
- the host never reads output bytes back from guest memory: output is the
  last JSON envelope returned by the host function

## host.invoke signature
`invoke` (single import, module name `host`), numeric only:
`invoke(abiVersion i32, capabilityPtr i32, capabilityLen i32, actionPtr i32,
actionLen i32, argsPtr i32, argsLen i32) -> i32 status`

Host reads capability/action/args from guest memory at the given offsets,
validates the envelope contract, performs the capability action against the
native store, captures the JSON envelope it returns, and returns status (0 on
success). The captured envelope is the tool result text. On failure the host
returns a non-zero status but still captures the envelope (`{ok:false,...}`);
if no host.invoke call happened, the tool fails with an empty-result error.

## Tool flow (host side)
1. Execute receives validated args (map[string]any, from durable validation).
2. JSON-encode the args; ask guest for `n = len(json)` via `tool_alloc`.
3. Host writes JSON into guest memory at the returned offset.
4. Host calls `tool_run(ptr, len)`; on ok, the captured envelope is the tool
   text (bounded by maxOutputChars). Nonzero status -> tool text is the
   envelope (status in `{error}` envelope) or a fallback error text.
5. Output is bounded by maxOutputChars before it reaches the model.

## Deadline + memory
- wazero v1.12 has no epoch interruption; deadline enforcement uses
  `context.WithTimeout` + `runtime.WithCloseOnContextDone(true)` and the
  resulting module error surfacing as a tool failure (not a Go error).
- Memory cap per instance via `WithMemoryLimitPages(ceil(memoryBytes/65536))`.
- Import allowlist is enforced at instantiation time via the import resolver:
  the guest may import only module `host` / function `invoke`; everything else
  fails validation and the module is skipped at load.

## Failure handling
- Instantiate/validation/import problems are load-time errors (skip the
  module with a log line, never crash boot).
- Per-call failures (timeout, memory limit, unhandled runtime error,
  missing exports) surface as tool text via the envelope (`ok:false`), never
  as Go panics.
