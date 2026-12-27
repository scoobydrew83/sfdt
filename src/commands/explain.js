import fs from 'fs-extra';
import path from 'path';
import { loadConfig } from '../lib/config.js';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt, promptArgumentLimitBytes, providerPromptBytes } from '../lib/ai.js';
import { getPrompt } from '../lib/prompts.js';
import { print } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { safeResolvePath } from '../lib/project-detect.js';
import {
  buildProjectContext,
  readLatestTestRuns,
  readLatestPreflight,
  readDeployHistory,
  buildContextBlock,
  formatTestRunsSection,
  formatPreflightSection,
  formatDeployHistorySection,
} from '../lib/ai-context.js';
import { findLatestDeployLog, readLogFile } from '../lib/explain-source.js';
import { runHeuristicAnalysis, fitStructuredForAi, NO_MATCH_MESSAGE } from '../lib/explain-heuristics.js';

const MAX_LOG_SIZE_BYTES = 512 * 1024;
const MAX_STRUCTURED_BYTES = 64 * 1024 * 1024;
const LARGE_CONTEXT_SHARE = 0.25;

export function registerExplainCommand(program) {
  program
    .command('explain [file]')
    .description('AI-powered analysis of a Salesforce deployment error log')
    .option('--from-stdin', 'Read the deployment log from stdin')
    .option('--latest', 'Use the newest deploy log or deploy-history entry in the configured log directory (default)')
    .option('--agent', 'Non-interactive agent mode (do not block waiting on the AI session)')
    .action(async (file, options) => {
      try {
        const config = await loadConfig();
        const projectRoot = config._projectRoot;

        const logContent = await resolveLogContent(file, options, config);
        if (logContent === null) return;

        const trimmed = truncateLog(logContent);

        const analysis = runHeuristicAnalysis(logContent.length <= MAX_STRUCTURED_BYTES ? logContent : trimmed.content, {
          plainText: trimmed.content,
        });
        const { found, findings, structured } = analysis;

        if (trimmed.truncated && !structured) {
          print.warning(
            `Log is larger than ${Math.floor(MAX_LOG_SIZE_BYTES / 1024)} KB — only the tail will be analyzed.`,
          );
        }

        print.info(
          structured
            ? 'Reading the structured deploy result (componentFailures, test failures)...'
            : `Analyzing ${trimmed.content.split('\n').length} lines of log output...`,
        );
        if (found) {
          print.header(structured ? 'Deploy Result (structured)' : 'Heuristic Summary');
          for (const h of findings) print.step(`• ${h}`);
          console.log('');
        } else {
          print.info(NO_MATCH_MESSAGE);
        }

        const aiEnabled = config.features?.ai;
        if (!aiEnabled) {
          print.info(
            'AI features are disabled (features.ai=false). Heuristic analysis only. Enable AI in .sfdt/config.json for deeper insight.',
          );
          return;
        }

        if (!(await isAiAvailable(config))) {
          print.info(`${aiUnavailableMessage(config)} — heuristic analysis only.`);
          return;
        }

        print.header('AI Error Analysis');

        const [projectCtx, testRuns, preflight, deployHistory] = await Promise.all([
          buildProjectContext(config),
          readLatestTestRuns(config, 1),
          readLatestPreflight(config),
          readDeployHistory(config, 3),
        ]);

        const contextBlock = buildContextBlock([
          projectCtx,
          formatDeployHistorySection(deployHistory),
          formatPreflightSection(preflight),
          formatTestRunsSection(testRuns),
        ]);

        const explainPrompt = await getPrompt('explain', config._configDir);
        const structuredBlock = structured
          ? '## STRUCTURED DEPLOY RESULT\nThe deployment log below is the structured result of `sf project deploy ... --json`, reduced to its failures, test failures, coverage warnings and notifications.'
          : '';
        const compose = (context, log) => (context ? context + '\n\n' : '') + explainPrompt + log;
        let prompt;
        if (structured) {
          const limitBytes = promptArgumentLimitBytes(config);
          const fitWith = (context) => {
            const fitted = fitStructuredForAi(structured, {
              limitBytes,
              promptBytes: (log) => providerPromptBytes(compose(context, log)),
            });
            return fitted && { ...fitted, prompt: compose(context, fitted.text) };
          };
          let fitted = fitWith(buildContextBlock([contextBlock, structuredBlock]));
          const contextIsLarge = providerPromptBytes(contextBlock) > limitBytes * LARGE_CONTEXT_SHARE;
          const alone = !fitted || (fitted.cut && contextIsLarge) ? fitWith(structuredBlock) : null;
          if (alone && (!fitted || !alone.cut || countOmitted(alone) < countOmitted(fitted))) {
            fitted = alone;
            print.warning('The project context is too large for the AI provider and was left out of the AI analysis.');
          }
          if (!fitted) {
            print.warning(
              `The explain prompt does not fit in the ${Math.floor(limitBytes / 1024)} KB the AI provider takes as one command-line argument — heuristic analysis only.`,
            );
            return;
          }
          if (fitted.cut) print.warning(describeCut(fitted.omitted));
          prompt = fitted.prompt;
        } else {
          prompt = compose(contextBlock, trimmed.content);
        }
        await runAiPrompt(prompt, {
          config,
          allowedTools: ['Read', 'Grep', 'Glob'],
          cwd: projectRoot,
          aiEnabled: true,
          interactive: !options.agent,
        });
      } catch (err) {
        print.error(`Explain failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}

const LIST_NAMES = {
  componentFailures: 'component failures',
  testFailures: 'test failures',
  coverageWarnings: 'coverage warnings',
  notifications: 'notifications',
};

const countOmitted = ({ omitted }) => Object.values(omitted).reduce((sum, count) => sum + count, 0);

function describeCut(omitted) {
  const parts = Object.entries(omitted).map(([list, count]) => `${count} ${LIST_NAMES[list]}`);
  return parts.length
    ? `The deploy result is too large for the AI provider: ${parts.join(', ')} left out of the AI analysis.`
    : 'The deploy result is too large for the AI provider: long messages were cut for the AI analysis.';
}

/**
 * Resolve log content from one of: explicit file arg, stdin, or the most
 * recent log in the project log directory.
 * Returns null (after printing an appropriate message) if nothing was found.
 */
async function resolveLogContent(file, options, config) {
  if (file) {
    const projectRoot = config._projectRoot;
    let absolute;
    try {
      absolute = safeResolvePath(projectRoot, file);
    } catch (err) {
      print.error(err.message);
      process.exitCode = 1;
      return null;
    }
    if (!(await fs.pathExists(absolute))) {
      print.error(`Log file not found: ${file}`);
      process.exitCode = 1;
      return null;
    }
    return readLogFile(absolute);
  }

  if (options.fromStdin) {
    return readStdin();
  }

  const logDir = config.logDir
    ? path.isAbsolute(config.logDir)
      ? config.logDir
      : path.join(config._projectRoot, config.logDir)
    : path.join(config._projectRoot, 'logs');

  if (!(await fs.pathExists(logDir))) {
    print.warning(`No log directory found at ${path.relative(config._projectRoot, logDir)}.`);
    print.info('Usage: sfdt explain <log-file>  |  sfdt explain --from-stdin  |  sf ... | sfdt explain --from-stdin');
    process.exitCode = 1;
    return null;
  }

  const latest = await findLatestDeployLog(logDir);
  if (!latest) {
    print.warning(`No deploy log or deploy-history entry found in ${path.relative(config._projectRoot, logDir)}.`);
    print.info(
      'Explain a deploy with: sf project deploy report --use-most-recent --json | sfdt explain --from-stdin  (or pass a log file)',
    );
    process.exitCode = 1;
    return null;
  }
  const what = latest.kind === 'deploy-history' ? 'latest deploy-history entry' : 'latest deploy log';
  print.info(`Analyzing ${what}: ${path.relative(config._projectRoot, latest.path)}`);
  return readLogFile(latest.path);
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

function truncateLog(content) {
  if (content.length <= MAX_LOG_SIZE_BYTES) {
    return { content, truncated: false };
  }
  // GUARD(test: test/commands/explain.test.js::keeps the tail of a log over the size cap): errors sit at the end of a log; keep the tail
  return { content: content.slice(-MAX_LOG_SIZE_BYTES), truncated: true };
}

