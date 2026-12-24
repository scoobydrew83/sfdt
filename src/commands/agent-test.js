import { execa } from 'execa';
import { loadConfig } from '../lib/config.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { postHostComment } from '../lib/pr-comment.js';
import { dispatch, notificationsConfigured } from '../lib/notifier.js';
import { buildAgentTestArgs, parseThreshold, parseAgentTestResult, formatAgentTestSummary } from '../lib/agent-test.js';
import {
  runAgentTestGate,
  parseCount,
  parseScorerThresholds,
  MAX_RERUNS,
  MAX_RESUME_ATTEMPTS,
} from '../lib/agent-test-gate.js';
import { recordRun } from '../lib/run-history.js';
import path from 'path';

/**
 * `sfdt agent-test` — run an Agentforce agent test (`sf agent test run`) as a
 * CI gate. The gate itself (resume polling, re-runs with a majority verdict,
 * per-scorer thresholds) lives in src/lib/agent-test-gate.js and grades from the
 * parsed result, never from sf's exit code alone; this command prints its
 * verdict, records it, and optionally dispatches a notification and decorates
 * the current PR with the outcome.
 */
export function registerAgentTestCommand(program) {
  program
    .command('agent-test')
    .description('Run an Agentforce agent test as a CI gate (via `sf agent test run`), with pass/fail exit code, optional notification, and PR decoration')
    .requiredOption('--spec <apiName>', 'Agent test API name to run: an AiTestingDefinition (Agentforce Studio) or an AiEvaluationDefinition (Testing Center)')
    .option('--test-runner <runner>', 'Test runner: agentforce-studio (AiTestingDefinition) | testing-center (AiEvaluationDefinition); default: sf detects it from the definition in the org')
    .option('--org <alias>', 'Target org (default: config.defaultOrg)')
    .option('--wait <minutes>', 'Wait timeout in minutes (default: 30)')
    .option('--threshold <percent>', 'Pass if the aggregate pass rate is >= this percent (0-100), rather than requiring every test to pass')
    .option('--junit <dir>', 'Also have sf write the result as JUnit XML into <dir> (sf agent test run --result-format junit --output-dir <dir>)')
    .option('--resume-attempts <n>', `When the run is still going after --wait, pick it up with sf agent test resume up to <n> times (0-${MAX_RESUME_ATTEMPTS}; default 0)`)
    .option('--reruns <n>', `When test cases fail, run the test up to <n> more times and pass a failed case only if it passes on a majority of runs (0-${MAX_RERUNS}; default 0)`)
    .option('--scorer-threshold <type=percent>', 'Also require this scorer (its evaluationType, e.g. task_resolution) to pass at least <percent> of test cases; repeatable', (v, prev) => prev.concat(v), [])
    .option('--notify', 'Dispatch an agent-test-success/failure notification via configured channels')
    .option('--pr-comment', 'Post the result (pass rate, failing test cases) to the current pull request (GitHub, GitLab, Azure DevOps or Bitbucket)')
    .option('--json', 'Emit the verdict and the test cases as structured JSON to stdout')
    .action(async (options) => {
      const run = async () => {
        const config = await loadConfig();
        const projectRoot = config._projectRoot;
        const org = options.org || config.defaultOrg;
        // Validate every option before anything runs (each throws on garbage).
        buildAgentTestArgs(options, org);
        const threshold = parseThreshold(options.threshold);
        const reruns = parseCount(options.reruns, '--reruns', MAX_RERUNS);
        const resumeAttempts = parseCount(options.resumeAttempts, '--resume-attempts', MAX_RESUME_ATTEMPTS);
        const scorerThresholds = parseScorerThresholds(options.scorerThreshold);

        print.header(`Agentforce agent test "${options.spec}" → ${org}`);

        // What sf returned for each test case, per run, for --json.
        const testCases = new Map();
        const keepTestCases = (stdout) => {
          const result = parseAgentTestResult(stdout || '');
          if (Array.isArray(result?.testCases)) testCases.set(result.runId ?? null, result.testCases);
        };

        // Run `sf <argv>`, echo its output, and hand back stdout. A non-zero exit
        // is not thrown: a failing eval can still print its JSON on stdout.
        const exec = async (argv) => {
          print.info(`Running: sf ${argv.join(' ')}`);
          try {
            const res = await execa('sf', argv, { all: true });
            if (res.all && !options.json) console.log(res.all);
            keepTestCases(res.stdout);
            return { stdout: res.stdout || '', error: null };
          } catch (err) {
            const output = err.all || err.stderr || err.stdout || err.message || '';
            if (output && !options.json) console.log(output);
            keepTestCases(err.stdout);
            return { stdout: err.stdout || '', error: err };
          }
        };

        const gate = await runAgentTestGate(
          {
            spec: options.spec,
            org,
            wait: options.wait,
            testRunner: options.testRunner,
            junit: options.junit,
            threshold,
            reruns,
            resumeAttempts,
            scorerThresholds,
          },
          { exec },
        );
        const { passed, passRate } = gate;

        for (const file of gate.junitFiles) print.info(`JUnit report: ${file}`);
        for (const v of gate.votes) {
          print.info(`Test case #${v.testNumber} passed on ${v.passed} of ${v.runs} runs: ${v.passed * 2 > v.runs ? 'passes' : 'fails'} on the majority verdict.`);
        }
        const notes = [];
        const graded = gate.gradedRuns;
        if (graded > 1) {
          notes.push(`Graded on ${graded} runs: a test case that failed was re-run and passes only on a majority of its runs.`);
        }
        if (graded > 0 && gate.runs > graded) {
          const n = gate.runs - graded;
          notes.push(`${n} ${n === 1 ? 'run' : 'runs'} gave no readable result and cast no vote.`);
        }
        for (const c of gate.scorerChecks) {
          const line = c.rate == null
            ? `Scorer ${c.type}: no pass or fail result to grade (threshold ${c.threshold}%).`
            : `Scorer ${c.type}: ${c.rate.toFixed(1)}% (${c.passed}/${c.total}) ${c.ok ? '>=' : '<'} threshold ${c.threshold}%.`;
          print[c.ok ? 'info' : 'error'](line);
          notes.push(line);
        }

        if (gate.rejected) notes.push(`No pass: ${gate.rejected}`);

        if (passed) {
          print.success(`Agent tests passed. ${gate.message}`);
        } else {
          print.error(gate.outcome === 'fail' ? `Agent tests failed. ${gate.message}` : gate.message);
          if (gate.resume) {
            print.info(`Resume it with: ${gate.resume}`);
            notes.push(`Resume it with \`${gate.resume}\`.`);
          }
          process.exitCode = gate.error ? resolveExitCode(gate.error) : 1;
        }

        // Index the run in history (best-effort).
        await recordRun(config.logDir ?? path.join(projectRoot, 'logs'), {
          type: 'agent-test',
          org,
          exitCode: passed ? 0 : (process.exitCode ?? 1),
          status: passed ? 'pass' : 'fail',
          summary: {
            spec: options.spec,
            passed,
            ...(passRate ? { rate: Number(passRate.rate.toFixed(1)), total: passRate.total, passedCount: passRate.passed } : {}),
            outcome: gate.outcome,
            threshold: gate.threshold,
            ...(gate.runs > 1 ? { runs: gate.runs, gradedRuns: gate.gradedRuns } : {}),
            ...(gate.runId ? { runId: gate.runId } : {}),
          },
        });

        const event = passed ? 'agent-test-success' : 'agent-test-failure';
        const summary = formatAgentTestSummary({
          spec: options.spec,
          org,
          passed,
          passRate,
          failing: gate.failing,
          junitFile: gate.junitFiles.at(-1) ?? null,
          verdict: gate.outcome === 'unfinished' ? 'did not finish' : undefined,
          notes,
        });

        // Optional notification.
        if (options.notify) {
          if (notificationsConfigured(config)) {
            const ctx = {
              org,
              projectName: config.projectName,
              message: summary.text,
            };
            const results = await dispatch(event, ctx, config);
            const sent = results.filter((r) => r.ok).map((r) => r.channel);
            if (sent.length) print.info(`Notified: ${sent.join(', ')}`);
            else if (results.length === 0) print.info(`--notify: no channel subscribed to "${event}".`);
          } else {
            print.info('--notify: no notification channels configured.');
          }
        }

        // Optional PR decoration.
        if (options.prComment) {
          const res = await postHostComment(summary.markdown, { cwd: projectRoot });
          if (res.ok) print.info('Posted agent-test result to PR.');
          else print.warning(`Could not post PR comment: ${res.error}`);
        }

        return { gate, org, testCases: testCases.get(gate.runId ?? null) ?? [] };
      };
      try {
        if (!options.json) {
          await run();
          return;
        }
        const { gate, org, testCases } = await withConsoleOnStderr(run);
        // `error` is the raw process error and `cases` sfdt's reading of `testCases`.
        const { error: _error, cases: _cases, message, ...verdict } = gate;
        const data = { spec: options.spec, org, ...verdict, message, testCases };
        if (gate.passed) emitJson(data);
        else emitJsonError(new Error(message), { data, exitCode: process.exitCode });
      } catch (err) {
        if (options.json) {
          emitJsonError(err);
          return;
        }
        print.error(`Agent test command failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
