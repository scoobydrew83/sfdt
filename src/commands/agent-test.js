import { execa } from 'execa';
import { loadConfig } from '../lib/config.js';
import { print } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { postHostComment } from '../lib/pr-comment.js';
import { dispatch, notificationsConfigured } from '../lib/notifier.js';
import { buildAgentTestArgs, parseThreshold, gradeAgentTestRun } from '../lib/agent-test.js';
import { recordRun } from '../lib/run-history.js';
import path from 'path';

/**
 * `sfdt agent-test` — run an Agentforce agent test (`sf agent test run`) as a
 * CI gate. Pass/fail is graded from the parsed result (every test case must
 * pass unless --threshold says otherwise), never from sf's exit code alone;
 * a run that did not finish fails with its run id and the resume command.
 * Optionally dispatches a notification and decorates the current PR.
 */
export function registerAgentTestCommand(program) {
  program
    .command('agent-test')
    .description('Run an Agentforce agent test as a CI gate (via `sf agent test run`), with pass/fail exit code, optional notification, and PR decoration')
    .requiredOption('--spec <apiName>', 'Agent test API name (AiEvaluationDefinition) to run')
    .option('--org <alias>', 'Target org (default: config.defaultOrg)')
    .option('--wait <minutes>', 'Wait timeout in minutes (default: 30)')
    .option('--threshold <percent>', 'Pass if the aggregate pass rate is >= this percent (0-100), rather than requiring every test to pass')
    .option('--notify', 'Dispatch an agent-test-success/failure notification via configured channels')
    .option('--pr-comment', 'Post the pass/fail result to the current PR (GitHub, GitLab, Azure DevOps or Bitbucket; a new comment each run)')
    .action(async (options) => {
      try {
        const config = await loadConfig();
        const projectRoot = config._projectRoot;
        const org = options.org || config.defaultOrg;
        const args = buildAgentTestArgs(options, org); // throws on missing spec/org
        const threshold = parseThreshold(options.threshold); // throws on garbage

        print.header(`Agentforce agent test "${options.spec}" → ${org}`);
        print.info(`Running: sf ${args.join(' ')}`);

        let output = '';
        let stdout = '';
        let runError = null;
        try {
          const res = await execa('sf', args, { all: true });
          output = res.all || '';
          stdout = res.stdout || '';
        } catch (err) {
          // A failing eval can exit non-zero yet still print its JSON on stdout.
          output = err.all || err.stderr || err.stdout || err.message || '';
          stdout = err.stdout || '';
          runError = err;
        }
        if (output) console.log(output);

        const grade = gradeAgentTestRun({ stdout, exitedZero: !runError, exitCode: runError?.exitCode ?? null, threshold, org });
        const { passed } = grade;
        const passRate = grade.passRate;
        if (grade.outcome === 'pass') {
          print.success(`Agent tests passed. ${grade.message}`);
        } else {
          print.error(grade.outcome === 'fail' ? `Agent tests failed. ${grade.message}` : grade.message);
          if (grade.resume) print.info(`Resume it with: ${grade.resume}`);
          process.exitCode = runError ? resolveExitCode(runError) : 1;
        }

        // Index the run in history (best-effort).
        await recordRun(config.logDir ?? path.join(projectRoot, 'logs'), {
          type: 'agent-test',
          org,
          exitCode: passed ? 0 : (process.exitCode ?? 1),
          status: passed ? 'pass' : 'fail',
          summary: passRate
            ? { spec: options.spec, passed, rate: Number(passRate.rate.toFixed(1)), total: passRate.total, passedCount: passRate.passed, threshold: grade.threshold }
            : { spec: options.spec, passed, outcome: grade.outcome, ...(grade.runId ? { runId: grade.runId } : {}) },
        });

        const event = passed ? 'agent-test-success' : 'agent-test-failure';

        // Optional notification.
        if (options.notify) {
          if (notificationsConfigured(config)) {
            const ctx = {
              org,
              projectName: config.projectName,
              message: grade.outcome === 'unfinished'
                ? `Agent test "${options.spec}" did not finish (run ${grade.runId ?? 'unknown'}).`
                : `Agent test "${options.spec}" ${passed ? 'passed' : 'failed'}.`,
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
          const body = [
            `### SFDT Agentforce Test — ${passed ? '✅ passed' : grade.outcome === 'unfinished' ? '❌ did not finish' : '❌ failed'}`,
            '',
            `- **Agent test:** \`${options.spec}\``,
            `- **Org:** ${org}`,
          ].join('\n');
          const res = await postHostComment(body, { cwd: projectRoot });
          if (res.ok) print.info('Posted agent-test result to PR.');
          else print.warning(`Could not post PR comment: ${res.error}`);
        }
      } catch (err) {
        print.error(`Agent test command failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
