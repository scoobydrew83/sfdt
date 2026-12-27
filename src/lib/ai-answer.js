import { getConfiguredProvider, getHttpConfig, runAiPrompt } from './ai.js';
import { redactSensitiveData } from './audit-logger.js';
import { showControlCharsInOutput } from './control-chars.js';
import { aiErrorCause } from './smart-deploy-result.js';

const REASON_EDGE_CHARS = 300;
const MIN_SECRET_CHARS = 4;
const MIN_SECRET_WORD_CHARS = 8;

function configuredSecrets(config) {
  if (getConfiguredProvider(config) !== 'http') return [];
  const { apiKey, headers, headersEnv } = getHttpConfig(config);
  const values = [apiKey, ...Object.values(headers), ...Object.values(headersEnv).map((name) => process.env[name])]
    .filter(Boolean)
    .map((value) => String(value).trim());
  const words = values.flatMap((value) => value.split(/\s+/)).filter((word) => word.length >= MIN_SECRET_WORD_CHARS);
  const spellings = [...values, ...words].flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
  return [...new Set(spellings)].filter((value) => value.length >= MIN_SECRET_CHARS).sort((a, b) => b.length - a.length);
}

function readableReason(text, config) {
  let reason = String(text ?? '');
  for (const secret of configuredSecrets(config)) reason = reason.replaceAll(secret, '[REDACTED]');
  reason = redactSensitiveData(reason).replace(/:\/\/[^\s/@]+@/g, '://[REDACTED]@');
  reason = showControlCharsInOutput(reason.replace(/\s+/g, ' ').trim()).replace(/\.$/, '');
  if (reason.length <= REASON_EDGE_CHARS * 2) return reason;
  return `${reason.slice(0, REASON_EDGE_CHARS)} … ${reason.slice(-REASON_EDGE_CHARS)}`;
}

function describeProblem(result, { answer, printed, config }) {
  if (result && result.exitCode !== 0) {
    const ending = Number.isInteger(result.exitCode)
      ? `it exited with code ${result.exitCode}`
      : 'it was stopped, timed out or could not be started';
    return `The AI provider failed: ${readableReason(result.stderr || result.stdout, config) || ending}.`;
  }
  if (result?.cutOff && answer) return `The AI answer is not complete: ${result.cutOff}.`;
  if (answer || (result && printed)) return null;
  const reason = readableReason(result?.cutOff || result?.stderr, config);
  return `The AI provider returned no answer${reason ? `: ${reason}` : ''}.`;
}

export async function askAi(prompt, options) {
  const { config, interactive = false } = options;
  const printed = interactive && getConfiguredProvider(config) !== 'http';
  let result;
  try {
    result = await runAiPrompt(prompt, options);
  } catch (error) {
    const cause = readableReason(aiErrorCause(error), config);
    return { answer: '', printed: false, problem: `The AI provider could not be run (${cause}).`, error };
  }
  const answer = result?.exitCode === 0 && typeof result.stdout === 'string' ? result.stdout.trim() : '';
  return { answer, printed, problem: describeProblem(result, { answer, printed, config }) };
}

export function printAiAnswer({ answer, printed }) {
  if (printed || !answer) return;
  console.log(answer.split('\t').map(showControlCharsInOutput).join('\t'));
}
