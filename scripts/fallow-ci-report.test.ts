import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAudit, summarize } from './fallow-ci-report.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const sample = (verdict: string) => ({
  kind: 'audit', command: 'audit', schema_version: 15, verdict,
  changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
  attribution: {
    gate: 'new-only',
    dead_code_introduced: 0, dead_code_inherited: 12,
    complexity_introduced: 0, complexity_inherited: 3,
    duplication_introduced: 0, duplication_inherited: 5,
    complexity_worsened: 1, diff_risk_introduced: 0,
  },
  gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
});

test('clean, warnings and introduced findings are distinct advisory outcomes', () => {
  const cases: [string, number, string][] = [['pass', 0, 'Clean'], ['warn', 0, 'Warnings'], ['fail', 1, 'Introduced findings']];
  for (const [verdict, status, label] of cases) {
    const result = classifyAudit(sample(verdict), status, base, head);
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
    assert.match(summarize(result), /Dead code \| 0 \| 12/);
  }
});

test('runner errors, malformed/missing reports and mismatched verdicts fail visibly', () => {
  const cases: [unknown, number, string, string][] = [
    [sample('pass'), 2, base, head],
    [sample('pass'), 127, base, head],
    [undefined, 0, base, head],
    [{ verdict: 'pass' }, 0, base, head],
    [sample('pass'), 1, base, head],
    [sample('fail'), 0, base, head],
    [sample('pass'), 0, 'c'.repeat(40), head],
    [sample('pass'), 0, base, 'c'.repeat(40)],
    [{ ...sample('pass'), attribution: { gate: 'all' } }, 0, base, head],
    [{ ...sample('pass'), attribution: { gate: 'new-only' } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'fail', enforced: true } } }, 0, base, head],
  ];
  for (const [report, status, actualBase, actualHead] of cases) {
    const result = classifyAudit(report, status, actualBase, actualHead);
    assert.equal(result.exit, 2);
    assert.equal(result.label, 'Audit execution error');
  }
});


test('CLI writes a truthful summary and distinguishes malformed output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-reporter-'));
  const reportFile = join(dir, 'report.json');
  const summaryFile = join(dir, 'summary.md');
  const reporter = fileURLToPath(new URL('./fallow-ci-report.ts', import.meta.url));
  const env = { ...process.env, GITHUB_STEP_SUMMARY: summaryFile };
  try {
    writeFileSync(reportFile, JSON.stringify(sample('fail')));
    const valid = spawnSync(process.execPath, [reporter, reportFile, '1', base, head], { env, encoding: 'utf8' });
    assert.equal(valid.status, 0, valid.stderr);
    assert.match(valid.stdout, /Fallow: Introduced findings/);
    assert.match(readFileSync(summaryFile, 'utf8'), /Fallow: Introduced findings/);

    writeFileSync(reportFile, 'invalid JSON');
    const invalid = spawnSync(process.execPath, [reporter, reportFile, '0', base, head], { env, encoding: 'utf8' });
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.match(invalid.stderr, /Invalid or incomplete changed-code audit JSON/);
    assert.match(readFileSync(summaryFile, 'utf8'), /Fallow: Audit execution error/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
