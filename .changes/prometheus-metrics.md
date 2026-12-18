---
type: added
units:
  gauntlet: minor
upgrade: optional
---
Gauntlet can serve Prometheus metrics for runs, targets, HTTP requests, MCP tool calls and failed sign-ins on a separate internal port.

## Upgrade

Metrics are off by default, and nothing changes until you enable them. The
metrics listener has no authentication, so never publish its port or route it
through an ingress.

#### Source and container image

Set `GAUNTLET_METRICS_ENABLED=true` to serve `GET /metrics` on a second
listener. `GAUNTLET_METRICS_PORT` defaults to `9464` and must differ from
`GAUNTLET_PORT`; `GAUNTLET_METRICS_HOST` defaults to the value of
`GAUNTLET_HOST`. An invalid value, or a port that is already in use, fails
startup. The dashboard port never serves `/metrics`.

#### Compose

Add `GAUNTLET_METRICS_ENABLED=true` to the installed `.env` (an `.env` without
the line keeps metrics off) and run `./gauntlet up -d --wait`. The port is not
published to the host: scrape `http://gauntlet:9464/metrics` from a trusted
Prometheus container attached to the external `gauntlet` network.

#### Helm

The chart has a new top-level `metrics` value, off by default. Set
`metrics.enabled: true` to add the container port and a separate ClusterIP
Service named `<release>-metrics` on `metrics.port` (default `9464`). Optionally
set `metrics.scrapeAnnotations: true` for `prometheus.io/*` Pod annotations, or
`metrics.serviceMonitor.enabled: true` for a Prometheus Operator
`ServiceMonitor`, which needs the `monitoring.coreos.com/v1` CRDs. With
`networkPolicy.enabled: true`, list the scraper under
`metrics.networkPolicyPeers`, or Prometheus cannot reach the port.
`extraEnv` can no longer set `GAUNTLET_METRICS_ENABLED`,
`GAUNTLET_METRICS_HOST` or `GAUNTLET_METRICS_PORT`; use the `metrics` value.
