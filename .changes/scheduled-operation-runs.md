---
type: added
units:
  gauntlet: patch
upgrade: optional
---
Gauntlet can run operations on a cron schedule from a new `schedules` configuration list, and shows each schedule's next fire time and last result at `GET /api/v1/schedules` and through the `gauntlet_list_schedules` MCP tool.

## Upgrade

Nothing changes until you add schedules. To run an operation on a schedule, add a top-level `schedules` list to `config.yaml` (Compose and source) or to `config.schedules` in the Helm values, then restart Gauntlet:

```yaml
schedules:
  - id: nightly-reset
    cron: "0 3 * * *"
    timezone: Europe/Warsaw
    targetId: billing
    operationId: reset-demo-data
    input: { scope: demo }
    acknowledgeImpact: destructive
```

`timezone` defaults to `UTC`, `input` to `{}`, `dryRun` to `false` and `enabled` to `true`. An operation that requires confirmation runs only when `acknowledgeImpact` equals its current impact. An invalid cron expression or time zone, an unknown key or an unknown `targetId` fails startup, so validate the file with `./gauntlet check` (Compose) or `helm template` (Helm) before restarting. Keep Gauntlet on a single replica when a scheduled operation takes no idempotency key. MCP clients that pin the tool list see one more read-only tool, `gauntlet_list_schedules`.
