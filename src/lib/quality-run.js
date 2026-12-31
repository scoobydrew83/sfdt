import path from 'path';
import { parseQualityLines } from './gui-server/parsers.js';
import { writeLog } from './log-writer.js';

export const SEVERITY_NAMES = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low', 5: 'Info' };

function refuseDash(flag, value) {
  if (String(value).startsWith('-')) throw new Error(`${flag} "${value}" starts with a dash, so sf would read it as a flag.`);
  return String(value);
}

export function plainRunThreshold(config, options = {}) {
  const given = options.severityThreshold ?? config.quality?.severityThreshold;
  if (given === undefined || given === null || Number(given) === 0) return null;
  const threshold = Number(given);
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 5) {
    throw new Error('--severity-threshold must be 1 (Critical) to 5 (Info)');
  }
  return threshold;
}

const turnedOff = (options) => options.severityThreshold !== undefined && options.severityThreshold !== null;

export function analyzerRunEnv(config, options = {}) {
  const threshold = plainRunThreshold(config, options);
  const selectors = (options.ruleSelector ?? []).map((selector) => refuseDash('--rule-selector', selector));
  return {
    ...(options.includeFixes ? { SFDT_ANALYZER_INCLUDE_FIXES: 'true' } : {}),
    ...(options.outputFile ? { SFDT_ANALYZER_OUTPUT_FILE: options.outputFile } : {}),
    ...(selectors.length ? { SFDT_ANALYZER_RULE_SELECTOR: selectors.join('\n') } : {}),
    // GUARD(test: test/lib/quality-cli.test.js::U091: --target and --config-file are both read from the working directory, also in a subfolder of the project): the script runs in the project root and would read a relative target from there
    ...(options.target?.length ? { SFDT_ANALYZER_TARGETS: options.target.map((target) => path.resolve(target)).join('\n') } : {}),
    ...(options.configFile ? { SFDT_ANALYZER_CONFIG_FILE: path.resolve(options.configFile) } : {}),
    // GUARD(test: test/lib/quality-cli.test.js::U088: --severity-threshold 0 turns the threshold of the config off: sf gets none, and neither a violation nor a scan that did not run fails): without an empty value the script keeps the threshold of the config
    ...(threshold ? { SFDT_ANALYZER_SEVERITY_THRESHOLD: String(threshold) } : turnedOff(options) ? { SFDT_ANALYZER_SEVERITY_THRESHOLD: '' } : {}),
  };
}

export function severitySummary(scan) {
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const violation of scan.violations) counts[violation.severity in counts ? violation.severity : 3] += 1;
  const parts = Object.entries(counts).map(([severity, count]) => `${count} ${SEVERITY_NAMES[severity].toLowerCase()}`);
  return `Code Analyzer found ${scan.violations.length} violation(s): ${parts.join(', ')}.`;
}

export function thresholdFailure(scan, threshold) {
  if (!threshold) return null;
  // GUARD(test: test/lib/quality-cli.test.js::U088: with a threshold set a scan that did not run fails): a scan that did not run would pass a build that asked for a threshold
  if (scan.status === 'SKIPPED') return 'A severity threshold is set and the scan did not run.';
  const count = scan.violations.filter((violation) => violation.severity <= threshold).length;
  return count ? `${count} violation(s) at severity ${threshold} (${SEVERITY_NAMES[threshold]}) or worse.` : null;
}

export const readQualityScan = (output) => parseQualityLines(String(output ?? '').split('\n'));

export async function storeQualityScan(config, scan, { exitCode = 0, durationMs = 0 } = {}) {
  try {
    await writeLog(config.logDir ?? path.join(config._projectRoot ?? process.cwd(), 'logs'), 'quality', scan, {
      org: config.defaultOrg ?? '',
      projectName: config.projectName ?? '',
      exitCode,
      durationMs,
      retention: config.logRetention ?? 50,
    });
    return true;
  } catch {
    return false;
  }
}
