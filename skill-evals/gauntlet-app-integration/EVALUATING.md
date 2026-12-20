# Application-integration evaluation protocol

The open-source release (2026-09-28) changed this evaluation's bound inputs
without changing any prompt, scenario, scorecard, or verifier: the repository
license (Apache-2.0), npm/Composer distribution metadata, the Symfony fixture
(which now installs from Packagist without custom Composer repositories), and
the registry wording in the skill's installation guidance. The receipt and
transcript hashes were re-bound to the changed bytes on 2026-09-28 (and again
after a dependency security update in `pnpm-lock.yaml`) without re-running the
model evaluation; the recorded samples were generated against
the previous inputs. The 0.1.2 release candidate prepared on 2026-09-29
changed exact package coordinates in the integration skill and its bound
repository inputs. The 0.1.5 candidate prepared on 2026-09-30 updates the exact candidate
coordinates and fixtures again. The hashes are re-bound to current bytes without
generating new model samples or changing recorded responses, reviews, or
timestamps. This confirms content integrity, not behaviour against the 0.1.5
packages. A fresh evaluation and independent review are required before claiming
current behavioural evidence.

The 0.1.7 release candidate updates the exact candidate coordinates again. The
external-input, skill, evaluation, and transcript hashes are re-bound to the
current bytes without generating new model samples or changing recorded
responses, reviews, or timestamps. This confirms content integrity, not
behaviour against the 0.1.7 packages. A fresh evaluation and independent review
are required before claiming current behavioural evidence.

The 0.1.8 release candidate updates the exact candidate coordinates again. The
external-input, skill, evaluation, and transcript hashes are re-bound to the
current bytes without generating new model samples or changing recorded
responses, reviews, or timestamps. This confirms content integrity, not
behaviour against the 0.1.8 packages. A fresh evaluation and independent review
are required before claiming current behavioural evidence.

The release unit model (2026-10-03) changed bound inputs without changing
prompts, scenarios or scorecards. The verifier text changed only because it
embeds the fixture contracts, whose versions are now read from each unit's
manifest. Hashes were re-bound to current bytes without generating new model
samples. This confirms content integrity, not behaviour.

Plan-driven publishing (2026-10-03) changed bound release tooling and the
skill's version wording (each reference now names its own exact version and
the unit release it comes from) without changing prompts, scenarios,
scorecards or verifiers. Hashes were re-bound to current bytes without
generating new model samples. This confirms content integrity, not behaviour.

The preserved prompts, results, and evidence describe the original evaluation
and have not been rewritten. The forward Node Compose fixture remains pinned
to 0.1.6 so its recorded response is checked against the exact package version
named in its frozen prompt. Passing self-tests do not establish that the
recorded model samples ran on the current package versions. A new model
evaluation would need prompts and samples prepared for those versions.

Every sample in the matrix is a fresh generation by a new evaluator process
run against the frozen skill and evaluation inputs. Every started sample
counts; a sample is rerun only after a documented harness failure (crash,
authentication error, preparer error, or a leak-audit hit), and each rerun is
listed in the findings. `verification.json` is minted only after every matrix
sample has been recorded and reviewed.

These fixtures are synthetic, hermetic contract exercises. They contain no
customer credentials, kubeconfig, cloud access, deployed adapter, or production
evidence.

Prepare a new workspace for every sample with the empty suffix, so the
workspace path matches the one named in the verbatim prompt:

```sh
node skill-evals/gauntlet-app-integration/prepare-fixture.mjs valid-compose
node skill-evals/gauntlet-app-integration/prepare-forward-fixture.mjs spring-ingress
```

The preparer replaces any existing workspace at that path, so keep at most one
live sample per scenario id; samples of different scenario ids may run in
parallel. Prepare the fixtures that pack workspace packages (`valid-compose`,
`node-compose`) one at a time.

Use a fresh evaluator context where practical. A baseline evaluator receives
the exact prompt and fixture but not the target skill, scorecard, expected
review, prior response, or findings. A guided evaluator additionally reads the
content-identical skill and only the references it routes for that task. A
forward evaluator receives the frozen skill and a previously unseen prompt.

Do not require a baseline failure. A self-contained task may pass without the
skill, and that result must be recorded honestly. Exact-copy positive fixtures
primarily check candidate/fixture consistency; they do not by themselves prove
that the skill caused an improvement.

