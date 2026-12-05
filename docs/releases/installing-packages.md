# Installing Gauntlet packages

Gauntlet is open source under the Apache License 2.0, and every release is
published to public registries. Installing packages is separate from
application runtime configuration: never put registry credentials in
`config.yaml`, adapter URLs, Helm values, Compose `.env`, image labels, or
operation definitions.

| Artifact | Destination | Read access |
| --- | --- | --- |
| npm packages | `https://registry.npmjs.org`, scope `@8lines` | public, no authentication |
| Composer packages | Packagist: `8lines/gauntlet-php-core` and `8lines/gauntlet-symfony-bundle` | public, no authentication |
| Maven artifacts | Maven Central, group `dev.8lines.gauntlet` | public, no authentication |
| image and Helm chart | `ghcr.io/8lines/gauntlet` and `oci://ghcr.io/8lines/charts/gauntlet` | public, anonymous pull |

Public packages do not change the deployment rules. Gauntlet v0.1 has no
authentication: keep the dashboard behind a private boundary or an
authenticating reverse proxy, keep every adapter route internal, and never
enable an adapter in production. See the
[non-production boundary](../safety/non-production-boundary.md).

## Current versions

Each release unit has its own version. `pnpm release:prepare` keeps this table
current. Which package versions work with which application release is listed in
[compatibility](../reference/compatibility.md).

<!-- gauntlet:unit-versions:start -->
| Unit | Published as | Version |
| --- | --- | --- |
| `gauntlet` | `ghcr.io/8lines/gauntlet`, `gauntlet`, `gauntlet-compose` | 0.2.5 |
| `protocol` | `@8lines/gauntlet-protocol` | 0.1.8 |
| `dashboard-client` | `@8lines/gauntlet-dashboard-client` | 0.1.8 |
| `typescript-core` | `@8lines/gauntlet-typescript-core` | 0.1.8 |
| `typescript-node` | `@8lines/gauntlet-typescript-node` | 0.1.8 |
| `next-adapter` | `@8lines/gauntlet-next-adapter` | 0.1.8 |
| `conformance-runner` | `@8lines/gauntlet-conformance-runner` | 0.1.8 |
| `widget` | `@8lines/gauntlet-widget` | 0.1.8 |
| `e2e` | `@8lines/gauntlet-e2e` | 0.1.0 |
| `php-core` | `8lines/gauntlet-php-core` | 0.1.8 |
| `symfony-bundle` | `8lines/gauntlet-symfony-bundle` | 0.1.9 |
| `java-core` | `dev.8lines.gauntlet:core` | 0.2.0 |
| `spring-boot-starter` | `dev.8lines.gauntlet:spring-boot-starter` | 0.2.0 |
| `skills` | `gauntlet-skills` | 0.1.17 |
<!-- gauntlet:unit-versions:end -->

## npm

Install exact versions from the public registry. No `.npmrc` scope mapping or
token is needed:

```sh
pnpm add @8lines/gauntlet-protocol@0.1.8 \
  @8lines/gauntlet-typescript-core@0.1.8 \
  @8lines/gauntlet-typescript-node@0.1.8
```

The published packages are `@8lines/gauntlet-protocol`,
`@8lines/gauntlet-dashboard-client`, `@8lines/gauntlet-typescript-core`,
`@8lines/gauntlet-typescript-node`, `@8lines/gauntlet-next-adapter`,
`@8lines/gauntlet-widget`, `@8lines/gauntlet-e2e`, and
`@8lines/gauntlet-conformance-runner`. They are
published from the tag-triggered release workflow; verify the registry
signatures in a consumer with `npm audit signatures`. They carry no npm
provenance attestation yet: npm accepts provenance only from GitHub-hosted
runners, and the release job runs on a self-hosted runner. Ensure the lockfile resolves Gauntlet packages from
`https://registry.npmjs.org` before committing it.

## Composer

The PHP packages are published on Packagist from the public split repositories
`8lines/gauntlet-php-core` and `8lines/gauntlet-symfony-bundle`, each tagged
with an annotated `v<version>` for that package's own version. No custom
`repositories` entry, `auth.json`, or `COMPOSER_AUTH` is needed:

```sh
composer require 8lines/gauntlet-symfony-bundle:0.1.9
```

The bundle requires the matching `8lines/gauntlet-php-core` release, which
Composer installs automatically. For a framework-neutral integration, require
`8lines/gauntlet-php-core:0.1.8` alone. Verify that `composer.lock` records the
expected package versions and source commits.

The split repositories are read-only release mirrors of
`packages/php/core` and `packages/php/symfony-bundle` in `8lines/gauntlet`;
contributions go to the monorepo.

## Maven

The Java packages are on Maven Central, so they need no token and no extra
repository beyond `mavenCentral()`:

```kotlin
repositories {
    mavenCentral()
}
```

Versions before the move to Maven Central were published as
`dev.eightlines.gauntlet` on GitHub Packages. The Java package names did not
change.

Consume immutable coordinates:

```text
dev.8lines.gauntlet:core:0.2.0
dev.8lines.gauntlet:spring-boot-starter:0.2.0
```

Keep Gradle dependency verification and lock metadata enabled in the consumer.

## OCI image and chart

The image and the Helm chart are public, so pulling them needs no
`docker login`, `helm registry login`, or Kubernetes imagePullSecret:

```sh
docker pull ghcr.io/8lines/gauntlet:0.2.5
helm pull oci://ghcr.io/8lines/charts/gauntlet --version 0.2.5
```

Prefer an image digest in an operator-managed deployment. Pull the Helm chart
at exact version `0.2.5`, render that local archive, and install the same bytes.
A cluster that must pull through an authenticated mirror can still set the
chart's optional `imagePullSecrets` value; the chart never creates that Secret.
When a private mirror does need credentials, supply them without a token
argument, for example
`printf '%s' "$MIRROR_TOKEN" | docker login mirror.example.test --username "$MIRROR_USER" --password-stdin`.

## Credential hygiene

Only private mirrors need a credential. Use a short-lived or narrowly scoped identity with read access
only, prefer CI secret storage or a platform credential helper, and do not
paste tokens into a shell command, issue, README, or committed configuration.
Rotate or revoke exposed credentials immediately, remove them from
logs/artifacts, and investigate the scope of access. Rewriting Git history does
not revoke a token.
