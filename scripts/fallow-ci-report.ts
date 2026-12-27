import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

type FallowVersion = '3.59.1' | '4.0.1';
type StylingMode = 'enabled' | 'disabled';
type JsonRecord = Record<string, unknown>;
type FindingIdentity = JsonRecord & { kind: string };
type GateStatus = 'pass' | 'warn' | 'fail' | 'skipped';
type GateOutcome = { status: GateStatus; enforced: boolean };
type NormalizedAudit = JsonRecord & {
  version: FallowVersion;
  adapter: string;
  source_protocol_version: number | null;
  source_schema_version: number;
  styling_mode: StylingMode | null;
  verdict: 'pass' | 'warn' | 'fail';
  changed_files_count: number;
  base_ref: string;
  head_sha: string;
  attribution: JsonRecord;
  findings: FindingIdentity[];
};
type ArtifactReport = JsonRecord & {
  adapter: string;
  source_protocol_version: number | null;
  source_schema_version: number;
  styling_mode: StylingMode | null;
  fallow_version: FallowVersion;
  verdict: 'pass' | 'warn' | 'fail';
  base_ref: string;
  head_sha: string;
  changed_files_count: number;
  attribution: JsonRecord;
  findings: FindingIdentity[];
  findings_truncated: boolean;
};
type AuditResult = {
  label: string;
  reason: string;
  exit: number;
  report?: NormalizedAudit;
  rawReport?: JsonRecord;
};

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const record = (value: unknown): value is JsonRecord => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = /^[0-9a-f]{40}$/;
const supportedVersions = new Set<FallowVersion>(['3.59.1', '4.0.1']);
const v3ArchitectureRules = new Set([
  'circular_dependencies', 're_export_cycles', 'package_cycles', 'boundary_violations',
  'boundary_coverage_violations', 'boundary_call_violations', 'policy_violations',
]);
const v4ComplexityRules = new Set([
  'high-cyclomatic-complexity', 'high-cognitive-complexity', 'high-crap-score', 'long-file',
]);

function matchesHead(value: unknown, head: string): value is string {
  return typeof value === 'string' && /^[0-9a-f]{7,40}$/.test(value) && head.startsWith(value);
}

function hasExpectedSchema(report: JsonRecord, version: FallowVersion): boolean {
  if (version === '3.59.1') return report.schema_version === 15 && report.protocol_version === undefined;
  return report.protocol_version === 1 && report.schema_version === 1;
}

function hasRequiredSections(report: JsonRecord, version: FallowVersion, stylingMode: StylingMode): boolean {
  if (version === '3.59.1') return hasV3Sections(report);
  return hasV4Sections(report, stylingMode);
}

function objectList(value: unknown): value is JsonRecord[] {
  return Array.isArray(value) && value.every(record);
}

function hasV3Sections(report: JsonRecord): boolean {
  return isV3DeadCodeSection(report.dead_code)
    && isV3ComplexitySection(report.complexity)
    && isV3DuplicationSection(report.duplication);
}

function isV3DeadCodeSection(value: unknown): value is JsonRecord {
  return record(value) && value.schema_version === 13
    && Array.isArray(value.workspace_diagnostics)
    && count(value.total_issues) && record(value.summary);
}

function isV3ComplexitySection(value: unknown): value is JsonRecord {
  return record(value) && value.schema_version === 14
    && objectList(value.findings) && record(value.summary) && record(value.vital_signs);
}

function isV3DuplicationSection(value: unknown): value is JsonRecord {
  return record(value) && value.schema_version === 10
    && objectList(value.clone_groups) && record(value.stats);
}

function isV4Section(value: unknown): value is JsonRecord {
  return record(value) && value.schema_version === 1 && hasSectionCount(value, 'findings');
}

function isV4HealthSection(value: unknown, stylingMode: StylingMode): value is JsonRecord {
  return record(value) && value.schema_version === 1
    && hasSectionCount(value, 'findings')
    && hasCoreHealthSections(value.sections)
    && hasStylingSection(value.sections, stylingMode);
}

