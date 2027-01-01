import path from 'path';
import fs from 'fs-extra';
import { resolveLogDir } from './ai-context.js';
import { showControlChars } from './control-chars.js';
import { isTrackedByGit } from './git-utils.js';
import { assertOwnFile } from './safe-path.js';

/**
 * Markdown summaries for pull-request comments: deploy or validation, Apex
 * tests, code coverage and the quality gate. Each renders from what the
 * matching command left in the log directory, so `sfdt pr comment --type <t>`
 * can post it in a later CI step:
 *
 *   deploy    logs/deploy-summary-latest.json  (sfdt deploy --smart)
 *   test      logs/test-results/*.json         (sf apex run test --json, via sfdt test)
 *   coverage  logs/coverage-latest.json        (sfdt coverage)
 *   quality   logs/quality-gate-latest.json    (sfdt quality --gate)
 *
 * Snapshots on disk stay raw (golden principle 6); writing them is best-effort
 * and never fails the command that measured them (principle 5).
 */

export const SUMMARY_TYPES = ['deploy', 'test', 'coverage', 'quality'];

const SNAPSHOT_FILES = {
  deploy: 'deploy-summary-latest.json',
  coverage: 'coverage-latest.json',
  quality: 'quality-gate-latest.json',
};

const SOURCE_HINT = {
  deploy: 'run "sfdt deploy --smart" first',
  test: 'run "sfdt test" first (it saves sf apex run test --json results under logs/test-results/)',
  coverage: 'run "sfdt coverage" first',
  quality: 'run "sfdt quality --gate" first',
};

const AGENT_FAILURE_LIMIT = 600;
const SEVERITY_NAMES = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low', 5: 'Info' };

/**
 * Hidden marker that identifies a sticky comment. The key is restricted to a
 * fixed charset: it is embedded in an HTML comment and in a jq string literal.
 */
export function stickyMarker(key) {
  const k = String(key ?? '');
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(k)) {
    throw new Error(`invalid sticky key "${k}": use lowercase letters, digits and hyphens`);
  }
  return `<!-- sfdt-pr-comment:${k} -->`;
}

const logDirOf = resolveLogDir;

const pct = (n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? 'n/a' : `${Math.round(Number(n) * 10) / 10}%`);
/** Text that can come from the checked branch as a code span, so nothing in it is a link, a mention or HTML. */
export const plainText = (s, { limit = 200 } = {}) => {
  const text = showControlChars(String(s ?? '').replaceAll('`', "'").replace(/\s+/g, ' '));
  return text ? `\`${text.length > limit ? `${text.slice(0, limit)}…` : text}\`` : '';
};

const count = (n) => Number(n ?? 0);
const severity = (n) => SEVERITY_NAMES[Number(n)] ?? Number(n);

