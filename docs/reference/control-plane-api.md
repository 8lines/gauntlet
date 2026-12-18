# Control-plane HTTP API

[`apps/server`](../../apps/server) is the environment-level Gauntlet process. It
has three main responsibilities:

1. own the explicit target registry for the current environment;
2. validate discovery and every adapter request/response at the public
   boundary;
3. expose a shared execution boundary to the dashboard and MCP clients.

The current public routes are listed below from the root. When Gauntlet is
served below a [base path](../../config/README.md#base-path) such as `/tester`,
every route is below it (`/tester/api/v1/targets`), and `/health` and `/ready`
also answer at the root.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Process liveness. |
| `GET` | `/ready` | Validated local startup; does not probe adapters. |
| `GET` | `/api/v1/targets` | Discover configured targets and their validated adapter state. |
| `GET` | `/api/v1/runs` | List the run history: who ran what, newest first. |
| `GET` | `/api/v1/targets/{targetId}/operations/{operationId}` | Read one complete operation definition. |
| `POST` | `/api/v1/targets/{targetId}/operations/{operationId}/runs` | Validate and create a run. |
| `GET` | `/api/v1/targets/{targetId}/runs/{runId}` | Read the latest validated run projection. |
| `POST` | `/api/v1/targets/{targetId}/uploads` | Proxy a bounded upload when advertised. |
| `POST` | `/api/v1/targets/{targetId}/runs/{runId}/cancel` | Request cancellation when advertised. |
| `GET` | `/api/v1/targets/{targetId}/runs/{runId}/events` | Proxy validated resumable SSE when advertised. |
| `POST` | `/api/v1/targets/{targetId}/data-sources/{dataSourceId}/query` | Query one declared data source. |
| `POST` | `/api/v1/targets/{targetId}/data-sources/{dataSourceId}/resolve` | Resolve stored values in request order. |
| `POST` | `/api/v1/targets/{targetId}/runs/{runId}/artifacts/{artifactId}/launch` | Mint a validated browser-session URL. |
| `GET` | `/api/v1/targets/{targetId}/pins` | List the caller's pinned operations on a target. |
| `PUT` | `/api/v1/targets/{targetId}/pins/{operationId}` | Pin an operation. |
| `DELETE` | `/api/v1/targets/{targetId}/pins/{operationId}` | Unpin an operation. |
| `GET` | `/api/v1/schedules` | List configured operation schedules with their next fire time and last result. |

There is intentionally no “fetch any adapter URL”, “execute command”, or
“proxy arbitrary endpoint” route.

Discovery and operation reads reuse a target's last online snapshot (adapter
health and manifest) for up to five seconds instead of asking the adapter on
every request; a target that is not online is always asked again. An operation
definition is read from the adapter once per revision, because the revision is
the hash of the definition. When an adapter returns a definition newer than
the reused manifest, Gauntlet reads the manifest again before answering.

## Addressing and request bodies

All target, operation, run, data-source and artifact IDs are protocol-safe IDs
from configuration or validated responses. Target origins cannot be supplied
by the caller. Discovery returns `{ "targets": [...] }`; internal adapter
origins are not exposed in that response.

