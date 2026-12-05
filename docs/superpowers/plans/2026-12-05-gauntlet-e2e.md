# Gauntlet e2e Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `@8lines/gauntlet-e2e`, which exposes an explicit allowlist of Gauntlet operations to e2e tests as agent tools and as `run`/`signIn` helpers, plus the skill live-verification step and docs.

**Architecture:** A small TypeScript package in `packages/e2e` talks only to the Gauntlet control-plane REST API with a Bearer token. `connectGauntlet` loads the allowlisted operation definitions once, validates them, and returns `{ tools, run, signIn }` sharing one run executor. No server changes.

**Tech Stack:** TypeScript 7 (NodeNext, strict), Node `>=24.8 <27`, `tsx --test` + `node:assert`, peers `e2e@^0.26.1` and `ai@^7`, `@8lines/gauntlet-protocol` types.

**Spec:** `docs/superpowers/specs/2026-12-05-gauntlet-e2e-design.md`

## Global Constraints

- Code, comments, identifiers and file names in English.
- Package name `@8lines/gauntlet-e2e`, directory `packages/e2e`, license Apache-2.0, version `0.1.0`, `"type": "module"`, `publishConfig` as in `packages/typescript/node/package.json`.
- `engines.node`: `">=24.8 <27"` (e2e requires `>=24.8.0` on Node 24).
- Peer dependencies: `"e2e": "^0.26.1"`, `"ai": "^7.0.0"`; dependency `"@8lines/gauntlet-protocol": "workspace:*"` (types only at runtime).
- Only control-plane endpoints already in `apps/server/src/routes.ts` are used: `GET /api/v1/targets`, `GET /api/v1/targets/:t/operations/:o`, `POST /api/v1/targets/:t/operations/:o/runs`, `GET /api/v1/targets/:t/runs/:r`, `POST /api/v1/targets/:t/runs/:r/artifacts/:a/launch`. `baseUrl` may include a base path.
- Do not send `context` in create-run: the server fills `requestId`.
- The token never appears in any return value, tool result, thrown error message, or error property.
- Default run timeout 60 s; poll `GET /runs/:r` every 500 ms (polling, not SSE — my call for simplicity).
- Default tool/output contract: run output returned as-is.
- Tests use a fake control plane built with `node:http` on `127.0.0.1:0`; no network.

## Review Focus

1. **Base path with or without trailing slash** (`https://qa.example/tester` vs `.../tester/`) — both must produce `/tester/api/v1/...`. Test in Task 1.
2. **Operation IDs with dots/dashes** (`customers.create-with-overdue-invoice`) — must be URL-encoded in paths and sanitized to `gauntlet_customers_create_with_overdue_invoice` for tool names. Tests in Tasks 1 and 5.
3. **Control plane returns non-JSON or HTML error page** (proxy 502) — must become a `GauntletConfigError`/`GauntletRunError` with the HTTP status, not a JSON parse crash. Test in Task 1.
4. **Run already terminal in the create-run response** (fast operations) — must not poll. Test in Task 3.
5. **Operation idempotency `none`** — no `idempotencyKey` sent, no internal retry. Test in Task 3.

---

### Task 1: Package scaffold and control-plane client

**Files:**
- Create: `packages/e2e/package.json`, `packages/e2e/tsconfig.json` (copy shape of `packages/typescript/node/tsconfig.json`), `packages/e2e/LICENSE` (copy `packages/typescript/node/LICENSE`), `packages/e2e/CHANGELOG.md` (`# Changelog` heading only), `packages/e2e/src/index.ts`, `packages/e2e/src/client.ts`, `packages/e2e/src/errors.ts`
- Create: `packages/e2e/test/support/fake-control-plane.ts`, `packages/e2e/test/client.test.ts`
- Modify: `pnpm-workspace.yaml` (add `packages/e2e`), `pnpm-lock.yaml` (via `pnpm install`)

**Interfaces:**
- Produces (`errors.ts`):
  ```ts
  export type GauntletConfigErrorCode = "invalid-options" | "unauthorized" | "target-not-found" | "operation-not-found"
    | "destructive-not-allowed" | "launch-unsupported" | "unsupported-input" | "tool-name-collision" | "control-plane-error";
  export class GauntletConfigError extends Error { readonly code: GauntletConfigErrorCode; readonly status?: number }
  export class GauntletRunError extends Error {
    readonly operationId: string; readonly runId?: string;
    readonly state?: RunState | "timeout" | "rejected"; readonly status?: number;
    readonly problem?: { readonly title: string; readonly detail?: string };
  }
  export class ControlPlaneHttpError extends Error { readonly status: number; readonly problem?: { title: string; detail?: string } } // internal, not exported from index
  ```
