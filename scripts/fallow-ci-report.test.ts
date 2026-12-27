import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactReport, classifyAudit as classifyFallowAudit, summarize } from './fallow-ci-report.js';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const advisoryWorkflow = readFileSync(new URL('../.github/workflows/fallow-advisory.yml', import.meta.url), 'utf8');
const classifyAudit = (
  report: unknown,
  status: number,
  actualBase = base,
  actualHead = head,
  version: '3.59.1' | '4.0.1' = '3.59.1',
  stylingMode: 'enabled' | 'disabled' = 'enabled',
) => classifyFallowAudit(report, status, actualBase, actualHead, version, stylingMode);
const sample = (verdict: string): any => ({
  kind: 'audit', command: 'audit', version: '3.59.1', schema_version: 15, verdict,
  changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
  attribution: {
    gate: 'new-only',
    dead_code_introduced: 0, dead_code_inherited: 12,
    complexity_introduced: 0, complexity_inherited: 3,
    duplication_introduced: 0, duplication_inherited: 5,
    complexity_worsened: 1, diff_risk_introduced: 0,
  },
  gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
  dead_code: { schema_version: 13, total_issues: 0, summary: {}, workspace_diagnostics: [] },
  complexity: { schema_version: 14, findings: [], summary: {}, vital_signs: {} },
  duplication: { schema_version: 10, clone_groups: [], stats: {} },
});

const sampleV4 = (verdict: string): any => {
  const hasFinding = verdict === 'fail';
  const deadCodeFindings = hasFinding ? [{
    rule: 'unused-file', severity: 'error', location: { path: 'src/unused.ts' },
    details: { path: 'src/unused.ts', introduced: true, effective_severity: 'error' },
  }] : [];
  return {
    kind: 'audit', command: 'audit', protocol_version: 1, schema_version: 1,
    version: '4.0.1', verdict, exit_code: verdict === 'fail' ? 1 : 0,
    changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
    attribution: {
      gate: 'new-only',
      dead_code_introduced: hasFinding ? 1 : 0, dead_code_inherited: 12,
      complexity_introduced: 0, complexity_inherited: 3, complexity_worsened: 1,
      duplication_introduced: 0, duplication_inherited: 5,
      styling_introduced: 0, styling_inherited: 0,
    },
    gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
    summary: {
      dead_code_findings: deadCodeFindings.length, dead_code_has_errors: hasFinding,
      complexity_findings: 0, duplication_clone_groups: 0,
      invalid_suppression_marker_findings: 0, invalid_threshold_override_findings: 0,
      by_rule: hasFinding ? { 'unused-file': 1 } : {}, total_findings: deadCodeFindings.length,
    },
    dead_code: { schema_version: 1, summary: { total_findings: deadCodeFindings.length }, findings: deadCodeFindings },
    health: { schema_version: 1, summary: { total_findings: 0 }, sections: ['complexity', 'vital-signs', 'css'], findings: [] },
    duplication: { schema_version: 1, summary: { total_findings: 0 }, findings: [] },
    architecture: { schema_version: 1, summary: { total_findings: 0 }, findings: [] },
  };
};

test('advisory workflow launches its TypeScript reporter through the locked tsx runner', () => {
  assert.match(advisoryWorkflow, /^\s+\.\/node_modules\/\.bin\/tsx scripts\/fallow-ci-report\.ts /m);
  assert.doesNotMatch(advisoryWorkflow, /^\s+node scripts\/fallow-ci-report\.ts /m);
});

