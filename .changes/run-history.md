---
type: added
units:
  gauntlet: minor
upgrade: optional
---
Gauntlet keeps a run history of who ran which operation, when, from where and with what result, readable through `GET /api/v1/runs` and the MCP tool `gauntlet_list_runs`, without storing input values.

## Upgrade

The run history works without any change. It is stored in the same SQLite database as pins, `gauntlet.sqlite` under `GAUNTLET_DATA_DIR`. With `GAUNTLET_DATA_DIR` unset, the history is kept in memory and lost on restart, and the existing `GAUNTLET_DATA_EPHEMERAL` startup warning now names it.

Two optional environment variables bound its size. Both apply to every distribution (Compose, Helm through `extraEnv`, source) and must be positive integers; an invalid value fails startup.

- `GAUNTLET_RUN_HISTORY_MAX_RUNS`: the number of newest runs kept. Default `10000` when unset.
- `GAUNTLET_RUN_HISTORY_MAX_AGE_DAYS`: records older than this many days are no longer listed and are deleted. Default `90` when unset.

The database migrates itself on the first start of this version; back up `gauntlet.sqlite` first if you may roll back, because an older version keeps working with the extra table but does not remove it.
