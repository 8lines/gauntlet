# Changelog: `next-adapter`

All notable changes to `@8lines/gauntlet-next-adapter` are recorded here in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. Versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); before 1.0 a breaking change is a minor
release. Released versions are immutable; a correction is a new version.

Releases up to 0.1.8 were published together with the application and are recorded in the
[root changelog](../../../CHANGELOG.md).

## Unreleased

## [0.1.9] - 2026-12-05

### Changed

- Updated `typescript-node` to 0.2.0.

### Security

- Adapters refuse more production environment names, such as `prd`, `prod1` and `live01`, and an enabled TypeScript adapter stays disabled when its hosting platform marks the runtime as production.

### Upgrade

- This version has required upgrade steps; follow the [upgrade guide](https://github.com/8lines/gauntlet/blob/next-adapter-v0.1.9/docs/upgrades/next-adapter/0.1.9.md).
