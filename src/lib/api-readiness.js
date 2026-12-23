/**
 * API-version readiness scanner (today: the API 67.0 / Summer '26 changes).
 *
 * Each rule is keyed by the API version it starts at ({@link READINESS_RULES})
 * and applies to a class or trigger by THAT FILE'S OWN apiVersion (its
 * `-meta.xml`), because Apex versioned behaviour follows the version a class is
 * saved at, not the project's sourceApiVersion. A new release's changes are new
 * rows in the table, not new code.
 *
 * The three API 67.0 rules, as Salesforce documents them (Apex Developer Guide,
 * "Apex Versioned Behavior Changes" and "Apex Security and Sharing Model";
 * Summer '26 release notes rn_apex_removed_withSecurityEnforced,
 * rn_apex_default_enforce_sharing and rn_apex_default_user_mode; checked
 * 2026-12-19):
 *   - `WITH SECURITY_ENFORCED` can't be used in SOQL from 67.0, so a class saved
 *     at 67.0 that uses it does not compile (severity: error).
 *   - A class with no sharing keyword runs `with sharing` from 67.0, where it
 *     used to take its caller's mode or run without sharing (severity: warn).
 *   - Database operations run in user mode by default from 67.0, so a
 *     `without sharing` class doing SOQL/DML that relied on system mode should
 *     be reviewed (severity: info). Trigger bodies are included: a trigger
 *     saved at 67.0 runs its SOQL in user mode (confirmed in a live API 68.0
 *     org on 2026-12-21), while at 66.0 it ran in system mode. DML and
 *     Database methods in a trigger body were not observed; they are expected
 *     to follow the general 67.0 user-mode rule (seen there for classes, and
 *     stated by the release note), so DML-only triggers are flagged too.
 *     Triggers never get the missing-sharing finding: they have no sharing
 *     keyword.
 *
 * Everything here is pure over file contents except {@link scanApexReadiness},
 * which walks the configured package directories and delegates each file to
 * {@link analyzeApexSource}.
 *
 * Design decisions / limitations (documented on purpose):
 *   - Only the FIRST top-level type declaration per `.cls` file is inspected
 *     for sharing keywords (Apex allows exactly one outer type per file);
 *     nested classes are ignored per the readiness plan (they inherit the
 *     effective sharing context of their enclosing execution).
 *   - `@IsTest` classes are EXCLUDED from the `missing-sharing` check: test
 *     classes run against synthetic data and a sharing default change does
 *     not alter production behaviour — including them would only add noise.
 *   - The sanitizer strips single-quoted strings (with `\` escapes),
 *     `'''...'''` multiline string blocks, `//` line comments, and slash-star
 *     block comments before matching, so commented-out or quoted code does
 *     not produce findings. The sanitizer is a lightweight state machine, not
 *     a parser: pathological nesting (e.g. an unterminated string literal)
 *     degrades to over-stripping the remainder of the file rather than
 *     producing false positives.
 *   - `WITH SECURITY_ENFORCED` is matched per line; a clause split across
 *     lines (`WITH\n  SECURITY_ENFORCED`) is not detected.
 */

import path from 'path';
import fs from 'fs-extra';
import { glob } from 'glob';

/** The API version at which user-mode-by-default takes effect. */
export const API_V67 = 67;

const V67_SOURCES = [
  'https://developer.salesforce.com/docs/atlas.en-us.apexcode.meta/apexcode/versioned_behavior_changes.htm',
  'https://developer.salesforce.com/docs/atlas.en-us.apexcode.meta/apexcode/apex_security_sharing_chapter.htm',
];

/**
 * Readiness rules, keyed by the API version each starts at. `sources` are the
 * Salesforce pages the rule rests on.
 */