function hasV4AnalysisSections(report: JsonRecord, stylingMode: StylingMode): boolean {
  return isV4Section(report.dead_code)
    && isV4HealthSection(report.health, stylingMode)
    && isV4Section(report.duplication)
    && isV4Section(report.architecture);
}

function hasValidV4Summary(value: unknown): value is JsonRecord {
  return record(value) && count(value.total_findings) && record(value.by_rule)
    && value.dead_code_skipped !== true
    && value.complexity_skipped !== true
    && value.duplication_skipped !== true;
}

function hasNoSkippedV4Sections(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length === 0);
}

function hasV4Sections(report: JsonRecord, stylingMode: StylingMode): boolean {
  return hasV4AnalysisSections(report, stylingMode)
    && hasValidV4Summary(report.summary)
    && report.base_snapshot_skipped !== true
    && hasNoSkippedV4Sections(report.skipped)
    && (report.workspace_diagnostics === undefined || Array.isArray(report.workspace_diagnostics))
    && Number.isSafeInteger(report.exit_code);
}

function hasSectionCount(section: JsonRecord, findingsKey: string): boolean {
  const summary = section.summary;
  const findings = section[findingsKey];
  return record(summary) && objectList(findings) && summary.total_findings === findings.length;
}

function hasCoreHealthSections(sections: unknown): sections is unknown[] {
  return Array.isArray(sections) && sections.includes('complexity') && sections.includes('vital-signs');
}

function hasStylingSection(sections: unknown, stylingMode: StylingMode): boolean {
  // Fallow v4 includes the CSS section in its default audit profile, even for
  // CSS-less projects. It omits it only when the caller explicitly passes --no-css.
  if (stylingMode === 'disabled') return true;
  return Array.isArray(sections) && sections.includes('css');
}

function hasValidAuditEnvelope(
  report: unknown,
  base: string,
  head: string,
  expectedVersion: FallowVersion,
  stylingMode: StylingMode,
): report is JsonRecord {
  if (!record(report) || !supportedVersions.has(expectedVersion) || report.version !== expectedVersion) return false;
  return [
    report.kind === 'audit',
    report.command === 'audit',
    hasExpectedSchema(report, expectedVersion),
    hasRequiredSections(report, expectedVersion, stylingMode),
    ['pass', 'warn', 'fail'].includes(String(report.verdict)),
    count(report.changed_files_count) && report.changed_files_count > 0,
    report.base_ref === base,
    matchesHead(report.head_sha, head),
    record(report.attribution) && report.attribution.gate === 'new-only',
  ].every(Boolean);
}

function hasValidAttribution(attribution: unknown): attribution is JsonRecord {
  if (!record(attribution)) return false;
  return ['dead_code', 'complexity', 'duplication'].every(key =>
    ['introduced', 'inherited'].every(suffix => count(attribution[key + '_' + suffix])));
}

function isGateOutcome(outcome: unknown): outcome is GateOutcome {
  return record(outcome) && ['pass', 'warn', 'fail', 'skipped'].includes(String(outcome.status))
    && typeof outcome.enforced === 'boolean';
}

function gateMap(value: unknown): Record<string, GateOutcome> | null {
  if (!record(value) || !Object.values(value).every(isGateOutcome)) return null;
  return value as Record<string, GateOutcome>;
}

function hasNoAdditionalEnforcedFailure(gates: Record<string, GateOutcome>): boolean {
  return Object.entries(gates).every(([key, outcome]) => key === 'audit-verdict'
    || !outcome.enforced || (outcome.status !== 'fail' && outcome.status !== 'skipped'));
}

function hasExpectedExit(report: JsonRecord, status: number, version: FallowVersion): boolean {
  const verdictExit = report.verdict === 'fail' ? 1 : 0;
  return status === verdictExit && (version !== '4.0.1' || report.exit_code === status);
}

