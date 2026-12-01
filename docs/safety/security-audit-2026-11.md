# Security audit, November 2026

This is a review of the Gauntlet source code from 28 November 2026, at the
0.3.0 release line. It covers the control-plane server, the dashboard and
widget, the TypeScript, PHP and Java adapter SDKs, the protocol package, and
the Compose and Helm distributions. It was a source review supported by
targeted local probes. It was not a penetration test of a running deployment.

The review measured the code against the guarantees in the
[security policy](../../SECURITY.md) and the
[non-production boundary](non-production-boundary.md). Documented design
choices (authentication off by default, no roles, one replica, adapters
protected only by the network) are not counted as defects, but the risks they
carry are explained in the [hardening guide](hardening.md).

## Summary

No critical issue was found: no authentication bypass, no remote code
execution, no injection and no cross-site scripting. The most important
findings were that a disabled Spring or Symfony adapter stayed reachable under
a different mount path, that every SDK trusted only the environment name the
application declared about itself, and that nothing checked a deployment
before it was exposed. Every finding rated medium or higher is fixed or
mitigated in the changes that come with this report.

| Severity | Found | Fixed | Mitigated | Open |
| --- | --- | --- | --- | --- |
| High | 3 | 3 | 0 | 0 |
| Medium | 8 | 7 | 1 | 0 |
| Low | 14 | 7 | 0 | 7 |

## Findings

### High

