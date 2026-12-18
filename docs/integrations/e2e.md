# Gauntlet in e2e tests

`@8lines/gauntlet-e2e` lets [e2e](https://www.npmjs.com/package/e2e) tests use
Gauntlet operations to prepare and reset test data. Operations are exposed in
two ways:

- as agent **tools** that a model-based e2e agent can call, or
- through the `run` and `signIn` helpers that test code calls directly.

Only operations you list explicitly are available. Nothing is discovered or
exposed implicitly.

## Prerequisites

- A Gauntlet control plane with a connected **non-production** target. See the
  [non-production boundary](../safety/non-production-boundary.md).
- An API token created as described in
  [authentication](../deployment/authentication.md). Give it to the test
  environment as a secret; it never appears in a tool result, return value or
  error.
- Node.js `>=24.8 <27`, `e2e` `^0.26.1` and `ai` `^7.0.0`.

## Install

```sh
pnpm add -D @8lines/gauntlet-e2e@0.1.0 e2e ai
```

## Connect and allowlist operations

```ts
import { connectGauntlet } from '@8lines/gauntlet-e2e';

export const gauntlet = await connectGauntlet({
  baseUrl: process.env.GAUNTLET_URL!, // control plane, including any base path
  token: process.env.GAUNTLET_TOKEN!,
  target: 'shop-staging',
  operations: {
    'customers.create-with-overdue-invoice': {},
    'customers.sign-in-as': { launch: true },
    'tenant.reset': { allowDestructive: true },
  },
});
```

`connectGauntlet` validates everything before any test runs and returns
`{ tools, run, signIn }`.

| Option | Meaning |
| --- | --- |
| `baseUrl`, `token`, `target` | Control plane URL, Bearer API token and the target ID. |
| `operations` | The allowlist, keyed by operation ID. The allowlist is the authorization. |
| `allowDestructive` | Required for an operation the catalog marks `destructive`. |
| `launch` | Marks a session-launch operation. The target must declare the `gauntlet-session-launch@1` profile. |
| `timeoutMs` | Per-operation run timeout, 60 seconds by default. A timed out run is not cancelled. |

Operations with secret or file inputs of any kind are rejected at load time
(v1 limit).

## Agent tools or helpers

Tool names are `gauntlet_` plus the lowercased operation ID with characters
outside `[a-z0-9_]` replaced by `_`.

**Tools** work only with model-based agents: ChatGPT (`e2e login openai`, Plus
or Pro), GitHub Copilot (`e2e login github-copilot`), OpenCode Console,
SuperGrok, or an API key. Claude Max and Team plans pay from API credits when
used this way.

```ts
// e2e.config.ts
import { chatgpt } from 'e2e/oauth/chatgpt';
import { gauntlet } from './tests/gauntlet.ts';

export default {
  agents: { default: { model: chatgpt('gpt-6-luna'), tools: gauntlet.tools } },
};
```

**Agents with an `executor`** (a Claude Code or Codex login through ACP) take no
`tools`; e2e rejects the config. Use `run` and `signIn` in `beforeEach` or in
the test body instead:

```ts
test('customer sees overdue banner', async ({ app, agent }) => {
  const { customerId } = (await gauntlet.run('customers.create-with-overdue-invoice', {})) as { customerId: string };
  await gauntlet.signIn(app, 'customers.sign-in-as', { customerId });
  await agent.assert('the dashboard shows an overdue invoice banner');
});
```

`run` resolves to the operation output and rejects with `GauntletRunError`.
`signIn` runs a `launch: true` operation, builds the launch URL and calls
`app.open(url)`; the link never reaches a model.

## The sign-in link exception

When a `launch: true` operation is used as an agent tool, the sign-in link is
returned to the agent so it can open it. It therefore appears in model input,
the e2e cache and reports. It is single use and short lived: it is only live in
a report if the test fails before opening it, and only until it expires. e2e
cannot mask it because it has no runtime secret registration.

This is a deliberate, documented exception to the [MCP](../mcp.md) rule against
launching sessions automatically. It is limited to operations you allowlist with
`launch: true`. Prefer `signIn`, which keeps the link out of the model.

## CI

Use API keys, not interactive logins, and run e2e with `--strict-cache` so a
changed prompt or tool set fails instead of silently replaying a stale
recording. Provide `GAUNTLET_URL` and `GAUNTLET_TOKEN` as CI secrets for the
non-production target only.

To prepare data before the tests start, outside any test, run an operation
with the `gauntlet` command from the same package; see the
[command-line client](../reference/cli.md#github-actions).

## Troubleshooting

`connectGauntlet` throws `GauntletConfigError` with a `code`:

| Code | Cause and fix |
| --- | --- |
| `invalid-options` | An option is missing or malformed, for example an empty `baseUrl` or no operations. |
| `unauthorized` | The control plane answered HTTP 401 (a 403 surfaces as `control-plane-error`). Create a new API token and check the control plane URL. |
| `target-not-found` | The `target` ID does not exist on the control plane. |
| `operation-not-found` | A listed operation is not in the target's catalog. Check the ID and that the target is connected. |
| `destructive-not-allowed` | The operation is destructive. Add `allowDestructive: true` only after confirming the target is disposable. |
| `launch-unsupported` | `launch: true` was set but the target does not declare the `gauntlet-session-launch@1` profile. |
| `unsupported-input` | The operation takes secret or file inputs, which cannot be exposed. |
| `tool-name-collision` | Two operation IDs map to the same tool name. Remove one from the allowlist. |
| `control-plane-error` | The control plane failed or was unreachable. `status` holds the HTTP status when there is one. |

Runtime failures reject with `GauntletRunError`, which carries `operationId`,
`runId`, `state` (including `timeout` and `rejected`) and `problem`.

For live verification of a new operation with the authoring skills, see the
[live verification reference](../../skills/gauntlet-extension-authoring/references/live-verification.md).
