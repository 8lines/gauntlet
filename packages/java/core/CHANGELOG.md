# Changelog: `java-core`

All notable changes to `dev.8lines.gauntlet:core` are recorded here in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. Versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); before 1.0 a breaking change is a minor
release. Released versions are immutable; a correction is a new version.

Releases up to 0.1.8 were published together with the application and are recorded in the
[root changelog](../../../CHANGELOG.md).

## Unreleased

## [0.3.0] - 2026-12-05

### Changed

- Every protocol profile, capability, conformance format and idempotency key now uses the `gauntlet-` prefix instead of the legacy `tc-` prefix, with no aliases for the old names, `TcSchemaCore` is now `GauntletSchemaCore` in PHP and Java, and `assertTcSchemaCore` is now `assertGauntletSchemaCore` in `@8lines/gauntlet-protocol`.

### Security

- The Java SDK refuses more production environment names, keeps an enabled Spring adapter disabled when the process shows a production signal, enforces the disabled state in every handler and under a servlet path, and bounds chunked request bodies.

### Upgrade

- This version has required upgrade steps; follow the [upgrade guide](https://github.com/8lines/gauntlet/blob/java-core-v0.3.0/docs/upgrades/java-core/0.3.0.md).

## [0.2.0] - 2026-11-04

### Changed

- The Java packages moved to Maven Central under the group `dev.8lines.gauntlet`, so they need no token and no extra repository.

### Upgrade

- This version has required upgrade steps; follow the [upgrade guide](https://github.com/8lines/gauntlet/blob/java-core-v0.2.0/docs/upgrades/java-core/0.2.0.md).
