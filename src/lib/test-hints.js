import path from 'path';
import fs from 'fs-extra';
import { checkTestForHints, scanTestClassSources } from './smart-deploy.js';
import { codeAnalyzerInstalled, engineErrors, enginesThatRan, runCodeAnalyzerOnce } from './code-analyzer-run.js';
import { refusedAnalyzerPaths } from './code-analyzer-config.js';
import { packageDirsOf } from './source-dirs.js';

export const TEST_HINT_RULE = 'ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation';
const TIME_LIMIT_MS = 5 * 60 * 1000;

async function hintsOfRule(config) {
  const root = config._projectRoot;
  const dirs = packageDirsOf(config).filter((dir) => fs.existsSync(path.join(root, dir)));
  if (!dirs.length) return { unavailable: 'no package directory was found' };
  const refused = refusedAnalyzerPaths(dirs);
  if (refused) return { unavailable: refused };
  // GUARD(test: test/lib/test-hints.test.js::U090: a just-in-time Code Analyzer is not run, so the check never installs it: the scanner of sfdt runs and the result says so): running a just-in-time plugin installs it
  const probe = await codeAnalyzerInstalled();
  if (!probe.installed) return { unavailable: probe.reason };
  const run = await runCodeAnalyzerOnce(root, dirs, { args: ['--rule-selector', TEST_HINT_RULE], timeout: TIME_LIMIT_MS });
  if (run.status !== 'ok') return { unavailable: run.reason };
  const engines = enginesThatRan(run.results);
  // GUARD(test: test/lib/test-hints.test.js::U090: a Code Analyzer that does not know the rule ran no engine: the scanner of sfdt runs): a run in which no engine ran reports no violations
  if (!engines.length) {
    const failed = engineErrors(run.results).map((violation) => `the engine ${violation.engine} did not run (${violation.rule}: ${String(violation.message ?? '').trim().split('\n')[0].slice(0, 200)})`);
    // GUARD(test: test/lib/test-hints.test.js::U090: an engine that could not be created did not run: the scanner of sfdt runs and the result says so): the error of an engine is a violation of another rule, so the rule would report nothing
    if (failed.length) return { unavailable: `Code Analyzer ${probe.version}: ${failed.join('; ')}` };
    return { unavailable: `Code Analyzer ${probe.version} has no rule ${TEST_HINT_RULE} (no engine ran)` };
  }
  const byName = new Map();
  for (const violation of run.results.violations ?? []) {
    const location = violation.locations?.[violation.primaryLocationIndex ?? 0] ?? violation.locations?.[0];
    if (violation.rule !== TEST_HINT_RULE || !location?.file) continue;
    const name = path.basename(String(location.file).replace(/\\/g, '/'), '.cls');
    if (!byName.has(name)) byName.set(name, { name, detail: String(violation.message ?? '').trim() });
  }
  const versions = engines.map((engine) => `${engine} ${run.results.versions[engine]}`).join(', ');
  return { findings: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), ranWith: `Code Analyzer ${probe.version}, rule ${TEST_HINT_RULE} (${versions})` };
}

export async function runTestHintsCheck(config) {
  const sources = await scanTestClassSources(config._projectRoot, config);
  const own = checkTestForHints(sources);
  let rule;
  try {
    rule = await hintsOfRule(config);
  } catch (err) {
    rule = { unavailable: err.message };
  }
  if (rule.unavailable) {
    return { ...own, scanner: 'sfdt', scannerNote: `sfdt's own scanner ran, because Code Analyzer did not: ${rule.unavailable}` };
  }
  const { findings } = rule;
  const total = Math.max(Object.keys(sources).length, findings.length);
  const summary =
    total === 0
      ? 'No Apex test classes found'
      : findings.length === 0
        ? `All ${total} test class(es) declare testFor/critical hints`
        : `${findings.length} of ${total} test class(es) lack @IsTest(testFor='...') hints`;
  return { ...own, status: findings.length > 0 ? 'warn' : 'ok', summary, findings, scanner: 'code-analyzer', scannerNote: rule.ranWith };
}
