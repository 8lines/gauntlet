# Gauntlet e2e example

Shows `@8lines/gauntlet-e2e` with the `applications.change-state` operation from
[`typescript-fixture`](../typescript-fixture/README.md). It is not part of CI and
has no build, typecheck or test script, because running it needs a model and a
live Gauntlet target.

Full guide: [Gauntlet in e2e tests](../../docs/integrations/e2e.md).

1. Run a Gauntlet target that registers `applications.change-state` and create
   an API token ([authentication](../../docs/deployment/authentication.md)).
2. Set `GAUNTLET_URL`, `GAUNTLET_TOKEN` and optionally `GAUNTLET_TARGET`.
3. Add a model to `e2e.config.ts` (see the comment there), for example
   `chatgpt('gpt-6-luna')` after `e2e login openai`, and run `e2e`.

`tests/applications.e2e.ts` prepares state with `gauntlet.run` in `beforeEach`,
which also works with Claude Code or Codex login agents.