function hasConsistentGates(report: JsonRecord, status: number, version: FallowVersion): boolean {
  const gates = gateMap(report.gate_outcomes);
  if (!gates) return false;
  const verdictGate = gates['audit-verdict'];
  if (!verdictGate) return false;
  return verdictGate.status === report.verdict
    && verdictGate.enforced
    && hasExpectedExit(report, status, version)
    && hasNoAdditionalEnforcedFailure(gates);
}

function isWorkspaceDiagnostic(diagnostic: unknown): diagnostic is JsonRecord {
  return record(diagnostic)
    && typeof diagnostic.kind === 'string'
    && typeof diagnostic.path === 'string'
    && typeof diagnostic.message === 'string'
    && (diagnostic.degrades_analysis === undefined || typeof diagnostic.degrades_analysis === 'boolean');
}

function diagnosticsState(diagnostics: unknown, optional: boolean): 'valid' | 'invalid' | 'degraded' {
  // Fallow v4's output contract omits workspace_diagnostics when it is empty.
  if (optional && diagnostics === undefined) return 'valid';
  if (!Array.isArray(diagnostics)) return 'invalid';
  for (const diagnostic of diagnostics) {
    if (!isWorkspaceDiagnostic(diagnostic)) return 'invalid';
    if (diagnostic.degrades_analysis === true) return 'degraded';
  }
  return 'valid';
}

function auditError(reason: string): AuditResult {
  return { label: 'Audit execution error', reason, exit: 2 };
}

function reportDiagnostics(report: JsonRecord, version: FallowVersion): unknown {
  if (version === '3.59.1') {
    return record(report.dead_code) ? report.dead_code.workspace_diagnostics : undefined;
  }
  return report.workspace_diagnostics;
}

function acceptedAudit(report: JsonRecord, version: FallowVersion, stylingMode: StylingMode): AuditResult {
  const verdict = report.verdict as 'pass' | 'warn' | 'fail';
  return {
    label: { pass: 'Clean', warn: 'Warnings', fail: 'Introduced findings' }[verdict],
    reason: {
      pass: 'No counted findings in the audited scope.',
      warn: 'Advisory warnings require review.',
      fail: 'Introduced findings require review (advisory, not a merge gate).',
    }[verdict],
    exit: 0,
    rawReport: report,
    report: normalizeAudit(report, version, stylingMode),
  };
}

function classifyValidatedReport(
  report: unknown,
  status: number,
  base: string,
  head: string,
  version: FallowVersion,
  stylingMode: StylingMode,
): AuditResult {
  if (!hasValidAuditEnvelope(report, base, head, version, stylingMode)) {
    return auditError('Invalid or incomplete changed-code audit JSON or unexpected Fallow version.');
  }
  if (!hasValidAttribution(report.attribution)) return auditError('Missing or invalid finding attribution.');
  const diagnostics = diagnosticsState(reportDiagnostics(report, version), version === '4.0.1');
  if (diagnostics === 'invalid') return auditError('Missing or invalid analysis diagnostics.');
  if (diagnostics === 'degraded') return auditError('Fallow reported degraded analysis; the audit is unverified.');
  if (!hasConsistentGates(report, status, version)) {
    return auditError('Fallow exit status or analysis gates disagree with the audit verdict.');
  }
  return acceptedAudit(report, version, stylingMode);
}

export function classifyAudit(
  report: unknown,
  status: unknown,
  base: unknown,
  head: unknown,
  expectedVersion: unknown,
  stylingMode: unknown = 'enabled',
): AuditResult {
  if (status !== 0 && status !== 1) {
    return auditError('Fallow exited with status ' + (Number.isSafeInteger(status) ? status : 'unknown') + '.');
  }
  if (typeof base !== 'string' || typeof head !== 'string' || !sha.test(base) || !sha.test(head)) {
    return auditError('Invalid comparison SHA.');
  }
  if (typeof expectedVersion !== 'string' || !supportedVersions.has(expectedVersion as FallowVersion)) {
    return auditError('Unsupported expected Fallow version.');
  }
  if (stylingMode !== 'enabled' && stylingMode !== 'disabled') return auditError('Invalid expected styling mode.');
  return classifyValidatedReport(
    report,
    status,
    base,
    head,
    expectedVersion as FallowVersion,
    stylingMode as StylingMode,
  );
}

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const maxExamples = 10;
const maxArtifactFindings = 200;
const attributionCounts = [
  'dead_code_introduced', 'dead_code_inherited', 'architecture_introduced', 'architecture_inherited',
  'complexity_introduced', 'complexity_inherited', 'complexity_worsened',
  'duplication_introduced', 'duplication_inherited', 'duplication_demoted',
  'styling_introduced', 'styling_inherited', 'diff_risk_introduced',
];