Create-run requests use the Adapter v1 document described in
[run lifecycle](run-lifecycle.md#create-a-run). Operation definitions and runs
are returned directly. `POST` create returns 202 for `queued`/`running`, or 201
for a terminal run. A 201 status does not imply business success: inspect the
run's `state` and optional `problem`.

Data-source query accepts search, cursor, limit, dependencies and invocation
context; resolve accepts values and optional dependencies/context. Both use
[Adapter v1 schemas](../../packages/protocol/schemas/v1).
Uploads require one `multipart/form-data` field named `file` and return a file
reference. The default file limit is 16 MiB; the default JSON body limit is
1 MiB. Capability checks and request/response validation apply before data is
returned to a caller.

## Errors and events

REST failures return `application/problem+json` with a sanitized Problem.
Internal exception details, upstream credentials and raw response bodies are
not included. Unknown routes return 404 and unsupported methods on known
routes return 405 with an `Allow` header.

### Access denied

An API token with a [scope](../deployment/authentication.md#token-scopes)
sees only the targets and operations its scope allows: `GET /api/v1/targets`
leaves other targets out and removes other operations from each manifest,
whose `manifestRevision` is recomputed for the filtered document. Operations
above the token's `maxImpact` stay listed, because operation summaries carry
no impact. `GET /api/v1/runs` and `gauntlet_list_runs` leave out runs of
other targets and operations, so a page can hold fewer entries than its limit
while `nextCursor` still continues. Every other request outside the scope, and every change made with a
read-only token, returns before any adapter is called:

```json
{ "type": "urn:gauntlet:problem:access-denied", "title": "Access denied", "status": 403 }
```

The type is stable; clients should not retry the request with the same token.
The MCP tools return the same Problem as a tool error. A scoped token asking
for a run Gauntlet does not know receives `run-not-found`, as before. When a
`maxImpact` scope checks a create request, its `operationRevision` must be the
current definition's, otherwise `stale-operation-revision` is returned.

The run-event route requires `gauntlet-run-sse@1`. It accepts an optional
`Last-Event-ID`, emits validated `run.updated` snapshots and closes its upstream
stream when the downstream client disconnects. Cancellation requires
`gauntlet-run-cancellation@1` and does not undo domain effects.

Session launch requires a known `browser-launch` artifact, advertised
`gauntlet-session-launch@1` and a configured `publicUrl`. The server validates the
returned URL's origin and expiry and returns it without fetching it.

## Pinned operations

Pins belong to the calling principal and one target: each user and API token
has its own pins, everyone signed in with the shared password shares one set,
and with authentication disabled everyone shares the `anonymous` set. A pin on
one target never applies to an operation with the same ID on another target.

`GET` returns `{ "pins": [{ "operationId": "...", "pinnedAt": "..." }] }`,
oldest first, with `pinnedAt` as an ISO 8601 time. `PUT` and `DELETE` take no
body and return 204. Both are idempotent: pinning an operation again keeps its
original `pinnedAt`, and unpinning an operation that is not pinned succeeds.
An unknown target returns `target-not-found`; the operation ID is not checked
against the manifest, so a pin stays stored while its operation is missing.
A principal can pin at most 100 operations per target; the next `PUT` returns
409 `urn:gauntlet:problem:pin-limit`. A database failure returns 500
`urn:gauntlet:problem:pins-unavailable`. With authentication enabled, a
cookie-authenticated `PUT` or `DELETE` must come from Gauntlet's own origin.

Pins are stored in `gauntlet.sqlite` under `GAUNTLET_DATA_DIR`; without it the
database is in memory and pins are lost on restart. See
[server configuration](../../apps/server/README.md#runtime-environment).

## Run history

Gauntlet records every run created through the control plane, by the
dashboard, the widget, an API token or MCP, in `gauntlet.sqlite`. A record is
written when the adapter accepts the run; requests it refuses are not
recorded. `GET /api/v1/runs` returns them newest first:

```json
{
  "runs": [{
    "targetId": "acme",
    "runId": "run-1",
    "operationId": "reset-password",
    "operationRevision": "sha256:...",
    "impact": "write",
    "dryRun": false,
    "principal": { "id": "user:anna", "displayName": "anna" },
    "source": "dashboard",
    "inputFields": ["email", "notify"],
    "state": "failed",
    "createdAt": "2026-12-18T10:00:00.000Z",
    "terminalAt": "2026-12-18T10:00:04.000Z",
    "problemType": "urn:gauntlet:problem:operation-failed"
  }],
  "nextCursor": "41"
}
```

- `principal.id` is `user:<name>`, `token:<name>`, `shared`, or `anonymous`
  while authentication is disabled. `source` is `mcp` for MCP calls,
  `api-token` for REST calls authenticated with an API token, `scheduler` for
  runs started by a [schedule](#schedules), and `dashboard`
  for every other REST call, including the widget and unauthenticated scripts.
- `inputFields` lists the top-level input field names only. Input values are
  never stored: operations take test-user e-mail addresses, names and secrets,
  and a hash would not protect such guessable values.
- `state` is the last state Gauntlet observed. It follows the run while a
  client polls it, streams its events or cancels it through Gauntlet; a run
  nobody follows after creation keeps the state the adapter first returned.
  `terminalAt` is when Gauntlet first saw a terminal state and `problemType`
  is the type of that run's Problem. All times are Gauntlet's clock.
- Retrying a create that returns an already recorded run ID, such as an
  idempotent retry, keeps the first record.

Optional query parameters filter the list: `targetId`, `operationId`, `state`
(a run state such as `failed`) and `principal` (an exact `principal.id`).
`limit` takes 1 to 100 records per page, default 50. When more records match,
the response carries `nextCursor`; pass it as `cursor` to read the next page.
An unknown parameter, a repeated parameter or an invalid value returns 400
`urn:gauntlet:problem:invalid-request`, and a database failure returns 500
`urn:gauntlet:problem:run-history-unavailable`. With authentication enabled,
every signed-in principal can read every record, like every run.

Retention is bounded by `GAUNTLET_RUN_HISTORY_MAX_RUNS` (default 10000
records) and `GAUNTLET_RUN_HISTORY_MAX_AGE_DAYS` (default 90 days). Without
`GAUNTLET_DATA_DIR` the history is in memory and lost on restart. The history
is a summary: the run's output, artifacts and follow-up actions stay in the
in-memory projection that `GET /api/v1/targets/{targetId}/runs/{runId}`
reads, which a restart still loses. See
[server configuration](../../apps/server/README.md#runtime-environment).

## MCP and static dashboard

The optional `/mcp` endpoint uses Streamable HTTP and the same services and
projection store. It has its own MCP framing, tools and Origin checks; it is
not part of `/api/v1`. See the [MCP reference](../mcp.md).

When configured, static dashboard files are served from `/`. HTML navigation
may use the SPA fallback, but `/api`, `/mcp`, `/health`, `/ready`, `/assets`
and `/widget` are reserved, including their child paths. An explicit invalid
dashboard directory fails startup; omitting it selects API-only mode.

## Widget

When enabled, the embeddable widget is served from `GAUNTLET_WIDGET_DIR`
under `/widget`; `/api/v1` gains no CORS from this. The routes are:

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/widget/loader.js` | The widget's bootstrap script; no-cache, strongly `ETag`'d, cross-origin readable. |
| `GET` | `/widget/` | The widget panel HTML; framed only by the configured target origins via `Content-Security-Policy`. |
| `GET` | `/widget/config.json` | `{ "targets": { "<id>": ["<origin>", ...] } }`, one entry per target that declares `widget.origins`. |
| `GET` | `/widget/assets/<file>` | Optional built assets; content-hashed filenames are cached immutably, others are not. |

Disabling the widget — the default — returns the `route-not-found` problem
for every `/widget` path and never reads the directory. See
[server configuration](../../apps/server/README.md#widget-routes) for headers
and cache semantics.

## Schedules

`GET /api/v1/schedules` returns the [configured schedules](../../config/README.md#schedules)
in configuration order. The list is read-only; schedules change only in the
configuration file. A scoped API token sees only schedules of targets and
operations inside its scope.

```json
{
  "schedules": [{
    "id": "nightly-reset",
    "cron": "0 3 * * *",
    "timezone": "Europe/Warsaw",
    "targetId": "billing",
    "operationId": "reset-demo-data",
    "dryRun": false,
    "enabled": true,
    "nextFireAt": "2026-12-19T02:00:00.000Z",
    "lastFire": {
      "scheduledAt": "2026-12-18T02:00:00.000Z",
      "outcome": "started",
      "runId": "run-42",
      "runState": "queued"
    }
  }]
}
```

`nextFireAt` is `null` for a disabled schedule and `lastFire` is `null` until
the first fire since the process started. `outcome` is `started`, `skipped`
(the previous fire or its run is still active), `refused` (checked before any
request to the target) or `failed` (the target rejected the run). A
non-started fire has a `reason`: `previous-fire-in-progress`,
`previous-run-active`, `operation-unavailable`,
`confirmation-not-acknowledged`, `dry-run-unsupported`, `input-invalid` or
`run-rejected`, and may carry a sanitized `problem`. The schedule's input is
never returned. Poll a started run with its `runId` through the run routes.

[Server configuration](../../apps/server/README.md) · [Command-line client](cli.md) · [Architecture](../architecture.md) · [Documentation index](../README.md)
