import { TRUST_ENV_VAR } from '../lib/config-trust.js';
import chalk from 'chalk';
import { loadConfig } from '../lib/config.js';
import { runScript } from '../lib/script-runner.js';
import { isAiAvailable } from '../lib/ai.js';
import { askAi, printAiAnswer } from '../lib/ai-answer.js';
import { getPrompt } from '../lib/prompts.js';
import { print, emitJson, emitJsonError } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { isNonInteractive } from '../lib/non-interactive.js';
import { scanApexReadiness, shouldFailBuild, API_V67 } from '../lib/api-readiness.js';
import { runTestHintsCheck } from '../lib/test-hints.js';
import { runApexGuruCheck, persistApexGuruSnapshot } from '../lib/apexguru-runner.js';
import { runQualityGate, DEFAULT_BASELINE, DEFAULT_SEVERITY_THRESHOLD } from '../lib/quality-gate.js';
import { analyzerRunEnv, plainRunThreshold, readQualityScan, severitySummary, storeQualityScan, thresholdFailure } from '../lib/quality-run.js';
import { renderQualitySummary } from '../lib/pr-summary.js';
import { postHostComment } from '../lib/pr-comment.js';
import {
  buildProjectContext,
  readLatestTestRuns,
  readLatestPreflight,
  buildContextBlock,
  formatTestRunsSection,
  formatPreflightSection,
} from '../lib/ai-context.js';

/**
 * Scan analyzer stdout for the "scan skipped" JSON marker emitted by
 * scripts/quality/code-analyzer.sh when Salesforce Code Analyzer v5
 * (`sf code-analyzer run`) is not installed, or its run failed or wrote no
 * readable JSON. Returns the reason string when found, or null when the
 * output represents a real scan.
 */
export function detectSkippedScan(output) {
  for (const line of String(output || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && (parsed.status === 'skipped' || parsed._sfdt_unavailable)) {
        return parsed.reason || parsed._sfdt_unavailable || 'static scan skipped';
      }
    } catch {
      // GUARD(test: test/commands/quality.test.js::finds the skipped marker after a brace line that is not JSON): non-JSON lines in analyzer output must be skipped
    }
  }
  return null;
}

const SEVERITY_COLORS = {
  error: chalk.red,
  warn: chalk.yellow,
  info: chalk.gray,
};

const FINDING_HINTS = {
  'security-enforced':
    'WITH SECURITY_ENFORCED does not compile at API v67 — migrate to WITH USER_MODE or Security.stripInaccessible().',
  'missing-sharing':
    "Classes with no sharing keyword default to 'with sharing' at API v67 — declare the intended sharing mode explicitly.",
  'system-mode-dml':
    "'without sharing' classes and trigger bodies performing SOQL/DML may rely on system mode — at API v67 database operations run in user mode by default (seen live for SOQL in a trigger body; DML there follows the same rule but was not observed); set an explicit access mode (WITH SYSTEM_MODE / 'as system' / AccessLevel.SYSTEM_MODE, or the USER_MODE forms).",
};

/**
 * Run the API v67 (Summer '26) readiness scan and print/emit the report.
 * Exit code 1 when blocking errors exist AND the project already targets
 * sourceApiVersion >= 67; otherwise 0 (findings reported as warnings).
 */
/**
 * Run the RunRelevantTests hint check: flag @IsTest classes carrying no
 * @IsTest(testFor=...) annotation. Advisory only — exit code stays 0 (an
 * unhinted test is invisible to relevant-test selection, not a failure).
 */
async function runTestHintsScan(options) {
  const jsonMode = !!options.json;
  try {
    const config = await loadConfig();
    const check = await runTestHintsCheck(config);
    if (jsonMode) {
      emitJson(check);
      return;
    }
    print.header('RunRelevantTests hint check (@IsTest(testFor=...))');
    print.info(`Checked with: ${check.scannerNote}`);
    if (check.status === 'ok') {
      print.success(check.summary);
    } else {
      print.warning(check.summary);
      for (const f of check.findings) {
        console.log(chalk.yellow(`    ${f.className ?? f.name ?? JSON.stringify(f)}`));
      }
    }
  } catch (err) {
    if (jsonMode) {
      emitJsonError(err);
    } else {
      print.error(`Test-hint check failed: ${err.message}`);
    }
    process.exitCode = resolveExitCode(err);
  }
}

/**
 * Print an ApexGuru check result. The check is ADVISORY: whatever its status
 * (ok / warn / skipped), it never touches process.exitCode — a license/edition
 * gate or missing org must not change what Code Analyzer v5 alone would exit
 * with (gated-org-check policy).
 */
