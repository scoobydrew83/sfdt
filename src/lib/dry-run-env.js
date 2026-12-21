/**
 * The one rule for the SFDT_DRY_RUN environment variable. scripts/lib/dry-run.sh
 * holds the same rule for the shell scripts; test/lib/dry-run-env.test.js keeps
 * the two in step.
 *
 * - unset, empty, `false`, `0`, `no`  -> not a dry run
 * - `true`, `1`, `yes`                -> a dry run
 * - anything else                     -> refused: a mistyped value must stop the
 *   run, because reading it as "not a dry run" deploys.
 *
 * Letter case and surrounding whitespace are ignored.
 */

const DRY = new Set(['true', '1', 'yes']);
const NOT_DRY = new Set(['', 'false', '0', 'no']);

/**
 * @param {Record<string, string | undefined>} [env] - defaults to process.env
 * @returns {boolean} true for a dry run
 * @throws {Error} code `SFDT_DRY_RUN_INVALID` for a value the rule does not know
 */
export function readDryRunEnv(env = process.env) {
  const raw = String(env.SFDT_DRY_RUN ?? '');
  const value = raw.replace(/^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g, '').toLowerCase();
  if (DRY.has(value)) return true;
  if (NOT_DRY.has(value)) return false;
  const shown = raw.length > 40 ? `${raw.slice(0, 40)}…` : raw;
  const err = new Error(
    `SFDT_DRY_RUN="${shown}" is not recognised. Use true, 1 or yes for a dry run, ` +
      'or false, 0 or no (or leave it unset) for a real run. Stopped before anything was run.',
  );
  err.code = 'SFDT_DRY_RUN_INVALID';
  throw err;
}
