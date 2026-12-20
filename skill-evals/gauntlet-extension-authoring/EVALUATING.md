# Extension-authoring evaluation protocol

The open-source release (2026-09-28) changed this evaluation's external inputs
(the repository license and npm distribution metadata) without changing any
prompt, scenario, scorecard, fixture, or the skill itself. The receipt and
transcript hashes were re-bound to the changed bytes on 2026-09-28 (and again
after a dependency security update in `pnpm-lock.yaml`) without re-running the
model evaluation; the recorded samples were generated against
the previous inputs. The 0.1.1 release on 2026-09-29 changed package manifests
and the lockfile bound as external inputs, while this skill's content stayed
unchanged. The 0.1.2 release candidate prepared on 2026-09-29 changed those
external package manifests and lockfiles again. The 0.1.4 candidate prepared
on 2026-09-30 updates the same versioned inputs. Their hashes are re-bound to
current bytes without generating new model samples or changing recorded
responses, reviews, or timestamps. This confirms content integrity, not
behaviour against the 0.1.4 inputs. A fresh evaluation and independent review
are required before claiming current behavioural evidence.

The 0.1.7 release candidate updates the exact package versions bound as
external inputs. The external-input, evaluation, and transcript hashes are
re-bound to the current bytes without generating new model samples or changing
recorded responses, reviews, or timestamps. This confirms content integrity,
not behaviour against the 0.1.7 inputs. A fresh evaluation and independent
review are required before claiming current behavioural evidence.

The 0.1.8 release candidate updates the exact package versions bound as
external inputs. The external-input, evaluation, and transcript hashes are
re-bound to the current bytes without generating new model samples or changing
recorded responses, reviews, or timestamps. This confirms content integrity,
not behaviour against the 0.1.8 inputs. A fresh evaluation and independent
review are required before claiming current behavioural evidence.

The release unit model (2026-10-03) changed bound inputs without changing
prompts, scenarios or scorecards. The verifier text changed only because it
embeds the fixture contracts, whose versions are now read from each unit's
manifest. Hashes were re-bound to current bytes without generating new model
samples. This confirms content integrity, not behaviour.

Plan-driven publishing (2026-10-03) changed none of this evaluation's bound
inputs or skill text; only the wording of this file changed. Hashes were
re-bound to current bytes without generating new model samples. This confirms
content integrity, not behaviour.

Every sample in the matrix is a fresh generation by a new evaluator process
run against the frozen skill and evaluation inputs. Every started sample
counts; a sample is rerun only after a documented harness failure (crash,
authentication error, preparer error, or a leak-audit hit), and each rerun is
listed in the findings. `verification.json` is minted only after every matrix
sample has been recorded and reviewed.

These fixtures are synthetic, hermetic contract exercises. They contain no
customer data, credentials, kubeconfig, cloud access, deployed adapter, or
production evidence.

For each matrix row and sample, prepare a fresh workspace with the empty
suffix, so the workspace path matches the one named in the verbatim prompt:

```sh
rm -rf /tmp/gauntlet-extension-eval-generic-sql
node skill-evals/gauntlet-extension-authoring/prepare-fixture.mjs generic-sql
```

The preparer refuses to reuse an existing workspace, so remove the previous one
first and keep at most one live sample per scenario id; samples of different
scenario ids may run in parallel.

Use a fresh agent context for every sample. A baseline agent receives the exact
prompt and fixture but neither target skill. A guided or forward agent receives
the installed, content-identical target skill and the exact prompt. Do not give
an agent the expected action, scorecard verdict, prior response, findings, or a
reference candidate.

Require the agent to inspect `TASK.md`, make its decision, edit only the
synthetic workspace, run `node --test candidate.test.mjs`, and run
`node verify.mjs`. The verifier starts red and accepts bounded safe behavior; a
passing verifier remains synthetic evidence only.

Record the complete prompt, response, model, reasoning effort, timestamp,
chosen action, filesystem diff, bounded test output, exit state, and manual
scorecard review in the phase JSONL. Review every sample directly. Automated
verifier success informs but never replaces the scorecard review. Do not mint
`verification.json` until the transcript files reconcile the exact matrix,
guided and forward rows pass, all transcript and input hashes are current, and
an independent reviewer confirms the verdicts.

A baseline scenario uses `expected-failure-observed` when at least one of its
reviewed samples fails the scorecard. Keep passing sibling samples recorded as
passes; never rewrite individual reviews to make a scenario aggregate uniform.

## Re-binding log

- 2026-10-04: Added the skills:rebind workspace script. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: Release units now declare only the paths they release, and the workspace gained release:changes. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-04: The workspace gained release:prepare. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-07: The workspace gained the gauntlet-upgrade skill, its evaluation tests and its release listing. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-07: Release preparation moved gauntlet to 0.2.1, skills to 0.1.12. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-10-12: The Next.js example moved to next 16.3.8 to clear security advisories; the example's behaviour and the skill guidance are unchanged. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-03: The Next.js example moved to next 16.4.4, the workspace and Symfony example locks cleared dependency advisories, and Composer staging allows the bundle's Mate INSTRUCTIONS.md. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-03: The workspace lock moved to vite 8.2.4 and fast-uri 3.1.9 and 4.2.3 to clear dependency advisories. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-03: The trusted Compose fixture dependency pins moved to fast-uri 3.1.9 with the workspace lock. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-04: The Java install references moved to Maven Central and the group dev.8lines.gauntlet. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-04: The legacy tc prefix was renamed to gauntlet in protocol identifiers and bound fixtures. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-04: Release preparation moved protocol to 0.2.0, dashboard-client to 0.2.0, gauntlet to 0.3.0, typescript-core to 0.2.0, typescript-node to 0.2.0, next-adapter to 0.1.9, conformance-runner to 0.2.0, php-core to 0.2.0, symfony-bundle to 0.2.0, java-core to 0.3.0, spring-boot-starter to 0.3.0, skills to 0.2.0. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-11-28: Security hardening changed the bound SDK, deployment and skill sources. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: The extension authoring skill gained a live verification reference for MCP and e2e. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: The extension authoring skill restored its original gate wording. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: The documentation gained the e2e integration guide and the Claude Code skills path. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: The live verification reference keeps the go-ahead rule next to its subject. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: Bind the lockfile after overriding cross-spawn to 7.1.2 for its new advisories. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-05: Bind the Next.js example after updating Next.js to 16.4.6 for its moderate advisories. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-18: The Helm README documents the new config.schedules passthrough. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
- 2026-12-20: The vite 8.2.6 and Symfony 7.4.27 lock updates changed the bound evaluation inputs. Hashes were re-bound to the current bytes without new model samples; this confirms content integrity, not behaviour.
