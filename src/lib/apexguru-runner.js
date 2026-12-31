import path from 'path';
import fs from 'fs-extra';
import { glob } from 'glob';
import { archiveSnapshot } from './log-writer.js';
import { recordRun } from './run-history.js';
import { assertOwnFile } from './safe-path.js';
import { refusedAnalyzerPaths } from './code-analyzer-config.js';
import { codeAnalyzerInstalled, runCodeAnalyzerOnce } from './code-analyzer-run.js';

/**
 * ApexGuru org-side analysis, through the `apexguru` engine of Salesforce Code
 * Analyzer: `sf code-analyzer run --rule-selector apexguru --target-org <org>`.
 *
 * ApexGuru is license/edition-gated (and must be enabled by an admin), so this
 * check follows the established gated-org-check policy: it degrades to
 * `skipped` whenever the engine did not scan (no org, org not found, plugin not
 * installed, time limit) — **never `error`**, and never a fabricated pass. Code
 * Analyzer exits 0 with no violations when the engine was skipped; the engine's
 * own status in `insights.apexguru` is what says whether it scanned. Results
 * are advisory: they must not change the `sfdt quality` exit code from what
 * Code Analyzer v5 alone would produce.
 *
 * The normalised result shape matches the audit/monitor runners
 * (`{ id, title, status, summary, findings }`) so every surface renders it the
 * same way; `status` here is 'ok' | 'warn' | 'skipped'.
 */

export const APEXGURU_DEFAULTS = {
  maxClasses: 10,
  timeoutMs: 5 * 60 * 1000,
};

const toPosix = (p) => p.split(path.sep).join('/');

/**
 * Discover the Apex classes to analyze: non-test .cls files under the
 * project's default source path, largest first (ApexGuru is a performance
 * profiler — big classes are where it earns its keep).
 */
export async function findApexClasses(config) {
  const root = config._projectRoot ?? process.cwd();
  const sourcePath = config.defaultSourcePath ?? 'force-app/main/default';
  const matches = await glob('**/*.cls', { cwd: path.join(root, sourcePath), absolute: true, nodir: true });
  const candidates = matches.filter((f) => !/tests?\.cls$/i.test(path.basename(f)));
  const withSizes = await Promise.all(
    candidates.map(async (f) => {
      try {
        return { f, size: (await fs.stat(f)).size };
      } catch {
        return { f, size: 0 };
      }
    }),
  );
  return withSizes.sort((a, b) => b.size - a.size).map((s) => s.f);
}

/**
 * The ApexGuru quality check. Returns the normalised check shape and NEVER
 * throws and never returns status 'error' — every path on which the engine did
 * not scan is `skipped`, and findings are `warn`.
 *
 * @param {string} orgAlias - Target org alias ('' / null → skipped).
 * @param {object} config - Loaded sfdt config.
 * @param {object} [overrides] - APEXGURU_DEFAULTS overrides; `files` bypasses
 *   discovery with an explicit list of .cls paths (used by tests).
 */
