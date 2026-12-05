# Changelog

All notable changes to this project are recorded here. Released artifacts are immutable; corrections receive a new semantic version.

This is the changelog of the `gauntlet` application unit: the server, the
dashboard and widget panel, the container image, the Helm chart and the
Compose distribution. Up to 0.1.8 every package was released together with the
application and is recorded here. Each other release unit has its own
changelog: [`protocol`](packages/protocol/CHANGELOG.md),
[`dashboard-client`](packages/dashboard-client/CHANGELOG.md),
[`typescript-core`](packages/typescript/core/CHANGELOG.md),
[`typescript-node`](packages/typescript/node/CHANGELOG.md),
[`next-adapter`](packages/typescript/next/CHANGELOG.md),
[`conformance-runner`](conformance/runner/CHANGELOG.md),
[`widget`](packages/widget/CHANGELOG.md),
[`e2e`](packages/e2e/CHANGELOG.md),
[`php-core`](packages/php/core/CHANGELOG.md),
[`symfony-bundle`](packages/php/symfony-bundle/CHANGELOG.md),
[`java-core`](packages/java/core/CHANGELOG.md),
[`spring-boot-starter`](packages/java/spring-boot-starter/CHANGELOG.md) and
[`skills`](skills/CHANGELOG.md).

## Unreleased

## [0.3.0] - 2026-12-05

### Changed

- Every protocol profile, capability, conformance format and idempotency key now uses the `gauntlet-` prefix instead of the legacy `tc-` prefix, with no aliases for the old names, `TcSchemaCore` is now `GauntletSchemaCore` in PHP and Java, and `assertTcSchemaCore` is now `assertGauntletSchemaCore` in `@8lines/gauntlet-protocol`.
- Updated `protocol` to 0.2.0.
- Updated `dashboard-client` to 0.2.0.

### Security

- The Compose wrapper refuses to start Gauntlet on a wildcard or public bind address and gains a `./gauntlet check` preflight, and the Helm chart requires password authentication and an explicit privacy review for ingress classes it cannot verify.
- The server throttles parallel login attempts, refuses cross-site API and MCP requests even with authentication off, can restrict accepted host names, sends security headers and a stricter content security policy, bounds slow requests, and adds a preflight check command.

### Upgrade

