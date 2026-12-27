import { promptArgumentLimitBytes, providerPromptBytes } from './ai.js';
import { getPrompt } from './prompts.js';
import { fitStructuredForAi } from './explain-heuristics.js';
import {
  buildProjectContext,
  readLatestTestRuns,
  readLatestPreflight,
  readDeployHistory,
  buildContextBlock,
  formatTestRunsSection,
  formatPreflightSection,
  formatDeployHistorySection,
} from './ai-context.js';

const LARGE_CONTEXT_SHARE = 0.25;

const STRUCTURED_BLOCK =
  '## STRUCTURED DEPLOY RESULT\nThe deployment log below is the structured result of `sf project deploy ... --json`, reduced to its failures, test failures, coverage warnings and notifications.';

const CONTEXT_LEFT_OUT = 'The project context is too large for the AI provider and was left out of the AI analysis.';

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

async function readContextBlock(config) {
  const [projectCtx, testRuns, preflight, deployHistory] = await Promise.all([
    buildProjectContext(config),
    readLatestTestRuns(config, 1),
    readLatestPreflight(config),
    readDeployHistory(config, 3),
  ]);
  return buildContextBlock([
    projectCtx,
    formatDeployHistorySection(deployHistory),
    formatPreflightSection(preflight),
    formatTestRunsSection(testRuns),
  ]);
}

function fitExplainPrompt({ structured, contextBlock, compose, limitBytes }) {
  const fitWith = (context) => {
    const fitted = fitStructuredForAi(structured, {
      limitBytes,
      promptBytes: (log) => providerPromptBytes(compose(context, log)),
    });
    return fitted && { ...fitted, prompt: compose(context, fitted.text) };
  };
  const full = fitWith(buildContextBlock([contextBlock, STRUCTURED_BLOCK]));
  const contextIsLarge = providerPromptBytes(contextBlock) > limitBytes * LARGE_CONTEXT_SHARE;
  const alone = !full || (full.cut && contextIsLarge) ? fitWith(STRUCTURED_BLOCK) : null;
  const dropContext = alone && (!full || !alone.cut || countOmitted(alone) < countOmitted(full));
  const fitted = dropContext ? alone : full;
  if (!fitted) {
    const kb = Math.floor(limitBytes / 1024);
    return {
      prompt: null,
      warnings: [
        `The explain prompt does not fit in the ${kb} KB the AI provider takes as one command-line argument — heuristic analysis only.`,
      ],
    };
  }
  const warnings = [];
  if (dropContext) warnings.push(CONTEXT_LEFT_OUT);
  if (fitted.cut) warnings.push(describeCut(fitted.omitted));
  return { prompt: fitted.prompt, warnings };
}

export async function buildExplainPrompt(config, { structured, logText }) {
  const contextBlock = await readContextBlock(config);
  const explainPrompt = await getPrompt('explain', config._configDir);
  const compose = (context, log) => (context ? context + '\n\n' : '') + explainPrompt + log;
  if (!structured) return { prompt: compose(contextBlock, logText), warnings: [] };
  return fitExplainPrompt({ structured, contextBlock, compose, limitBytes: promptArgumentLimitBytes(config) });
}
