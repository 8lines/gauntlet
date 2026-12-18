# Authentication

Gauntlet can require a password before anyone uses the dashboard, the widget
panel, the REST API or the MCP endpoint. Authentication is off unless the
configuration turns it on, so existing installations behave as before.

Authentication narrows who can reach Gauntlet inside your network. It does not
replace the private boundary: keep Gauntlet and every adapter on private
addresses, as the [decision guide](decision-guide.md) describes.

## Modes

| `auth.mode` | Who signs in | Recorded run actor |
| --- | --- | --- |
| `none` (default) | Nobody; every caller that reaches Gauntlet can use it. | The actor the caller declares, if any. |
| `password` with `shared` | Everyone uses one instance password. | `shared` |
| `password` with `users` | Each person has a username and password. | `user:<username>` |

Static API tokens (`auth.tokens`) work in password mode for callers without a
browser, such as CI jobs, scripts and MCP clients. Their runs record
`token:<name>`.

People who sign in can use every target and operation. An API token can be
limited with a [scope](#token-scopes); without one it has the same full access.
Gauntlet has no roles; keep authorization and domain rules in the application.

## Turn it on

1. Generate the signing secret and keep it out of the configuration file:

   ```sh
   node dist/auth-cli.js generate-secret
   ```

   Set it as `GAUNTLET_AUTH_SECRET` (hex or base64url, at least 32 bytes).
   Gauntlet refuses to start in password mode without it.

2. Hash each password. The command reads the password from standard input and
   prints only the hash:

   ```sh
   node dist/auth-cli.js hash-password
   ```

3. Add the `auth` section to the configuration:

   ```yaml
   auth:
     mode: password
     publicUrl: https://gauntlet.qa.internal
     sessionTtl: 12h
     password:
       users:
         - username: anna
           hash: "scrypt$16384$8$1$..."
     tokens:
       - name: ci-nightly
         hash: "sha256$..."
   ```

   Use `password.shared.hash` instead of `password.users` for one shared
   password; the two are exclusive. `publicUrl` is the origin users open
   Gauntlet at, without a path. Gauntlet uses it to accept browser requests
   from its own pages only, and sets `Secure` cookies when it is `https`.
   `sessionTtl` is between `5m` and `30d`, `12h` by default.

4. Restart Gauntlet. `/health` and `/ready` stay open for probes.

With Docker Compose, run the commands inside the image, for example
`./gauntlet run --rm --no-deps gauntlet node dist/auth-cli.js generate-secret`,
and set `GAUNTLET_AUTH_SECRET` in the installation's `.env`. With Helm, set
`config.auth` in the values file and put the secret in a Secret with the key
`GAUNTLET_AUTH_SECRET`, named by `auth.existingSecret` (see the
[Helm runbook](../../deploy/helm/README.md#base-path-authentication-secret-and-extra-environment)).

## API tokens

```sh
node dist/auth-cli.js create-token ci-nightly
```

prints the token once and the `auth.tokens` entry with its hash. Send the token
as `Authorization: Bearer gat_...`. Tokens do not expire; remove the entry to
revoke one. MCP clients that support custom headers use the same header:

```json
{ "mcpServers": { "gauntlet": { "url": "https://gauntlet.qa.internal/mcp", "headers": { "Authorization": "Bearer gat_..." } } } }
```

Signing in to MCP through the browser (OAuth) is not available yet.

### Token scopes

A token's optional `scope` limits what it can do. Give one to every token an
AI client uses over MCP, and to CI tokens that need only part of Gauntlet:

```sh
node dist/auth-cli.js create-token mcp-agent --target 'shop-*' --operation 'seed-*' --max-impact write
```

prints the entry with its scope:

```yaml
tokens:
  - name: mcp-agent
    hash: "sha256$..."
    scope:
      targets: ["shop-*"]
      operations: ["seed-*", "reset-cache"]
      maxImpact: write
      readOnly: false
```

| Key | Default when omitted | Effect |
| --- | --- | --- |
| `targets` | every target | Target IDs or globs the token may use. Other targets are left out of the target list and refused. |
| `operations` | every operation | Operation IDs or globs, on any allowed target. Other operations are removed from each manifest in the target list, and their definitions and runs are refused. |
| `maxImpact` | any impact | `read`, `write` or `destructive`: the highest operation impact the token may run, cancel or launch a session for. Definitions of higher-impact operations stay readable, so a client can see why a run is refused. |
| `readOnly` | `false` | `true` allows the target list, operation definitions, runs and run events only. Creating or cancelling runs, uploads, data-source queries and session launches are refused. |

In a glob, `*` matches any characters, including none; every other character
must be a protocol ID character (letters, digits, `.`, `_`, `:` and `-`). A
scope must name at least one key, and a list at least one glob. An unknown key,
an empty list or an unknown impact makes the configuration invalid, so a typo
never widens access. A token without `scope` keeps full access.

A refused request returns `403` with the Problem type
`urn:gauntlet:problem:access-denied`, over REST and as an MCP tool error alike
(see the [control-plane API](../reference/control-plane-api.md#access-denied)).
Data sources are scoped by target only. Pins belong to each token and follow
its target scope. Changing a scope takes effect when Gauntlet restarts with
the new configuration. Impact is the level the application declares for each
operation, so a scope is as accurate as those declarations.

## Sessions

- The dashboard keeps its session in an `HttpOnly`, `SameSite=Lax` cookie.
  Its `Path` is `/`, or the [base path](../../config/README.md#base-path) when
  Gauntlet is served below one, so the cookie never reaches another
  application on the same host. `publicUrl` stays the origin either way.
- The widget panel runs in a frame of another site. Over HTTPS it uses a
  partitioned `SameSite=None` cookie. When the browser refuses that cookie
  (plain HTTP, or browsers that block it), the panel keeps the session token in
  its own storage and sends it as a bearer credential. Either way the host
  application never sees it, and a tester signs in once per application.
- Sessions last `sessionTtl` and are not extended. Logging out clears the
  cookie and the panel's token; a token already copied elsewhere stays valid
  until it expires.
- Changing a user's password, removing the user, or switching between `shared`
  and `users` signs that principal out everywhere. Rotating
  `GAUNTLET_AUTH_SECRET` signs everyone out.
- After ten failed sign-ins within five minutes for one username (or the
  shared password) from one address, that address cannot sign in as that user
  for the rest of the window; other users and addresses are not affected.
  Behind a reverse proxy every request comes from the proxy's address, so the
  limit then applies per username, and repeated failures can lock that username
  out for five minutes.

[Documentation index](../README.md)