export async function runApexGuruCheck(orgAlias, config, overrides = {}) {
  const id = 'apexguru';
  const title = 'ApexGuru org-side analysis';
  const opts = { ...APEXGURU_DEFAULTS, ...overrides };
  const started = Date.now();
  const result = (status, summary, findings = []) => ({
    id,
    title,
    status,
    summary,
    findings,
    org: orgAlias || null,
    timestamp: new Date().toISOString(),
    durationMs: Date.now() - started,
  });

  try {
    if (!orgAlias) {
      return result('skipped', 'No target org — pass --org <alias> or set defaultOrg in .sfdt/config.json');
    }
    if (String(orgAlias).startsWith('-')) {
      return result('skipped', `The org alias "${orgAlias}" starts with a dash, so sf would read it as a flag`);
    }

    const root = config._projectRoot ?? process.cwd();
    const classes = overrides.files ?? (await findApexClasses(config));
    if (classes.length === 0) {
      return result('skipped', `No Apex classes found under ${config.defaultSourcePath ?? 'force-app/main/default'}`);
    }

    const selected = classes.slice(0, opts.maxClasses).map((file) => toPosix(path.relative(root, file)));
    const refused = refusedAnalyzerPaths(selected);
    if (refused) return result('skipped', `ApexGuru check could not run: ${oneLine(refused)}`);
    const probe = await codeAnalyzerInstalled();
    if (!probe.installed) return result('skipped', `ApexGuru check could not run: ${oneLine(probe.reason)}`);

    const run = await runCodeAnalyzerOnce(root, selected, {
      args: ['--rule-selector', 'apexguru', '--target-org', String(orgAlias)],
      timeout: opts.timeoutMs,
    });
    if (run.status !== 'ok') return result('skipped', `ApexGuru check could not run: ${oneLine(run.reason)}`);

    const insight = run.results?.insights?.apexguru;
    // GUARD(test: test/lib/apexguru-runner.test.js::U089: a result without the apexguru engine is skipped, never clean): Code Analyzer exits 0 with no violations when the engine did not scan
    if (!insight) return result('skipped', `Code Analyzer ${probe.version} did not run the ApexGuru engine (its result has no insights.apexguru)`);
    if (insight.status === 'skipped') {
      return result('skipped', `ApexGuru unavailable for ${orgAlias} (license/edition-gated): ${oneLine(insight.error?.message ?? insight.error?.code ?? 'Code Analyzer gave no reason')}`);
    }
    if (insight.status !== 'completed') {
      return result('skipped', `ApexGuru did not complete for ${orgAlias} (status "${oneLine(insight.status)}")`);
    }

    const runDir = run.results.runDir || root;
    const findings = (run.results.violations ?? [])
      .filter((violation) => violation?.engine === 'apexguru')
      .map((violation) => {
        const location = violation.locations?.[violation.primaryLocationIndex ?? 0] ?? violation.locations?.[0] ?? {};
        return {
          file: location.file ? path.resolve(runDir, String(location.file)) : '',
          type: String(violation.rule ?? 'Insight'),
          line: Number.isInteger(location.startLine) ? location.startLine : null,
          description: oneLine(violation.message),
        };
      });

    const scope = `${selected.length} class(es)` + (classes.length > selected.length ? ` (largest of ${classes.length})` : '');
    if (findings.length === 0) return result('ok', `ApexGuru found no issues in ${scope}`);
    return result('warn', `ApexGuru reported ${findings.length} insight(s) across ${scope}`, findings);
  } catch (err) {
    // GUARD(test: test/lib/apexguru-runner.test.js::an unexpected crash gives skipped, never error): a gated org check must never report error
    return result('skipped', `ApexGuru check could not run: ${oneLine(err?.message)}`);
  }
}

/**
 * Persist the ApexGuru snapshot (raw shape on disk, like audit/monitor):
 * logs/apexguru-latest.json + a timestamped archive copy + a run-history row.
 * Best-effort — telemetry never breaks the measured work (golden principle #5).
 * Returns the latest-file path or null.
 */
export async function persistApexGuruSnapshot(config, result) {
  try {
    const logDir = config.logDir ?? path.join(config._projectRoot ?? process.cwd(), 'logs');
    const latestPath = path.join(logDir, 'apexguru-latest.json');
    assertOwnFile(latestPath);
    await fs.outputJson(latestPath, result, { spaces: 2 });
    await archiveSnapshot(logDir, 'apexguru-results', result, { retention: config.logRetention ?? 50 });
    await recordRun(logDir, {
      type: 'apexguru',
      timestamp: result.timestamp,
      org: result.org ?? '',
      exitCode: 0,
      durationMs: result.durationMs ?? 0,
      status: result.status,
      summary: { findings: result.findings?.length ?? 0, summary: result.summary },
    });
    return latestPath;
  } catch {
    return null;
  }
}

function oneLine(s) {
  return String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300);
}
