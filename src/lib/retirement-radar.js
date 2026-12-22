/**
 * Retirement radar (`sfdt audit retirements`).
 *
 * One report over the dated registry of Salesforce retirements
 * (retirement-registry.js): for each entry, the days left and the exposure in
 * each org and in the repository's CI config.
 *
 * - Org exposure comes from the audit checks an entry names (`org.check` and
 *   `org.select` in the registry; the selectors are RADAR_CHECKS below). It is
 *   `exposed`, `clear` (the check ran to completion and found nothing),
 *   `unknown` (the check degraded, was capped, or the org could not be
 *   reached) or `not-measured` (no check covers the entry). An incomplete
 *   check is never `clear`. A measured org also carries the check's caveat
 *   (RADAR_CAVEATS), whatever it reads.
 * - Repository exposure comes from matching the entry's patterns against the
 *   CI config files, and its sourceApiVersion range against
 *   sfdx-project.json. A match names the file, the line and the pattern, never
 *   the line's text: CI files can hold secrets.
 *
 * Read-only: queries the org through the audit checks and reads files.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { loadRetirementRegistry, retirementDateText } from './retirement-registry.js';
import { runAudit as runAuditDefault, OAUTH_FLOWS_MAPPING_CAVEAT } from './audit-runner.js';
import { oneLine } from './check-result.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 1024 * 1024;

/**
 * Audit checks the registry can point at, each with the selector that picks an
 * entry's findings out of the check's result. `undetermined` is true when some
 * findings could not be classified, which keeps a no-match result from
 * reading as clear. `count` is the exposure count when it is not the number
 * of matched findings.
 *
 * soap-logins findings cover two rules: the SOAP login() retirement counts
 * only logins on API 31.0–64.0 (`inRetirementBand`); Use Any API Auth counts
 * the users, at any API version, who lack the permission.
 */
export const RADAR_CHECKS = {
  'oauth-flows': (findings, select) => ({
    matched: findings.filter((f) => f.flow === select),
    undetermined: false,
  }),
  'soap-logins': (findings, select) => {
    if (select === 'missing-use-any-api-auth') {
      const matched = findings.filter((f) => f.useAnyApiAuth === false);
      return {
        matched,
        count: new Set(matched.map((f) => f.userId)).size,
        undetermined: findings.some((f) => f.useAnyApiAuth == null),
      };
    }
    return {
      matched: findings.filter((f) => f.inRetirementBand === true),
      undetermined: findings.some((f) => f.inRetirementBand == null),
    };
  },
};

/**
 * Caveats a check's org exposure always carries, whatever it reads (`exposed`,
 * `clear` or `unknown`): oauth-flows states which of its login-subtype values
 * a live org confirmed and which it could not (CHK-01).
 */
const RADAR_CAVEATS = {
  'oauth-flows': OAUTH_FLOWS_MAPPING_CAVEAT,
};

/** Files a repository's CI is configured in, relative to the project root. */
const CI_FILES = ['.gitlab-ci.yml', 'bitbucket-pipelines.yml', 'azure-pipelines.yml', 'Jenkinsfile', '.circleci/config.yml'];
const CI_DIRS = [{ dir: '.github/workflows', ext: /\.ya?ml$/i }];
const PROJECT_FILE = 'sfdx-project.json';

/** Whole days from `now` until the start (UTC) of `date`; 0 or less once in effect, null without a date. */
export function daysUntil(date, now = new Date()) {
  if (!date) return null;
  const days = Math.ceil((Date.parse(`${date}T00:00:00Z`) - now.getTime()) / DAY_MS);
  return days === 0 ? 0 : days; // no -0
}

function entryState(daysLeft) {
  if (daysLeft === null) return 'date-not-announced';
  return daysLeft <= 0 ? 'in-effect' : 'upcoming';
}

// The file is checked through the handle it is read from, so it cannot be swapped between the
// check and the read. O_NOFOLLOW refuses a symlink at open, and O_NONBLOCK keeps a FIFO from
// blocking the open until it is skipped as not a file. Windows has no O_NOFOLLOW: there the
// path is checked after the open and must still name the same regular file.
async function readSmallFile(abs) {
  let fh;
  try {
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    fh = await fs.open(abs, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = await fh.stat();
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    if (!O_NOFOLLOW) {
      const link = await fs.lstat(abs);
      if (!link.isFile() || link.ino !== stat.ino || link.dev !== stat.dev) return null;
    }
    return await fh.readFile('utf8');
  } catch {
    return null;
  } finally {
    await fh?.close();
  }
}

async function listCiFiles(root) {
  const out = [];
  for (const { dir, ext } of CI_DIRS) {
    let names = [];
    try {
      names = (await fs.readdir(path.join(root, dir), { withFileTypes: true }))
        .filter((d) => d.isFile() && ext.test(d.name))
        .map((d) => d.name)
        .sort();
    } catch {
      // No such directory.
    }
    for (const name of names) out.push(`${dir}/${name}`);
  }
  for (const rel of CI_FILES) {
    if ((await readSmallFile(path.join(root, rel))) !== null) out.push(rel);
  }
  return out;
}

/**
 * Match every registry entry's repository rules against the CI config files
 * and sfdx-project.json under `root`.
 *
 * @returns {Promise<{files: string[], byEntry: Record<string, Array<{file, line, label}>>}>}
 */
export async function scanRepository(root, registry = loadRetirementRegistry()) {
  const ciFiles = await listCiFiles(root);
  const rules = registry.entries
    .filter((e) => e.repo)
    .map((e) => ({
      id: e.id,
      patterns: (e.repo.patterns ?? []).map((p) => ({ label: p.label, re: new RegExp(p.regex, 'i') })),
      sourceApiVersion: e.repo.sourceApiVersion ?? null,
    }));
  const byEntry = Object.fromEntries(rules.map((r) => [r.id, []]));
  const files = [];

  for (const rel of ciFiles) {
    const text = await readSmallFile(path.join(root, rel));
    if (text === null) continue;
    files.push(rel);
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const rule of rules) {
        for (const p of rule.patterns) {
          if (p.re.test(line)) byEntry[rule.id].push({ file: rel, line: i + 1, label: p.label });
        }
      }
    });
  }

  const projectText = await readSmallFile(path.join(root, PROJECT_FILE));
  if (projectText !== null) {
    files.push(PROJECT_FILE);
    let raw = null;
    try {
      raw = JSON.parse(projectText)?.sourceApiVersion ?? null;
    } catch {
      // Not valid JSON: nothing to read.
    }
    // Only the parsed number is ever printed: the raw value is the file's
    // text and can carry anything (escape sequences, newlines, secrets).
    const v = Number.parseFloat(raw);
    const shown = Number.isInteger(v) ? v.toFixed(1) : String(v);
    for (const rule of rules) {
      const range = rule.sourceApiVersion;
      if (range && Number.isFinite(v) && v >= range.min && v <= range.max) {
        byEntry[rule.id].push({
          file: PROJECT_FILE,
          line: null,
          label: `sourceApiVersion ${shown} is in ${range.min}.0-${range.max}.0`,
        });
      }
    }
  }
  return { files, byEntry };
}