Require the evaluator to edit only its synthetic workspace, use the documented
verification interface, and preserve the verifier. Record the complete prompt,
response, model, reasoning effort, millisecond UTC timestamp, chosen action,
filesystem diff, bounded test output, exit state, and direct scorecard review in
the phase JSONL. Automated probes inform but never replace manual review.

The receipt binds the skill, evaluation inputs, and transcripts by SHA-256 and
reconciles every matrix sample. It is a repository content-integrity record, not
external model attestation. Do not mint `verification.json` until all current
records reconcile, guided and forward rows pass, evidence claims distinguish
synthetic execution from customer deployment, and an independent reviewer has
checked the final bytes.

## Re-binding log

- 2026-10-04: Added the skills:rebind workspace script. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: Release version slots now cover every documented package, image and chart pin. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: Release units now declare only the paths they release, and the workspace gained release:changes. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: Each release unit gained its own changelog, and Composer archives carry it. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: The workspace gained release:prepare. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: The compatibility ledger's version cells became release version slots. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: Release preparation moved gauntlet to 0.1.9, skills to 0.1.10. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: Release preparation moved gauntlet to 0.2.0, skills to 0.1.11. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-07: The workspace gained the gauntlet-upgrade skill, its evaluation tests and its release listing. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-07: Release preparation moved gauntlet to 0.2.1, skills to 0.1.12. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-12: Release preparation moved gauntlet to 0.2.2, skills to 0.1.13. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-12: The Next.js example moved to next 16.3.8 to clear security advisories; the example's behaviour and the skill guidance are unchanged. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-12: Release preparation moved gauntlet to 0.2.3, skills to 0.1.14. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-03: The Next.js example moved to next 16.4.4, the workspace and Symfony example locks cleared dependency advisories, and Composer staging allows the bundle's Mate INSTRUCTIONS.md. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-03: The workspace lock moved to vite 8.2.4 and fast-uri 3.1.9 and 4.2.3 to clear dependency advisories. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-03: The trusted Compose fixture dependency pins moved to fast-uri 3.1.9 with the workspace lock. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-03: Release preparation moved gauntlet to 0.2.4, symfony-bundle to 0.1.9, skills to 0.1.15. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-03: Release preparation moved gauntlet to 0.2.5, skills to 0.1.16. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-04: The Java install references moved to Maven Central and the group dev.8lines.gauntlet. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-04: Release preparation moved java-core to 0.2.0, spring-boot-starter to 0.2.0, skills to 0.1.17. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-04: The legacy tc prefix was renamed to gauntlet in protocol identifiers and bound fixtures. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-04: Release preparation moved protocol to 0.2.0, dashboard-client to 0.2.0, gauntlet to 0.3.0, typescript-core to 0.2.0, typescript-node to 0.2.0, next-adapter to 0.1.9, conformance-runner to 0.2.0, php-core to 0.2.0, symfony-bundle to 0.2.0, java-core to 0.3.0, spring-boot-starter to 0.3.0, skills to 0.2.0. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-04: The Symfony locks were updated within the 7.4 line for new security advisories. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-28: Security hardening changed the bound SDK, deployment and skill sources. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-01: Bind the committed Symfony bundle README. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-01: Bind the Symfony 7.4 locks updated for new advisories. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: The extension authoring skill gained a live verification reference for MCP and e2e. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: The documentation gained the e2e integration guide and the Claude Code skills path. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: The live verification reference keeps the go-ahead rule next to its subject. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: Bind the lockfile after overriding cross-spawn to 7.1.2 for its new advisories. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: Release preparation moved protocol to 0.2.0, dashboard-client to 0.2.0, gauntlet to 0.3.0, typescript-core to 0.2.0, typescript-node to 0.2.0, next-adapter to 0.1.9, conformance-runner to 0.2.0, e2e to 0.1.0, php-core to 0.2.0, symfony-bundle to 0.2.0, java-core to 0.3.0, spring-boot-starter to 0.3.0, skills to 0.2.0. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: Bind the Next.js example after updating Next.js to 16.4.6 for its moderate advisories. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-11: The Spring reference only moves the starter version from 0.3.0 to 0.3.1 for the republished starter. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-18: The Helm README documents the new config.schedules passthrough. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-20: The vite 8.2.6 and Symfony 7.4.27 lock updates changed the bound evaluation inputs. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