- Produces (`client.ts`):
  ```ts
  export interface TargetSummary { readonly id: string; readonly manifest?: { readonly profiles?: readonly string[] } }
  export interface ControlPlaneClient {
    listTargets(): Promise<readonly TargetSummary[]>;
    getOperation(targetId: string, operationId: string): Promise<OperationDefinition>;
    createRun(targetId: string, operationId: string, body: CreateRunRequest): Promise<Run>;
    getRun(targetId: string, runId: string): Promise<Run>;
    createSessionLaunch(targetId: string, runId: string, artifactId: string): Promise<SessionLaunchResponse>;
  }
  export function createControlPlaneClient(options: { baseUrl: string; token: string; fetch?: typeof fetch }): ControlPlaneClient;
  ```
  Non-2xx → `ControlPlaneHttpError` with `status` and `problem` taken from an `application/problem+json` body's `title`/`detail` when parseable. `listTargets` reads the response field the server returns (check `GET /api/v1/targets` in `apps/server/src/routes.ts` for the envelope).
- Produces (`test/support/fake-control-plane.ts`): `startFakeControlPlane(handlers): Promise<{ url: string; requests: RecordedRequest[]; close(): Promise<void> }>` where `RecordedRequest = { method; path; authorization?; body?: unknown }`, used by all later tasks.

- [ ] **Step 1: Write failing tests** in `test/client.test.ts`:
  - `sends Bearer token and builds paths under a base path`: baseUrl `${url}/tester` and `${url}/tester/` both hit `/tester/api/v1/targets/shop/operations/customers.create-with-overdue-invoice` (encoded with `encodeURIComponent`), header `authorization: Bearer t0ken`.
  - `maps problem+json to ControlPlaneHttpError`: 409 with `{"title":"Revision mismatch","detail":"x"}` → `status 409`, `problem.title === "Revision mismatch"`.
  - `maps a non-JSON 502 to ControlPlaneHttpError without crashing`: HTML body → `status 502`, `problem === undefined`.
  - `never includes the token in error messages`: for 401/502, `assert.ok(!JSON.stringify({ m: e.message, ...e }).includes("t0ken"))`.
- [ ] **Step 2:** `pnpm --filter @8lines/gauntlet-e2e test` → FAIL (module not found).
- [ ] **Step 3:** Implement `client.ts` and `errors.ts` with global `fetch`; join paths with `new URL(path, baseUrl.endsWith("/") ? baseUrl : baseUrl + "/")` using relative `api/v1/...` paths. `index.ts` exports nothing yet but the error classes.
- [ ] **Step 4:** Run tests → PASS; `pnpm --filter @8lines/gauntlet-e2e typecheck` → no errors.
- [ ] **Step 5:** Commit `feat(e2e): add the control-plane client for the e2e package`.

### Task 2: `connectGauntlet` loading and allowlist validation

**Files:**
- Create: `packages/e2e/src/connect.ts`, `packages/e2e/test/connect.test.ts`
- Modify: `packages/e2e/src/index.ts`

**Interfaces:**
- Consumes: `createControlPlaneClient`, `GauntletConfigError` (Task 1).
- Produces:
  ```ts
  export interface OperationOptions { readonly allowDestructive?: boolean; readonly launch?: boolean; readonly timeoutMs?: number }
  export interface ConnectGauntletOptions {
    readonly baseUrl: string; readonly token: string; readonly target: string;
    readonly operations: Readonly<Record<string, OperationOptions>>;
    readonly fetch?: typeof fetch;
  }
  export interface LoadedOperation {
    readonly id: string; readonly toolName: string; readonly definition: OperationDefinition; readonly options: OperationOptions;
  }
  export interface Gauntlet {
    readonly tools: Readonly<Record<string, DefinedTool>>;          // Task 5
    run(operationId: string, input?: JsonObject): Promise<JsonValue | undefined>;   // Task 3
    signIn(app: { open(url: string): Promise<unknown> }, operationId: string, input?: JsonObject): Promise<JsonValue | undefined>; // Task 4
  }
  export function connectGauntlet(options: ConnectGauntletOptions): Promise<Gauntlet>;
  export function toolNameFor(operationId: string): string; // "gauntlet_" + id.toLowerCase() with [^a-z0-9_] → "_"
  ```
  In this task `run`, `signIn` and `tools` may be stubs that later tasks replace; `connect.ts` keeps `LoadedOperation[]` in a `Map<string, LoadedOperation>`.