test('v4 requires its exact protocol, schema, version, complete analysis sections and matching exit status', () => {
  for (const [verdict, status, label] of [['pass', 0, 'Clean'], ['warn', 0, 'Warnings'], ['fail', 1, 'Introduced findings']] as const) {
    const result = classifyAudit(sampleV4(verdict), status, base, head, '4.0.1');
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
  }

  for (const report of [
    { ...sampleV4('pass'), version: '4.0.2' },
    { ...sampleV4('pass'), schema_version: 15 },
    { ...sampleV4('pass'), protocol_version: 2 },
    { ...sampleV4('pass'), health: undefined },
    { ...sampleV4('pass'), dead_code: undefined },
    { ...sampleV4('pass'), duplication: undefined },
    { ...sampleV4('pass'), architecture: undefined },
    { ...sampleV4('pass'), health: { sections: ['complexity'], findings: [] } },
    { ...sampleV4('pass'), changed_files_count: 0 },
    { ...sampleV4('pass'), exit_code: 1 },
    { ...sampleV4('pass'), workspace_diagnostics: [{ kind: 'source-parse-degraded', degrades_analysis: true }] },
    { ...sampleV4('pass'), workspace_diagnostics: [{ kind: 'bad', degrades_analysis: 'true' }] },
    { ...sampleV4('pass'), workspace_diagnostics: [{ kind: 'bad' }] },
    { ...sampleV4('pass'), health: { ...sampleV4('pass').health, findings: [null] } },
    { ...sampleV4('pass'), health: { ...sampleV4('pass').health, summary: { total_findings: 1 } } },
    { ...sampleV4('pass'), base_ref: 'c'.repeat(40) },
    { ...sampleV4('pass'), head_sha: 'c'.repeat(7) },
  ]) {
    const result = classifyAudit(report, 0, base, head, '4.0.1');
    assert.equal(result.exit, 2);
    assert.equal(result.label, 'Audit execution error');
  }
});

test('v4 rejects an audit that skipped its comparison-base snapshot', () => {
  const report = sampleV4('pass');
  report.base_snapshot_skipped = true;
  const result = classifyAudit(report, 0, base, head, '4.0.1');
  assert.equal(result.exit, 2);
  assert.equal(result.label, 'Audit execution error');
});

test('v4 CSS evidence follows an explicit styling mode while core health evidence stays required', () => {
  const noCss = sampleV4('pass');
  noCss.health.sections = ['complexity', 'vital-signs'];
  const disabled = classifyAudit(noCss, 0, base, head, '4.0.1', 'disabled');
  assert.equal(disabled.label, 'Clean');
  assert.equal(disabled.report.styling_mode, 'disabled');
  assert.equal(classifyAudit(noCss, 0, base, head, '4.0.1').exit, 2);

  for (const sections of [['vital-signs'], ['complexity'], []]) {
    const incomplete = sampleV4('pass');
    incomplete.health.sections = sections;
    assert.equal(classifyAudit(incomplete, 0, base, head, '4.0.1', 'disabled').exit, 2);
  }
});

test('v4 preserves separate per-rule complexity findings and architecture attribution', () => {
  const report = sampleV4('fail');
  report.health.findings = [
    {
      rule: 'high-cyclomatic-complexity', severity: 'error',
      location: { path: 'src/choose.ts', line: 8 },
      details: { name: 'choose', introduced: true },
    },
    {
      rule: 'high-cognitive-complexity', severity: 'error',
      location: { path: 'src/choose.ts', line: 8 },
      details: { name: 'choose', introduced: true },
    },
  ];
  report.architecture.findings = [{
    rule: 'boundary-violation', introduced: true,
    location: { path: 'src/choose.ts', line: 9 },
  }];
  report.health.summary.total_findings = report.health.findings.length;
  report.architecture.summary.total_findings = report.architecture.findings.length;
  report.summary.complexity_findings = report.health.findings.length;
  report.summary.total_findings = report.dead_code.findings.length
    + report.health.findings.length + report.architecture.findings.length;
  const result = classifyAudit(report, 1, base, head, '4.0.1');
  const artifact = artifactReport(result, base, head);
  const complexity = artifact.findings.filter(finding => finding.kind === 'complexity');
  assert.equal(complexity.length, 2);
  assert.deepEqual(complexity.map(finding => finding.rule), ['high-cyclomatic-complexity', 'high-cognitive-complexity']);
  assert.deepEqual(complexity.map(finding => finding.severity), ['error', 'error']);
  assert.equal(artifact.attribution.architecture_introduced, 1);
});

test('clean, warnings and introduced findings are distinct advisory outcomes', () => {
  for (const [verdict, status, label] of [['pass', 0, 'Clean'], ['warn', 0, 'Warnings'], ['fail', 1, 'Introduced findings']] as const) {
    const result = classifyAudit(sample(verdict), status, base, head);
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
    assert.match(summarize(result), /Dead code \| 0 \| 12/);
  }
});