// Encode punctuation/control characters rather than letting PR-controlled
// identifiers inject Markdown or workflow commands.
function displayIdentifier(value: unknown): string {
  if (typeof value !== 'string' || !value) return 'unknown';
  return value.slice(0, 160).replace(/[^A-Za-z0-9_./ -]/gu,
    character => '\\u{' + character.codePointAt(0).toString(16) + '}');
}

function location(file: unknown, line: unknown): { path: string; line: number | null } {
  return { path: displayIdentifier(file), line: count(line) ? line : null };
}

function formatLocation(value: unknown): string {
  if (!record(value) || typeof value.path !== 'string') return '`unknown`';
  return '`' + value.path + (count(value.line) ? ':' + value.line : '') + '`';
}

function* v3ComplexityIdentities(report: JsonRecord): Generator<FindingIdentity> {
  const complexity = record(report.complexity) ? report.complexity : {};
  for (const rawFinding of list(complexity.findings)) {
    if (!record(rawFinding)) continue;
    if (rawFinding.introduced === true || rawFinding.attribution === 'worsened') {
      yield {
        kind: 'complexity',
        attribution: rawFinding.attribution === 'worsened' ? 'worsened' : 'introduced',
        name: displayIdentifier(rawFinding.name),
        ...location(rawFinding.path, rawFinding.line),
      };
    }
  }
}

function* v3DuplicationIdentities(report: JsonRecord): Generator<FindingIdentity> {
  const duplication = record(report.duplication) ? report.duplication : {};
  for (const rawGroup of list(duplication.clone_groups)) {
    if (!record(rawGroup) || rawGroup.introduced !== true) continue;
    const locations = list(rawGroup.instances).filter(instance => record(instance) && typeof instance.file === 'string').slice(0, 2);
    if (locations.length) {
      yield {
        kind: 'duplication', attribution: 'introduced',
        locations: locations.map(instance => record(instance) ? location(instance.file, instance.start_line) : null),
      };
    }
  }
}

function* v3DeadCodeIdentities(report: JsonRecord): Generator<FindingIdentity> {
  const deadCode = record(report.dead_code) ? report.dead_code : {};
  for (const [rule, issues] of Object.entries(deadCode)) {
    for (const rawIssue of list(issues)) {
      if (!record(rawIssue) || rawIssue.introduced !== true) continue;
      const file = rawIssue.path ?? rawIssue.file;
      if (typeof file !== 'string') continue;
      yield {
        kind: v3ArchitectureRules.has(rule) ? 'architecture' : 'dead_code',
        attribution: 'introduced', rule: displayIdentifier(rule), ...location(file, rawIssue.line),
      };
    }
  }
}

function v4Severity(finding: JsonRecord, details: JsonRecord): string | null {
  if (typeof finding.severity === 'string') return displayIdentifier(finding.severity);
  if (typeof details.effective_severity === 'string') return displayIdentifier(details.effective_severity);
  return null;
}

function v4ComplexityAttribution(rule: unknown, details: JsonRecord): 'introduced' | 'worsened' | null {
  if (typeof rule !== 'string' || !v4ComplexityRules.has(rule)) return null;
  if (details.attribution === 'worsened') return 'worsened';
  return details.introduced === true ? 'introduced' : null;
}

