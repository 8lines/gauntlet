---
type: added
units:
  gauntlet: patch
upgrade: optional
---
Gauntlet can post run events to Slack or to signed JSON webhooks when a run is accepted, succeeds, fails, is cancelled or times out.

## Upgrade

Nothing changes until you add a `notifications` section to the configuration file; without it Gauntlet sends no webhook requests.

To enable notifications, add `notifications.webhooks` entries. Each entry names the environment variable that holds its URL in `urlEnv` and, for `format: json`, the variable that holds a signing secret of at least 32 characters in `secretEnv`. Never put the URL or the secret in the configuration file. Set `notifications.publicUrl` to the dashboard origin for run links; it defaults to `auth.publicUrl`, and without either messages carry no link. The server refuses to start when a named variable is unset, empty, not an `http` or `https` URL, or holds a secret that is too short.

#### Compose

Set `GAUNTLET_WEBHOOK_1_URL` and, for a signed webhook, `GAUNTLET_WEBHOOK_1_SECRET` in the installed `.env`; a second webhook uses `GAUNTLET_WEBHOOK_2_URL` and `GAUNTLET_WEBHOOK_2_SECRET`. All four default to empty. Reference the names from `config.yaml`, then run `./gauntlet up -d --wait`. The `gauntlet` adapters network must allow outbound traffic to the receiver.

#### Helm

Add `config.notifications` to the values and supply each named variable with an `extraEnv` entry that uses `secretKeyRef`, or with `envFrom`. With `networkPolicy.enabled`, external receivers are blocked; post to an in-cluster relay.

#### Source

Export the variables named by `urlEnv` and `secretEnv` before `node dist/main.js`.

Run `node dist/check-cli.js` afterwards: it reports a missing variable as `config-invalid` and a plain `http` webhook on a public host as `webhook-plaintext`.
