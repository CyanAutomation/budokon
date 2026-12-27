# Fallow v4 advisory adoption

The changed-code advisory audit pins `fallow@4.0.1` exactly. The root
`package-lock.json` records npm integrity
`sha512-LcfTW4CIIZmfN3usIu3lkBIACM5D1ulbJmt/B/GRSDCnGqO8Ryd2gTZrcSBpxbZssvjetI058KbUwhWco8X3NQ==`
and the platform packages. Verify the installed CLI with
`./node_modules/.bin/fallow --version`; do not use a global or unpinned copy.

## Keep the mandatory health gate on v3

`npm run health` remains the mandatory coverage-aware health gate. It generates
V8 coverage and invokes the separate `fallow-legacy` npm alias, exactly
`fallow@3.30.0`, with minimum score 80, minimum severity `high`, hotspots,
targets, and `coverage/v8`. Its `.fallowrc.json` file, thresholds, analysis
scope, and coverage input remain the legacy policy. Verify
`node node_modules/fallow-legacy/bin/fallow --version` independently before
and after changes. The advisory workflow does not run or replace this gate.

## Config preview and policy

Fallow 4.0.1's official
`fallow migrate v4 --preserve-v3-defaults` preview was reviewed before adding
`.fallowrc.v4.json`. The preview preserves the repository's architecture rule
pack, node-test framework detection and test entry points, explicit
runtime-neutral/runtime-specific/edge-worker/tooling zones, allowed edges, and
required boundary coverage. It materializes the v3 default rule severities so
the v4 defaults do not weaken Budokon's existing findings, and retains the
security candidates `security-sinks` and `server-leaks`.

The v4 config explicitly keeps test complexity in the gate with
`audit.gateTestFiles: true`. Its duplication settings preserve the existing
file set, including the configured test-file exclusions. The reporter and real
CLI fixture check both test inclusion and duplication scope. The repo has no
explicit prior `--no-css` policy, so the advisory keeps Fallow's default CSS
analysis and requires the `css` section. A CSS-less fixture confirms that v4's
default profile includes `css`; `--no-css` omits it and is accepted only when
the reporter receives `disabled`. Both `complexity` and `vital-signs` remain
required in either mode.

The migration tool also proposed changing a separate Fallow GitHub Action in
`release.yaml`. That workflow is outside the changed-code advisory migration
and remains as configured; the existing validation, release, security, and
deployment checks remain in place.

## Strict report handling

The TypeScript reporter has separate adapters for Fallow `3.59.1` schema 15
and Fallow `4.0.1` protocol 1/schema 1. CI passes the exact expected version,
styling mode, full merge base, and checked-out head. A head abbreviated by
Fallow is accepted only when Git resolves that prefix uniquely to the exact
checked-out commit. The reporter rejects a wrong version or schema, missing
analysis section, zero checked files, malformed attribution or diagnostics,
degraded analysis, gate/exit disagreement, and a base/head mismatch.

Fallow v4's output contract omits `workspace_diagnostics` when there are no
diagnostics. The reporter accepts that documented omission, while rejecting a
present non-array, malformed, or degraded list. It requires dead-code,
complexity, duplication, and architecture evidence and rejects reports that
mark those analyses skipped.

CI retains only the bounded validated projection for seven days. The full raw
report and stderr remain in the job log, with GitHub workflow commands disabled
while untrusted analyzer text is printed. Findings remain advisory;
installation, execution, schema, comparison, and artifact errors fail the job.

## Migration regression fixture

Dependabot PR [#312](https://github.com/CyanAutomation/budokon/pull/312) was
closed unmerged. Its Fallow advisory run
[failed the real locked-CLI reporter fixture](https://github.com/CyanAutomation/budokon/actions/runs/52082123161): the unchanged reporter test expected exit 0 and got 2 after the v4 CLI emitted its new report schema. The local reproduction with locked Fallow 4.0.1 produced the same `actual: 2`, `expected: 0` failure. The adapter test now runs the locked v4 CLI against real clean, warning, introduced-finding, CSS-profile, test-scope, duplication-scope, and execution-error fixtures; v3 schema fixtures remain covered separately.

Before changing the reporter, both locked CLIs were run against the same five
committed fixture trees, with the same full base and head SHAs:

| Fixture | Fallow 3.59.1 schema 15 | Fallow 4.0.1 protocol 1/schema 1 |
| --- | --- | --- |
| Clean change | pass, 1 changed file | pass, 1 changed file |
| Worsened complexity | warn, 1 worsened identity | warn, 3 per-rule worsened identities |
| Introduced unused file | fail, 1 dead-code finding | fail, 1 dead-code finding |
| Added complex test | warn, 1 introduced complexity identity | warn, 2 introduced identities: `high-cognitive-complexity` and `high-cyclomatic-complexity` |
| Duplicate production code | fail, 1 introduced clone group | fail, 1 introduced clone group |

The v4 reporter test asserts those two test complexity identities separately,
including their rule names and severities. This keeps the `#312` count visible
and fixes the stale-schema test failure without collapsing it back to zero.

For PR comparisons, fetch the actual target branch, resolve the target SHA, and
run `bash scripts/resolve-fallow-merge-base.sh <full-target-sha>`. The helper
uses `git merge-base --all` and requires one full result. Criss-cross history
is an execution error; do not replace this with bare `git merge-base` or pick
one returned SHA.

## Reporter complexity review

Independent raw review of PR head `a6a97c0` found eight introduced identities:
one error-level `high-cyclomatic-complexity` on `hasV4Sections`, one
error-level `high-cognitive-complexity` on `classifyAudit`, and six
`high-crap-score` warnings on `hasV4Sections`, `hasV3Sections`,
`diagnosticsState`, `v4ComplexityIdentity`, `v4CodeIdentity`, and
`hasConsistentGates`. Every CRAP result used `coverage_source: estimated`;
the advisory command did not pass coverage input. The mandatory health gate's
measured V8 coverage remains separate and unchanged.

The follow-up splits section checks and classification phases into small
helpers while retaining the same versions, severities, report requirements,
comparison scope, gates, and coverage policy. A new test rejects a v4 report
whose `base_snapshot_skipped` flag is true; it failed before the check was
added and passes after the fix. On the final working tree, Fallow 4.0.1's
raw audit passes with zero findings both without coverage (estimated mode,
matching PR CI) and with freshly generated `coverage/v8` supplied for a
measured comparison. The coverage run passed all 407 tests.