function v4ComplexityIdentity(finding: unknown): FindingIdentity | null {
  if (!record(finding)) return null;
  const details = record(finding.details) ? finding.details : {};
  const rule = finding.rule;
  const attribution = v4ComplexityAttribution(rule, details);
  if (attribution === null) return null;
  const locationInfo = record(finding.location) ? finding.location : {};
  return {
    kind: 'complexity', attribution,
    rule: displayIdentifier(rule), name: displayIdentifier(details.name ?? rule),
    ...location(locationInfo.path ?? details.path, locationInfo.line ?? details.line),
    severity: v4Severity(finding, details),
  };
}

function* v4ComplexityIdentities(report: JsonRecord): Generator<FindingIdentity> {
  const health = record(report.health) ? report.health : {};
  for (const finding of list(health.findings)) {
    const identity = v4ComplexityIdentity(finding);
    if (identity) yield identity;
  }
}

function* v4DuplicationIdentities(report: JsonRecord): Generator<FindingIdentity> {
  const duplication = record(report.duplication) ? report.duplication : {};
  for (const rawFinding of list(duplication.findings)) {
    if (!record(rawFinding) || rawFinding.rule !== 'code-duplication') continue;
    const details = record(rawFinding.details) ? rawFinding.details : {};
    if (details.introduced !== true) continue;
    const locations = list(details.instances).filter(instance => record(instance) && typeof instance.file === 'string').slice(0, 2);
    if (!locations.length) continue;
    yield {
      kind: 'duplication', attribution: 'introduced', severity: v4Severity(rawFinding, details),
      locations: locations.map(instance => record(instance) ? location(instance.file, instance.start_line) : null),
    };
  }
}

function isIntroducedCodeFinding(finding: JsonRecord, kind: 'dead_code' | 'architecture'): boolean {
  const details = record(finding.details) ? finding.details : {};
  if (kind === 'architecture') return finding.introduced === true || details.introduced === true;
  return details.introduced === true;
}

function codeFindingLocation(finding: JsonRecord): { path: string; line: unknown } | null {
  const details = record(finding.details) ? finding.details : {};
  const locationInfo = record(finding.location) ? finding.location : {};
  const file = locationInfo.path ?? details.path;
  if (typeof file !== 'string') return null;
  return { path: file, line: locationInfo.line ?? details.line };
}

function v4CodeIdentity(rawFinding: unknown, kind: 'dead_code' | 'architecture'): FindingIdentity | null {
  if (!record(rawFinding)) return null;
  const details = record(rawFinding.details) ? rawFinding.details : {};
  const findingLocation = codeFindingLocation(rawFinding);
  if (!isIntroducedCodeFinding(rawFinding, kind) || typeof rawFinding.rule !== 'string' || findingLocation === null) return null;
  return {
    kind, attribution: 'introduced', rule: displayIdentifier(rawFinding.rule),
    ...location(findingLocation.path, findingLocation.line),
    severity: v4Severity(rawFinding, details),
  };
}

function* v4DeadCodeIdentities(report: JsonRecord): Generator<FindingIdentity> {
  const deadCode = record(report.dead_code) ? report.dead_code : {};
  for (const finding of list(deadCode.findings)) {
    const identity = v4CodeIdentity(finding, 'dead_code');
    if (identity) yield identity;
  }
}

function* v4ArchitectureIdentities(report: JsonRecord): Generator<FindingIdentity> {
  const architecture = record(report.architecture) ? report.architecture : {};
  for (const finding of list(architecture.findings)) {
    const identity = v4CodeIdentity(finding, 'architecture');
    if (identity) yield identity;
  }
}

function v4ArchitectureCounts(report: JsonRecord): { introduced: number; inherited: number } {
  const architecture = record(report.architecture) ? report.architecture : {};
  const findings = list(architecture.findings).filter(record);
  const introduced = findings.filter(finding => finding.introduced === true
    || (record(finding.details) && finding.details.introduced === true)).length;
  const inherited = findings.filter(finding => finding.introduced === false
    || (record(finding.details) && finding.details.introduced === false)).length;
  return { introduced, inherited };
}

