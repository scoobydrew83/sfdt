import { getConfiguredProvider, getHttpConfig, runAiPrompt } from './ai.js';
import { hideHttpSecrets } from './ai-secrets.js';
import { redactSensitiveData } from './audit-logger.js';
import { showControlCharsInOutput } from './control-chars.js';
import { aiErrorCause } from './smart-deploy-result.js';

const REASON_EDGE_CHARS = 300;

function readableReason(text, config) {
  let reason = String(text ?? '');
  if (getConfiguredProvider(config) === 'http') reason = hideHttpSecrets(reason, getHttpConfig(config));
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

export const showControlCharsInAnswer = (text) => text.split('\t').map(showControlCharsInOutput).join('\t');

export function printAiAnswer({ answer, printed }) {
  if (printed || !answer) return;
  console.log(showControlCharsInAnswer(answer));
}
