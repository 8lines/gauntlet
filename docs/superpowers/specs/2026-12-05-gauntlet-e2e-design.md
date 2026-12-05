# Gauntlet actions in AI end-to-end tests (e2e)

Date: 2026-12-05
Status: draft, awaiting approval

## Intent

Developers who integrate Gauntlet into their applications want to use the AI
subscription they already have locally (Claude Code, Codex) to add new Gauntlet
actions with our skills, and then prove those actions work. The proof should
not stop at unit tests. It should come from a real end-to-end test, where the
AI-driven [e2e](https://e2e.com) framework uses Gauntlet actions to prepare
state ("create a customer with an overdue invoice and sign in as them") and
then checks the application UI.

Users of this feature are developers using Gauntlet, not the Gauntlet team.

## Facts this design rests on

- e2e (`e2e` on npm, repo `e2e-inc/e2e`, Apache-2.0, pre-1.0) runs
  `tests/**/*.e2e.ts`. Tests mix plain-language agent steps
  (`agent.act`, `agent.assert`) with Playwright locators.
- The e2e test agent **cannot attach external MCP servers**. Its extension
  point is **project tools**: AI SDK tools wrapped in `defineTool`, listed under
  an agent's `tools` in the e2e config. A tool marked `mutates: true` runs live
  even when e2e replays cached steps.
- e2e can run agent steps on a local Claude Code or Codex sign-in through its
  ACP executors (`claudeCode()`, `codex()`). Its docs say Claude Max/Team plans
  consume API credits there and recommend API keys in CI.
- `e2e mcp` is the reverse direction: an MCP server that gives Claude Code,
  Cursor or Codex a live session on the application.
- Gauntlet already has:
  - a control-plane REST API with Bearer API tokens:
    `GET /api/v1/targets`, `GET /api/v1/targets/:t/operations/:o`,
    `POST /api/v1/targets/:t/operations/:o/runs`,
    `GET /api/v1/targets/:t/runs/:r` (+ `/events` SSE),
    `POST /api/v1/targets/:t/runs/:r/artifacts/:a/launch`;
  - an MCP endpoint (`/mcp`, `apps/server/src/mcp.ts`) with
    `gauntlet_get_operation`, `gauntlet_create_run`, `gauntlet_get_run`,
    `gauntlet_create_session_launch` and others;
  - a create-run request shape with `operationRevision`, `input`, `context`,
    `dryRun`, `idempotencyKey` and `confirmation { operationId,
    operationRevision, impact }` (see `buildCreateRunRequest` in the
    dashboard);
  - the `gauntlet-extension-authoring` skill, which builds one typed operation
    with TDD but ends at in-application tests.

## Goals

1. A new published package that turns an **explicit allowlist** of Gauntlet
   operations into e2e project tools, so a test can say in plain language what
   state it needs and the e2e agent calls the right Gauntlet action.
2. Signing in as a test user through a Gauntlet session-launch artifact from
   inside an e2e test.
3. The extension-authoring skill gains an optional live-verification step:
   with Gauntlet MCP and `e2e mcp` connected to the developer's agent, it runs
   the new action, checks the effect in the UI and writes a `*.e2e.ts` test
   that uses the package.
4. A documentation guide for using Gauntlet with e2e.
5. Skill installation instructions cover Claude Code (`~/.claude/skills`), not
   only Codex and `~/.agents/skills`.

## Non-goals

- AI inside the Gauntlet server or dashboard.
- An MCP client inside e2e, or changes to e2e itself.
- Access to the whole target catalog.
- New control-plane or adapter endpoints.
- A deterministic `run(op, input)` helper for plain test code (option B from
  the discussion). It can come later if developers ask for it.
- Production targets. Gauntlet's existing production guards apply unchanged.

## Anti-goals (a failure even if it works)

- The e2e agent can trigger a destructive operation the developer did not
  explicitly opt into.
- The agent invents a confirmation for something not on the allowlist.
- The API token or secret inputs appear in tool output, e2e cache, reports,
  traces or error messages. (The single-use sign-in link is a decided
  exception; see Execution.)
- Mutations are silently replayed from cache instead of running for real.
- A retry after a failure creates a second mutation with a new idempotency key.

## Approaches considered

- **A. Skills and docs only.** A live-verify step in the skill plus a guide
  that calls the REST API from test setup. No new package. Cheapest, but e2e
  integration stays a recipe.
- **B. A plus a small test client** (`runOperation(target, op, input)`).
  Convenient for deterministic setup, but a new package that adds convenience,
  not capability.
- **C. Deep e2e integration (chosen).** Gauntlet actions become tools of the
  e2e agent, so tests describe the state they need in plain language. Chosen
  by the user. Because e2e has no MCP client, C is built on e2e project tools
  calling the Gauntlet REST API, not on MCP.

Safety decision (user): the developer must list allowed operations explicitly.
Destructive operations need an additional explicit opt-in.

## Design

### Package

- Name `@8lines/gauntlet-e2e` in `packages/e2e` *(my call: it is an integration
  for test suites, not a language adapter like `@8lines/gauntlet-typescript-*`)*.
- Its own independent release unit: change file, CHANGELOG, LICENSE, README,
  same build/test/typecheck scripts as `packages/typescript/node`
  (`tsc`, `tsx --test`), `engines.node` matching e2e's minimum and the repo's
  `>=24 <27`.
- `e2e` is a **peer dependency** with a pinned compatible range (e2e is
  pre-1.0). AI SDK schema helpers come from whatever e2e requires.

### API

```ts
// e2e.config.ts
import { defineConfig } from 'e2e';
import { claudeCode } from '@e2e-dev/acp';
import { gauntletTools } from '@8lines/gauntlet-e2e';

const gauntlet = await gauntletTools({
  baseUrl: process.env.GAUNTLET_URL!,      // control plane, incl. base path
  token: process.env.GAUNTLET_TOKEN!,      // Bearer API token
  target: 'shop-staging',
  operations: {
    'customers.create-with-overdue-invoice': {},
    'customers.sign-in-as': { launch: true },
    'tenant.reset': { allowDestructive: true },
  },
});

export default defineConfig({
  agents: { default: { executor: claudeCode({ model: 'sonnet' }), tools: { ...gauntlet } } },
});
```

```ts
// tests/overdue.e2e.ts
test('customer sees overdue banner', async ({ agent }) => {
  await agent.act('via Gauntlet create a customer with an overdue invoice and sign in as them');
  await agent.assert('the dashboard shows an overdue invoice banner');
});
```

### Loading (at config time)

- `gauntletTools` fetches each allowlisted operation definition once
  (`GET /operations/:o`) and builds one tool per operation.
- It **throws** (fails the e2e run before any test) when: an operation is
  missing from the target; a `destructive` operation is listed without
  `allowDestructive: true`; `launch: true` is set but the target lacks the
  `gauntlet-session-launch@1` capability or a public URL *(definitions do not
  declare artifacts, so this is the strongest load-time check; a run that
  returns no launch artifact, or more than one, is a runtime tool error)*; the
  token is rejected; `baseUrl` is not `http(s)`.
- e2e's `defineConfig` documents no async form. The design assumes top-level
  `await` in the ESM config module works. Verify this first; if it does not,
  fall back to a generated snapshot (`gauntlet-e2e sync` writing the loaded
  definitions to a file the config imports) and revisit this section.
- Tool name: `gauntlet_` + operation ID with non-`[a-z0-9_]` characters
  replaced by `_`. A collision after sanitizing throws.
- Tool description: operation title and description plus its impact.
- Tool input schema: the operation's input JSON schema. Secret or file inputs
  are not exposed to the agent: an operation with required secret/file inputs
  throws at load time *(v1 limit)*.
- `mutates`: `true` unless impact is `read`.

### Execution (per tool call)

1. Generate one idempotency key per tool call and keep it for any internal
   retry of that same call. Operations whose idempotency policy is `none`
   reject a key: send none and never retry internally; their tool description
   says a repeat call mutates again. *(My call: keys are not shared across tool
   calls. Sharing by operation+input would make e.g. `tenant.reset {}` in two
   tests replay instead of resetting. The residual risk is the agent re-calling
   after an error; every mutating error result says "do not call again" and
   carries the run ID.)*
2. `POST /runs` with the loaded `operationRevision`, the agent's input,
   `dryRun: false`, the key, and a `confirmation` built from the loaded
   definition when `confirmationRequired`. Being on the allowlist (and
   `allowDestructive` for destructive) is the developer's authorization.
3. Wait for a terminal state (SSE events or polling `GET /runs/:r`) with a
   timeout (default 60 s, overridable per operation). On timeout, do not
   cancel; return a non-retryable result: "still running, run X, do not call
   again".
4. Success: return the run's output JSON to the agent. With `launch: true`,
   also create the launch URL for the run's single browser-launch artifact and
   return it with an instruction to open it now. e2e tools cannot drive the
   browser, so the agent opens it.
   **User decision:** the single-use, short-lived sign-in link goes to the
   agent. It therefore appears in model input, cache and reports; it dies
   after first use, and is live in a report only if the test fails before
   opening it, until it expires. This is a deliberate exception, limited to
   allowlisted `launch: true` operations, to the Gauntlet MCP rule "do not
   launch sessions automatically". If e2e can register a value as a secret at
   runtime, register the link so e2e masks it in reports (builder verifies).
5. Failure: return a tool error with Gauntlet's sanitized problem title and
   detail. A revision mismatch says the operation changed and the run must be
   restarted.

Nothing from the request headers or the token goes into tool results or
thrown errors. Run output is returned as-is: the extension-authoring contract
already forbids secrets and file contents in outputs, and e2e stores tool
output in the model input, cache and reports.

### Skill: live verification

Add a reference to `gauntlet-extension-authoring`, used only when both the
Gauntlet MCP endpoint and `e2e mcp` are connected to the developer's agent and
the integration is non-production:

0. The skill's existing entry gate (verified private non-production adapter
   integration) still decides whether the live step may run at all.