| Id | Area | Finding | Status |
| --- | --- | --- | --- |
| H1 | Spring starter | With `gauntlet.enabled=false`, the adapter routes were still mapped and only a path-prefix filter refused them. With `spring.mvc.servlet.path=/api`, the filter did not match and handlers ran while the adapter was disabled. | Fixed: every endpoint checks the enabled gate, and the filter finds the adapter path below the context and servlet paths. |
| H2 | Symfony bundle | Only a subscriber on the `/_gauntlet/v1` prefix checked `enabled`. Importing the bundle routes under another prefix made data-source, upload, launch and cancel routes work while disabled. | Fixed: a controller-level boundary returns the disabled `503` for every bundle controller, whatever the route prefix. |
| H3 | All SDKs | The only production check was a pattern on the declared environment name. A staging image promoted to production with `GAUNTLET_ENABLED=true` served in production. | Fixed: every SDK checks [runtime production signals](hardening.md#production-signals), and Spring also checks active profiles. The adapter stays disabled when one matches. |

### Medium

| Id | Area | Finding | Status |
| --- | --- | --- | --- |
| M1 | Protocol, all SDKs | The production name pattern missed `prd`, `prod1`, `prod01`, `production2` and `live01`. | Fixed: the shared pattern is now `(^|[._:-])(prod|prd|production|live)[0-9]*($|[._:-])`, case-insensitive, with language-neutral vectors. |
| M2 | Server | Parallel wrong passwords all passed the login limit, because failures were counted only after password hashing finished. In `users` mode, spraying across usernames was not limited. | Fixed: attempts are counted before hashing, an address is limited across all usernames, and concurrent password checks are capped. |
| M3 | Server | With authentication off, the API accepted cross-site form posts and any `Host`, so a malicious page could create runs through the tester's browser or through DNS rebinding. | Fixed: cross-site unsafe requests are refused in every mode, and `GAUNTLET_ALLOWED_HOSTS` restricts host names. |
| M4 | Server | The server listens on all interfaces with authentication off by default. | Mitigated: the container default is unchanged, and the Compose and Helm guards plus the preflight check now report or refuse the exposed combinations. |
| M5 | Spring starter | Adapter paths with `;` parameters, or below a context path, skipped the canonical-path checks. | Fixed: `;` is refused and the raw and normalized adapter paths must match. |
| M6 | Spring starter | The request size limit relied on `Content-Length`, so a chunked body was buffered whole before the 4 MiB check. | Fixed: bodies are read with a bounded reader. |
| M7 | Helm | Any ingress class other than `tailscale` and `alb` rendered without checks, so a public, unauthenticated Ingress was one value away. | Fixed: other classes need `ingress.reviewedPrivateClass`, and every Ingress except Tailscale needs password authentication. |
| M8 | Compose | Nothing checked `GAUNTLET_BIND`, so `0.0.0.0` was accepted silently with authentication off. | Fixed: `./gauntlet` refuses wildcard and public bind addresses before starting, and `./gauntlet check` reports the rest. |

### Low

| Id | Area | Finding | Status |
| --- | --- | --- | --- |
| L1 | Server, dashboard | The content security policy only set `frame-ancestors`, and `nosniff` and `Referrer-Policy` were missing. | Fixed: dashboard and widget pages send `default-src 'self'; script-src 'self'` and related directives, and every response sends `nosniff` and `no-referrer`. |
| L2 | Server | No request timeout, so slow request bodies could hold connections open. | Fixed: requests time out after 120 seconds. Event streams are not affected. |
| L3 | Symfony bundle | Exceptions thrown outside the controllers' own handling reached the Symfony error page, which shows messages and traces with `APP_DEBUG=1`. | Fixed: adapter routes return the sanitized internal problem. |
| L4 | TypeScript SDK | Changing the options object after creating the handler could enable it without the startup validation. | Fixed: `enabled` and the catalog are captured at creation. |
| L5 | Helm | Stale install notes said authentication was not included, and nothing warned that every Pod could reach Gauntlet. | Fixed: the notes warn when authentication and NetworkPolicy are both off. |
| L6 | Helm | The ALB example had no TLS. | Fixed: the example uses HTTPS listeners and password authentication. |
| L7 | Compose | `./gauntlet config` printed `GAUNTLET_AUTH_SECRET`. | Fixed: the value is masked. |
| L8 | All SDKs | In-memory run stores, idempotency records and queues are never evicted, and event streams have no connection limit. | Open. Use a shared, bounded run store for long-lived environments. |
| L9 | Server | The run projection history is never evicted. | Open. It is reset on restart; the single-replica design is documented. |
| L10 | Widget | The widget panel can keep its session token in `localStorage` when the browser blocks its cookie. | Open. The new script policy limits the impact of any future script injection. |
| L11 | Server | Behind a reverse proxy every login comes from the proxy's address, so repeated failures can lock a username out for five minutes. | Open. Documented in [authentication](../deployment/authentication.md). |
| L12 | Adapters | Adapter routes have no caller authentication; they rely on the network boundary. | Open by design. The hardening guide explains the boundary, and the preflight check probes public reachability. |
| L13 | TypeScript, PHP, Java | The SDKs do not bind session-launch URLs to the target's public origin; only the server does. | Open. Calls through Gauntlet are bound; direct adapter callers are not. |
| L14 | Server | When authentication is off, the actor a caller declares is passed to the adapter as is. | Open by design, documented in [authentication](../deployment/authentication.md). |

### Informational

- `hash-password` accepts any non-empty password. Choose long passphrases.
- `/ready` always reports ready once the server is listening.
- Failed sign-ins are not logged.
- The PHP SDK keeps the last of duplicate JSON keys, while the Java SDK
  refuses them.
- The Compose container is also attached to the shared `gauntlet` bridge, so
  other containers on that bridge can reach it.
- The secret guard matches exact values only; a transformed secret (for
  example base64) is not detected in output.

## Controls that held up

- No route-level authentication bypass through encoded, case-changed,
  duplicate-slash, dot-segment or base-path variants.
- Session tokens are HMAC-SHA256 with per-purpose keys, constant-time
  comparison, enforced expiry and a size limit. Passwords use scrypt with a
  dummy hash for unknown users. API tokens are 256-bit and stored as SHA-256.
- Cookies are `HttpOnly` and `SameSite`; cookie-authenticated changes require
  Gauntlet's own `Origin`.
- Adapter URLs come only from configuration; redirects are refused and
  responses are size- and time-limited, so the server cannot be used as a
  general proxy.
- Session-launch URLs must use `http` or `https`, carry no credentials, match
  the target's public origin, be single-use and expire within 15 minutes.
- The dashboard renders no adapter-supplied HTML; markdown artifacts are shown
  as text, and links open with `noopener noreferrer`.
- Widget messages check both the sender and the origin, and use an exact
  target origin.
- Adapter problems are rebuilt from an allowlist; no stack trace or exception
  message reaches a caller.
- JSON parsing is bounded in size and depth, validated against closed schemas
  without coercion, and safe from prototype pollution. Schema patterns are
  limited to a portable subset that avoids catastrophic backtracking.
- The image is pinned by digest, runs as a non-root user without package
  managers, and ships SBOM and provenance attestations. Compose runs with a
  read-only file system, no capabilities and `no-new-privileges`. Helm
  enforces a `ClusterIP` Service, a non-root user, a read-only root file
  system and no service-account token.

## Reporting

Report new findings privately as described in the
[security policy](../../SECURITY.md).

[Documentation index](../README.md)
