import chalk from 'chalk';
import ora from 'ora';
import { resolveExitCode } from './exit-codes.js';
import { escapeControlCharsInJson } from './control-chars.js';

const SPLASH_INDIGO = '#4F46E5';
const SPLASH_VIOLET = '#7C3AED';

const SPLASH_BLOCK = [
  '   ███████╗███████╗██████╗ ████████╗',
  '   ██╔════╝██╔════╝██╔══██╗╚══██╔══╝',
  '   ███████╗█████╗  ██║  ██║   ██║   ',
  '   ╚════██║██╔══╝  ██║  ██║   ██║   ',
  '   ███████║██║     ██████╔╝   ██║   ',
  '   ╚══════╝╚═╝     ╚═════╝    ╚═╝   ',
];

const SPLASH_COMPACT = [
  '   ┌─────────────────────────────────────┐',
  '   │   ___  ___    _   _                 │',
  '   │  / __||  _|__| |_| |                │',
  '   │  \\__ \\|  _/ _` |  _|   Salesforce   │',
  '   │  |___/|_| \\__,_|\\__|   DevOps Tools │',
  '   └─────────────────────────────────────┘',
];

/**
 * Build the sfdt splash banner as a string. Falls back to a single-line
 * label when stdout is not a TTY (CI logs, piped output).
 *
 * @param {object} opts
 * @param {string} opts.version - Package version to render in the tagline.
 * @param {'compact'|'block'} [opts.size='compact'] - Banner size.
 * @returns {string} The fully formatted, color-applied banner.
 */
export function formatSplash({ version, size = 'compact' } = {}) {
  if (!process.stdout.isTTY) {
    return `sfdt · Salesforce DevOps Toolkit · v${version}`;
  }

  const indigo = chalk.hex(SPLASH_INDIGO);
  const violet = chalk.hex(SPLASH_VIOLET);
  const dim = chalk.gray;
  const lines = [''];

  if (size === 'block') {
    for (const line of SPLASH_BLOCK) lines.push(indigo(line));
    lines.push('');
    lines.push(violet('   Salesforce DevOps Toolkit') + dim(` · v${version}`));
  } else {
    for (const line of SPLASH_COMPACT) lines.push(indigo(line));
    lines.push(dim(`            v${version} · sfdt.dev`));
  }

  lines.push('');
  return lines.join('\n');
}

/**
 * Print the sfdt splash banner directly to stdout.
 *
 * @param {object} opts - Same shape as {@link formatSplash}.
 */
export function printSplash(opts) {
  console.log(formatSplash(opts));
}

export const print = {
  success(msg) {
    console.log(chalk.green(`  ${msg}`));
  },

  error(msg) {
    console.error(chalk.red(`  ${msg}`));
  },

  warning(msg) {
    console.log(chalk.yellow(`  ${msg}`));
  },

  info(msg) {
    console.log(chalk.cyan(`  ${msg}`));
  },

  step(msg) {
    console.log(chalk.white(`  ${msg}`));
  },

  header(title) {
    const line = '-'.repeat(title.length + 4);
    console.log('');
    console.log(chalk.bold.cyan(line));
    console.log(chalk.bold.cyan(`  ${title}`));
    console.log(chalk.bold.cyan(line));
    console.log('');
  },
};

/**
 * Write one envelope on stdout. No control character of a value is written raw (a
 * value may come from an org or from another program, and stdout may be a
 * terminal): the ones JSON.stringify leaves as they are become `\uNNNN` escapes,
 * which a JSON parser reads back as the same characters. The line breaks between
 * the lines of the indented document are the only raw control characters in it.
 */
function writeEnvelope(envelope) {
  process.stdout.write(escapeControlCharsInJson(JSON.stringify(envelope, null, 2)) + '\n');
}

/**
 * Emit a successful command result as an sf-native JSON envelope on stdout.
 *
 * Matches the Salesforce CLI (`sf`) convention so `sfdt`/`sf sfdt` output
 * composes in sf-native pipelines: `{ status, result, warnings }` where
 * `status` is the numeric exit code (0 for success).
 *
 * A command that ran to its end and has a result to show, but whose outcome is
 * a failure (it will exit non-zero), passes that exit code as `exitCode`: the
 * envelope then carries it as `status` beside the result, and the process exit
 * code is set to it, so the two cannot disagree. This is what `sf` itself
 * prints for such a command (`sf project deploy start --json` on a failed
 * deploy: `{ status: 1, result, warnings }`). A command that could not run at
 * all throws, and {@link emitJsonError} prints the error envelope.
 *
 * @param {*} result - The command payload (previously the top-level object).
 * @param {object} [opts]
 * @param {string[]} [opts.warnings=[]] - Non-fatal warnings to surface.
 * @param {number} [opts.exitCode=0] - The exit code of the command. When not 0
 *   it is the envelope's `status` and becomes the process exit code.
 */
export function emitJson(result, { warnings = [], exitCode = 0 } = {}) {
  const status = Number.isInteger(exitCode) ? exitCode : 0;
  writeEnvelope({ status, result, warnings });
  if (status !== 0) process.exitCode = status;
}

/**
 * Emit a command failure as an sf-native JSON envelope on stdout and set the
 * process exit code. `status` and `exitCode` both carry the resolved numeric
 * exit code (see {@link resolveExitCode}).
 *
 * @param {Error} err - The error thrown by the command.
 * @param {object} [opts]
 * @param {string[]} [opts.warnings=[]] - Non-fatal warnings to surface.
 * @param {object} [opts.data] - Optional structured error context (sf-idiomatic
 *   `data` field), e.g. domain fields a command wants to preserve on failure.
 * @param {number} [opts.exitCode] - An exit code the command already resolved
 *   (so `--json` exits as the run without it does); otherwise resolved from `err`.
 */
export function emitJsonError(err, { warnings = [], data, exitCode } = {}) {
  const code = Number.isInteger(exitCode) && exitCode > 0 ? exitCode : resolveExitCode(err);
  const envelope = {
    status: code,
    name: err?.name ?? 'Error',
    message: err?.message ?? String(err),
    exitCode: code,
    warnings,
  };
  if (data !== undefined) envelope.data = data;
  writeEnvelope(envelope);
  process.exitCode = code;
}

/**
 * Run `fn` with console.log going to stderr, so a `--json` run of a command that
 * prints progress keeps stdout for its one envelope. Restores console.log after.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withConsoleOnStderr(fn) {
  const log = console.log;
  console.log = (...args) => console.error(...args);
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

/**
 * Create an ora spinner instance with consistent styling.
 *
 * @param {string} text - Initial spinner text
 * @returns {import('ora').Ora} The spinner instance
 */
export function createSpinner(text) {
  return ora({
    text,
    color: 'cyan',
    spinner: 'dots',
  });
}
