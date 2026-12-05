# Live verification

Optional. Use only when both the Gauntlet MCP endpoint and `e2e mcp` are
connected to your agent and the integration is verified, private, and
non-production. Otherwise skip it and say so under `Tests`.

0. **Entry gate:** the skill's Entry Gate still decides whether
   this step may run at all. Production-like, ambiguous, or unverified
   integrations never get a live run. Nothing here relaxes a gate.
1. **Run through Gauntlet MCP:** call `gauntlet_get_operation`, then
   `gauntlet_create_run`, then `gauntlet_get_run`, and compare the output with
   the capability contract. When `dryRunSupported` is true, do the dry run
   first. A real (non-dry) run needs the developer's explicit go-ahead in the
   conversation first. Keep the same `idempotencyKey` when retrying
   `gauntlet_create_run`; never retry a mutation with a new key. Never infer it from the task, and never supply a
   confirmation the developer did not authorize.
2. **Check the effect:** use `e2e mcp` to observe the visible result of the run
   in the application.
3. **Write the test:** create `tests/<operation>.e2e.ts` and add the operation to
   the `connectGauntlet` allowlist in `tests/gauntlet.ts`. Destructive operations go
   on the allowlist (`allowDestructive: true`) only after an explicit statement
   from the developer.
4. **Report:** put the run IDs and the e2e result under `Tests`.

```ts
// tests/gauntlet.ts
import { connectGauntlet } from '@8lines/gauntlet-e2e';

export const gauntlet = await connectGauntlet({
  baseUrl: process.env.GAUNTLET_URL!,
  token: process.env.GAUNTLET_TOKEN!,
  target: '<target>',
  operations: { '<operation-id>': {} },
});
```

Gauntlet `tools` need a model-based e2e agent. An agent with an `executor`
(Claude Code, Codex) cannot take tools; for those, call `gauntlet.run` (and
`gauntlet.signIn` for session launch) from test code. `run` and `signIn` work
with any agent. Read the token from the environment; never write it into a
file, log, or report.