export const READINESS_RULES = Object.freeze([
  {
    id: 'security-enforced',
    sinceApiVersion: 67,
    severity: 'error',
    claim: 'WITH SECURITY_ENFORCED cannot be used in SOQL at API 67.0 and later; the class does not compile.',
    sources: [
      ...V67_SOURCES,
      'https://help.salesforce.com/s/articleView?id=release-notes.rn_apex_removed_withSecurityEnforced.htm&release=262&type=5',
    ],
  },
  {
    id: 'missing-sharing',
    sinceApiVersion: 67,
    severity: 'warn',
    claim: 'A class with no sharing keyword runs with sharing at API 67.0 and later.',
    sources: [
      ...V67_SOURCES,
      'https://help.salesforce.com/s/articleView?id=release-notes.rn_apex_default_enforce_sharing.htm&release=262&type=5',
    ],
  },
  {
    id: 'system-mode-dml',
    sinceApiVersion: 67,
    severity: 'info',
    claim: 'Database operations run in user mode by default at API 67.0 and later.',
    sources: [
      ...V67_SOURCES,
      'https://help.salesforce.com/s/articleView?id=release-notes.rn_apex_default_user_mode.htm&release=262&type=5',
    ],
  },
]);

const RULES_BY_ID = new Map(READINESS_RULES.map((r) => [r.id, r]));

/** The newest API version any rule covers: the default scan target. */
export const DEFAULT_TARGET_API_VERSION = Math.max(...READINESS_RULES.map((r) => r.sinceApiVersion));

/** `<apiVersion>` from a class or trigger `-meta.xml`, or null. */
export function parseMetaApiVersion(xml) {
  const m = /<apiVersion>\s*([\d.]+)\s*<\/apiVersion>/.exec(String(xml ?? ''));
  const v = m ? Number.parseFloat(m[1]) : NaN;
  return Number.isFinite(v) ? v : null;
}

/**
 * Strip string literals and comments from Apex source while preserving the
 * exact line structure (stripped characters become spaces, newlines are
 * kept), so downstream regex matches report accurate line numbers.
 *
 * Handles: single-quoted strings with backslash escapes, `'''...'''`
 * multiline string blocks, `//` line comments, and block comments.
 *
 * @param {string} source - Raw Apex source.
 * @returns {string} Sanitized source with identical line count.
 */
export function sanitizeApexSource(source) {
  const src = String(source ?? '');
  const out = [];
  let state = 'code'; // code | string | triple | line-comment | block-comment
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (ch === '\n') {
      out.push('\n');
      if (state === 'line-comment') state = 'code';
      i += 1;
      continue;
    }

    if (state === 'code') {
      if (src.startsWith("'''", i)) {
        state = 'triple';
        out.push('   ');
        i += 3;
      } else if (ch === "'") {
        state = 'string';
        out.push(' ');
        i += 1;
      } else if (src.startsWith('//', i)) {
        state = 'line-comment';
        out.push('  ');
        i += 2;
      } else if (src.startsWith('/*', i)) {
        state = 'block-comment';
        out.push('  ');
        i += 2;
      } else {
        out.push(ch);
        i += 1;
      }
      continue;
    }

    if (state === 'string') {
      if (ch === '\\') {
        out.push('  ');
        i += 2;
      } else {
        if (ch === "'") state = 'code';
        out.push(' ');
        i += 1;
      }
      continue;
    }

    if (state === 'triple') {
      if (src.startsWith("'''", i)) {
        state = 'code';
        out.push('   ');
        i += 3;
      } else {
        out.push(' ');
        i += 1;
      }
      continue;
    }

    if (state === 'block-comment') {
      if (src.startsWith('*/', i)) {
        state = 'code';
        out.push('  ');
        i += 2;
      } else {
        out.push(' ');
        i += 1;
      }
      continue;
    }

    // line-comment: swallow until newline
    out.push(' ');
    i += 1;
  }

  return out.join('');
}

