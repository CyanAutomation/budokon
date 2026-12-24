# Instructions for coding agents

## Fallow changed-code audit (advisory)

- Use the repository's supported Node version and install locked dependencies with `npm ci`.
- After staging JavaScript or TypeScript changes, run `npm run fallow:staged` before committing. Fix or explain introduced findings and report the result in the PR. Treat tooling errors as unverified, not a pass.
- Before declaring a PR ready, set `TARGET_BRANCH` from the actual PR target, not an assumed default. Run `git fetch --no-tags origin "refs/heads/$TARGET_BRANCH"`; only if the fetch succeeds, resolve the full branch comparison with `base="$(git merge-base HEAD FETCH_HEAD)"`, then run `npm run fallow:audit -- --base "$base" --gate new-only --format json`. If the target is missing, fetch fails, or the base is empty or cannot be resolved, stop and report the audit as unverified. The full-branch audit includes committed changes that a staged-only audit misses. Review and report the actual verdict (clean, warnings, introduced findings, or execution error); never infer a clean audit from a green advisory job.
- The advisory changed-code audit uses lockfile-installed signed Fallow 3.59.1. The existing mandatory coverage-aware health report temporarily retains the exact lockfile-installed fallow-legacy alias to 3.30.0: a 3.59.1 run exposed inherited high complexity in scripts/check-kaseki.ts. Resolve that finding separately and prove the existing coverage/score/severity gate on 3.59.1 before removing the alias; do not weaken thresholds.
- Do not auto-fix, broaden exclusions or suppress findings to clear this audit. Preserve existing tests and checks. The PR audit is advisory.

Successful Fallow execution is required for a green audit job; valid findings remain advisory. Review bounded finding identities and the exact-head validated JSON artifact (seven-day retention). Report audit install, execution, base resolution, validation, and artifact failures as unverified; never treat inherited debt as a merge gate.