function renderApexGuruResult(check) {
  if (check.status === 'skipped') {
    print.warning(`ApexGuru: SKIPPED — ${check.summary}.`);
    print.warning('No org-side analysis was performed; this is NOT a clean result. ApexGuru is license/edition-gated and must be enabled in the org (advisory — does not affect the quality exit code).');
    return;
  }
  if (check.status === 'ok') {
    print.success(check.summary);
    return;
  }
  print.warning(check.summary);
  for (const f of check.findings) {
    const where = `${f.file}${f.line != null ? `:${f.line}` : ''}`;
    console.log(chalk.yellow(`    [${f.type}] ${where}  ${f.description}`));
  }
}

/**
 * Run the ApexGuru org-side check additively after the Code Analyzer run.
 * Never throws and never sets an exit code — the snapshot write is itself
 * best-effort inside persistApexGuruSnapshot.
 */
async function runApexGuruSection(config, options) {
  try {
    const orgAlias = options.org ?? config.defaultOrg ?? '';
    print.info('Running ApexGuru org-side analysis...');
    const check = await runApexGuruCheck(orgAlias, config);
    renderApexGuruResult(check);
    await persistApexGuruSnapshot(config, check);
    return check;
  } catch (err) {
    // GUARD(test: test/commands/quality.test.js::an unexpected ApexGuru crash degrades to a warning, never an error exit): ApexGuru bug must not change the exit code
    print.warning(`ApexGuru check skipped (unexpected failure): ${err.message}`);
    return null;
  }
}

/**
 * `quality --apexguru`: run ONLY the ApexGuru org-side check (like --api67 /
 * --test-hints). Honors --json. Exit code stays 0 for ok/warn/skipped — the
 * check is advisory and never errors by policy.
 */
async function runApexGuruOnly(options) {
  const jsonMode = !!options.json;
  try {
    const config = await loadConfig();
    const orgAlias = options.org ?? config.defaultOrg ?? '';
    const check = await runApexGuruCheck(orgAlias, config);
    await persistApexGuruSnapshot(config, check);
    if (jsonMode) {
      emitJson(check);
      return;
    }
    print.header('ApexGuru org-side analysis');
    renderApexGuruResult(check);
  } catch (err) {
    if (jsonMode) {
      emitJsonError(err);
    } else {
      print.error(`ApexGuru check failed: ${err.message}`);
    }
    process.exitCode = resolveExitCode(err);
  }
}

/**
 * `quality --gate`: the delta quality gate (src/lib/quality-gate.js). Exit code
 * 1 on a new violation at or above the threshold, or when the scan could not
 * run; --pr-comment posts the summary as the sticky "quality" comment.
 */
async function runGate(options) {
  const jsonMode = !!options.json;
  try {
    const config = await loadConfig();
    const { record, exitCode } = await runQualityGate(config, {
      base: options.base,
      baseline: options.baseline,
      severityThreshold: options.severityThreshold !== undefined ? Number(options.severityThreshold) : undefined,
      updateBaseline: !!options.updateBaseline,
      allowReplacements: !!options.allowReplacements,
      allowRegistryCustomizations: !!options.allowRegistryCustomizations,
      allowAnalyzerConfig: !!options.allowAnalyzerConfig,
    });
    if (exitCode) process.exitCode = exitCode;
    const summary = renderQualitySummary(record);
    if (options.prComment) {
      const res = await postHostComment(summary, { cwd: config._projectRoot, stickyKey: 'quality' });
      if (!jsonMode) {
        if (res.ok) print.info(`${res.action === 'updated' ? 'Updated' : 'Posted'} the quality summary on the PR (${res.host}).`);
        else print.warning(`Could not post PR comment: ${res.error}`);
      }
    }
    if (jsonMode) {
      emitJson(record);
      return;
    }
    print.header('Quality gate (new violations against the baseline)');
    console.log(summary);
    if (record.baseline.updated) print.success(`Baseline written to ${record.baseline.file}.`);
    else if (record.passed) print.success('Quality gate passed.');
    else print.error('Quality gate failed.');
  } catch (err) {
    if (jsonMode) emitJsonError(err);
    else print.error(`Quality gate failed to run: ${err.message}`);
    process.exitCode = resolveExitCode(err);
  }
}

