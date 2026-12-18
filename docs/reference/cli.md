# Command-line client

The `gauntlet` command runs operations from scripts and CI pipelines, for
example to prepare a staging data set before e2e tests. It calls the
[control-plane HTTP API](control-plane-api.md) with an
[API token](../deployment/authentication.md#api-tokens), so it can run what
any API caller with that token can run, and nothing more.

The command ships in `@8lines/gauntlet-e2e`, next to the
[e2e test helpers](../integrations/e2e.md). Add the package as a development
dependency the way that guide shows, then run the command with
`pnpm exec gauntlet` (or `npx gauntlet`). It needs Node.js 24.8 or newer and
only uses the e2e peer dependencies when you import the package from tests.

## Configuration

| Variable | Meaning |
| --- | --- |
| `GAUNTLET_URL` | Absolute `http(s)` URL of the control plane, including any [base path](../../config/README.md#base-path), such as `https://gauntlet.example.test/tester`. |
| `GAUNTLET_TOKEN` | API token sent as `Authorization: Bearer`. |

There is no token flag, so a token never ends up in shell history or a
process list. To read the token from a file instead, for example a mounted
secret, pass `--token-file <path>`; it replaces `GAUNTLET_TOKEN`, and
surrounding whitespace is ignored.

## Commands

| Command | Purpose |
| --- | --- |
| `gauntlet targets` | List the configured targets with their state and label. |
| `gauntlet operations <target>` | List a target's operations with their impact and whether they need confirmation. |
| `gauntlet describe <target> <operation>` | Show an operation's execution policy, current revision and inputs. |
| `gauntlet run <target> <operation> [options]` | Create a run of the operation's current revision. |
| `gauntlet status <target> <run-id> [--wait] [--timeout 10m]` | Show a run, or wait for it to finish. |
| `gauntlet cancel <target> <run-id>` | Request cancellation; the operation must support it. |

Runs belong to a target in the API, so `status` and `cancel` take the target
as well as the run ID. Every command accepts `--json`, which prints the API
document (the target list, the operation rows, the definition or the run
record) to standard output instead of text. Messages and errors go to
standard error.

### Run options

| Option | Meaning |
| --- | --- |
| `--input key=value` | One top-level input value, repeatable. The value is used as a string when the operation's schema types the input as a string; otherwise it is parsed as JSON (`count=3`, `enabled=true`, `tags='["a"]'`) and falls back to a string. |
| `--input-file file.json` | A JSON object with the input. `--input` values override its keys. |
| `--dry-run` | Request a dry run. Refused when the operation does not support one. |
| `--confirm` | Acknowledge an operation that requires confirmation. Without it such an operation is refused before anything is sent. |
| `--idempotency-key key` | Idempotency key for the create request. Refused when the operation does not take one. When the operation requires a key and none is given, a random key is used. |
| `--wait` | Poll the run every second until it is terminal. |
| `--timeout duration` | How long `--wait` waits: a number with `ms`, `s` (the default unit), `m` or `h`. The default is `10m`. |

Before creating a run, the command reads the operation's current definition and
sends its revision, so a run always targets the definition that is live now.
It creates the run exactly once and never retries the create request, whatever
the operation's idempotency, so a lost response cannot run an operation twice.
While waiting, failed status reads are retried until the timeout, because
reading a run changes nothing. A run that is still running at the timeout is
not cancelled; cancel it with `gauntlet cancel` if you need to.

Secret and file inputs are not supported: file inputs need an upload first,
which the command does not perform.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | The command succeeded: the run succeeded, or was created and is still running when `--wait` is not given. |
| `1` | The run failed, ended partially, was cancelled, timed out or expired, or was still running at `--timeout`. |
| `2` | Usage or validation error: an unknown command or option, missing configuration, an unknown target or operation, input the control plane rejected, a missing `--confirm`, or another `4xx` answer. |
| `3` | Connection or authentication error: the control plane could not be reached, rejected the token (`401`, `403`), or answered with a `5xx`, such as an unavailable adapter. |

`status` returns the same codes for the run it reads, so
`gauntlet status <target> <run-id> --wait` resumes waiting for a run created
earlier.

## Examples

```sh
export GAUNTLET_URL=https://gauntlet.example.test
export GAUNTLET_TOKEN=...   # from your secret store

gauntlet operations shop-staging
gauntlet describe shop-staging fixtures.prepare-staging-data
gauntlet run shop-staging fixtures.prepare-staging-data \
  --input customers=25 --input region=eu --wait --timeout 5m
gauntlet run shop-staging tenant.reset --confirm --wait --json > reset-run.json
```

## GitHub Actions

Store the API token as an encrypted secret, then prepare the data set in a
step before the tests. The step fails the job unless the run succeeds, and
`--json` keeps the run record for later steps:

```yaml
name: e2e
on: pull_request

jobs:
  e2e:
    runs-on: ubuntu-latest
    env:
      GAUNTLET_URL: https://gauntlet.example.test
      GAUNTLET_TOKEN: ${{ secrets.GAUNTLET_TOKEN }}
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - name: Prepare the staging data set
        run: >-
          pnpm exec gauntlet run shop-staging fixtures.prepare-staging-data
          --input-file tests/fixtures/staging-data.json
          --wait --timeout 10m --json > gauntlet-run.json
      - name: Run the e2e tests
        run: pnpm test:e2e
```

Create a dedicated [API token](../deployment/authentication.md#api-tokens) for
the pipeline, so you can remove it on its own, and point it only at
non-production environments: see the
[non-production boundary](../safety/non-production-boundary.md).

[Control-plane HTTP API](control-plane-api.md) · [e2e tests](../integrations/e2e.md) · [Documentation index](../README.md)
