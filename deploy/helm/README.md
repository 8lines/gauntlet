# Gauntlet Helm deployment

The supported Kubernetes distribution is the OCI Helm chart in
[`gauntlet`](gauntlet). Install one release for one coherent,
non-production environment. The chart does not discover workloads or request a
Kubernetes API token: every adapter origin is explicit in environment values.

Maintainers can create the normalized release artifact with
`node deploy/helm/package-chart.mjs --destination /absolute/private/output`.
The packager uses pinned Helm 4.0.4, refuses to overwrite an existing artifact,
and reports its SHA-256 digest. Publish that reviewed artifact to
`oci://ghcr.io/8lines/charts/gauntlet`; operators consume it by exact chart
version as shown below.

## Safety boundary

Authentication is off by default: with `config.auth` unset, anyone who can
reach the Service can use the dashboard, and with the default
`networkPolicy.enabled: false` that is every Pod in the cluster. The install
NOTES print a warning in that case. Password authentication
(`config.auth.mode: password`) identifies testers, and the chart requires it
for every Ingress class except `tailscale`. A private address, VPN, TLS
certificate, Ingress, or NetworkPolicy is not authentication or authorization.
Give access only to trusted testers through an independently administered
private boundary, with password authentication or an authenticating reverse
proxy (for example basic authentication or SSO) in front of the dashboard, and
keep every adapter API off public routes. The chart and image are public; that
does not make a public deployment safe.

The control plane checks declared environment metadata, but metadata cannot
prove the physical environment. Gauntlet and every application adapter must
be disabled independently in production. There is deliberately no production
bypass switch. An operator must review target origins, image identity, namespace,
Ingress, and policy selectors before every installation or upgrade.

## Prerequisites

- a pre-existing namespace dedicated to the selected development, test, UAT, or
  staging environment (this guide uses `acme-staging`);
- Helm 4.0.4 and a compatible `kubectl` context pointing at that environment;
- a published Gauntlet image and an explicit version tag or immutable digest;
- any selected Ingress controller, DNS, certificate, VPN, and NetworkPolicy-capable
  CNI installed and operated outside this chart; and
- application adapters already enabled only in this non-production environment.

The OCI chart and the `ghcr.io/8lines/gauntlet` image are public, so neither
Helm nor the cluster needs registry credentials to pull them. If the cluster
must pull through an authenticated registry mirror instead, provision a
separate imagePullSecret through the platform's approved secret manager and
list it in the optional `imagePullSecrets` value (empty by default). The chart
neither creates nor accepts registry passwords; never place a secret in a
command argument, values file, rendered manifest, or source control.

## Complete environment values

Create a reviewed `values.acme-staging.yaml`. This is a complete values file,
not an overlay; keep one complete file per environment and protect changes with
normal code review. The example uses the exact `0.3.0` application tag: stable tags are versioned; only digests are immutable. For digest pinning, set `tag` to
an empty string and set `digest` to the reviewed `sha256:...` value.

<!-- gauntlet:environment-values -->
```yaml
replicaCount: 1

image:
  repository: ghcr.io/8lines/gauntlet
  tag: "0.3.0"
  digest: ""
  pullPolicy: IfNotPresent
imagePullSecrets: []

config:
  version: 1
  instance:
    name: acme-staging
    environment:
      name: staging
      kind: staging
  targets:
    - id: organizations
      label: Organizations staging
      adapterUrl: http://organizations.acme-staging.svc.cluster.local:8080
      expectedEnvironment:
        name: staging
        kind: staging
      tags:
        - symfony

service:
  type: ClusterIP
  port: 8080

ingress:
  enabled: false
  className: ""
  reviewedPrivateClass: ""
  annotations: {}
  hosts: []
  tls: []

networkPolicy:
  enabled: false
  dns:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: kube-system
    podSelector:
      matchLabels:
        k8s-app: kube-dns
  ingressPeers: []
  egressRules: []

resources:
  requests:
    cpu: "50m"
    memory: 64Mi
  limits:
    cpu: "500m"
    memory: 256Mi

persistence:
  enabled: false
  size: 1Gi
  storageClass: ""
  existingClaim: ""

podAnnotations: {}
podLabels: {}
nodeSelector: {}
tolerations: []
affinity: {}
```