function* findingIdentities(report: JsonRecord, version: FallowVersion): Generator<FindingIdentity> {
  if (version === '3.59.1') {
    yield* v3ComplexityIdentities(report);
    yield* v3DuplicationIdentities(report);
    yield* v3DeadCodeIdentities(report);
    return;
  }
  yield* v4ComplexityIdentities(report);
  yield* v4DuplicationIdentities(report);
  yield* v4DeadCodeIdentities(report);
  yield* v4ArchitectureIdentities(report);
}

function normalizeAudit(report: JsonRecord, version: FallowVersion, stylingMode: StylingMode): NormalizedAudit {
  const attribution = { ...(report.attribution as JsonRecord) };
  if (version === '4.0.1') {
    const architecture = v4ArchitectureCounts(report);
    attribution.architecture_introduced = architecture.introduced;
    attribution.architecture_inherited = architecture.inherited;
  }
  return {
    version,
    adapter: version === '3.59.1' ? 'fallow-3.59.1-schema-15' : 'fallow-4.0.1-protocol-1-schema-1',
    source_protocol_version: count(report.protocol_version) ? report.protocol_version : null,
    source_schema_version: report.schema_version as number,
    styling_mode: version === '4.0.1' ? stylingMode : null,
    verdict: report.verdict as 'pass' | 'warn' | 'fail',
    changed_files_count: report.changed_files_count as number,
    base_ref: report.base_ref as string,
    head_sha: report.head_sha as string,
    attribution,
    findings: [...findingIdentities(report, version)],
  };
}

function formatFinding(finding: FindingIdentity): string {
  switch (finding.kind) {
    case 'complexity': {
      const rule = typeof finding.rule === 'string' ? ' (`' + finding.rule + '`)' : '';
      const severity = typeof finding.severity === 'string' ? ' [' + finding.severity + ']' : '';
      return (finding.attribution === 'worsened' ? 'Worsened' : 'Introduced')
        + ' complexity' + rule + severity + ': ' + formatLocation(finding) + ' — `' + String(finding.name) + '`';
    }
    case 'duplication':
      return 'Introduced duplication: ' + list(finding.locations).map(formatLocation).join(' and ');
    case 'dead_code':
      return 'Introduced dead code (`' + String(finding.rule) + '`): ' + formatLocation(finding);
    case 'architecture':
      return 'Introduced architecture (`' + String(finding.rule) + '`): ' + formatLocation(finding);
    default:
      return 'Introduced finding: ' + formatLocation(finding);
  }
}

// Retain a bounded structured projection rather than copying source fragments,
// arbitrary diagnostics or suggested commands into a downloadable artifact.
export function artifactReport(result: AuditResult, base: string, head: string): ArtifactReport {
  const { report } = result;
  if (!report) throw new Error('Cannot retain an invalid audit.');
  const findings = report.findings.slice(0, maxArtifactFindings);
  return {
    kind: 'fallow-ci-audit-summary', schema_version: 2,
    adapter: report.adapter,
    source_protocol_version: report.source_protocol_version,
    source_schema_version: report.source_schema_version,
    styling_mode: report.styling_mode,
    fallow_version: report.version,
    verdict: report.verdict, base_ref: base, head_sha: head,
    changed_files_count: report.changed_files_count,
    attribution: Object.fromEntries(attributionCounts.filter(key => count(report.attribution[key]))
      .map(key => [key, report.attribution[key]])),
    findings, findings_truncated: report.findings.length > maxArtifactFindings,
  };
}

