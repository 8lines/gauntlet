---
type: security
units:
  gauntlet: patch
upgrade: optional
---
The server throttles parallel login attempts, refuses cross-site API and MCP requests even with authentication off, can restrict accepted host names, sends security headers and a stricter content security policy, bounds slow requests, and adds a preflight check command.

## Upgrade

Cross-site unsafe requests (`POST`, `PUT`, `PATCH`, `DELETE`) to `/api` and `/mcp` are now refused with `403`, also when `auth.mode` is `none`. A request is cross-site when it has `Sec-Fetch-Site: cross-site`, or an `Origin` whose host and port match neither the request's `Host` header, an entry of `GAUNTLET_ALLOWED_HOSTS`, nor `auth.publicUrl`. The dashboard, the widget panel, `curl` and API clients without an `Origin` header keep working. If a reverse proxy rewrites the `Host` header and authentication is off, either forward the original `Host` or list the public host name in `GAUNTLET_ALLOWED_HOSTS`.

Set `GAUNTLET_ALLOWED_HOSTS` to the comma-separated host names (or `host:port` entries) testers use to reach Gauntlet, for example `gauntlet.example.test`, to protect against DNS rebinding. The default is unset: unset or blank accepts any `Host` header, as before. When it is set, any other `Host` receives `421`, except `/health` and `/ready`, which stay open for probes; `localhost`, `127.0.0.1`, `[::1]` and the host of `auth.publicUrl` are always allowed. A malformed value fails startup. Set it in the container environment for Compose, as an environment variable of the Gauntlet container for Helm, or in the process environment when running from source.

Run `node dist/check-cli.js` (add `--probe` to also test the adapter routes on every target's public URL) in the Gauntlet container or in `apps/server` after an upgrade. It reports hardening problems without starting a listener and exits `1` when it finds an error.
