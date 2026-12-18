# Security hardening guide

Gauntlet is built to make application state easy to change. Anyone who can
reach a Gauntlet instance or an application adapter can run every operation
that application registered, including operations that change data or open a
browser session as a test user. Securing Gauntlet means keeping both of those
doors closed to everyone except your team, and keeping them shut completely in
production.

This guide is the practical checklist. The rules behind it are in the
[non-production boundary](non-production-boundary.md), and the latest review
of the code is in the [security audit](security-audit-2026-11.md).

## The short version

1. Run Gauntlet and adapters only in development, test, QA, staging, UAT,
   preview or sandbox environments. Never enable an adapter in production.
2. Keep the Gauntlet dashboard on loopback or a private network, reached
   through a VPN, Tailscale, a private ingress or an authenticating proxy.
3. Turn on [password authentication](../deployment/authentication.md), even
   on a private network.
4. Set `GAUNTLET_ALLOWED_HOSTS` to the host names your team uses.
5. Keep every adapter route (`/_gauntlet/v1`) internal, and deny it on every
   public ingress of every application.
6. Run the [preflight check](#preflight-check) after every installation and
   upgrade, and in CI.

## What Gauntlet checks for you

Gauntlet has several automatic guards. None of them proves where a process
really runs, so they back up your deployment review rather than replace it.

| Guard | Where | What it stops |
| --- | --- | --- |
| Production name check | Every SDK and the server | Refuses an environment name such as `prod`, `prd`, `production`, `live`, `prod1`, `live01` or `acme-prd-eu`, and any kind outside `development`, `test`, `qa`, `staging`, `uat`, `preview` and `sandbox`. |
| Runtime production signal | Every official SDK | Keeps an enabled adapter disabled when the platform says it runs in production. See [production signals](#production-signals). |
| Environment matching | Server | Stops discovery and runs when an adapter's environment differs from the target's `expectedEnvironment`. |
| Disabled by default | Every SDK | An adapter answers `503` on every route, under every mount path, unless it is explicitly enabled. |
| Preflight check | Server image, `node dist/check-cli.js` | Reports risky configuration before you start or expose Gauntlet. See [preflight check](#preflight-check). |
| Start gate | Compose wrapper, `./gauntlet` | Refuses to start on a wildcard or public bind address, or with a short signing secret. |
| Render guards | Helm chart | Refuses an Ingress without password authentication (except Tailscale), an unreviewed ingress class, Tailscale Funnel, and an internet-facing ALB. |
| Cross-site and host checks | Server | Refuses cross-site `POST`, `PUT`, `PATCH` and `DELETE` requests in every authentication mode, and unknown `Host` headers when `GAUNTLET_ALLOWED_HOSTS` is set. |

### Production signals

When an adapter is enabled, every official SDK (TypeScript, Next.js, Symfony,
Spring Boot) checks the process environment before it serves anything. If one
of these rules matches, the adapter stays disabled, answers `503` and logs one
error naming the variable:

| Variable | Production when |
| --- | --- |
| `VERCEL_ENV` | equals `production` |
| `CONTEXT` | equals `production` and `NETLIFY` equals `true` |
| `ENVIRONMENT`, `DEPLOY_ENV`, `DEPLOYMENT_ENVIRONMENT` | looks like a production name (`prod`, `prd`, `production`, `live`, with an optional number) |
| `RAILWAY_ENVIRONMENT`, `RAILWAY_ENVIRONMENT_NAME` | looks like a production name |
| Active Spring profile (Spring Boot only) | looks like a production name, for example `prod` |

`NODE_ENV=production` and `APP_ENV=prod` are not signals: Next.js, Symfony and
most Node.js staging deployments set them too. There is no option to turn the
production signal check off. If it fires in an environment that is not
production, fix the variable rather than the guard.

The rules are shared by every SDK through
[`production-guard-vectors.json`](../../packages/protocol/fixtures/v1/production-guard-vectors.json).

If your platform has a reliable production marker that is not listed, make it
part of your own enablement rule, for example
`enabled: process.env.GAUNTLET_ENABLED === "true" && process.env.MY_STAGE !== "production"`.

## Preflight check

The Gauntlet image contains a command that reads the configuration exactly as
the server does, without starting it, and reports problems:

```sh
node dist/check-cli.js            # configuration checks
node dist/check-cli.js --probe    # also resolves adapter hosts and probes public URLs
node dist/check-cli.js --strict   # fails on warnings too
node dist/check-cli.js --json     # machine-readable report
```

It exits `0` when there are no errors, `1` when there is at least one error
(or a warning with `--strict`), and `2` on a usage error or a configuration the
server would refuse. It never prints secret values.

| Distribution | How to run it |
| --- | --- |
| Compose | `./gauntlet check`, which adds host-side checks of `.env`. Add `--probe` or `--strict` as needed. |
| Helm | `kubectl exec deploy/<deployment> -- node dist/check-cli.js --probe` |
| Source | `node dist/check-cli.js` in `apps/server` after `pnpm build` |

With `--probe`, the command requests the adapter health and manifest routes,
including duplicate-slash and percent-encoded variants, on every target's
public URL. Any answer that looks like an adapter is an error: the adapter is
reachable from the public side of that application.

### Run it in CI

Run the check before every deployment of Gauntlet, and fail the pipeline on
errors. With Compose on the deployment host:

```sh
./gauntlet check --strict --probe
```

Also protect each application's production pipeline, which Gauntlet itself
never sees. Two cheap gates catch most mistakes:

```sh
# 1. The production configuration must not enable the adapter.
test "${GAUNTLET_ENABLED:-false}" != "true" || { echo "GAUNTLET_ENABLED is true in production" >&2; exit 1; }

# 2. After deployment, the adapter prefix must not answer on the public origin.
for path in /_gauntlet/v1/health //_gauntlet/v1/health /%5Fgauntlet/v1/health; do
  status=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://www.example.test$path")
  case $status in 404|403|000) ;; *) echo "adapter answered $status on $path" >&2; exit 1 ;; esac
done
```

## Operators

### Network boundary

- Bind Compose to `127.0.0.1` (the default) or one private interface address.
  `./gauntlet` refuses `0.0.0.0`, `::` and public addresses. On Linux, Docker's
  published ports bypass `ufw`, so a firewall rule alone does not protect a
  wildcard bind.
- In Kubernetes, keep the Service `ClusterIP` (the chart enforces it). Enable
  `networkPolicy` and list only the ingress controller or proxy as a peer.
  Without it, every Pod in the cluster can reach Gauntlet, and the install
  notes warn about it.
- Use the `tailscale` ingress class without Funnel, or an internal ALB with
  private CIDRs. Any other class needs `ingress.reviewedPrivateClass` set to
  its name, which you set only after checking that the class and its
  controller never face the internet.
- Never publish an adapter port and never route `/_gauntlet/v1` from a public
  ingress, including encoded (`%5F`), duplicate-slash and dot-segment
  variants.

### Authentication

- Enable `auth.mode: password` with per-user passwords (`password.users`) so
  runs record who started them. The Helm chart requires it for every Ingress
  except Tailscale.
- Generate `GAUNTLET_AUTH_SECRET` with
  `node dist/auth-cli.js generate-secret`; never type one by hand. The
  preflight check rejects low-entropy secrets.
- Use `https` in `auth.publicUrl` whenever traffic leaves the host, so cookies
  get the `Secure` flag and passwords are not sent in plain text.
- Give CI jobs and MCP clients their own API tokens
  (`node dist/auth-cli.js create-token <name>`), and remove a token's entry to
  revoke it. Tokens do not expire.
- Rotate `GAUNTLET_AUTH_SECRET` to sign everyone out after a suspected leak.
- Every signed-in user can use every target and operation. Keep sensitive
  authorization in the application.

### Allowed hosts

With `GAUNTLET_ALLOWED_HOSTS` set, Gauntlet refuses requests for any other
host name. This stops DNS rebinding: a malicious web page that a tester opens
can point its own domain at your private Gauntlet address and talk to it from
the tester's browser. Loopback names and the host of `auth.publicUrl` are
always allowed.

```sh
GAUNTLET_ALLOWED_HOSTS=gauntlet.qa.example.test,gauntlet:8080
```

In Compose, set it in `.env`. In Helm, add it to `extraEnv`.

### MCP

- Enable MCP (`GAUNTLET_MCP_ENABLED=true`) only with password authentication,
  and give each AI client its own API token.
- Leave `GAUNTLET_MCP_ALLOWED_ORIGINS_JSON` at `[]` unless a browser-based
  client needs it, and then list exact `https` origins only.
- An AI client with an unscoped token can run every operation a person can.
  Give its token a [scope](../deployment/authentication.md#token-scopes)
  limited to the targets, operations and highest impact it needs, or a
  read-only one. Review which operations have `confirmation` and
  `dryRunSupported`, and do not give an agent access to an instance it should
  not change.

### Metrics

Prometheus metrics are off by default. `GAUNTLET_METRICS_ENABLED=true` serves
`/metrics` on its own listener (`GAUNTLET_METRICS_PORT`, default `9464`), never
on the dashboard port, and that listener has no authentication even when
`auth.mode` is `password`. Metrics name targets, operations and routes, not
users, runs or credentials.

- Never publish the metrics port, route it through an ingress, or put it
  behind a public load balancer. Let only the Prometheus scraper reach it.
- In Compose, scrape `gauntlet:9464` from a Prometheus container on the
  `gauntlet` network; the distribution does not publish the port.
- In Kubernetes, the chart puts the port on a separate `<release>-metrics`
  Service. With `networkPolicy.enabled`, list the scraper in
  `metrics.networkPolicyPeers`; nothing else is admitted to the port.
- Set `GAUNTLET_METRICS_HOST=127.0.0.1` when the scraper runs on the same host
  outside a container.

### Secrets and supply chain

- Keep `GAUNTLET_AUTH_SECRET` in `.env` (mode `0600`, which `./gauntlet init`
  sets) or in a Kubernetes Secret through `auth.existingSecret`, never in
  `extraEnv` values or in the configuration file.
- Pin the image by digest (`ghcr.io/8lines/gauntlet:<version>@sha256:...`).
  The Compose check warns about tags without a digest.
- `./gauntlet config` masks the signing secret and the webhook URLs and
  secrets. Do not paste `.env` into tickets or chat.
- Keep webhook URLs and signing secrets in the environment (`urlEnv`,
  `secretEnv`), never in the configuration file, and use `https` URLs. See
  [run notifications](../reference/webhooks.md).

## Application developers

### Enabling the adapter

- Read enablement from one variable, `GAUNTLET_ENABLED`, and set it to `true`
  only in the deployment configuration of non-production environments. Never
  bake it into an image or a shared configuration file that production also
  uses.
- Declare a truthful environment `name` and `kind`, and set the same values as
  the target's `expectedEnvironment` in Gauntlet.
- Keep the adapter on an internal listener or path that no public ingress
  routes. Add the production pipeline gates from [Run it in CI](#run-it-in-ci).
- Use a stable idempotency secret of at least 32 random bytes from your
  secret store, shared by every replica.

### Writing operations

- Expose narrow outcomes ("move this application to review"), never generic
  powers: no SQL, shell, URL, class, route, queue, file path or template
  chosen by the caller.
- Validate both the input schema and the domain rules in application code.
- Declare impact, confirmation and dry-run truthfully. A claimed dry-run must
  be proven by a test that the mutating dependency is never called.
- Never return credentials, cookies, tokens or internal URLs in results, logs
  or artifacts. Return a typed session-launch artifact instead of a cookie, on
  the target's public origin, single-use and valid for 15 minutes at most.
- Select only identities that are explicitly eligible for test sessions.

See [authoring an operation](../extensions/authoring.md) for the API.

## Check reference

Each heading below is an id reported by the preflight check.

#### `config-invalid`

The server would refuse to start: the configuration cannot be read or fails
validation, an environment looks like production, the listen address is
malformed, password mode has no `GAUNTLET_AUTH_SECRET`,
`GAUNTLET_ALLOWED_HOSTS` is malformed, or a webhook's URL or secret variable is
missing or invalid. Fix the reported problem; never rename a
production environment to get past it.

#### `environment-name-ambiguous`

The instance or a target's expected environment contains `main`, `master`,
`release`, `primary`, `default`, `customer` or `www`. These names often mean
production. Rename the environment so that it says what it is, for example
`acme-staging`.

#### `auth-disabled`

`auth.mode` is `none`, so anyone who can reach Gauntlet can run every
operation. Enable [password authentication](../deployment/authentication.md).

#### `auth-secret-weak`

`GAUNTLET_AUTH_SECRET` has too few distinct bytes to be random. Replace it with
the output of `node dist/auth-cli.js generate-secret`; this signs everyone out.

#### `auth-public-url-plaintext`

Password mode is on and `auth.publicUrl` uses `http` on a host other than
loopback, so passwords and session cookies cross the network unencrypted.
Serve Gauntlet over `https` and update `auth.publicUrl`.

#### `mcp-without-auth`

MCP is enabled while authentication is off, so any MCP client that reaches
Gauntlet can run operations. Enable password authentication and give each
client an API token.

#### `mcp-token-unscoped`

Information: MCP is enabled and at least one API token has no `scope`, so an
AI client holding it can run every operation. Give the tokens of MCP clients a
[scope](../deployment/authentication.md#token-scopes). This never fails
`--strict`, because full access is the default for tokens.

#### `mcp-origin-wildcard`

`GAUNTLET_MCP_ALLOWED_ORIGINS_JSON` contains `*` or `null` (an error, which the
server also refuses), or an `http` origin on a host other than loopback (a
warning). List exact `https` origins only.

#### `allowed-hosts-unset`

Authentication is off and `GAUNTLET_ALLOWED_HOSTS` is not set, so a
DNS-rebinding page in a tester's browser can reach the API. Set
[allowed hosts](#allowed-hosts), and enable authentication.

#### `metrics-listener-unauthenticated`

Metrics are enabled on a listener that is not bound to loopback, so anything
that reaches its port can read them without signing in. This is information
for a private address or a wildcard bind, and a warning for a public address.
Keep the port reachable only by the Prometheus scraper, as described under
[metrics](#metrics).

#### `adapter-public-address`

A target's adapter URL points at a public IP address, or, with `--probe`, its
host name resolves to one. Adapters must be reached over a private network.
Use the internal service name or private address. With `--probe`, a host name
that cannot be resolved is reported as information.

#### `adapter-on-public-origin`

A target's adapter URL has the same origin as its public URL, so the adapter
is served where browsers and the internet reach the application. Move the
adapter to an internal listener or service address.

#### `adapter-reachable-publicly`

Reported only with `--probe`. An adapter route answered on a target's public
URL. Deny `/_gauntlet/v1` and its encoded and duplicate-slash variants on every
public ingress of that application, then run the check again.

#### `webhook-plaintext`

A [run notification](../reference/webhooks.md) webhook uses `http` on a host
that is neither loopback, a private address, a single-label name, nor a
`.internal` or `.local` name, so its URL, which is often a credential, and the
run details cross the network unencrypted. Use the receiver's `https` URL.

[Documentation index](../README.md)