export function summarize(result: AuditResult): string {
  const lines = ['## Fallow: ' + result.label, '', result.reason];
  if (result.report) {
    const { attribution, changed_files_count } = result.report;
    lines.push('', 'Changed files: ' + changed_files_count, '',
      '| Analysis | Introduced | Inherited |', '| --- | ---: | ---: |');
    for (const [key, label] of [
      ['dead_code', 'Dead code'], ['architecture', 'Architecture'], ['complexity', 'Complexity'],
      ['duplication', 'Duplication'], ['styling', 'Styling'],
    ]) {
      const measured = (suffix: string): string | number => count(attribution[key + '_' + suffix])
        ? attribution[key + '_' + suffix] as number : 'Not reported';
      lines.push('| ' + label + ' | ' + measured('introduced') + ' | ' + measured('inherited') + ' |');
    }
    if (count(attribution.complexity_worsened)) lines.push('', 'Worsened complexity: ' + attribution.complexity_worsened);
    if (count(attribution.diff_risk_introduced)) lines.push('', 'Introduced diff risks: ' + attribution.diff_risk_introduced);
    const examples: string[] = [];
    for (const finding of result.report.findings) {
      if (examples.length === maxExamples) break;
      examples.push('- ' + formatFinding(finding));
    }
    if (examples.length) lines.push('', 'Examples of introduced or worsened findings (up to 10):', '', ...examples);
    lines.push('', 'See the audit log for all findings and the seven-day validated artifact for bounded finding identities; inherited debt remains advisory.');
  }
  return lines.join('\n') + '\n';
}

function hasUniqueHead(prefix: string, expected: string): boolean {
  try {
    // Fallow 3.57–3.59 and some v4 reports abbreviate the head SHA. Require it
    // to identify exactly the checked-out commit, not merely share its prefix.
    const matches = execFileSync('git', ['rev-parse', '--disambiguate=' + prefix],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return matches === expected;
  } catch {
    return false;
  }
}

function logSummary(summary: string): void {
  console.log(summary);
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  } catch {
    console.log('::warning::Could not write Fallow job summary; verdict preserved in the audit log.');
  }
}

function logProtected(value: string): void {
  // Disable workflow commands for PR-controlled paths/messages in raw output.
  const token = randomUUID();
  console.log('::stop-commands::' + token);
  try {
    console.log(value);
  } finally {
    console.log('::' + token + '::');
  }
}

function validatedResult(
  file: string,
  statusText: string,
  base: string,
  head: string,
  expectedVersion: string,
  stylingMode: string,
): AuditResult {
  let report: unknown;
  try { report = JSON.parse(readFileSync(file, 'utf8')); } catch { /* classify incomplete output */ }
  const status = /^\d+$/.test(statusText) ? Number(statusText) : 2;
  const result = classifyAudit(report, status, base, head, expectedVersion, stylingMode);
  if (result.report && !hasUniqueHead(result.report.head_sha, head)) {
    return { label: 'Audit execution error', reason: 'Reported head SHA does not uniquely resolve to the expected commit.', exit: 2 };
  }
  return result;
}

function retainArtifact(result: AuditResult, artifact: string, base: string, head: string): AuditResult {
  if (!result.report || !artifact) return result;
  try {
    // Only validated, exact-head reports are retained. An existing path is
    // not overwritten, since it might contain stale or untrusted content.
    writeFileSync(artifact, JSON.stringify(artifactReport(result, base, head), null, 2) + '\n', {
      mode: 0o600, flag: 'wx',
    });
    return result;
  } catch {
    return { label: 'Audit execution error', reason: 'Cannot retain validated audit report.', exit: 2 };
  }
}

function logDiagnostics(file: string): boolean {
  if (!file) return true;
  try {
    const diagnostics = readFileSync(file, 'utf8');
    if (diagnostics) logProtected(diagnostics);
    return true;
  } catch {
    return false;
  }
}

function main(): void {
  const [file = '', status = '', base = '', head = '', artifact = '', diagnostics = '', expectedVersion = '', stylingMode = 'enabled'] = process.argv.slice(2);
  const result = logDiagnostics(diagnostics)
    ? retainArtifact(validatedResult(file, status, base, head, expectedVersion, stylingMode), artifact, base, head)
    : { label: 'Audit execution error', reason: 'Cannot read audit diagnostics.', exit: 2 };
  logSummary(summarize(result));
  if (result.rawReport) logProtected(JSON.stringify(result.rawReport, null, 2));
  if (result.exit) console.log('::error::' + result.reason);
  else if (result.label !== 'Clean') console.log('::warning::Fallow ' + result.label + '. Review the audit report.');
  process.exitCode = result.exit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