async function runApi67Scan(options) {
  const jsonMode = !!options.json;
  try {
    const config = await loadConfig();
    const report = await scanApexReadiness(config);
    const failing = shouldFailBuild(report);

    if (jsonMode) {
      emitJson(report);
      if (failing) process.exitCode = 1;
      return;
    }

    const target = report.targetApiVersion ?? API_V67;
    print.header(`API v${target} Readiness (Summer '26 user-mode-by-default)`);
    print.info(
      `Project sourceApiVersion: ${report.apiVersion ?? 'unknown'} — each class and trigger is judged by its own apiVersion (its -meta.xml).` +
        (report.filesBelowTarget ? ` ${report.filesBelowTarget} file(s) are still saved below v${target}.` : ''),
    );
    console.log('');

    if (report.findings.length === 0) {
      print.success(`No API v${target} readiness issues found.`);
    } else {
      const byType = new Map();
      for (const finding of report.findings) {
        if (!byType.has(finding.type)) byType.set(finding.type, []);
        byType.get(finding.type).push(finding);
      }
      for (const [type, findings] of byType) {
        const color = SEVERITY_COLORS[findings[0].severity] ?? chalk.white;
        console.log(color.bold(`  ${type} (${findings[0].severity}) — ${findings.length} finding(s)`));
        if (FINDING_HINTS[type]) console.log(chalk.dim(`    ${FINDING_HINTS[type]}`));
        for (const f of findings) {
          console.log(color(`    ${f.file}:${f.line}  ${f.snippet}`));
        }
        console.log('');
      }
    }

    const { errors, warnings, info } = report.summary;
    console.log(
      chalk.bold(
        `  Summary: ${chalk.red(`${errors} error(s)`)}, ${chalk.yellow(`${warnings} warning(s)`)}, ${chalk.gray(`${info} info`)}`,
      ),
    );

    if (failing) {
      print.error(`Blocking findings in classes or triggers saved at API v${target} or later — failing.`);
      process.exitCode = 1;
    } else if (errors > 0) {
      print.warning(
        `Blocking findings exist only in files saved below v${target} (project sourceApiVersion: ${report.apiVersion ?? 'unknown'}) — fix them before upgrading those files.`,
      );
    }
  } catch (err) {
    if (jsonMode) {
      emitJsonError(err);
    } else {
      print.error(`API v${API_V67} readiness scan failed: ${err.message}`);
      process.exitCode = resolveExitCode(err);
    }
  }
}

const collect = (value, previous) => [...previous, value];

function installHint(reason) {
  return reason.includes(TRUST_ENV_VAR) ? '' : ' Code Analyzer auto-installs with a modern sf CLI, or run: sf plugins install code-analyzer';
}