- [ ] **Step 1: Write failing tests** in `test/connect.test.ts` (one test each, assert `error instanceof GauntletConfigError` and `.code`):
  - empty `operations`, empty `token`, non-`http(s)` baseUrl → `invalid-options`
  - targets call returns 401 → `unauthorized`
  - target absent from list → `target-not-found`
  - operation 404 → `operation-not-found` (message names the operation ID)
  - impact `destructive` without `allowDestructive` → `destructive-not-allowed`; with it → resolves
  - `launch: true` and manifest profiles lack `"gauntlet-session-launch@1"` → `launch-unsupported`
  - `inputHandling.rules` contains `kind: "secret"` or `"file"` → `unsupported-input`
  - IDs `a.b` and `a-b` both listed → `tool-name-collision`
  - `toolNameFor("customers.create-with-overdue-invoice") === "gauntlet_customers_create_with_overdue_invoice"`
  - Every rejection: token absent from `JSON.stringify({ m: e.message, ...e })`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement validation in `connect.ts` in the order above; fetch definitions with `Promise.all`. Export `connectGauntlet`, `toolNameFor` and types from `index.ts`.
- [ ] **Step 4:** Run tests and typecheck → PASS.
- [ ] **Step 5:** Commit `feat(e2e): load and validate the allowlisted operations`.

### Task 3: Run executor (`run`)

**Files:**
- Create: `packages/e2e/src/run.ts`, `packages/e2e/test/run.test.ts`
- Modify: `packages/e2e/src/connect.ts` (wire `run`)

**Interfaces:**
- Consumes: `ControlPlaneClient`, `LoadedOperation`, `GauntletRunError`.
- Produces: `executeRun(client: ControlPlaneClient, targetId: string, operation: LoadedOperation, input: JsonObject, options?: { pollMs?: number }): Promise<Run>` (resolves only with `state: "succeeded"`), used by `run`, `signIn` (Task 4) and tools (Task 5). `gauntlet.run(id, input = {})` → `(await executeRun(...)).output`; an ID not in the allowlist → `GauntletRunError` with `state: "rejected"` and no HTTP call.

- [ ] **Step 1: Write failing tests** in `test/run.test.ts`:
  - `sends revision, input, dryRun false and a key`: body has `operationRevision` from the definition, `dryRun: false`, `idempotencyKey` a UUID, no `context`.
  - `sends confirmation only when required`: `confirmationRequired: true` → `confirmation` equals `{ operationId, operationRevision, impact }`; false → no `confirmation` key.
  - `omits the key when idempotency is none`: no `idempotencyKey` field.
  - `two calls use two different keys`.
  - `does not poll when create-run is already terminal`: zero `GET /runs/:r` requests recorded.
  - `polls until succeeded and returns output`.
  - `failed run rejects with problem title and run ID`: `state: "failed"`, `problem.title` from run.problem.
  - `timeout rejects without cancel`: `timeoutMs: 50`, run stays `running` → `state: "timeout"`, `runId` set, message contains `do not call again`; no request to `/cancel`.
  - `HTTP 409 on create maps to GauntletRunError` with `status: 409` and `problem.title`.
  - `operation outside the allowlist is rejected without HTTP`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `executeRun` with `crypto.randomUUID()` keys, `timeoutMs` from `operation.options.timeoutMs ?? 60_000`, `pollMs` default 500. Mutating error messages (impact ≠ `read`) end with `Do not call again; check run <id>.` when a run ID exists.
- [ ] **Step 4:** Run tests and typecheck → PASS.
- [ ] **Step 5:** Commit `feat(e2e): run allowlisted operations from test code`.

### Task 4: Sign-in through a launch artifact (`signIn`)

**Files:**
- Create: `packages/e2e/src/launch.ts`, `packages/e2e/test/launch.test.ts`
- Modify: `packages/e2e/src/connect.ts` (wire `signIn`)

**Interfaces:**
- Consumes: `executeRun`.
- Produces: `createLaunchUrl(client, targetId, operation: LoadedOperation, run: Run): Promise<string>` (used by Task 5). `signIn(app, id, input = {})`: requires `options.launch === true` (else `GauntletRunError` `state: "rejected"`, no HTTP), runs, creates the URL, `await app.open(url)`, returns `run.output`.

