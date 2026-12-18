---
type: added
units:
  gauntlet: minor
upgrade: optional
---
API tokens can be limited to some targets and operations, a highest operation impact, or read-only access, and the REST API and MCP refuse anything outside a token's scope with an `access-denied` Problem.

## Upgrade

Existing tokens keep full access: nothing changes until you add a scope. The new optional key is `scope` on an entry of `auth.tokens` in the configuration file, for every distribution (Compose, Helm through `config.auth.tokens`, source):

```yaml
auth:
  tokens:
    - name: mcp-agent
      hash: "sha256$..."
      scope:
        targets: ["shop-*"]
        operations: ["seed-*"]
        maxImpact: write
        readOnly: false
```

- `targets` and `operations` are lists of IDs in which `*` matches any characters. Omitted means every target or every operation.
- `maxImpact` is `read`, `write` or `destructive`. Omitted means any impact.
- `readOnly: true` allows the target list, operation definitions and run status only. Omitted means `false`.

A scope must name at least one key, and a list must hold at least one entry. An unknown key, an empty list or an unknown impact makes the configuration invalid and Gauntlet refuses to start, so run `node dist/check-cli.js` after editing it. Scopes take effect on restart.

To create a scoped token, run `node dist/auth-cli.js create-token <name>` with `--target <glob>`, `--operation <glob>` (both repeatable), `--max-impact <impact>` or `--read-only`, and add the printed entry to `auth.tokens`.

With MCP enabled (`GAUNTLET_MCP_ENABLED=true`), `node dist/check-cli.js` now reports `mcp-token-unscoped` as information for every token without a scope. It does not change the exit status, also with `--strict`. Give the tokens of AI clients a scope.