test('runner errors, malformed/missing reports and mismatched verdicts fail visibly', () => {
  for (const [report, status, actualBase, actualHead] of [
    [sample('pass'), 2, base, head],
    [sample('pass'), 127, base, head],
    [undefined, 0, base, head],
    [{ verdict: 'pass' }, 0, base, head],
    [{ ...sample('pass'), schema_version: 16 }, 0, base, head],
    [sample('pass'), 1, base, head],
    [sample('fail'), 0, base, head],
    [sample('pass'), 0, 'c'.repeat(40), head],
    [sample('pass'), 0, base, 'c'.repeat(40)],
    [{ ...sample('pass'), version: '3.59.2' }, 0, base, head],
    [{ ...sample('pass'), protocol_version: 1 }, 0, base, head],
    [{ ...sample('pass'), changed_files_count: 0 }, 0, base, head],
    [{ ...sample('pass'), dead_code: undefined }, 0, base, head],
    [{ ...sample('pass'), complexity: { findings: 'missing-array' } }, 0, base, head],
    [{ ...sample('pass'), duplication: { clone_groups: null } }, 0, base, head],
    [{ ...sample('pass'), dead_code: { workspace_diagnostics: [{ degrades_analysis: 'true' }] } }, 0, base, head],
    [{ ...sample('pass'), attribution: { gate: 'all' } }, 0, base, head],
    [{ ...sample('pass'), attribution: { gate: 'new-only' } }, 0, base, head],
    [{ ...sample('pass'), attribution: undefined }, 0, base, head],
    [{ ...sample('pass'), attribution: null }, 0, base, head],
    [{ ...sample('pass'), attribution: [] }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: [] }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: null }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: null } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: {} } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: { status: 'mystery', enforced: true } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: { status: 'pass', enforced: 'false' } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'fail', enforced: true } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'skipped', enforced: true } } }, 0, base, head],
  ]) {
    const result = classifyAudit(report, status, actualBase, actualHead);
    assert.equal(result.exit, 2);
    assert.equal(result.label, 'Audit execution error');
  }
});

test('optional styling is shown as not reported, independently of a measured zero', () => {
  const report = sample('pass');
  assert.match(summarize(classifyAudit(report, 0, base, head)), /Styling \| Not reported \| Not reported/);
  report.attribution.styling_introduced = 0;
  assert.match(summarize(classifyAudit(report, 0, base, head)), /Styling \| 0 \| Not reported/);
});

test('known optional gate statuses permit explicitly unenforced or skipped outcomes', () => {
  const report = sample('pass');
  report.gate_outcomes.extra = { status: 'fail', enforced: false };
  report.gate_outcomes.skipped = { status: 'skipped', enforced: false };
  assert.equal(classifyAudit(report, 0, base, head).label, 'Clean');
});

test('degrading analysis diagnostics fail closed without blocking informational diagnostics', () => {
  const report = sample('pass');
  report.dead_code.workspace_diagnostics = [{
    kind: 'boundaries-not-configured', path: '.', message: 'No architecture boundaries are configured.',
  }];
  assert.equal(classifyAudit(report, 0, base, head).exit, 0);
  report.dead_code.workspace_diagnostics.push({
    kind: 'source-parse-degraded', path: 'src/broken.ts', message: 'Could not parse source.', degrades_analysis: true,
  });
  assert.equal(classifyAudit(report, 0, base, head).exit, 2);
});

