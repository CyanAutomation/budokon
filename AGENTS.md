# Instructions for coding agents

## Fallow changed-code audit (advisory)

- Use the repository's supported Node version and install locked dependencies with `npm ci`.
- After staging JavaScript or TypeScript changes, run `npm run fallow:staged` before committing. Fix or explain introduced findings and report the result in the PR. Treat tooling errors as unverified, not a pass.
- Before declaring a PR ready, fetch the current PR target branch (normally `origin/main`). Resolve the full branch comparison with `base="$(git merge-base HEAD origin/main)"` (substitute the actual target ref when different), then run `npm run fallow:audit -- --base "$base" --gate new-only --format json`. If the base is missing or cannot be resolved, report the audit as unverified. The full-branch audit includes committed changes that a staged-only audit misses. Review and report the actual verdict (clean, warnings, introduced findings, or execution error); never infer a clean audit from a green advisory job.
- The existing Fallow 3.30.0 health report remains unchanged; the advisory audit uses 3.58.0 because 3.30.0 does not support staged checks.
- Do not auto-fix, broaden exclusions or suppress findings to clear this audit. Preserve existing tests and checks. The PR audit is advisory.
