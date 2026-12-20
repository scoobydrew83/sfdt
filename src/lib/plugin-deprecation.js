/**
 * Deprecation notice for the bespoke sfdt plugin system (`sfdt plugin create`,
 * `config.plugins`, `pluginOptions`). The loader and the scaffolder keep working;
 * this only tells the user where to go instead.
 *
 * Written to stderr so a `--json` envelope on stdout stays clean (principle #6),
 * and never throws (principle #5).
 */

export const PLUGIN_DEPRECATION_NOTICE =
  'Deprecated: the sfdt plugin system (`sfdt plugin create`, `plugins` and `pluginOptions` in ' +
  '.sfdt/config.json) will be removed in a future release. Build an sf plugin instead: ' +
  'scaffold it with `sf dev generate plugin` (installs @salesforce/plugin-dev the first time it runs) ' +
  'and install it for local use with `sf plugins link`. sf plugins are installed per user, not per project, ' +
  'so every developer and every CI runner must install or link the plugin. `sf plugins install` asks for ' +
  'confirmation before it installs an unsigned plugin that is not on the sf allowlist, so CI must add it there ' +
  'first (`sf plugins link` does no signature check).';

let shown = false;

/**
 * Print the notice once per process.
 *
 * @param {string} [what] - Short label of the deprecated feature in use.
 */
export function warnPluginDeprecated(what) {
  if (shown) return;
  shown = true;
  try {
    const prefix = what ? `${what}: ` : '';
    process.stderr.write(`  ${prefix}${PLUGIN_DEPRECATION_NOTICE}\n`);
  } catch {
    // measurement/notices must never break the command
  }
}

/** Test helper: allow the once-per-process guard to be re-armed. */
export function resetPluginDeprecationNotice() {
  shown = false;
}