`adapterUrl` is an internal origin, never a browser URL. Do not put credentials,
paths, queries, or fragments in a target. Confirm target reachability from the
Gauntlet network boundary before installation; the chart never infers network
rules from URLs.

`config.schedules` passes through to the rendered configuration file
unchanged; see [schedules](../../config/README.md#schedules). The chart runs
one replica, which is also the only supported layout for schedules of
operations that take no idempotency key.

`config.widget` and each target's `config.targets[].widget.origins` pass
through to the rendered configuration file unchanged. `config.widget.enabled`
defaults to `false`, and every target origin must be an exact canonical
HTTP(S) origin (no wildcard, credentials, path, trailing slash, uppercase
host, or default port — `https://shop.example:443` is rejected in favor of
`https://shop.example`); the chart schema rejects an invalid value the same
way it rejects any other malformed target field, except the default-port
case, which the schema cannot express and which only fails at server startup
with `invalid-document`. See
[widget configuration](../../config/README.md#widget) for the full contract.
Enabling `config.widget.enabled` also requires an `image` that ships the
widget build at `GAUNTLET_WIDGET_DIR`; an image without it fails startup the
same way a missing `GAUNTLET_WIDGET_DIR` does.

## Base path, authentication secret and extra environment

These values are optional and default to the behaviour of earlier charts.

- `basePath` (default `""`) serves Gauntlet below a URL path prefix such as
  `/tester`, for a host shared with other applications. The chart passes it as
  `GAUNTLET_BASE_PATH`; the reverse proxy or Ingress must forward the prefix
  unchanged (do not strip it), for example an Ingress path `/tester` with
  `pathType: Prefix`. The dashboard, `/api/v1`, `/widget`, `/mcp` and sign-in
  are then served only below the prefix; the startup, readiness and liveness
  probes keep calling `/ready` and `/health` at the root, which stay available.
  See [base path](../../apps/server/README.md#base-path).
- `auth.existingSecret` (default `""`) names a Secret in the release namespace
  with the key `GAUNTLET_AUTH_SECRET`; the chart reads it through
  `secretKeyRef` and never renders the secret itself. Password authentication
  is configured under `config.auth` (see
  [authentication](../../docs/deployment/authentication.md)); a render with
  `config.auth.mode: password` fails unless `auth.existingSecret`, an
  `extraEnv` entry named `GAUNTLET_AUTH_SECRET` or an `envFrom` source can
  supply the secret. Create the Secret through the platform's approved secret
  manager, never from a values file or command argument.
- `extraEnv` (default `[]`) adds container environment variables with a
  literal `value` or a `valueFrom` reference (`secretKeyRef`,
  `configMapKeyRef`, `fieldRef` or `resourceFieldRef`). Names must be unique,
  and the variables the chart sets itself (`GAUNTLET_HOST`, `GAUNTLET_PORT`,
  `GAUNTLET_CONFIG_FILE`, `GAUNTLET_MCP_ENABLED`,
  `GAUNTLET_MCP_ALLOWED_ORIGINS_JSON`, `GAUNTLET_DATA_DIR`,
  `GAUNTLET_BASE_PATH`) and the legacy configuration variables are rejected.
- `envFrom` (default `[]`) imports every key of a Secret (`secretRef`) or
  ConfigMap (`configMapRef`), with an optional `prefix`. Variables set through
  `env`, including the chart's own, take precedence over `envFrom`.
- Run notifications are configured under `config.notifications`, which names
  the variables holding each webhook URL and secret. Supply them with
  `extraEnv` entries that use `secretKeyRef`, or with `envFrom`, for example
  `{name: GAUNTLET_WEBHOOK_QA_CHAT_URL, valueFrom: {secretKeyRef: {name:
  gauntlet-webhooks, key: qa-chat-url}}}`. With `networkPolicy.enabled`, egress
  rules select in-cluster peers only, so an external receiver such as Slack is
  blocked; post to an in-cluster relay instead. See
  [run notifications](../../docs/reference/webhooks.md).

For example, these additions to the environment values serve Gauntlet with
password sign-in behind a shared host's Ingress at `https://qa.example/tester`:

<!-- gauntlet:base-path-values -->
```yaml
basePath: /tester
auth:
  existingSecret: gauntlet-auth
config:
  # instance and targets as above
  auth:
    mode: password
    publicUrl: https://qa.example
    password:
      shared:
        hash: "scrypt$16384$8$1$..."
ingress:
  enabled: true
  className: traefik
  reviewedPrivateClass: traefik
  annotations: {}
  hosts:
    - host: qa.example
      paths:
        - path: /tester
          pathType: Prefix
  tls: []
```

## Registry access and first installation

The chart is public, so `helm pull` needs no `helm registry login`. When you
pull through an authenticated mirror, log in by standard input so the token is
never an argument (`--password-stdin`).

Pull the exact `0.3.0` chart to a local immutable input, render that same archive
for review, and install that same archive. Do not install directly from an OCI
URL after previewing a different input. The namespace must already exist.

<!-- gauntlet:pull-render-install -->
```sh
helm pull oci://ghcr.io/8lines/charts/gauntlet --version 0.3.0 --destination .
helm template gauntlet ./gauntlet-0.3.0.tgz \
  --namespace acme-staging \
  -f values.acme-staging.yaml > rendered.yaml
helm upgrade --install gauntlet ./gauntlet-0.3.0.tgz \
  --namespace acme-staging \
  -f values.acme-staging.yaml \
  --reset-values \
  --wait \
  --timeout 5m
```

Review `rendered.yaml` before the install. In particular, check the namespace,
image, target origins, absence or exact shape of Ingress, and every policy peer.
`--reset-values` makes the reviewed environment file authoritative instead of
silently retaining settings from an older release.

## Private access

With Ingress disabled, use a loopback-only port-forward from a tester workstation:

<!-- gauntlet:private-access -->
```sh
kubectl --namespace acme-staging port-forward --address 127.0.0.1 service/gauntlet 8080:8080
```

While it runs, the dashboard is available only at `http://127.0.0.1:8080` on
that workstation. Never change the bind address to a wildcard. If persistent
private access is required, use one reviewed overlay from
[`examples`](examples/README.md) and keep the Service as `ClusterIP`.

## Configuration and rollout

The values file is the source of truth for instance and target configuration.
The chart stores it in a ConfigMap and adds `checksum/config` to the Pod template,
so a changed configuration causes a replacement rollout. The Deployment always
uses one replica and `Recreate`; configuration and image changes therefore have
an expected interruption.

Run coordination and history are process-local and in-memory, whether or not
persistence is enabled. There is no PodDisruptionBudget. Do not scale this
Deployment: `replicaCount` must stay `1` because multiple independent replicas
cannot preserve execution ownership, cancellation, or event-stream guarantees,
and the persistent volume is `ReadWriteOnce`. A restart, rollout, reschedule,
rollback, or uninstall loses current runs and history.

## Persistence

Gauntlet keeps pinned operations (the operations each user pins per target) in
a small SQLite database. With the default `persistence.enabled: false` the
database is in memory: pins are lost whenever the Pod is replaced, and the
server logs a `GAUNTLET_DATA_EPHEMERAL` warning at startup.

Set `persistence.enabled: true` to keep pins across restarts and rollouts. The
chart then mounts a `ReadWriteOnce` PersistentVolumeClaim at `/var/lib/gauntlet`
and sets `GAUNTLET_DATA_DIR=/var/lib/gauntlet`, where the server keeps
`gauntlet.sqlite`. The root filesystem stays read-only; the Pod's `fsGroup`
(`1000`) makes the volume writable for the non-root `node` user. The chart
always uses the `Recreate` strategy, so the old Pod releases the volume before
the new Pod mounts it.

- `persistence.size` is the requested capacity of the chart-managed claim
  (default `1Gi`; a binary or decimal Kubernetes quantity such as `5Gi`).
- `persistence.storageClass` names the StorageClass of the chart-managed claim.
  The default empty string omits `storageClassName`, so the cluster default
  StorageClass applies.
- `persistence.existingClaim` mounts a pre-provisioned `ReadWriteOnce` claim in
  the release namespace instead of creating one; `size` and `storageClass` are
  then ignored. Helm never deletes an existing claim.

Only pins are stored on the volume; it holds no credentials. Back it up with the
platform's normal volume snapshot tooling if pins must survive volume loss.

## Status, readiness, and logs

Inspect the Helm release, controller state, selected Pod, and bounded recent
logs:

<!-- gauntlet:observe -->
```sh
helm status gauntlet --namespace acme-staging
kubectl --namespace acme-staging get deployment/gauntlet
kubectl --namespace acme-staging get pods -l app.kubernetes.io/instance=gauntlet
kubectl --namespace acme-staging logs deployment/gauntlet --all-containers=true --tail=200
```

The startup and readiness probes call `/ready`; the liveness probe calls
`/health`. After the Pod is Ready, use the private access path to inspect
`/api/v1/targets`. Every expected target must be present, report the intended
environment, and complete discovery without a reachability error before testers
execute operations.

## Upgrade and preview

First save the currently effective non-secret values. Pull the exact candidate
chart version and render that same local archive with the complete environment
file:

<!-- gauntlet:backup-preview -->
```sh
helm get values gauntlet --namespace acme-staging --all > values.before-upgrade.yaml
helm pull oci://ghcr.io/8lines/charts/gauntlet --version 0.3.0 --destination .
helm template gauntlet ./gauntlet-0.3.0.tgz \
  --namespace acme-staging \
  -f values.acme-staging.yaml > rendered.upgrade.yaml
```

Compare the rendered candidate with the live release and review image identity,
configuration, Ingress, and NetworkPolicy changes. Values backups may disclose
internal topology; store and delete them according to project policy.

Apply exactly the reviewed local archive:

<!-- gauntlet:upgrade -->
```sh
helm upgrade gauntlet ./gauntlet-0.3.0.tgz \
  --namespace acme-staging \
  -f values.acme-staging.yaml \
  --reset-values \
  --wait \
  --timeout 5m
```

Repeat the status, readiness, target-state, and log checks after the rollout.

## Rollback

List release history and choose the exact rollback revision after reviewing its
chart and values. Revision `3` below is an explicit example, never a placeholder
to copy without checking history.

<!-- gauntlet:rollback -->
```sh
helm history gauntlet --namespace acme-staging
helm rollback gauntlet 3 --namespace acme-staging --wait --timeout 5m
```

A rollback replaces the Pod but does not restore process-local run history or
roll back pins stored on a persistent volume. It also does not recreate or roll back external image secrets, controllers,
certificates, DNS, adapter deployments, ACLs, or other environment infrastructure.
Verify readiness and all target state again.

## Uninstall and data loss

Export anything needed for diagnosis before removal. Uninstalling removes the
release-managed Deployment, Service, ConfigMap, Ingress, NetworkPolicy, and
chart-managed PersistentVolumeClaim; whether the bound volume and its pins are
deleted follows the StorageClass reclaim policy. It does not delete the
namespace, any imagePullSecret you provisioned, or a claim referenced by
`persistence.existingClaim`. Use `existingClaim` when pins must outlive the
release.

<!-- gauntlet:uninstall -->
```sh
helm uninstall gauntlet --namespace acme-staging --wait
```

Uninstall permanently discards all process-local runs and event history. The
same loss already occurs whenever the single Pod is replaced. The command does
not disable adapters; application owners must manage their independent
non-production enablement.

## Ingress and NetworkPolicy limits

[`examples/private-alb-values.yaml`](examples/private-alb-values.yaml) and
[`examples/tailscale-values.yaml`](examples/tailscale-values.yaml) are narrow
Ingress overlays, not complete environment values. The chart does not install an
Ingress controller, issue a certificate, configure DNS, or configure upstream
firewalls. For Tailscale, separately audit the operator and Tailscale ACL; Funnel
is forbidden because it creates public exposure. ALB mode requires an internal,
IP-target ALB and canonical bounded RFC1918 source CIDRs, but those annotations
still require infrastructure review. The ALB example terminates TLS on an
HTTPS-only listener with an ACM certificate and enables password authentication.

The chart can only check the `tailscale` and `alb` classes. Any other
`ingress.className` (for example `nginx`, `traefik` or `gce`) fails to render
unless `ingress.reviewedPrivateClass` is set to exactly the same class name,
which records that an operator reviewed the class and its controller as
private. The value defaults to `""`, applies even while the Ingress is
disabled, and has no wildcard. Separately, an enabled Ingress of any class
except `tailscale` fails to render unless `config.auth.mode: password` is set,
because a load balancer or reverse proxy route reaches beyond the cluster.

[`examples/acme-network-policy-values.yaml`](examples/acme-network-policy-values.yaml)
shows strict selector-only ingress and egress. Enable it only with a CNI that
actually enforces Kubernetes NetworkPolicy. NetworkPolicies are additive, so
another policy can allow more traffic, and network isolation is not authentication.
The chart adds no rule from an adapter URL: configure exact combined namespace
and Pod selectors and exact ports for each adapter.

The selector-only v0.1 policy cannot safely admit ALB data-plane sources. The
chart rejects ALB Ingress together with this NetworkPolicy; do not broaden a peer
or add an empty selector to work around that boundary. For Tailscale, select the
data-plane proxy Pods rather than the operator control-plane Pod. Verify CNI
enforcement, DNS labels, Ingress-controller labels, every target, and any other
additive policies in the real cluster.

## Migrating from the legacy manifests

The former static manifests are retired. Follow the bounded handoff in the
[`legacy Kubernetes migration`](../kubernetes/README.md) before installing the
supported OCI chart. Helm does not adopt the old objects; preserve the current
image and configuration, render the exact chart, and schedule downtime for the
single-replica `Recreate` transition.

## Prometheus metrics

Set `metrics.enabled: true` to serve `GET /metrics` on container port
`metrics.port` (default `9464`, never `8080`), exposed by a separate ClusterIP
Service named `<release>-metrics`. The main Service and the ingress never carry
it, and the port has no authentication.

- `metrics.scrapeAnnotations: true` adds the `prometheus.io/scrape`, `port`
  and `path` Pod annotations.
- `metrics.serviceMonitor.enabled: true` renders a Prometheus Operator
  `ServiceMonitor` (it needs the `monitoring.coreos.com/v1` CRDs), scraped every
  `metrics.serviceMonitor.interval` (default `30s`), with the extra
  `metrics.serviceMonitor.labels` your Prometheus selects on.
- `metrics.networkPolicyPeers` takes the same peer shape as
  `networkPolicy.ingressPeers`.

With `networkPolicy.enabled`, only `metrics.networkPolicyPeers` reach the
metrics port; `networkPolicy.ingressPeers` still reach only port `8080`. See
[metrics](../../apps/server/README.md#metrics) for the metric names.

## MCP access for AI clients

Set `mcp.enabled: true` in the environment values file and upgrade the release
through the procedure above. The endpoint is `/mcp` (or `<basePath>/mcp` with a
`basePath`) on the same private Service and ingress as the dashboard. `mcp.allowedOrigins` defaults to `[]`; configure
exact HTTP(S) origins only for clients that send an Origin header. These
settings do not change the private access boundary. See
[MCP setup, tools and limits](../../docs/mcp.md).

[Documentation index](../../docs/README.md)
