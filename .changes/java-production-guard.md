---
type: security
units:
  java-core: minor
  spring-boot-starter: minor
upgrade: required
---
The Java SDK refuses more production environment names, keeps an enabled Spring adapter disabled when the process shows a production signal, enforces the disabled state in every handler and under a servlet path, and bounds chunked request bodies.

## Upgrade

These steps apply to every application that uses `dev.8lines.gauntlet:core` or `dev.8lines.gauntlet:spring-boot-starter`.

#### Environment names

`gauntlet.application.environment.name` (`EnvironmentDescriptor` in Core) now refuses any name that matches `(^|[._:-])(prod|prd|production|live)[0-9]*($|[._:-])`, ignoring case. Names such as `prd`, `acme-prd`, `prod1`, `acme-prod2`, `production2` and `live01` were accepted before and now fail startup with `Invalid non-production environment descriptor` when the adapter is enabled. Rename the environment, for example to `acme-staging`. Names such as `product-demo`, `liveness-check` and `prodigy` are still accepted.

#### Production signals

When `gauntlet.enabled` is `true`, the Spring starter now keeps the adapter disabled, answers every `/_gauntlet/v1` route with the `503` `adapter-disabled` problem and logs one `ERROR` naming the signal if the process environment has any of these, checked in order:

- `VERCEL_ENV` set to `production`
- `CONTEXT` set to `production` while `NETLIFY` is `true`
- `ENVIRONMENT`, `DEPLOY_ENV`, `DEPLOYMENT_ENVIRONMENT`, `RAILWAY_ENVIRONMENT` or `RAILWAY_ENVIRONMENT_NAME` containing a production token, such as `prod`, `eu-prd` or `Production`

`NODE_ENV` and `APP_ENV` are not signals. Core exposes the same rules as `ProductionSignal.find` for other integrations.

#### Spring profiles

The adapter also stays disabled while any active Spring profile contains a production token, for example `prod`, `production`, `live`, `prd` or `eu-prod`. Profiles such as `product-demo` are not signals.

#### What to do

If a development, test or staging deployment now logs `Gauntlet adapter stays disabled although gauntlet.enabled=true`, remove the named variable or rename the named Spring profile in that deployment. The application keeps starting either way, and no property turns the guard off.

#### Other behaviour changes

Requests under `server.servlet.context-path` or `spring.mvc.servlet.path` now pass the same disabled, path and method checks as requests at the root. Adapter paths containing `;` are refused with `400` `invalid-path`. JSON bodies sent without `Content-Length` are refused with `413` once they exceed 4 MiB. `AdapterV1Controller`, `CapabilityController` and `ProtocolExceptionHandler` take an `AdapterEnabledGate` constructor argument; code that constructs them directly must pass one.
