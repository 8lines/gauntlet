---
type: security
units:
  gauntlet: minor
upgrade: required
---
The Compose wrapper refuses to start Gauntlet on a wildcard or public bind address and gains a `./gauntlet check` preflight, and the Helm chart requires password authentication and an explicit privacy review for ingress classes it cannot verify.

## Upgrade

#### Helm

- An enabled Ingress of any class except `tailscale` now fails to render unless `config.auth.mode` is `password`. This includes the `alb` class and every other class. Before upgrading, either enable password authentication (set `config.auth` with `mode: password`, `publicUrl` and a password hash, and supply `GAUNTLET_AUTH_SECRET` through `auth.existingSecret`), or switch to the `tailscale` class. A disabled Ingress needs no authentication.
- A class other than `tailscale` or `alb` (for example `nginx`, `traefik` or `gce`) now fails to render, even while the Ingress is disabled, unless the new value `ingress.reviewedPrivateClass` equals `ingress.className` exactly. It defaults to `""`. Set it only after reviewing that the class and its controller are private, for example `ingress.reviewedPrivateClass: traefik` next to `ingress.className: traefik`.
- An enabled Ingress with an empty `ingress.className` now fails in the template as well as in the values schema.
- Install NOTES now print a warning when authentication is off and `networkPolicy.enabled` is `false`, because every Pod in the cluster can then reach Gauntlet. No action is needed, but consider enabling password authentication or a NetworkPolicy.
- The `deploy/helm/examples/private-alb-values.yaml` overlay now enables password authentication with a placeholder hash and the `gauntlet-auth` Secret, and terminates TLS with the `alb.ingress.kubernetes.io/certificate-arn` and `alb.ingress.kubernetes.io/listen-ports` annotations. Replace the placeholder hash and the example certificate ARN before using it.

#### Compose

- `./gauntlet up`, `create`, `start`, `restart`, `run`, `scale` and `watch` now run local checks on `.env` and `config.yaml` first and refuse to run (exit status 78) when one reports an error. There is no override. The errors are: `GAUNTLET_BIND` set to a wildcard address such as `0.0.0.0` or `::`, set but empty, not a literal IP address, or a public address; `GAUNTLET_IMAGE` unset; and a non-empty `GAUNTLET_AUTH_SECRET` shorter than 43 characters. Keep `GAUNTLET_BIND=127.0.0.1` (or leave it unset) or use one private interface address, and regenerate a short secret with the image's `generate-secret` command.
- Run `./gauntlet check` after replacing the distribution. It prints `error:`, `warning:` and `ok:` lines for the local checks, then runs the image's own check with `--json`, `--strict` and `--probe` passed through. Warnings cover a private bind without `mode: password` under `auth` in `config.yaml`, an image without an `@sha256:` digest and a `.env` file readable by other users.
- The Compose service now passes `GAUNTLET_ALLOWED_HOSTS` from `.env` to the container. It is empty by default, which accepts any host name as before; set it to the host names testers use.
- `./gauntlet config` masks the value of `GAUNTLET_AUTH_SECRET` as `********` and now refuses `--output`; redirect stdout instead.