const SECURITY_ENFORCED_RE = /\bWITH\s+SECURITY_ENFORCED\b/i;
const TYPE_DECL_RE = /\b(class|interface|enum)\s+[A-Za-z_]\w*/i;
const SHARING_RE = /\b(with|without|inherited)\s+sharing\b/i;
const IS_TEST_RE = /@IsTest\b/i;
const SOQL_RE = /\[\s*(?:SELECT|FIND)\b/i;
const DML_STATEMENT_RE = /(?:^|[^.\w])(?:insert|update|upsert|delete|undelete|merge)\s+[\w([]/im;
const DATABASE_CALL_RE = /\bDatabase\s*\.\s*(?:insert|update|upsert|delete|undelete|merge|query|queryWithBinds|countQuery|getQueryLocator)\s*\(/i;

const TRIGGER_DECL_RE = /\btrigger\s+[A-Za-z_]\w*\s+on\b/i;

/** SOQL, SOSL, a DML statement or a Database method anywhere in `body`. */
function doesDatabaseWork(body) {
  return SOQL_RE.test(body) || DML_STATEMENT_RE.test(body) || DATABASE_CALL_RE.test(body);
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Analyze a single Apex source string for v67 readiness findings.
 *
 * Pure function — no filesystem access.
 *
 * @param {string} source - Raw Apex source content.
 * @param {string} file - File path used in findings (any format; passed through).
 * @param {object} [options]
 * @param {number|null} [options.fileApiVersion] - The file's own apiVersion
 *   (from its -meta.xml); null when unknown.
 * @param {number|null} [options.projectApiVersion] - Fallback when the file's
 *   own version is unknown (the project's sourceApiVersion).
 * @param {number} [options.targetApiVersion] - Run the rules that start at or
 *   below this version (default: every rule).
 * @returns {Array<{type: string, file: string, line: number, snippet: string, severity: 'error'|'warn'|'info', sinceApiVersion: number, fileApiVersion: number|null, applies: boolean}>}
 *   `applies` is true when the version the file compiles at (its own, else the
 *   project's) is at or above the rule's version; unknown counts as not yet.
 */
export function analyzeApexSource(source, file, {
  fileApiVersion = null,
  projectApiVersion = null,
  targetApiVersion = DEFAULT_TARGET_API_VERSION,
} = {}) {
  const active = (id) => (RULES_BY_ID.get(id)?.sinceApiVersion ?? Infinity) <= targetApiVersion;
  const effective = fileApiVersion ?? projectApiVersion;
  const tag = (finding) => {
    const since = RULES_BY_ID.get(finding.type).sinceApiVersion;
    return { ...finding, sinceApiVersion: since, fileApiVersion, applies: effective != null && effective >= since };
  };
  return analyzeRaw(source, file, active).map(tag);
}

function analyzeRaw(source, file, active) {
  const raw = String(source ?? '');
  const sanitized = sanitizeApexSource(raw);
  const rawLines = raw.split('\n');
  const sanitizedLines = sanitized.split('\n');
  const findings = [];

  // 1. WITH SECURITY_ENFORCED — fails to compile at v67.
  sanitizedLines.forEach((line, idx) => {
    if (active('security-enforced') && SECURITY_ENFORCED_RE.test(line)) {
      findings.push({
        type: 'security-enforced',
        file,
        line: idx + 1,
        snippet: (rawLines[idx] ?? '').trim(),
        severity: 'error',
      });
    }
  });

  // Triggers: no sharing keyword, so no missing-sharing finding. But a trigger
  // body saved at 67.0 runs its SOQL in user mode unless WITH SYSTEM_MODE is
  // written (live API 68.0 org, 2026-12-21: 2 rows where WITH SYSTEM_MODE saw
  // 4; the same trigger at 66.0 ran in system mode). DML and Database methods
  // in a trigger body were not observed; they are expected to follow the
  // general 67.0 user-mode rule (seen for classes, stated by the release
  // note), so a trigger doing SOQL or DML gets the user-mode finding. Only the
  // body is read: `before insert, after update` in the header is not DML.
  if (file.endsWith('.trigger')) {
    const trig = TRIGGER_DECL_RE.exec(sanitized);
    const open = sanitized.indexOf('{', trig ? trig.index : 0);
    if (active('system-mode-dml') && open !== -1 && doesDatabaseWork(sanitized.slice(open))) {
      const line = trig ? lineNumberAt(sanitized, trig.index) : 1;
      findings.push({
        type: 'system-mode-dml',
        file,
        line,
        snippet: (rawLines[line - 1] ?? '').trim(),
        severity: 'info',
      });
    }
    return findings;
  }

  // Sharing checks apply to classes only (.cls).
  if (!file.endsWith('.cls')) return findings;

  const declMatch = TYPE_DECL_RE.exec(sanitized);
  if (!declMatch || declMatch[1].toLowerCase() !== 'class') return findings;

  const declLine = lineNumberAt(sanitized, declMatch.index);
  const header = sanitized.slice(0, declMatch.index);
  const snippet = (rawLines[declLine - 1] ?? '').trim();
  const sharingMatch = SHARING_RE.exec(header);
  const isTest = IS_TEST_RE.test(header);

  // 2. Missing sharing keyword — behaviour changes to `with sharing` at v67.
  if (active('missing-sharing') && !sharingMatch && !isTest) {
    findings.push({
      type: 'missing-sharing',
      file,
      line: declLine,
      snippet,
      severity: 'warn',
    });
  }

  // 3. `without sharing` classes doing SOQL/DML — likely rely on system mode.
  if (active('system-mode-dml') && sharingMatch && sharingMatch[1].toLowerCase() === 'without') {
    if (doesDatabaseWork(sanitized.slice(declMatch.index))) {
      findings.push({
        type: 'system-mode-dml',
        file,
        line: declLine,
        snippet,
        severity: 'info',
      });
    }
  }

  return findings;
}

/**
 * Tally findings by severity.
 *
 * @param {Array<{severity: string}>} findings
 * @returns {{errors: number, warnings: number, info: number}}
 */
export function summarizeFindings(findings) {
  const summary = { errors: 0, warnings: 0, info: 0 };
  for (const f of findings) {
    if (f.severity === 'error') summary.errors += 1;
    else if (f.severity === 'warn') summary.warnings += 1;
    else summary.info += 1;
  }
  return summary;
}

/**
 * Whether the readiness report should fail the build: an error finding in a
 * file that compiles at or above its rule's version (its own apiVersion, else
 * the project's). Errors in files still saved below the version are advisory:
 * that code still compiles today. A report without per-file versions (the
 * older shape) falls back to the project's sourceApiVersion.
 *
 * @param {{apiVersion: number|null, summary: {errors: number}, findings?: Array<{severity: string, applies?: boolean}>}} report
 * @returns {boolean}
 */
export function shouldFailBuild(report) {
  if (Array.isArray(report.findings) && report.findings.every((f) => typeof f.applies === 'boolean')) {
    return report.findings.some((f) => f.severity === 'error' && f.applies);
  }
  return (
    report.summary.errors > 0 &&
    report.apiVersion != null &&
    report.apiVersion >= API_V67
  );
}

/**
 * Scan the project's Apex sources (`*.cls`, `*.trigger`) under the configured
 * package directories (falling back to `defaultSourcePath`) and return a
 * readiness report.
 *
 * @param {object} config - Loaded sfdt config (needs `_projectRoot`, and
 *   optionally `packageDirectories`, `defaultSourcePath`, `sourceApiVersion`).
 * @param {object} [options]
 * @param {number} [options.targetApiVersion] - Run the rules up to this version.
 * @returns {Promise<{apiVersion: number|null, targetApiVersion: number, findings: object[], summary: {errors: number, warnings: number, info: number}, filesBelowTarget: number}>}
 */
export async function scanApexReadiness(config, { targetApiVersion = DEFAULT_TARGET_API_VERSION } = {}) {
  const projectRoot = config._projectRoot;
  const roots = config.packageDirectories?.length
    ? config.packageDirectories.map(
        (d) => d.absolutePath ?? path.join(projectRoot, d.path),
      )
    : [path.join(projectRoot, config.defaultSourcePath ?? 'force-app/main/default')];

  const files = new Set();
  for (const root of roots) {
    if (!(await fs.pathExists(root))) continue;
    const matches = await glob('**/*.{cls,trigger}', {
      cwd: root,
      nodir: true,
      absolute: true,
    });
    for (const m of matches) files.add(m);
  }

  const parsed = Number.parseFloat(config.sourceApiVersion);
  const apiVersion = Number.isFinite(parsed) ? parsed : null;

  const findings = [];
  let filesBelowTarget = 0;
  for (const file of [...files].sort()) {
    const source = await fs.readFile(file, 'utf8');
    const relative = path.relative(projectRoot, file);
    let fileApiVersion = null;
    try {
      fileApiVersion = parseMetaApiVersion(await fs.readFile(`${file}-meta.xml`, 'utf8'));
    } catch {
      // No meta file: the project's sourceApiVersion stands in.
    }
    const effective = fileApiVersion ?? apiVersion;
    if (effective == null || effective < targetApiVersion) filesBelowTarget += 1;
    findings.push(...analyzeApexSource(source, relative, { fileApiVersion, projectApiVersion: apiVersion, targetApiVersion }));
  }

  return { apiVersion, targetApiVersion, findings, summary: summarizeFindings(findings), filesBelowTarget };
}