1. `gauntlet_get_operation`, then `gauntlet_create_run` (dry run first when
   supported), then `gauntlet_get_run`, and compare the output with the
   capability contract. A real (non-dry) run needs the developer's explicit
   go-ahead in the conversation first, matching the MCP server's rule that a
   confirmation records user authorization.
2. Check the visible effect through `e2e mcp`.
3. Write `tests/<operation>.e2e.ts` and add the operation to the
   `gauntletTools` allowlist in the e2e config (destructive operations only
   with an explicit statement from the developer).
4. Report the run IDs and the e2e result in the skill's `Tests` evidence
   section.

The skill's existing gates are unchanged. Skill evals and the skill
evaluation receipt are updated, and skills are rebound, as the repository
already requires.

### Docs

- `docs/integrations/e2e.md`: install, token setup, allowlist, destructive
  opt-in, sign-in via launch, local subscription vs CI keys, troubleshooting.
  Listed in `docs/documentation-manifest.json` and `docs/integrations/index.md`.
- `docs/ai-skills.md`: Claude Code install destination and the live
  verification loop.

### Testing

- Package unit tests against a fake control-plane HTTP server: load-time
  failures listed above, confirmation present only when required, destructive
  refusal without opt-in, stable idempotency key across internal retries,
  timeout, problem mapping, no token in any output or error.
- One example e2e test in `examples/` using the package. It needs a model, so
  it is not part of default CI.

## Left to the builder

- Exact e2e APIs for `defineTool` (`execute(input, executionOptions)`,
  `getToolContext`), config typing, top-level `await` in the config, and
  runtime secret registration — verify against the e2e docs/source before
  coding.
- SSE vs polling for waiting on runs.
- Converting the operation JSON schema to what the AI SDK tool expects.
- Which example application hosts the example test.
- Exact peer range of `e2e`.