// GUARD(test: test/lib/pr-summary.test.js::CodeQL #143: a backslash in a cell cannot escape the column pipe): a backslash at the end would undo the escaped column break
const cell = (s) => plainText(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

/** Save the raw record a summary renders from. Best-effort: never throws. */
export async function saveSummarySnapshot(config, type, data) {
  try {
    const file = SNAPSHOT_FILES[type];
    if (!file) return null;
    const out = path.join(logDirOf(config), file);
    assertOwnFile(out);
    await fs.outputJson(out, { ...data, savedAt: new Date().toISOString() }, { spaces: 2 });
    return out;
  } catch {
    return null;
  }
}

export async function removeSummarySnapshot(config, type) {
  try {
    const file = path.join(logDirOf(config), SNAPSHOT_FILES[type]);
    assertOwnFile(file);
    await fs.remove(file);
  } catch {
    return;
  }
}

/** The raw record `saveSummarySnapshot` saved, or null when there is none or it does not parse. */
export async function readSummarySnapshot(config, type) {
  try {
    const file = SNAPSHOT_FILES[type];
    if (!file) return null;
    const saved = path.join(logDirOf(config), file);
    assertOwnFile(saved);
    // GUARD(test: test/commands/pr-committed-result.test.js::the preflight gate does not take a deploy result that comes from git): a branch could commit a deploy without advisories
    if (await isTrackedByGit(saved, config._projectRoot)) return null;
    const data = await fs.readJson(saved);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/**
 * `ok` is the run's outcome (it agrees with the exit status). When Salesforce
 * completed the run (`salesforceOk`) but the advisory gate failed
 * (`advisoryGate`), the heading says so instead of a bare "failed", which
 * would read as Salesforce rejecting it. Summaries saved without these fields
 * render as before.
 */
export function renderDeploySummary(r) {
  const verb = r.validation ? 'Validation' : 'Deploy';
  const gate = r.advisoryGate?.failed ? r.advisoryGate : null;
  const gatedOnly = !r.ok && !!gate && r.salesforceOk === true;
  const agentFailure = typeof r.agentRelease?.failure === 'string' ? r.agentRelease.failure : '';
  const agentsOnly = !r.ok && !gate && r.salesforceOk === true && !r.validation && !!agentFailure;
  const status = r.ok ? 'passed' : gatedOnly ? 'completed, advisory gate failed' : agentsOnly ? 'completed, agent release failed' : 'failed';
  const lines = [`### SFDT Smart ${verb}: ${status}`, ''];
  if (gatedOnly || agentsOnly) {
    lines.push(`- **Salesforce:** ${r.validation ? 'the validation completed; no changes were applied' : 'the deploy completed; the metadata is in the org'}`);
  }
  if (agentsOnly) {
    const left = Array.isArray(r.agentRelease.notAttempted) ? r.agentRelease.notAttempted : [];
    lines.push(`- **Agent release:** failed: ${plainText(agentFailure, { limit: AGENT_FAILURE_LIMIT })}`);
    if (left.length) lines.push(`- **Not attempted:** ${left.map((action) => plainText(action)).join(', ')}`);
  }
  if (gate) {
    const why = gate.unread
      ? 'the deploy report could not be read'
      : `blocking ${(gate.blocking ?? []).map((c) => plainText(c)).join(', ')}`;
    lines.push(`- **Advisory gate:** failed (\`deployment.advisories.failOn\`): ${why}`);
  }
  lines.push(
    `- **Org:** ${plainText(r.org)}`,
    r.base ? `- **Delta:** ${plainText(`${r.base}...${r.head ?? 'HEAD'}`)}, ${count(r.addCount)} additive, ${count(r.delCount)} destructive` : `- **Delta:** ${count(r.addCount)} additive, ${count(r.delCount)} destructive`,
    `- **Test level:** ${plainText(r.testLevel)}${r.tests?.length ? ` (${r.tests.map(plainText).join(', ')})` : ''}`,
  );
  if (r.skipped) lines.push(`- **Overwrite-protected:** ${count(r.skipped)} skipped`);
  return lines.join('\n');
}

/** Pull counts, coverage and failures out of one saved test-results file. */
function parseApexRun(raw) {
  if (raw?.schemaVersion === '1' && raw.type === 'test-run') {
    const d = raw.data ?? {};
    return {
      date: raw.timestamp, passed: d.passed ?? 0, failed: d.failed ?? 0, skipped: d.skipped ?? 0,
      testRunCoverage: d.coverage ?? null, orgWideCoverage: null, failures: [],
    };
  }
  const res = raw?.result?.summary ? raw.result : raw?.summary ? raw : null;
  if (!res) return null;
  const s = res.summary;
  const num = (v) => (v === undefined || v === null || v === '' ? null : parseFloat(v));
  return {
    date: s.testStartTime ?? null,
    outcome: s.outcome ?? null,
    passed: s.passing ?? 0,
    failed: s.failing ?? 0,
    skipped: s.skipped ?? 0,
    testRunCoverage: num(s.testRunCoverage),
    orgWideCoverage: num(s.orgWideCoverage),
    failures: (res.tests ?? [])
      .filter((t) => t.Outcome === 'Fail' || t.Outcome === 'CompileFail')
      .map((t) => ({ name: t.FullName ?? `${t.ApexClass?.Name}.${t.MethodName}`, message: t.Message ?? '' })),
  };
}

/**
 * Which run a results file belongs to. `sfdt test` (enhanced-test-runner.sh)
 * writes one `batch_<n>_<TIMESTAMP>.json` per parallel batch, or one
 * `local_<TIMESTAMP>.json` on the test-level path; every file of one run
 * shares the timestamp. Any other `.json` (the structured `latest.json`, its
 * archives, a saved `sf apex run test --json`) is a run of its own.
 */
function runKey(name) {
  const batch = /^batch_([0-9]+)_(.+)\.json$/.exec(name);
  if (batch) return { key: `batch:${batch[2]}`, sfdtRun: true, order: Number(batch[1]) };
  const local = /^local_(.+)\.json$/.exec(name);
  if (local) return { key: `local:${local[1]}`, sfdtRun: true, order: 0 };
  return { key: `file:${name}`, sfdtRun: false, order: 0 };
}

/** Add up the batches of one run; a batch that cannot be read is listed. */
function combineRuns(parsed, files) {
  const runs = parsed.filter(Boolean);
  const unreadable = files.filter((_, i) => !parsed[i]);
  const last = (k) => runs.map((r) => r[k]).filter((v) => v !== null && v !== undefined).pop() ?? null;
  return {
    date: runs.map((r) => r.date).filter(Boolean).sort()[0] ?? null,
    passed: runs.reduce((n, r) => n + (r.passed ?? 0), 0),
    failed: runs.reduce((n, r) => n + (r.failed ?? 0), 0),
    skipped: runs.reduce((n, r) => n + (r.skipped ?? 0), 0),
    // GUARD(test: test/lib/pr-summary.test.js::gives no run coverage for several batches, because each covers its own classes): each batch measures only its own classes
    testRunCoverage: files.length === 1 ? last('testRunCoverage') : null,
    orgWideCoverage: last('orgWideCoverage'),
    failures: runs.flatMap((r) => r.failures ?? []),
    batches: files.length,
    unreadable,
  };
}

/**
 * The newest Apex test run under logs/test-results/, or null. The batches of
 * one `sfdt test` run are added up; if one of them cannot be read the run says
 * so (`unreadable`) instead of passing on the batches that could. Only `.json`
 * files are read (stderr logs beside them are ignored).
 */
export async function readLatestApexRun(config, { since } = {}) {
  const dir = path.join(logDirOf(config), 'test-results');
  let entries;
  try {
    entries = await fs.readdir(dir);
  } catch {
    return null;
  }
  const groups = new Map();
  for (const f of entries.filter((e) => e.endsWith('.json'))) {
    let mtime = 0;
    try {
      mtime = (await fs.stat(path.join(dir, f))).mtimeMs;
    } catch {
    }
    const { key, sfdtRun, order } = runKey(f);
    const g = groups.get(key) ?? { key, sfdtRun, mtime: 0, files: [] };
    g.files.push({ f, order });
    g.mtime = Math.max(g.mtime, mtime);
    groups.set(key, g);
  }
  const wanted = [...groups.values()].filter((g) => since === undefined || (g.sfdtRun && g.mtime >= since));
  const ordered = wanted.sort((a, b) => b.mtime - a.mtime || b.key.localeCompare(a.key));
  for (const g of ordered) {
    const files = g.files.sort((a, b) => a.order - b.order || a.f.localeCompare(b.f)).map((x) => x.f);
    const parsed = await Promise.all(
      files.map(async (f) => {
        try {
          assertOwnFile(path.join(dir, f));
          return parseApexRun(await fs.readJson(path.join(dir, f)));
        } catch {
          return null;
        }
      }),
    );
    // GUARD(test: test/lib/pr-summary.test.js::U057: a batch result of the newest run that cannot be read is reported, and the): falling back to an older run would hide the failure
    if (g.sfdtRun) return combineRuns(parsed, files);
    if (parsed[0]) return parsed[0];
  }
  return null;
}

export async function assertFromARun(config, file) {
  // GUARD(test: test/commands/pr-committed-result.test.js::does not post a result that comes from git): a branch could commit a passed result and have it posted
  if (await isTrackedByGit(file, config._projectRoot)) {
    throw new Error(`${file} comes from git, so it may not be the result of a run: take it out with git rm --cached and add it to .gitignore`);
  }
}

export function renderTestSummary(run) {
  const unreadable = run.unreadable ?? [];
  const parts = [];
  if (run.failed > 0) parts.push(`${count(run.failed)} failed`);
  if (unreadable.length) parts.push(`${unreadable.length} of ${run.batches ?? unreadable.length} batch result(s) could not be read`);
  const lines = [
    `### SFDT Apex Tests: ${parts.length ? parts.join(', ') : 'passed'}`,
    '',
    `- **Results:** ${count(run.passed)} passed, ${count(run.failed)} failed, ${count(run.skipped)} skipped${run.batches > 1 ? ` across ${run.batches} batches` : ''}`,
  ];
  if (unreadable.length) {
    lines.push(`- **Unreadable results:** ${unreadable.map((f) => plainText(f)).join(', ')}: no test result in the file, so those tests are not counted`);
  }
  if (run.testRunCoverage !== null && run.testRunCoverage !== undefined) {
    lines.push(`- **Coverage:** ${pct(run.testRunCoverage)} of the lines these tests touch${run.orgWideCoverage != null ? `, ${pct(run.orgWideCoverage)} org-wide` : ''}`);
  } else if (run.orgWideCoverage !== null && run.orgWideCoverage !== undefined) {
    lines.push(`- **Coverage:** ${pct(run.orgWideCoverage)} org-wide`);
  }
  if (run.failures?.length) {
    lines.push('', '| Failing test | Message |', '|---|---|');
    for (const f of run.failures.slice(0, 20)) lines.push(`| ${cell(f.name)} | ${cell(f.message)} |`);
    if (run.failures.length > 20) lines.push('', `…and ${run.failures.length - 20} more.`);
  }
  return lines.join('\n');
}

export function renderCoverageSummary(c) {
  const below = c.belowThreshold ? ` (below ${count(c.threshold)}%)` : ` (threshold ${count(c.threshold)}%)`;
  const lines = [`### SFDT Code Coverage: ${pct(c.orgWide)}${below}`, '', `- **Org:** ${plainText(c.org)}`];
  const threshold = Number(c.threshold) / 100;
  const weak = (c.classes ?? []).filter((k) => k.pct !== null && k.pct < threshold).slice(0, 15);
  if (weak.length) {
    lines.push('', `| Class below ${count(c.threshold)}% | Coverage | Uncovered lines |`, '|---|---|---|');
    for (const k of weak) lines.push(`| ${cell(k.name)} | ${pct(k.pct * 100)} | ${count(k.uncovered)} |`);
  }
  return lines.join('\n');
}

export function renderQualitySummary(g) {
  const ca = g.codeAnalyzer ?? {};
  const updated = !!g.baseline?.updated;
  const status = updated ? 'baseline updated' : g.passed ? 'passed' : 'failed';
  const lines = [`### SFDT Quality Gate: ${status}`, ''];
  if (updated) {
    lines.push(
      `- **Code Analyzer:** ${count(ca.total)} violation(s) recorded in ${plainText(g.baseline.file)} from ${count(g.changedFiles?.length) ? `${count(g.changedFiles.length)} changed file(s)` : 'a full scan'}; the gate compares the next changes with it`,
    );
  } else if (ca.status === 'skipped') {
    lines.push(`- **Code Analyzer:** skipped (${plainText(ca.reason)}): this is not a clean result`);
  } else {
    const fresh = count(ca.newViolations?.length);
    lines.push(
      `- **Code Analyzer:** ${fresh} new, ${count(ca.baselineMatched)} already in the baseline, ${count(ca.total)} in ${count(g.changedFiles?.length)} changed file(s)` +
        (g.threshold ? `; fails on new violations of severity ${count(g.threshold)} (${severity(g.threshold)}) or worse` : ''),
    );
  }
  if (g.unscannedLinks?.length) {
    const more = g.unscannedLinks.length > 10 ? ` and ${g.unscannedLinks.length - 10} more` : '';
    lines.push(`- **Links and submodules:** ${g.unscannedLinks.length} changed or lead to a change that is not scanned: ${g.unscannedLinks.slice(0, 10).map(plainText).join(', ')}${more}. ${updated ? 'The baseline does not cover them' : 'The gate fails; commit the files themselves instead'}`);
  }
  if (g.changedReplacements?.length) {
    const more = g.changedReplacements.length > 10 ? ` and ${g.changedReplacements.length - 10} more` : '';
    lines.push(`- **Replacements:** ${g.changedReplacements.length} in sfdx-project.json or .sf/config.json changed, so sf can deploy other code than was scanned: ${g.changedReplacements.slice(0, 10).map(plainText).join(', ')}${more}. ${updated ? 'The baseline does not cover them' : g.replacementsAllowed ? 'Accepted with --allow-replacements' : 'The gate fails; review them, then run it with --allow-replacements'}`);
  }
  if (g.changedRegistryCustomizations) {
    lines.push(`- **Registry customizations:** \`registryCustomizations\` in sfdx-project.json changed, so sf can deploy files as code that Code Analyzer does not read as code. ${updated ? 'The baseline does not cover them' : g.registryCustomizationsAllowed ? 'Accepted with --allow-registry-customizations' : 'The gate fails; review it, then run it with --allow-registry-customizations'}`);
  }
  if (g.changedAnalyzerConfig?.length) {
    lines.push(`- **Code Analyzer config:** ${g.changedAnalyzerConfig.map(plainText).join(', ')} changed, so files or rules can be left out of the scan. ${updated ? 'The baseline was made with it' : g.analyzerConfigAllowed ? 'Accepted with --allow-analyzer-config' : 'The gate fails; review it, then run it with --allow-analyzer-config'}`);
  }
  if (g.baseline && !g.baseline.present && !updated) lines.push(`- **Baseline:** none at ${plainText(g.baseline.file)}; every violation counts as new`);
  if (g.baseline?.changed && !updated) lines.push(`- **Baseline changed:** ${plainText(g.baseline.file)} is not as it was at the base, and its violations do not count as new. Review its diff`);
  if (g.flow) {
    lines.push(
      g.flow.status === 'skipped'
        ? `- **Flow scan:** skipped (${plainText(g.flow.reason)})`
        : `- **Flow scan:** ${count(g.flow.findings)} finding(s) in ${count(g.flow.flows)} changed flow(s)`,
    );
  }
  if (g.coverage) {
    lines.push(
      g.coverage.status === 'ok'
        ? `- **Coverage (last test run):** ${pct(g.coverage.testRunCoverage)}${g.coverage.orgWideCoverage != null ? `, ${pct(g.coverage.orgWideCoverage)} org-wide` : ''}`
        : `- **Coverage:** no test run recorded`,
    );
  }
  const fresh = updated ? [] : ca.newViolations ?? [];
  if (fresh.length) {
    lines.push('', '| Severity | Rule | Location | Message |', '|---|---|---|---|');
    for (const v of fresh.slice(0, 25)) {
      lines.push(`| ${severity(v.severity)} | ${cell(`${v.engine}:${v.rule}`)} | ${cell(`${v.file}${v.line ? `:${v.line}` : ''}`)} | ${cell(v.message)} |`);
    }
    if (fresh.length > 25) lines.push('', `…and ${fresh.length - 25} more.`);
  }
  return lines.join('\n');
}

/**
 * Render a summary type from what the matching command saved. Throws with the
 * command to run when there is nothing to render.
 */
export async function loadSummary(type, config) {
  if (!SUMMARY_TYPES.includes(type)) throw new Error(`unknown summary type "${type}"`);
  const saved = path.join(logDirOf(config), SNAPSHOT_FILES[type] ?? 'test-results');
  await assertFromARun(config, saved);
  if (type === 'test') {
    const run = await readLatestApexRun(config);
    if (!run) throw new Error(`No Apex test results under ${saved}: ${SOURCE_HINT.test}.`);
    return renderTestSummary(run);
  }
  const data = await readSummarySnapshot(config, type);
  if (!data) throw new Error(`No ${type} summary at ${saved}: ${SOURCE_HINT[type]}.`);
  if (type === 'deploy') return renderDeploySummary(data);
  if (type === 'coverage') return renderCoverageSummary(data);
  return renderQualitySummary(data);
}
