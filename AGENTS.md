# Instructions for coding agents

## Programmatic capability parity

- For each meaningful user-visible data read or domain action, provide a documented, typed, tested programmatic equivalent where appropriate. Share domain logic, validation, and authorization across callers. Do not weaken authorization, expose privileged operations outside existing authorization/trust boundaries, or add endpoints for presentation-only behavior. New features should demonstrate parity or document a concise rationale.
- BU-DO-KON is itself a REST and MCP service; keep its OpenAPI contract, REST handlers, and MCP tools aligned with shared domain behavior.

## Changed-code Fallow audit (advisory)

- Use Node 26 and install the lockfile with `npm ci --ignore-scripts` for the advisory job. Run only the lockfile-installed Fallow binary; the root package pins Fallow `4.0.1` exactly and `package-lock.json` records its package and platform-binary integrity.
- The changed-code audit uses `.fallowrc.v4.json`. It was generated from the official `fallow migrate v4 --preserve-v3-defaults` preview and reviewed for this repository. Keep its entries, rule severities, security candidates, test gates, duplication scope, and architecture boundaries aligned with the v3 policy in `.fallowrc.json`.
- After staging JavaScript or TypeScript changes, run `npm run fallow:staged`. Review the verdict, checked-file count, attribution, gate outcomes, and introduced findings. A malformed, incomplete, degraded, zero-file, or version-mismatched report is unverified, not clean. Findings remain advisory.
- Before declaring a PR ready, set `TARGET_BRANCH` from the actual PR target and run `git fetch --no-tags origin "refs/heads/$TARGET_BRANCH"`. Resolve `target_sha="$(git rev-parse --verify 'FETCH_HEAD^{commit}')"`, then `base="$(bash scripts/resolve-fallow-merge-base.sh "$target_sha")"`. The helper requires exactly one full SHA from `git merge-base --all`; empty and criss-cross comparisons fail instead of selecting an arbitrary best base. Resolve and validate `head="$(git rev-parse --verify 'HEAD^{commit}')"`, then run `npm run fallow:audit -- --base "$base" --gate new-only --format json`. Review the validated report and all inherited versus introduced findings.
- The PR workflow checks the locked Fallow version, runs the strict v3 schema-15 and v4 protocol-1/schema-1 reporter tests, and retains only a bounded validated artifact for seven days. Raw analyzer output stays in the job log with workflow commands disabled. Do not use unpinned `npx` for Fallow.

## Mandatory health gate

- Keep `npm run health` as the required coverage-aware gate. It runs the test coverage generator and then `fallow-legacy@3.30.0` with `--min-score 80 --min-severity high --hotspots --targets --coverage coverage/v8`.
- Verify `node node_modules/fallow-legacy/bin/fallow --version` independently before and after changes. Do not upgrade or replace that alias, its `.fallowrc.json` configuration, its thresholds, scope, or coverage input as part of the changed-code audit migration.
- The root `fallow@4.0.1` package is only for the advisory audit and uses the separate `.fallowrc.v4.json` config. Do not treat its health output as the required legacy health gate.

## Other checks

- Keep existing tests, typechecking, validation, OpenAPI checks, artifact checks, dependency review, workflow linting, and security checks. Do not auto-fix, broaden exclusions, or suppress findings to clear an audit.
- Fallow security findings are candidates for review, not verified vulnerabilities. Never report them as a substitute for security review.