- [ ] **Step 1: Write failing tests** in `test/launch.test.ts`:
  - `opens the single browser-launch artifact URL`: run has one `{ kind: "browser-launch", id: "a1" }` artifact; fake launch returns `{ url: "https://app.test/launch/xyz", expiresAt, singleUse: true }`; fake `app.open` receives exactly that URL.
  - `no browser-launch artifact rejects`; `two browser-launch artifacts rejects` (both `GauntletRunError`, `app.open` never called).
  - `launch refused by server rejects` with the HTTP status (e.g. 409).
  - `operation without launch:true is rejected without HTTP`.
  - `the launch URL is not in the returned value`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run tests and typecheck → PASS.
- [ ] **Step 5:** Commit `feat(e2e): sign in as a test user from test code`.

### Task 5: e2e agent tools (`tools`)

**Files:**
- Create: `packages/e2e/src/tools.ts`, `packages/e2e/test/tools.test.ts`
- Modify: `packages/e2e/src/connect.ts` (wire `tools`), `packages/e2e/package.json` (devDependencies `e2e@0.26.1`, `ai` version e2e resolves; peers per Global Constraints)

**Interfaces:**
- Consumes: `executeRun`, `createLaunchUrl`, `LoadedOperation`.
- Produces: `buildTools(client, targetId, operations: readonly LoadedOperation[]): Record<string, DefinedTool>` using `defineTool` from `e2e/agent` and `tool` + `jsonSchema` from `ai`:
  - key and name `operation.toolName`;
  - `description`: `` `${definition.title ?? id}${definition.description ? ": " + definition.description : ""} (impact: ${impact})` `` plus, for idempotency `none` and impact ≠ read, ` Not safe to repeat: every call mutates again.`;
  - `inputSchema: jsonSchema(definition.inputSchema)`;
  - annotations `{ mutates: impact !== "read" }`;
  - `execute(input)`: success → `{ ok: true, output }`, plus for `launch: true` `{ signInUrl, instruction: "Open signInUrl now in the app to sign in. It works once." }`; `GauntletRunError` → `{ ok: false, error: e.message, runId?: e.runId }` (never throws, so the agent sees the "do not call again" text).
  (Check `OperationDefinition`'s title field name in `packages/protocol/src/types.ts` `OperationIdentity`.)

- [ ] **Step 1: Write failing tests** in `test/tools.test.ts`:
  - `one tool per allowlisted operation with sanitized names`.
  - `mutates follows impact`: read → `annotations.mutates === false`; write/destructive → `true`.
  - `isDefinedTool` (from `e2e/agent`) is true for every tool.
  - `execute returns output on success` and `returns ok:false with runId on failure` (no throw).
  - `launch tool returns signInUrl and instruction`.
  - `no tool result contains the token` (stringify every result).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Call `tool.execute(input, {} as never)` in tests if the AI SDK type requires options.
- [ ] **Step 4:** Run tests and typecheck → PASS.
- [ ] **Step 5:** Add `test/package-surface.test.ts` asserting `Object.keys(await import("../src/index.js")).sort()` deep-equals `["GauntletConfigError", "GauntletRunError", "connectGauntlet", "toolNameFor"]`; run → PASS.
- [ ] **Step 6:** Commit `feat(e2e): expose allowlisted operations as e2e agent tools`.

### Task 6: Release unit and package README

**Files:**
- Create: `packages/e2e/README.md`, `.changes/e2e-package.md`
- Modify every place the `widget` npm unit is enumerated (`grep -rn "gauntlet-widget\b\|\"widget\"" scripts docs/releases package.json .release --exclude-dir=node_modules`), at minimum: `scripts/release/units.mjs`, `scripts/release/release-model.mjs`, `scripts/release/stage-npm.mjs`, `scripts/test-packed-npm-packages.mjs`, `scripts/release/test/*.test.mjs` fixtures that list all units, `docs/releases/installing-packages.md`.

**Interfaces:**
- Produces: unit `npm("e2e", "packages/e2e", "@8lines/gauntlet-e2e", ["protocol"], ["node"], false)`; tag prefix `e2e-v`.

- [ ] **Step 1:** Add the unit in `units.mjs` after `widget`; mirror `widget` in each enumerating file and test fixture.
- [ ] **Step 2:** `pnpm release:test` → PASS (fix fixtures until green, changing nothing unrelated).
- [ ] **Step 3:** Write `packages/e2e/README.md`: install (`pnpm add -D @8lines/gauntlet-e2e e2e ai`), API token, allowlist, `allowDestructive`, `launch`, the two usage examples from the spec, the model-based-agent requirement for `tools`, and the sign-in link exception; link to `docs/integrations/e2e.md`.
- [ ] **Step 4:** Write `.changes/e2e-package.md`:
  ```
  ---
  type: feature
  units:
    e2e: minor
  ---
  Gauntlet operations from an explicit allowlist can be used in e2e tests as agent tools and from test code.
  ```
  (Check `.changes/*.md` and `scripts/release/changes.mjs` for the accepted `type` values and whether a new unit's first release uses `minor`.)
- [ ] **Step 5:** `pnpm release:changes` and `pnpm build && pnpm test:packages` → PASS.
- [ ] **Step 6:** Commit `build(release): add the e2e package as a release unit`.

### Task 7: Skill live-verification step

**Files:**
- Create: `skills/gauntlet-extension-authoring/references/live-verification.md`
- Modify: `skills/gauntlet-extension-authoring/SKILL.md` (Required Routing: one sentence routing to the reference when Gauntlet MCP and `e2e mcp` are connected), `skill-evals/gauntlet-extension-authoring/test/reference-contract.test.mjs` if it enumerates references, `skills/CHANGELOG.md` only through the change file, create `.changes/skills-live-verification.md` (`units: skills: minor`)

- [ ] **Step 1:** Write the reference with the spec's steps 0–4 verbatim in substance: entry gate unchanged; `gauntlet_get_operation` → `gauntlet_create_run` (dry run first when `dryRunSupported`) → `gauntlet_get_run`; a real run only after the developer's explicit go-ahead in the conversation; check the effect via `e2e mcp`; write `tests/<operation>.e2e.ts` using `connectGauntlet` (destructive operations only on an explicit developer statement); report run IDs and the e2e result under `Tests`. State that Gauntlet `tools` require a model-based e2e agent and `run`/`signIn` work with any agent.
- [ ] **Step 2:** `pnpm skills:validate` and `pnpm skills:test-evals` → PASS.
- [ ] **Step 3:** `pnpm skills:rebind --reason "The extension authoring skill gained a live verification reference for MCP and e2e."` then `pnpm skills:validate` → PASS.
- [ ] **Step 4:** Commit `feat(skills): add live verification through MCP and e2e`.

### Task 8: Docs, Claude Code install path, example

**Files:**
- Create: `docs/integrations/e2e.md`, `examples/e2e/package.json` (private, name `@8lines/gauntlet-e2e-example`, no `test` script that needs a model), `examples/e2e/e2e.config.ts`, `examples/e2e/tests/gauntlet.ts`, `examples/e2e/tests/applications.e2e.ts`, `examples/e2e/README.md`
- Modify: `docs/integrations/index.md`, `docs/documentation-manifest.json` (`requiredFiles` + any section/link lists the checker uses), `docs/ai-skills.md`

- [ ] **Step 1:** `docs/integrations/e2e.md`: what it is, prerequisites (non-production target, API token from `docs/deployment/authentication.md`), install, allowlist + `allowDestructive` + `launch`, agent tools vs `run`/`signIn` and which e2e agents accept tools (ChatGPT, Copilot, OpenCode, SuperGrok, API key; not Claude Code/Codex login executors), the sign-in link exception, CI (API keys, `--strict-cache`), troubleshooting each `GauntletConfigError` code.
- [ ] **Step 2:** `docs/ai-skills.md`: add a Claude Code install block identical to the Codex one with `$HOME/.claude/skills`, and a short "Live verification" paragraph linking the new reference and `docs/integrations/e2e.md`.
- [ ] **Step 3:** Example: allowlist `applications.change-state` from `examples/typescript-fixture` (read its definition for valid input), a test using `gauntlet.run` in `beforeEach` and one `agent.assert`. Not part of CI.
- [ ] **Step 4:** `pnpm docs:check` and `pnpm -r typecheck` → PASS.
- [ ] **Step 5:** Commit `docs: document Gauntlet in e2e tests and the Claude Code skills path`.

### Final verification

- [ ] `pnpm build && pnpm typecheck && pnpm --filter @8lines/gauntlet-e2e test && pnpm release:test && pnpm release:changes && pnpm skills:validate && pnpm skills:test-evals && pnpm docs:check && pnpm test:packages` → all PASS.
