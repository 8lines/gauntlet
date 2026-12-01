---
type: security
units:
  protocol: minor
  typescript-core: patch
  typescript-node: patch
  next-adapter: patch
upgrade: required
---
Adapters refuse more production environment names, such as `prd`, `prod1` and `live01`, and an enabled TypeScript adapter stays disabled when its hosting platform marks the runtime as production.

## Upgrade

Two checks now keep an adapter from serving in production. They apply to every application that uses `@8lines/gauntlet-protocol`, `@8lines/gauntlet-typescript-core`, `@8lines/gauntlet-typescript-node` or `@8lines/gauntlet-next-adapter`.

#### Environment names

The `application.environment.name` in the adapter manifest, and the environment name of every Gauntlet instance, is now refused when a token separated by `.`, `_`, `:` or `-` is `prod`, `prd`, `production` or `live`, optionally followed by digits, in any letter case. Names such as `prd`, `acme-prd`, `prod1`, `prod01`, `production2` and `live01` were accepted before and are refused now. An enabled adapter with such a name fails at startup, as a `prod` name already did.

If a non-production deployment uses one of these names, rename it, for example to `acme-staging` or `acme-qa1`. There is no setting that allows a production name.

#### Runtime production signals

An adapter created with `enabled: true` now reads the process environment once at startup. It stays disabled, answers every adapter request with the `503` `urn:gauntlet:problem:adapter-disabled` problem, and logs one `console.error` line naming the variable when any of these is set:

- `VERCEL_ENV` is `production`.
- `CONTEXT` is `production` and `NETLIFY` is `true`.
- `ENVIRONMENT`, `DEPLOY_ENV`, `DEPLOYMENT_ENVIRONMENT`, `RAILWAY_ENVIRONMENT` or `RAILWAY_ENVIRONMENT_NAME` looks like a production name under the rule above.

`NODE_ENV` and `APP_ENV` are not production signals. The application does not crash; Gauntlet only stops reaching the adapter. There is no option to turn this check off.

If a staging or preview deployment sets one of these variables to a production value, change the variable to the real environment name, or give that deployment its own non-production environment. If Gauntlet reports an adapter as disabled after the upgrade, look for the `Gauntlet adapter disabled:` line in the application log.