export function registerQualityCommand(program) {
  program
    .command('quality')
    .description('Run code quality analysis and optionally generate an AI fix plan')
    .option('--all', 'Run code-analyzer (same as plain `sfdt quality`)')
    .option('--fix-plan', 'Generate an AI-powered fix plan from quality output')
    .option('--include-fixes', 'Ask Code Analyzer v5 for actionable fixes/suggestions in the scan output (feeds the AI fix plan)')
    .option('--output-file <path>', 'Also write the Code Analyzer v5 results to a file; the format follows the extension (e.g. .sarif for code-scanning upload)')
    .option('--agent', 'Non-interactive agent mode (do not block waiting on the AI fix-plan session)')
    .option('--api67', "Run only the API v67 (Summer '26) user-mode readiness scan of local Apex sources")
    .option('--test-hints', "Run only the RunRelevantTests hint check: flag @IsTest classes with no @IsTest(testFor=...) annotation (Spring '26), with the Code Analyzer rule when Code Analyzer is installed")
    .option('--apexguru', 'Run only the ApexGuru org-side analysis check (license/edition-gated; degrades to skipped, never an error)')
    .option('--skip-apexguru', 'Skip the additive ApexGuru org-side check during analyzer runs')
    .option('--org <alias>', 'Target org for the ApexGuru check (defaults to defaultOrg from .sfdt/config.json)')
    .option('--gate', 'Delta quality gate: run Code Analyzer on the files changed against --base and fail only on violations new against the baseline')
    .option('--base <ref>', 'With --gate: base git ref for the changed files (default: the defaultBranch in the config on the default branch of origin)')
    .option('--baseline <file>', `With --gate: baseline file inside the project (default ${DEFAULT_BASELINE})`)
    .option('--allow-replacements', 'With --gate: pass although `replacements` in sfdx-project.json or .sf/config.json changed since the base (review them first)')
    .option('--allow-analyzer-config', 'With --gate: pass although code-analyzer.yml, or the ESLint ignore file it names, changed since the base (review it first)')
    .option('--allow-registry-customizations', 'With --gate: pass although `registryCustomizations` in sfdx-project.json changed since the base (review them first)')
    .option('--update-baseline', 'With --gate: write the current violations to the baseline (a full scan when --base is not given)')
    .option(
      '--severity-threshold <n>',
      `Fail on violations of this severity or worse, 1 (Critical) to 5 (Info), and when the scan did not run (default: quality.severityThreshold of the config, else off; 0 turns it off). With --gate: only new violations count (default ${DEFAULT_SEVERITY_THRESHOLD})`,
    )
    .option('--rule-selector <selector>', 'Code Analyzer rules to run in place of its Recommended set, e.g. pmd:Security or sfge; repeat for more', collect, [])
    .option('--target <path>', 'Scan this file, folder or glob in place of the package directories, a relative path read from the working directory; repeat for more', collect, [])
    .option('--config-file <path>', 'Code Analyzer config for this run, in place of code-analyzer.yml, a relative path read from the working directory; it goes through the same safety check')
    .option('--pr-comment', 'With --gate: post the summary as one PR comment, updated per run (GitHub, GitLab, Azure DevOps, Bitbucket)')
    .option('--json', 'Emit structured JSON to stdout (only honoured with --api67 / --test-hints / --apexguru / --gate)')
    .action(async (options) => {
      if (options.gate) {
        await runGate(options);
        return;
      }
      if (options.api67) {
        await runApi67Scan(options);
        return;
      }
      if (options.testHints) {
        await runTestHintsScan(options);
        return;
      }
      if (options.apexguru) {
        await runApexGuruOnly(options);
        return;
      }
      try {
        const config = await loadConfig();
        const projectRoot = config._projectRoot;
        const threshold = plainRunThreshold(config, options);
        const analyzerEnv = analyzerRunEnv(config, options);

        print.header('Quality Analysis');

        let qualityOutput = '';

        const runAnalyzer = async (scriptPath, label, extraEnv = {}) => {
          print.info(`Running ${label}...`);
          try {
            const result = await runScript(scriptPath, config, {
              cwd: projectRoot,
              interactive: false,
              env: extraEnv,
            });
            const output = result.stdout || '';
            qualityOutput += `\n--- ${label} ---\n${output}\n`;
            const skippedReason = detectSkippedScan(output);
            if (skippedReason) {
              print.warning(`${label}: static violation scan was SKIPPED — ${skippedReason}.`);
              print.warning('No scan was performed; this is NOT a clean result.' + installHint(skippedReason));
              print.success(`${label} completed (scan skipped).`);
            } else {
              print.success(`${label} completed.`);
            }
            return output;
          } catch (err) {
            const output = err.stdout || err.message;
            qualityOutput += `\n--- ${label} ---\n${output}\n`;
            const skippedReason = detectSkippedScan(output);
            if (skippedReason) {
              print.warning(`${label}: static violation scan was SKIPPED — ${skippedReason}.${installHint(skippedReason)}`);
            }
            print.warning(`${label} found issues: ${err.message}`);
            return output;
          }
        };

        const started = Date.now();
        const analyzerOutput = await runAnalyzer('quality/code-analyzer.sh', 'Code Analyzer', analyzerEnv);
        const scan = readQualityScan(analyzerOutput);
        const failure = thresholdFailure(scan, threshold);
        const stored = await storeQualityScan(config, scan, { exitCode: failure ? 1 : 0, durationMs: Date.now() - started });
        if (!stored) print.warning('The Code Analyzer result could not be stored for the dashboard.');
        if (scan.status !== 'SKIPPED') print.info(severitySummary(scan));
        if (failure) {
          print.error(`Quality check failed: ${failure}`);
          process.exitCode = 1;
        }

        // GUARD(test: test/commands/quality.test.js::a skipped ApexGuru is loud but does not change the exit code): ApexGuru is advisory
        if (!options.skipApexguru) {
          const apexGuru = await runApexGuruSection(config, options);
          if (apexGuru) {
            qualityOutput += `\n--- ApexGuru ---\n${JSON.stringify(apexGuru, null, 2)}\n`;
          }
        }

        if (options.fixPlan) {
          const aiEnabled = config.features?.ai;
          if (aiEnabled && (await isAiAvailable(config))) {
            print.info('Generating AI fix plan...');

            const [projectCtx, testRuns, preflight] = await Promise.all([
              buildProjectContext(config),
              readLatestTestRuns(config, 5),
              readLatestPreflight(config),
            ]);

            const contextBlock = buildContextBlock([
              projectCtx,
              formatTestRunsSection(testRuns),
              formatPreflightSection(preflight),
            ]);

            const fixPlanPrompt = await getPrompt('quality-fix-plan', config._configDir);
            const prompt = [
              ...(contextBlock ? [contextBlock, ''] : []),
              fixPlanPrompt,
              '',
              '--- Quality Report ---',
              qualityOutput,
            ].join('\n');

            // GUARD(test: test/commands/quality.test.js::U154: without a terminal the fix plan is one printed answer, never an AI): AI session with no terminal hangs CI
            const interactive = !options.agent && !isNonInteractive();
            const run = await askAi(prompt, {
              config,
              allowedTools: ['Read', 'Grep'],
              cwd: projectRoot,
              aiEnabled: true,
              interactive,
            });
            printAiAnswer(run);
            if (run.problem) print.warning(run.problem);
          } else {
            print.warning('AI features are not available. Skipping fix plan generation.');
          }
        }
      } catch (err) {
        print.error(`Quality analysis failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
