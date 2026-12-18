# Gauntlet server

`@8lines/gauntlet-server` is the Fastify control plane. It loads one
non-production instance configuration, exposes the dashboard-facing API, and
calls only explicitly configured Adapter v1 origins. Its opt-in `/mcp` endpoint
lets AI clients use those same capabilities and run projections. See the
[MCP setup and tool reference](../../docs/mcp.md). Application-specific
handlers live behind adapters in the consuming applications, not in this
process.

## Build and run

From the repository root, install and build the server with:

```sh
pnpm install --frozen-lockfile
pnpm --filter @8lines/gauntlet-server... build
```

The workspace build places the executable in `apps/server/dist`. From
`apps/server`, run it as:

```sh
GAUNTLET_CONFIG_FILE=../../config/fixtures/config.valid.yaml \
GAUNTLET_HOST=127.0.0.1 \
GAUNTLET_PORT=8080 \
node dist/main.js
```

The fixture file above contains example private hostnames; it starts the server
but does not start those applications. For an online sample target and dashboard,
use the [local demo](../../docs/local-development.md#run-the-local-demo).

The process validates and owns the complete configuration before it constructs
the HTTP application. It then validates the listen address and opens the
listener. A configuration or listen failure therefore cannot leave a partially
configured listener running. Startup writes only a generic failure message to
stderr; configuration errors use bounded, code-only diagnostics.

## Runtime environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `GAUNTLET_CONFIG_FILE` | `/etc/gauntlet/config.yaml` | Lowercase `.yaml`, `.yml`, or `.json` v1 configuration file. See [`../../config/README.md`](../../config/README.md) for the full source and migration contract. |
| `GAUNTLET_HOST` | `0.0.0.0` | Listener host. Bind or publish it only on loopback, VPN, Tailscale, or another trusted private interface. |
| `GAUNTLET_PORT` | `8080` | Integer listener port from 1 through 65535. |
| `GAUNTLET_MCP_ENABLED` | `false` | Exact `true` enables Streamable HTTP at `/mcp`; invalid boolean strings fail startup. |
| `GAUNTLET_MCP_ALLOWED_ORIGINS_JSON` | `[]` | Exact HTTP(S) Origin allow-list. Requests without Origin are allowed; other origins receive 403. |
| `GAUNTLET_DASHBOARD_DIR` | unset | Directory containing a built, regular `index.html` file. Only an unset variable enables API-only mode; an explicit invalid directory fails startup. |
| `GAUNTLET_WIDGET_DIR` | unset | Directory containing a built, regular `index.html`, `loader.js` and optional `assets/`. Read at startup; required when `widget.enabled` is `true` in the v1 configuration, otherwise ignored. |
| `GAUNTLET_AUTH_SECRET` | unset | Signing secret for sessions and tokens, hex or base64url, at least 32 bytes. Required when `auth.mode` in the v1 configuration is not `none`, otherwise ignored. Generate one with `node dist/auth-cli.js generate-secret`; rotating it signs everyone out. |
| `GAUNTLET_BASE_PATH` | unset | URL path prefix every route is served under, such as `/tester`; overrides the configuration's `basePath` when set to a non-empty value. An invalid value fails startup. Unset or empty uses `basePath` from the configuration, whose default `""` serves at the root. See [base path](#base-path). |
| `GAUNTLET_ALLOWED_HOSTS` | unset | Comma-separated host names, IP addresses (IPv6 in brackets) or `host:port` entries, matched case-insensitively, that a request's `Host` header must match; an entry without a port matches any port. Loopback names (`localhost`, `127.0.0.1`, `[::1]`) and the host of `auth.publicUrl` are always allowed. Any other Host receives `421` with the `host-not-allowed` problem, except `/health` and `/ready`, which stay open for probes. Protects against DNS rebinding. A malformed entry, an empty entry or a wildcard fails startup. Unset or blank accepts any Host. |
| `GAUNTLET_METRICS_ENABLED` | `false` | Exact `true` serves Prometheus metrics at `GET /metrics` on a separate listener; invalid boolean strings fail startup. See [metrics](#metrics). |
| `GAUNTLET_METRICS_HOST` | `GAUNTLET_HOST` | Metrics listener host. Read only when metrics are enabled. |
| `GAUNTLET_METRICS_PORT` | `9464` | Integer metrics listener port from 1 through 65535, different from `GAUNTLET_PORT`. Read only when metrics are enabled; a port in use fails startup. |
| `GAUNTLET_DATA_DIR` | unset | Existing, writable directory for Gauntlet's SQLite database, `gauntlet.sqlite`, which stores pinned operations and the [run history](../../docs/reference/control-plane-api.md#run-history). A missing or read-only directory fails startup. Unset keeps the database in memory: pins and run history are lost on restart and startup emits a `GAUNTLET_DATA_EPHEMERAL` warning. |
| `GAUNTLET_RUN_HISTORY_MAX_RUNS` | `10000` | Positive integer: the run history keeps at most this many of the newest runs; older records are deleted when a run is recorded. An invalid value fails startup. |
| `GAUNTLET_RUN_HISTORY_MAX_AGE_DAYS` | `90` | Positive integer: run history records older than this many days are no longer listed and are deleted when the next run is recorded. An invalid value fails startup. |

Environment values are read as direct process-owned string values. Invalid or
hostile values fail with generic diagnostics and are not reflected back to the
caller. Configuration is not reloaded: change it and restart the process.

## Base path

Set `GAUNTLET_BASE_PATH` (or `basePath` in the
[configuration](../../config/README.md#base-path)) to serve Gauntlet below a
path prefix, for example `/tester` on a host shared with other applications.
The reverse proxy forwards requests with the prefix included; it must not strip
it. With `GAUNTLET_BASE_PATH=/tester`:

| Request | Answer |
| --- | --- |
| `/tester/`, `/tester/t/...` | The dashboard. Its `index.html` carries `<base href="/tester/">` and `<meta name="gauntlet-base-path" content="/tester">`, so the same build works under any prefix. |
| `/tester/api/v1/*`, `/tester/widget/*`, `/tester/mcp` | The REST API, the widget routes and the MCP endpoint. |
| `/tester` | `308` redirect to `/tester/`, keeping the query. |
| `/health`, `/ready`, `/tester/health`, `/tester/ready` | Liveness and readiness, at the root for probes and below the prefix. |
| Anything else, such as `/api/v1/targets` | `404` with the `route-not-found` problem. |

In password mode the session cookie is sent with `Path=/tester`, so it never
reaches another application on the host; `auth.publicUrl` stays the origin and
Origin checks are unchanged. A widget loader included from
`https://host/tester/widget/loader.js` opens its panel at
`https://host/tester/widget/`.

## Widget routes

When the v1 configuration's `widget.enabled` is `true`, `GAUNTLET_WIDGET_DIR`
must point at a directory with a regular `index.html` and `loader.js`
(`assets/` is optional); an invalid or missing directory fails startup with
"Widget files are missing". When the widget is disabled — the default —
every `/widget` path returns the `route-not-found` problem and the directory
is never read.

| Method | Route | Response | Cache | Notes |
| --- | --- | --- | --- | --- |
| `GET` | `/widget/loader.js` | `text/javascript; charset=utf-8` | `no-cache`, strong `ETag` | `Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`; no CORS headers. |
| `GET` | `/widget/` | `text/html; charset=utf-8` | `no-cache`, strong `ETag` | The [document policy](#security-headers) with `frame-ancestors <configured target origins>` (or `'none'` when no target declares `widget.origins`). |
| `GET` | `/widget/config.json` | `application/json; charset=utf-8` | `no-cache` | `{ "targets": { "<id>": ["<origin>", ...] } }`, one entry per target with `widget.origins`. |
| `GET` | `/widget/assets/<file>` | as served | `public, max-age=31536000, immutable` for content-hashed filenames (`name-<hash>.ext`), otherwise `no-cache` | 404 when `assets/` is absent or the file is missing. |

Only an exact `If-None-Match` match returns `304`; anything else, including a
weak comparator or a stale value, re-sends the full body. Unknown widget
paths and non-`GET` methods never reach the panel or the dashboard SPA
fallback. The dashboard's own HTML responses always send the
[document policy](#security-headers) with `frame-ancestors 'none'`; only the
widget panel may be framed, and only by the origins its targets configure.

## Security headers

Every response, including probes, problems, the MCP endpoint and event
streams, carries `X-Content-Type-Options: nosniff` and
`Referrer-Policy: no-referrer`. HTML responses (the dashboard and the widget
panel) also send:

```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors <policy>
```

The built pages load only their own hashed scripts, styles and fonts and call
only their own origin; styles allow `'unsafe-inline'` because the dialog scroll
lock adds a `<style>` element at runtime.

Unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) on `/api` and `/mcp` are
refused with `403` and the `cross-site-request` problem (a JSON-RPC error on
`/mcp`) when the request has `Sec-Fetch-Site: cross-site`, or an `Origin` whose
host and port match neither the request's `Host`, an entry of
`GAUNTLET_ALLOWED_HOSTS`, nor `auth.publicUrl`. This applies with
authentication off too. Requests without `Origin`, such as `curl` or API
clients, requests with an `Authorization` header and origins in
`GAUNTLET_MCP_ALLOWED_ORIGINS_JSON` (on `/mcp`) are not affected.

A client has 120 seconds to send a complete request, headers and body;
slower requests receive `408`. Responses, such as run event streams, may last
longer.

## Preflight check

`node dist/check-cli.js` loads the configuration exactly as the server does
(`GAUNTLET_CONFIG_FILE` and the `GAUNTLET_*` environment) without opening a
listener, and reports hardening problems. In the container image run it as
`docker compose exec gauntlet node dist/check-cli.js` or
`kubectl exec deploy/<deployment> -- node dist/check-cli.js`.

```sh
node dist/check-cli.js [--json] [--strict] [--probe]
```

| Flag | Effect |
| --- | --- |
| `--json` | Prints `{ "checks": [...], "summary": { "errors": n, "warnings": n } }`; each check has `id`, `severity` (`error`, `warning` or `info`), `message` and `docs`. |
| `--strict` | Exits `1` on warnings too. |
| `--probe` | Resolves adapter host names through DNS, and requests the adapter health and manifest routes (canonical, duplicate-slash and `%5F`-encoded variants) on every target's `publicUrl`, without credentials or redirects and with a 5 second timeout. |

It exits `0` without errors, `1` with at least one error (or warning with
`--strict`), and `2` on a usage error or a configuration the server would
refuse (reported as `config-invalid`). Secret values are never printed. The
checks are `config-invalid`, `environment-name-ambiguous`, `auth-disabled`,
`auth-secret-weak`, `auth-public-url-plaintext`, `mcp-without-auth`,
`mcp-token-unscoped`, `mcp-origin-wildcard`, `allowed-hosts-unset`, `metrics-listener-unauthenticated`,
`adapter-public-address`,
`adapter-on-public-origin` and, with `--probe`, `adapter-reachable-publicly`.

## Metrics

With `GAUNTLET_METRICS_ENABLED=true`, Gauntlet opens a second listener on
`GAUNTLET_METRICS_HOST:GAUNTLET_METRICS_PORT` (default port `9464`) that
answers only `GET /metrics`, in the Prometheus text exposition format 0.0.4.
The dashboard listener never serves `/metrics`, and the base path does not
apply to it. The metrics listener has no authentication, whatever `auth.mode`
says: keep its port off every ingress and load balancer, and let only the
Prometheus scraper reach it. See the
[hardening guide](../../docs/safety/hardening.md#metrics).

| Metric | Type | Labels |
| --- | --- | --- |
| `gauntlet_runs_created_total` | counter | `target`, `operation` |
| `gauntlet_runs_completed_total` | counter | `target`, `operation`, `state` (terminal run state) |
| `gauntlet_run_duration_seconds` | histogram | `target`, `operation`; from the run's `createdAt` to `completedAt` |
| `gauntlet_runs_in_flight` | gauge | `target`; runs last seen `queued` or `running` |
| `gauntlet_target_state` | gauge | `target`, `state` (`online`, `degraded`, `incompatible`, `offline`, `unknown`); `1` for the current state |
| `gauntlet_http_requests_total` | counter | `route` (the route template, or `unmatched`), `status` |
| `gauntlet_mcp_tool_calls_total` | counter | `tool`, `outcome` (`ok` or `error`) |
| `gauntlet_login_failures_total` | counter | `reason` (`invalid_credentials` or `rate_limited`) |

Labels hold only configured target IDs, operation IDs from the adapter's
manifest, route templates and fixed values; never run IDs, principals or raw
paths. Each metric keeps at most 1000 label combinations and drops new ones
past that. Run metrics count what this Gauntlet process observed: a run that
nobody polls after creation stays in flight, and counters restart with the
process. Every scrape reads target state like the dashboard does, so an
adapter is asked for its health and manifest at most once per scrape and
5 second window, and a scrape waits for an unreachable adapter's 10 second
timeout.

## Liveness and readiness

Both routes also answer below a [base path](#base-path), and always at the root.

- `GET /health` returns `{ "status": "ok" }`. It is process liveness and does
  not call or probe any configured target.
- `GET /ready` returns `{ "status": "ready" }`. A reachable listener implies
  configuration validation and Fastify initialization (`app.ready()`) already
  completed. It does not assert that every target is currently healthy.

Target discovery and compatibility are reported per target. An unavailable,
malformed, or environment-mismatched adapter does not change `/health` or
`/ready` and does not restart the control plane.

## Deployment boundary

Run the release container as its non-root user and mount
`/etc/gauntlet/config.yaml` read-only. The dashboard and API have no built-in
authentication in v0.1, so the listener must remain behind a trusted
private network boundary. Configure `adapterUrl` values as private
server-to-server origins; do not publish adapter routes or their ports to the
public Internet.

The server does not discover containers, namespaces, services, routes, SQL,
commands, topics, or arbitrary URLs. It receives no Docker socket, Kubernetes
service-account token, RBAC, or cluster-discovery privileges.

[Documentation index](../../docs/README.md)
