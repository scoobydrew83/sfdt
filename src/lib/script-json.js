import { stripVTControlCharacters } from 'util';
import { runScript } from './script-runner.js';
import { redactSensitiveData } from './audit-logger.js';

/** The text of a script run as a `--json` result carries it: no terminal codes, no secrets. */
export function plainOutput(text) {
  return redactSensitiveData(stripVTControlCharacters(String(text ?? ''))).trim();
}

/**
 * Run a script for a `--json` command. Never throws for a non-zero exit: the
 * caller decides what the exit code means.
 *
 * @returns {Promise<{exitCode:number, raw:string, output:string, error:Error|null}>}
 *   `raw` is the text as written, `output` the text to put in an envelope
 */
export async function runScriptCaptured(scriptPath, config, { env = {} } = {}) {
  try {
    const res = await runScript(scriptPath, config, { cwd: config._projectRoot, env, capture: true });
    const raw = res?.all ?? res?.stdout ?? '';
    return { exitCode: 0, raw, output: plainOutput(raw), error: null };
  } catch (err) {
    if (!Number.isInteger(err.exitCode)) throw err;
    const raw = err.all ?? err.stdout ?? '';
    return { exitCode: err.exitCode || 1, raw, output: plainOutput(raw), error: err };
  }
}

/** An error for `emitJsonError` that carries the envelope's `data`. */
export function failure(message, { data, exitCode = 1, warnings } = {}) {
  return Object.assign(new Error(message), { data, exitCode, warnings });
}
