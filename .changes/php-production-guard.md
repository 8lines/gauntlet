---
type: security
units:
  php-core: minor
  symfony-bundle: patch
upgrade: required
---
The PHP SDKs refuse more production environment names, keep an enabled Symfony adapter disabled when the process environment carries a runtime production signal, apply the disabled gate under any route prefix and no longer leak exception details from adapter routes.

## Upgrade

PHP Core and the Symfony bundle now share the non-production guard of the other official SDKs.

#### Environment names

`application.environment.name` (`EnvironmentDescriptor` in PHP Core) is refused when it contains `prod`, `prd`, `production` or `live`, optionally followed by digits, as a whole segment delimited by the start or end of the name or by `.`, `_`, `:` or `-`. The check ignores case. Names that were accepted before and are now refused include `prd`, `prd-eu`, `acme-prd`, `prod1`, `prod01`, `acme-prod2`, `production2` and `live01`. Names such as `product-demo`, `liveness-check`, `prodigy` and `delivery` are still accepted.

An enabled Symfony adapter with a refused name fails when its configuration service is created, as before. Rename the environment to a non-production name, for example `billing-staging`, and change nothing else. A disabled adapter (`enabled: false` or `GAUNTLET_ENABLED=false`) does not check the name.

#### Runtime production signals

With `enabled: true`, the Symfony bundle now also reads these variables from the process environment, the way Symfony resolves `%env()%` (`$_ENV`, then `$_SERVER`, then `getenv()`). The first match keeps the adapter disabled:

- `VERCEL_ENV` equal to `production`
- `CONTEXT` equal to `production` while `NETLIFY` is `true`
- `ENVIRONMENT`, `DEPLOY_ENV`, `DEPLOYMENT_ENVIRONMENT`, `RAILWAY_ENVIRONMENT` or `RAILWAY_ENVIRONMENT_NAME` containing a production token as described above

`equals` comparisons are case sensitive and empty values never match. `APP_ENV`, `NODE_ENV` and the Symfony `kernel.environment` are not signals.

When a signal matches, every adapter route answers the `urn:gauntlet:problem:adapter-disabled` 503 response, the container still boots, and the bundle logs one error with the variable name and value through the `logger` service. There is no option to turn the guard off. If a non-production deployment sets one of these variables to a production value, for example `ENVIRONMENT=prod` on a staging host, change that value or remove the variable for the processes that run the adapter.

#### Route prefix

If you import `@GauntletBundle/config/routes.php` under a custom prefix, the disabled gate and the production signals now apply there too, and an exception from an adapter controller renders the sanitized `urn:gauntlet:problem:adapter-internal-error` 500 response instead of the Symfony error page. No change is needed.
