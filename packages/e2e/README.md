# @8lines/gauntlet-e2e

Run Gauntlet operations from [e2e](https://www.npmjs.com/package/e2e) tests: as
agent tools for model-based agents, or directly from test code. Only operations
you list explicitly are exposed.

Full guide: [docs/integrations/e2e.md](../../docs/integrations/e2e.md).

## Install

```sh
pnpm add -D @8lines/gauntlet-e2e@0.1.0 e2e ai
```

Requires Node.js `>=24.8 <27`. `e2e` (`^0.26.1`) and `ai` (`^7.0.0`) are peer
dependencies.

## Connect

Create a Gauntlet API token and give it to the test environment. Then list the
operations a test may run:

```ts
// tests/gauntlet.ts (imported by the config and by tests)
import { connectGauntlet } from '@8lines/gauntlet-e2e';

export const gauntlet = await connectGauntlet({
  baseUrl: process.env.GAUNTLET_URL!,      // control plane, incl. base path
  token: process.env.GAUNTLET_TOKEN!,      // Bearer API token
  target: 'shop-staging',
  operations: {
    'customers.create-with-overdue-invoice': {},
    'customers.sign-in-as': { launch: true },
    'tenant.reset': { allowDestructive: true },
  },
});
```

`connectGauntlet` returns `{ tools, run, signIn }` and throws a
`GauntletConfigError` before any test runs when the token is rejected, the target
or an operation is missing, or the allowlist is unsafe.

- The allowlist is the authorization: an operation not listed is never callable.
- A `destructive` operation must be listed with `allowDestructive: true`.
- `launch: true` marks a session-launch operation for `signIn` (and for the agent
  tool). The target must declare the `gauntlet-session-launch@1` profile.
- `timeoutMs` overrides the default 60 second run timeout per operation. A timed
  out run is not cancelled.
- Operations with secret or file inputs of any kind cannot be exposed (v1 limit).

## Use as agent tools

```ts
// e2e.config.ts
import { chatgpt } from 'e2e/oauth/chatgpt';
import { gauntlet } from './tests/gauntlet.ts';

export default { agents: { default: { model: chatgpt('gpt-6-luna'), tools: gauntlet.tools } } };
```

```ts
// tests/overdue.e2e.ts
test('customer sees overdue banner', async ({ agent }) => {
  await agent.act('via Gauntlet create a customer with an overdue invoice and sign in as them');
  await agent.assert('the dashboard shows an overdue invoice banner');
});
```

Tool names are `gauntlet_` plus the lowercased operation ID with characters
outside `[a-z0-9_]` replaced by `_` (`customers.create-with-overdue-invoice` becomes
`gauntlet_customers_create_with_overdue_invoice`).

**`tools` only work with model-based agents** (ChatGPT, GitHub Copilot, OpenCode
Console, SuperGrok via `e2e login`, or an API key). An agent that uses an
`executor` such as Claude Code or Codex cannot take `tools` (e2e rejects the
config), so use `run` and `signIn` below with those.

## Use from test code

```ts
// any agent, including a Claude Code login
test('customer sees overdue banner (code setup)', async ({ app, agent }) => {
  const { customerId } = await gauntlet.run('customers.create-with-overdue-invoice', {}) as { customerId: string };
  await gauntlet.signIn(app, 'customers.sign-in-as', { customerId });
  await agent.assert('the dashboard shows an overdue invoice banner');
});
```

`run(operationId, input)` resolves to the operation output and rejects with
`GauntletRunError`. `signIn(app, operationId, input)` runs a `launch: true`
operation, creates the launch URL and calls `app.open(url)`; the link never
reaches a model.

## Sign-in link exception

When a `launch: true` operation is used as an agent **tool**, the single-use,
short-lived sign-in link is returned to the agent so it can open it. It therefore
appears in model input, cache and reports. It dies after first use and is live in
a report only if the test fails before opening it, until it expires. This is a
deliberate exception to the Gauntlet MCP rule against launching sessions
automatically, limited to allowlisted `launch: true` operations. Prefer `signIn`
when the model does not need the link.

The API token never appears in a return value, tool result or error.

## Command line

The package also installs a `gauntlet` command that lists and runs operations
from scripts and CI pipelines, for example to prepare a data set before the
tests (`pnpm exec gauntlet run <target> <operation> --wait`). It reads
`GAUNTLET_URL` and `GAUNTLET_TOKEN`. See the
[command-line client reference](../../docs/reference/cli.md).

## License

Apache-2.0