test('CLI keeps verdict on summary write failure and isolates raw JSON from workflow commands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-report-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.ts', import.meta.url));
  try {
    // Real checkout, so the abbreviated SHA must uniquely resolve.
    const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const path = join(dir, 'audit.json');
    const report = { ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7),
      details: '##[error]untrusted diagnostic\n::error::untrusted diagnostic' };
    writeFileSync(path, JSON.stringify(report));
    // A directory cannot be appended to as a file, reliably including as root.
    const run = spawnSync(process.execPath, [script, path, '0', currentHead, currentHead, '', '', '3.59.1'], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /## Fallow: Clean/);
    assert.match(run.stdout, /::warning::Could not write Fallow job summary/);
    const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
    assert.ok(stop);
    const jsonStart = stop.index + stop[0].length;
    const resume = run.stdout.indexOf('\n::' + stop[1] + '::', jsonStart);
    assert.ok(resume > jsonStart);
    assert.match(run.stdout.slice(jsonStart, resume), /untrusted diagnostic/);

    const error = spawnSync(process.execPath, [script, path, '2', currentHead, currentHead, '', '', '3.59.1'], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir },
    });
    assert.equal(error.status, 2, error.stderr);
    assert.match(error.stdout, /## Fallow: Audit execution error/);
    assert.match(error.stdout, /::error::Fallow exited with status 2/);

    // A matching prefix for a fictitious commit must not be considered valid.
    report.base_ref = base;
    report.head_sha = head.slice(0, 7);
    writeFileSync(path, JSON.stringify(report));
    const unresolved = spawnSync(process.execPath, [script, path, '0', base, head, '', '', '3.59.1'], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir } });
    assert.equal(unresolved.status, 2);
    assert.match(unresolved.stdout, /does not uniquely resolve/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('CLI logs captured tool diagnostics with workflow commands disabled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-diag-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.ts', import.meta.url));
  const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const input = join(dir, 'audit.json');
  const output = join(dir, 'artifact.json');
  const diagnostics = join(dir, 'stderr.txt');
  const env = { ...process.env, GITHUB_STEP_SUMMARY: join(dir, 'test-summary.md') };
  try {
    writeFileSync(input, JSON.stringify({ ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7) }));
    writeFileSync(diagnostics, 'some message\n::error::untrusted diagnostic\n');
    const run = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead, output, diagnostics, '3.59.1'], { encoding: 'utf8', env });
    assert.equal(run.status, 0);
    const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
    assert.ok(stop);
    const diagStart = stop.index + stop[0].length;
    const resume = run.stdout.indexOf('\n::' + stop[1] + '::', diagStart);
    assert.ok(resume > diagStart);
    assert.match(run.stdout.slice(diagStart, resume), /::error::untrusted diagnostic/);
    assert.doesNotMatch(run.stdout.slice(0, stop.index), /::error::untrusted diagnostic/);
    assert.doesNotMatch(run.stdout.slice(resume), /::error::untrusted diagnostic/);
    const missing = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead, join(dir, 'missing-output.json'), join(dir, 'missing-stderr'), '3.59.1'], { encoding: 'utf8', env });
    assert.equal(missing.status, 2);
    assert.equal(existsSync(join(dir, 'missing-output.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('structured artifact and examples are bounded, attributed, and command-safe', () => {
  const report = sample('warn');
  report.version = '3.59.1';
  report.complexity = { schema_version: 14, summary: {}, vital_signs: {}, findings: [
    { introduced: false, attribution: 'inherited', path: 'src/inherited.js', name: 'inherited' },
    { introduced: false, attribution: 'worsened', path: 'src/a.js', line: 4, name: 'f\n::error::bad`', raw: 'SECRET_FRAGMENT' },
    ...Array.from({ length: 210 }, (_, i) => ({ introduced: true, path: 'src/b.js', line: i + 1, name: 'newFn' + i })),
  ] };
  report.duplication = { schema_version: 10, stats: {}, clone_groups: [{ introduced: true, instances: [{ file: 'src/c.js', start_line: 3, fragment: 'SECRET_FRAGMENT' }] }] };
  report.dead_code = { ...report.dead_code, workspace_diagnostics: [], unused_files: [{ introduced: true, path: 'src/unused.js', actions: ['SECRET_FRAGMENT'] }] };
  const result = classifyAudit(report, 0, base, head);
  const artifact = artifactReport(result, base, head);
  assert.equal(artifact.head_sha, head);
  assert.equal(artifact.fallow_version, '3.59.1');
  assert.equal(artifact.verdict, 'warn');
  assert.equal(artifact.findings.length, 200);
  assert.equal(artifact.findings_truncated, true);
  assert.equal(artifact.findings[0].attribution, 'worsened');
  assert.equal(artifact.findings[0].path, 'src/a.js');
  assert.doesNotMatch(JSON.stringify(artifact), /SECRET_FRAGMENT|::error::|src\/inherited/);
  const summary = summarize(result);
  assert.equal(summary.match(/^- (?:Worsened|Introduced) complexity:/gm)?.length ?? 0, 10);
  assert.doesNotMatch(summary, /SECRET_FRAGMENT|::error::|src\/inherited/);
});

test('real locked Fallow v4 audits verify clean, warnings, findings, test scope and execution errors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-real-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.ts', import.meta.url));
  const fallow = fileURLToPath(new URL('../node_modules/fallow/bin/fallow', import.meta.url));
  const expectedVersion = JSON.parse(readFileSync(new URL('../node_modules/fallow/package.json', import.meta.url), 'utf8')).version as string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const path = (name: string) => join(dir, name);
  const env = { ...process.env, GITHUB_STEP_SUMMARY: path('summary.md') };
  const existing = [
    'function choose(x) {',
    ...Array.from({ length: 4 }, (_, i) => '  if (x === ' + i + ') return ' + i + ';'),
    '  return -1;',
    '}',
    'console.log(choose(Number(process.argv[2])));',
    '',
  ].join('\n');
  const duplicate = [
    'export function duplicate(x) {',
    ...Array.from({ length: 10 }, (_, i) => '  if (x === ' + i + ') return ' + i + ';'),
    '  return -1;',
    '}',
    '',
  ].join('\n');
  const commit = (name: string, source: string) => {
    writeFileSync(path('src/index.js'), source);
    git('add', 'src', 'tests');
    git('commit', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const audit = (ref: string, args: string[] = []) => spawnSync(process.execPath,
    [fallow, 'audit', '--config', '.fallowrc.v4.json', '--base', ref, '--gate', 'new-only', '--format', 'json', ...args],
    { cwd: dir, encoding: 'utf8', env });
  const runReporter = (input: string, status: number, baseRef: string, headRef: string, artifact: string, stylingMode = 'enabled') =>
    spawnSync(process.execPath,
      [script, input, String(status), baseRef, headRef, artifact, '', expectedVersion, stylingMode],
      { cwd: dir, encoding: 'utf8', env });
  const writeCaseFiles = (fixture: { orphan?: boolean; testSource?: string; duplicate?: boolean }) => {
    if (fixture.orphan) writeFileSync(path('src/unused.ts'), 'export const unused = 1;\n');
    if (fixture.testSource) writeFileSync(path('tests/choose.test.ts'), fixture.testSource);
    if (fixture.duplicate) {
      writeFileSync(path('src/duplicate.ts'), duplicate);
      writeFileSync(path('tests/copy.test.ts'), duplicate);
    }
  };
  const assertCaseScope = (report: any, fixture: { label: string; stylingMode?: string }) => {
    if (fixture.label === 'clean') assert.ok(report.health.sections.includes('css'));
    if (fixture.label === 'css-disabled') assert.deepEqual(report.health.sections, ['complexity', 'vital-signs']);
    if (fixture.label === 'test-scope') {
      assert.ok(report.health.findings.some((finding: any) =>
        finding.location?.path === 'tests/choose.test.ts' && finding.details?.gate_exemption === undefined));
      assert.equal(report.attribution.complexity_introduced, 2);
    }
    if (fixture.label === 'duplication-test-scope') {
      const groups = report.duplication.findings.filter((finding: any) => finding.rule === 'code-duplication');
      assert.ok(groups.length > 0);
      assert.ok(groups.every((group: any) => !group.details.instances.some((instance: any) => instance.file === 'tests/copy.test.ts')));
    }
  };
  try {
    assert.equal(expectedVersion, '4.0.1');
    const versionRun = spawnSync(process.execPath, [fallow, '--version'], { encoding: 'utf8' });
    assert.equal(versionRun.status, 0, versionRun.stderr);
    assert.match(versionRun.stdout, /^fallow 4\.0\.1$/m);
    git('init', '-q');
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Fallow fixture');
    mkdirSync(path('src'));
    mkdirSync(path('tests'));
    mkdirSync(path('node_modules')); // no fixture dependencies
    writeFileSync(path('package.json'), JSON.stringify({ name: 'audit-fixture', private: true, type: 'module', main: 'src/index.ts' }));
    writeFileSync(path('.fallowrc.v4.json'), JSON.stringify({
      entry: ['src/index.ts'],
      health: { maxCognitive: 3, maxCyclomatic: 3 },
      framework: [{
        name: 'node-test',
        detection: { type: 'fileExists', pattern: 'tests/**/*.test.ts' },
        entryPoints: ['tests/**/*.test.ts', 'scripts/**/*.test.ts'], entryPointRole: 'test',
      }],
      audit: { gateTestFiles: true },
      duplication: {
        mode: 'exact', ignoreSymlinks: false, tests: { ignore: false },
        ignore: ['**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/__mocks__/**'],
      },
    }));
    git('add', 'package.json', '.fallowrc.v4.json');
    const baseRef = commit('base', existing);

    const cases = [
      { label: 'clean', expected: 'pass', status: 0, source: existing.replace('console.log', 'console.info') },
      { label: 'css-disabled', expected: 'pass', status: 0, source: existing.replace('console.log', 'console.info'), auditArgs: ['--no-css'], stylingMode: 'disabled' },
      { label: 'warn', expected: 'warn', status: 0, source: existing.replace('  return -1;', '  if (x === 4) return 4;\n  return -1;') },
      { label: 'fail', expected: 'fail', status: 1, source: existing, orphan: true },
      { label: 'test-scope', expected: 'warn', status: 0, source: existing.replace('console.log', 'console.info'), testSource: existing },
      { label: 'duplication-test-scope', expected: 'fail', status: 1, source: duplicate, duplicate: true },
    ];
    for (const fixture of cases) {
      git('checkout', '--force', '--detach', baseRef);
      git('clean', '-fd');
      mkdirSync(path('tests'));
      mkdirSync(path('node_modules'));
      writeCaseFiles(fixture);
      const headRef = commit(fixture.label, fixture.source);
      const run = audit(baseRef, fixture.auditArgs);
      assert.equal(run.status, fixture.status, fixture.label + ': ' + run.stderr + run.stdout.slice(0, 1000));
      const report = JSON.parse(run.stdout);
      assert.equal(report.verdict, fixture.expected);
      assert.equal(report.version, expectedVersion);
      assertCaseScope(report, fixture);
      const input = path(fixture.label + '.json');
      const output = path(fixture.label + '-artifact.json');
      writeFileSync(input, run.stdout);
      const stylingMode = fixture.stylingMode ?? 'enabled';
      const classified = runReporter(input, run.status as number, baseRef, headRef, output, stylingMode);
      assert.equal(classified.status, 0, fixture.label + ': ' + classified.stdout + classified.stderr);
      const retained = JSON.parse(readFileSync(output, 'utf8'));
      assert.equal(retained.verdict, fixture.expected);
      assert.equal(retained.base_ref, baseRef);
      assert.equal(retained.head_sha, headRef);
      assert.equal(retained.styling_mode, stylingMode);
      if (fixture.label === 'warn') assert.ok(retained.findings.some((finding: any) =>
        finding.attribution === 'worsened' && finding.name === 'choose'));
      if (fixture.orphan) assert.ok(retained.findings.some((finding: any) =>
        finding.kind === 'dead_code' && finding.path === 'src/unused.ts'));
      if (fixture.label === 'test-scope') {
        const complexity = retained.findings.filter((finding: any) => finding.kind === 'complexity');
        assert.equal(complexity.length, 2);
        assert.deepEqual(complexity.map((finding: any) => finding.rule).sort(),
          ['high-cognitive-complexity', 'high-cyclomatic-complexity']);
      }
      assert.equal(runReporter(input, run.status as number, baseRef, headRef, output, stylingMode).status, 2);
    }

    const invalid = audit('not-a-valid-ref');
    assert.equal(invalid.status, 2);
    const malformed = path('malformed.json');
    const invalidArtifact = path('invalid-artifact.json');
    writeFileSync(malformed, '{broken');
    const currentHead = git('rev-parse', 'HEAD');
    assert.equal(runReporter(malformed, 0, baseRef, currentHead, invalidArtifact).status, 2);
    assert.equal(runReporter(malformed, invalid.status as number, baseRef, currentHead, invalidArtifact).status, 2);
    assert.equal(existsSync(invalidArtifact), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
