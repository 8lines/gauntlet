# Run notifications through webhooks

Gauntlet can post a message to an outbound webhook when a run is accepted and
when it ends, for example to a Slack channel when a destructive operation runs
or when any run fails. Webhooks are configured by the operator in the
configuration file. Testers and AI clients cannot add or change them.

## Configure a webhook

Add a `notifications` section to the configuration file. A webhook names the
environment variable that holds its URL, never the URL itself, because the
path of most webhook URLs is a credential:

```yaml
notifications:
  # Origin used for the run link; defaults to auth.publicUrl.
  publicUrl: https://gauntlet.qa.example.test
  webhooks:
    - id: qa-chat
      urlEnv: GAUNTLET_WEBHOOK_1_URL
      format: slack
      events: [run.failed, run.timed_out]
    - id: audit
      urlEnv: GAUNTLET_WEBHOOK_2_URL
      secretEnv: GAUNTLET_WEBHOOK_2_SECRET
      format: json
      events: [run.accepted, run.succeeded, run.failed, run.cancelled, run.timed_out]
      targets: [acme-portal]
      operations: [reset-user-password]
      minimumImpact: write
```

| Field | Meaning |
| --- | --- |
| `id` | Name used in logs; unique among the webhooks. |
| `urlEnv` | Environment variable holding the `http` or `https` URL. Startup fails when it is unset, empty, not a URL, or another scheme. |
| `secretEnv` | Environment variable holding the signing secret, at least 32 characters. Required for `json`, optional for `slack`. |
| `format` | `json` for the versioned payload below, `slack` for a Slack incoming-webhook message. |
| `events` | One or more of `run.accepted`, `run.succeeded`, `run.failed`, `run.cancelled`, `run.timed_out`. |
| `targets` | Optional: only runs on these target IDs. |
| `operations` | Optional: only runs of these operation IDs. |
| `minimumImpact` | Optional: `read`, `write` or `destructive`; only operations whose declared impact is at least this. |

`run.failed` covers the run states `failed`, `partial` and `expired`; the
payload carries the exact state. Up to 32 webhooks can be configured.

`publicUrl` must be an origin, like `auth.publicUrl`. When neither is set,
messages carry no link. The link is
`<publicUrl><basePath>/t/<target>/o/<operation>/r/<run>`, the dashboard page
of the run.

The Compose distribution passes `GAUNTLET_WEBHOOK_1_URL`,
`GAUNTLET_WEBHOOK_1_SECRET`, `GAUNTLET_WEBHOOK_2_URL` and
`GAUNTLET_WEBHOOK_2_SECRET` from `.env` to the container. With Helm, add the
variables with `extraEnv` entries that read a Kubernetes Secret, or with
`envFrom`. Run the [preflight check](../safety/hardening.md#preflight-check)
after a change: it warns about a plain `http` webhook on a host that is not
private ([`webhook-plaintext`](../safety/hardening.md#webhook-plaintext)).

## What a message contains

A message carries IDs, names, states, the principal and the run link only. It
never carries input values, output, artifacts, follow-up actions, progress, a
summary, or a problem's `detail`: those can hold application data.

### `json` payload, version 1

```json
{
  "version": 1,
  "id": "6f1d2c1e-0f4b-4d55-9c43-3c0f0d7a9b21",
  "event": "run.failed",
  "occurredAt": "2026-12-18T09:30:12Z",
  "environment": { "name": "acme-qa", "kind": "qa" },
  "target": { "id": "acme-portal" },
  "operation": {
    "id": "reset-user-password",
    "revision": "sha256:<64 lowercase hex characters>",
    "label": "Reset a user's password",
    "impact": "write"
  },
  "run": {
    "id": "run-42",
    "state": "failed",
    "createdAt": "2026-12-18T09:30:10Z",
    "updatedAt": "2026-12-18T09:30:12Z",
    "completedAt": "2026-12-18T09:30:12Z",
    "problem": { "type": "urn:gauntlet:problem:handler-failed", "title": "Handler failed", "status": 500 },
    "url": "https://gauntlet.qa.example.test/t/acme-portal/o/reset-user-password/r/run-42"
  },
  "principal": { "id": "user:anna", "displayName": "anna" }
}
```

- `version` changes only for an incompatible change; new optional fields can be
  added within a version, so ignore fields you do not know.
- `id` identifies the delivery and stays the same across retries: use it to
  drop duplicates.
- `occurredAt` is the run's `updatedAt` for that state.
- `run.completedAt` is present on terminal events, `run.problem` on failed,
  cancelled and timed-out runs, `run.url` when a public URL is configured.
- `principal` is the authenticated user or API token that created the run, or
  `null` when authentication is off. It is never taken from the request body.

### `slack` message

A `slack` delivery is `{"text": "..."}`, which Slack incoming webhooks and
Slack-compatible receivers such as Mattermost accept, for example:

```text
:x: Run failed: *Reset a user's password* `reset-user-password` · write on `acme-portal` in acme-qa · by anna · Handler failed · <https://gauntlet.qa.example.test/t/acme-portal/o/reset-user-password/r/run-42|Open run run-42>
```

For Microsoft Teams, point a `json` webhook at a Workflows flow that posts a
card from the payload.

## Verify a signature

Each request carries these headers:

| Header | Value |
| --- | --- |
| `gauntlet-webhook-id` | The delivery `id`. |
| `gauntlet-webhook-event` | The event name. |
| `gauntlet-webhook-timestamp` | Unix time in seconds when this attempt was sent. |
| `gauntlet-webhook-signature` | `v1=` and the hex HMAC-SHA256 of `<timestamp>.<body>` with the secret; present when the webhook has a secret. |

Compute the HMAC over the raw request body, before parsing it, compare in
constant time, and refuse timestamps more than five minutes from your clock:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyGauntletWebhook(secret, headers, rawBody, now = Date.now()) {
  const timestamp = headers["gauntlet-webhook-timestamp"];
  const signature = headers["gauntlet-webhook-signature"] ?? "";
  if (!/^\d+$/.test(timestamp ?? "") || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const expected = `v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
  return signature.length === expected.length
    && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}
```

## Delivery

- Deliveries run in the background and never delay, fail or change a run or
  the API response that observed it.
- Each attempt is a `POST` with a 5 second timeout that does not follow
  redirects. A `2xx` answer is success. Gauntlet retries twice, after 1 and 5
  seconds, on a timeout, a network error, `408`, `429` or `5xx`, and gives up
  on any other status.
- A delivery that still fails is logged as a `GAUNTLET_WEBHOOK` process warning
  with the webhook `id`, the URL's host, the event, the run ID and the reason
  (`HTTP <status>`, `timeout` or `network error`). The URL's path and query and
  the secret are never logged.
- Deliveries are not persisted: a restart drops pending retries. Two events of
  one run can arrive out of order; order them by `occurredAt`.

## How Gauntlet notices that a run ended

Every dashboard, REST and MCP request that reads, streams, cancels or creates
a run passes through one projection in the server, and that projection reports
each new state. A run someone keeps watching therefore costs no extra adapter
requests.

When a webhook wants a terminal event for a run that is still queued or
running, Gauntlet also watches the run in the background, for runs nobody
reads any more (an MCP client that never polls, a closed browser tab). It
reads the run from the adapter only when no caller has read it for the current
interval: after 5, 15 and 30 seconds, then every 60 seconds. It stops when the
run ends, after one hour, or when the server stops. At most 256 runs are
watched at once; beyond that, a run notifies only when a caller reads it, and
a warning is logged once. Run history is in memory, so runs that were still
active when the server restarted send no terminal event.

[Documentation index](../README.md)