- This version has required upgrade steps; follow the [upgrade guide](https://github.com/8lines/gauntlet/blob/v0.3.0/docs/upgrades/gauntlet/0.3.0.md).

## [0.2.5] - 2026-11-03

### Added

- Gauntlet can be served below a URL path prefix such as `/tester` on a host shared with other applications, set with `basePath` in the configuration or `GAUNTLET_BASE_PATH`, with the dashboard, API, widget, MCP endpoint and session cookie all below the prefix and `/health` and `/ready` still at the root.
- The Helm chart can take the authentication signing secret from an existing Secret with `auth.existingSecret`, accepts `config.auth` for password sign-in, and adds container environment variables with `extraEnv` and `envFrom`.

### Upgrade

- This version has optional upgrade steps; see the [upgrade guide](https://github.com/8lines/gauntlet/blob/v0.2.5/docs/upgrades/gauntlet/0.2.5.md).

## [0.2.4] - 2026-11-03

### Security

- Updated the server's MCP SDK to `@modelcontextprotocol/server` 2.4.0 and `@modelcontextprotocol/node` 2.1.2, `zod` to 4.6.7, `fast-uri` to 3.1.9 and 4.2.3, and the dashboard build to `vite` 8.2.4 to clear current dependency advisories.

## [0.2.3] - 2026-10-12

### Fixed

- The dashboard and the widget show that a run is starting while the application has not answered yet, instead of an empty result.

## [0.2.2] - 2026-10-12

### Changed

- The dashboard environment switcher groups environments under their application and names each one once, from the application's manifest.

## [0.2.1] - 2026-10-07

### Added

- You can pin the operations you use often so they appear in a Pinned section at the top of the dashboard sidebar and the widget, stored per user and target in Gauntlet's SQLite database under `GAUNTLET_DATA_DIR` (in memory when it is not set).

### Changed

- The operation screen fills the dashboard width with Input and Result side by side, a collapsible details sidebar with the operation's behaviour, recent runs and definition, and an Execute button.
- Gauntlet reuses a target's last online manifest for five seconds and reads each operation definition from the adapter once per revision, so the dashboard and the widget load the catalog faster.
- The widget lists operations with their impact badge, two-line descriptions and an icon link to Gauntlet, shows the cached catalog at once, and opens an operation with its description collapsed above Run and Advanced tabs.

### Security

- Updated the MCP client used by the server tests to 2.2.0 and pinned the workspace's transitive `sharp` to 0.35.5 and `source-map-js` to 1.2.2 to clear current dependency advisories.

### Upgrade

- This version has optional upgrade steps; see the [upgrade guide](https://github.com/8lines/gauntlet/blob/v0.2.1/docs/upgrades/gauntlet/0.2.1.md).

## [0.2.0] - 2026-10-04

### Added

- Gauntlet can require a shared or per-user password and static API tokens for the dashboard, widget, REST API and MCP endpoint.

## [0.1.9] - 2026-10-04

### Fixed

- The dashboard states an operation's exact time limit, such as 1 min 30 s, instead of rounding it to whole minutes.

## [0.1.8] - 2026-10-03

### Added

- Run URLs: every run has its own address, so a result can be reloaded, shared and reopened.
- The dashboard lists your recent runs from this browser on the environment overview and in search.
- The operation catalog is a filterable table showing each operation's impact and what to expect before running it.

### Changed

- Rebuilt the dashboard and widget panel on shadcn/ui with Geist type, a monochrome palette and colour reserved for state.
- Recent runs are stored under `gauntlet.recent-runs.v1` and shared by the dashboard and widget when the host application and Gauntlet are on the same site (browsers that partition third-party storage keep a separate list in the widget); runs recorded by earlier widget versions are not carried over.
- Run buttons are named after their operation for every impact; destructive operations are marked by colour and a confirmation instead of a suffix.

## [0.1.7] - 2026-10-01

### Fixed

- Removed redundant borders around the dashboard sidebar, active navigation item, and overview cards.

## [0.1.6] - 2026-09-30

### Fixed

- Updated the Next.js example to 16.3.6, pinned the workspace's transitive `brace-expansion` dependency to 5.0.12, and upgraded the Java Jackson BOM to 3.1.7 to clear current dependency advisories.

## [0.1.2] - 2026-09-29

### Fixed

- Post-publication verification now retries temporarily missing registry artifacts for up to 10 minutes, while failing immediately when a visible artifact has conflicting evidence.

## [0.1.1] - 2026-09-29

### Added

- Dashboard settings now include an MCP connection section with an editable server URL and a copyable Streamable HTTP client configuration.
- The dashboard footer displays the application version.

### Changed

- Refined dashboard typography, spacing, surfaces, and controls, with subtle motion that respects reduced-motion preferences.

### Fixed

- Release verification follows GitHub Packages redirects when checking published Maven artifacts.

## [0.1.0] - 2026-09-28

### Added

- A responsive dashboard and Fastify control plane shipped together in one production image.
- Adapter v1 with definition-driven forms, presets, data sources, confirmation, dry-run policy, synchronous and asynchronous runs, progress, results, artifacts, follow-up actions, cancellation, uploads, SSE, and browser-session launch.
- Framework-neutral and transport packages for Node.js, Next.js, PHP, Symfony, Java, and Spring Boot.
- Shared base and extended HTTP conformance suites for every official adapter.
- Supported standalone Docker Compose and Helm deployment distributions for one explicitly configured environment and multiple application targets.
- Deterministic release staging for npm, Composer, Maven, Compose, Helm, OCI images, checksums, attestations, SBOMs, and installable AI skills.
- Operation placements: operations may declare a `global` or `subject`-scoped `placements` entry so the embeddable widget knows where to surface them on an application page, with optional JSON-Pointer bindings to prefill input from page context. A manifest with any placed operation advertises the `gauntlet-page-placements@1` profile.
- The `gauntlet_list_targets` MCP tool accepts an optional `subjectType` filter that limits returned operation summaries to those placed on that page subject.
- Embeddable widget server support: optional `widget.enabled` switch and per-target `widget.origins` in the v1 configuration, and `/widget/loader.js`, `/widget/`, `/widget/config.json` and `/widget/assets/*` served from `GAUNTLET_WIDGET_DIR` when enabled. Enabling the widget requires a Gauntlet image that ships the widget build at `GAUNTLET_WIDGET_DIR`, otherwise startup fails.
- `@8lines/gauntlet-widget` npm package with typed widget commands.
- Embeddable widget panel: a dashboard entry built into `dist-widget` and served from `GAUNTLET_WIDGET_DIR`, shown for a page's contextual and global placed operations, with search across the target's operations (label, description and tags), prefill from page context, recent runs, and closing through its own close button or Escape. The product image ships the built panel and loader alongside the dashboard.
- A local widget demo (`apps/dashboard/scripts/local-stack.mjs`) that starts a sample adapter, a widget-enabled control plane, and a host page for interactive testing across two origins.
- Gauntlet is open source under the Apache License 2.0. Every package, chart, Compose archive, and JAR ships the license text, and the repository carries a `NOTICE` file.
- Public distribution: the npm packages are published to `registry.npmjs.org`, the PHP packages to Packagist from the public `8lines/gauntlet-php-core` and `8lines/gauntlet-symfony-bundle` split repositories, and the image and Helm chart to public `ghcr.io/8lines`. The Java packages are published to GitHub Packages Maven, which requires a GitHub token to read.

### Security

- Adapters are disabled by default and reject production-like environment aliases without an override switch.
- Gauntlet compares structured instance and target environment identity before proxying an operation.
- Dynamic behavior is limited to explicitly registered typed operations and data sources; there is no generic SQL, shell, URL, route, topic, or class dispatcher.
- Release and consumer gates use pinned toolchains, isolated inputs, negative-path tests, private network topologies, and fail-closed artifact validation.
- Dashboard HTML responses send `Content-Security-Policy: frame-ancestors 'none'`; the widget panel may only be framed by configured target origins.
- Composer split repositories are published with per-repository SSH deploy keys against pinned GitHub host keys, and every published artifact is verified anonymously from its public registry.

### Known limitations

- Authentication is deferred in v0.1; both browser and adapter endpoints require a separately managed private network boundary.
- The control plane supports one replica and keeps dashboard run projections in process memory, so restarts lose local history.
- Durable application work, rollback data, authorization, audit trails, and shared execution state remain application responsibilities.
- Gauntlet supports non-production use only; there is no production environment kind or bypass.

[0.1.1]: https://github.com/8lines/gauntlet/releases/tag/v0.1.1
[0.1.2]: https://github.com/8lines/gauntlet/releases/tag/v0.1.2
[0.1.6]: https://github.com/8lines/gauntlet/releases/tag/v0.1.6
[0.1.7]: https://github.com/8lines/gauntlet/releases/tag/v0.1.7
[0.1.0]: https://github.com/8lines/gauntlet/releases/tag/v0.1.0