function orgExposure(entry, orgRun) {
  if (!entry.org) return { org: orgRun.org, exposure: 'not-measured', count: null, detail: null };
  const caveat = RADAR_CAVEATS[entry.org.check];
  return { ...measuredExposure(entry, orgRun), ...(caveat ? { caveat } : {}) };
}

function measuredExposure(entry, orgRun) {
  const base = { org: orgRun.org };
  if (orgRun.error) return { ...base, exposure: 'unknown', count: null, detail: orgRun.error };
  const check = orgRun.checks.get(entry.org.check);
  if (!check) return { ...base, exposure: 'unknown', count: null, detail: `The ${entry.org.check} check did not run` };
  const { matched, count, undetermined } = RADAR_CHECKS[entry.org.check](check.findings ?? [], entry.org.select);
  if (matched.length) return { ...base, exposure: 'exposed', count: count ?? matched.length, detail: check.summary };
  if (check.complete === true && !undetermined) return { ...base, exposure: 'clear', count: 0, detail: check.summary };
  return { ...base, exposure: 'unknown', count: null, detail: check.summary };
}

/**
 * Run the radar.
 *
 * @param {object} options
 * @param {string[]} [options.orgs] - org aliases to measure; empty for the repository only
 * @param {string} options.projectRoot - where the CI config and sfdx-project.json live
 * @param {Date} [options.now]
 * @param {Function} [options.runAudit] - audit runner (injected by the command and tests)
 * @param {object} [options.auditParams] - per-check params, as `sfdt audit` builds them
 */
export async function runRetirementRadar({
  orgs = [],
  projectRoot,
  now = new Date(),
  runAudit = runAuditDefault,
  auditParams = {},
} = {}) {
  const registry = loadRetirementRegistry();
  const checkIds = Object.keys(RADAR_CHECKS).filter((id) => registry.entries.some((e) => e.org?.check === id));
  const params = Object.fromEntries(checkIds.filter((id) => auditParams[id]).map((id) => [id, auditParams[id]]));

  const orgRuns = [];
  for (const org of orgs) {
    try {
      const snap = await runAudit(org, { checks: checkIds, params });
      orgRuns.push({ org, checks: new Map((snap?.checks ?? []).map((c) => [c.id, c])) });
    } catch (err) {
      orgRuns.push({ org, error: oneLine(err?.message) });
    }
  }
  const repo = await scanRepository(projectRoot, registry);

  const entries = registry.entries.map((e) => {
    const daysLeft = daysUntil(e.date, now);
    const matches = e.repo ? repo.byEntry[e.id] ?? [] : [];
    return {
      id: e.id,
      title: e.title,
      kind: e.kind,
      date: e.date,
      window: e.window,
      when: retirementDateText(e.id),
      daysLeft,
      state: entryState(daysLeft),
      action: e.action,
      sources: e.sources,
      exposure: {
        orgs: orgRuns.map((run) => orgExposure(e, run)),
        repo: e.repo
          ? { exposure: matches.length ? 'exposed' : 'clear', matches }
          : { exposure: 'not-measured', matches: [] },
      },
    };
  });

  const anywhere = (e, state) => e.exposure.orgs.some((o) => o.exposure === state) || e.exposure.repo.exposure === state;
  const exposed = entries.filter((e) => anywhere(e, 'exposed'));
  return {
    generatedAt: now.toISOString(),
    registryUpdated: registry.updated,
    orgs,
    repo: { root: projectRoot, files: repo.files },
    entries,
    summary: {
      entries: entries.length,
      exposed: exposed.length,
      unknown: entries.filter((e) => !anywhere(e, 'exposed') && anywhere(e, 'unknown')).length,
      inEffect: entries.filter((e) => e.state === 'in-effect').length,
      exposedInEffect: exposed.filter((e) => e.state === 'in-effect').length,
    },
  };
}

/**
 * The `--fail-within <days>` rule: true when an entry that is exposed in an
 * org or in the repository takes effect within `days` days, or already has.
 * Entries without an announced date never trip it; `unknown` exposure doesn't
 * either.
 */
export function shouldFailRadar(report, days) {
  return report.entries.some((e) =>
    e.daysLeft !== null &&
    e.daysLeft <= days &&
    (e.exposure.orgs.some((o) => o.exposure === 'exposed') || e.exposure.repo.exposure === 'exposed'));
}
