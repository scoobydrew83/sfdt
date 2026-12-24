import { loadConfig } from '../lib/config.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { resolveReleaseMode, runRelease } from '../lib/release-runner.js';

export function registerReleaseCommand(program) {
  program
    .command('release [version]')
    .description('Generate a release manifest and optionally AI-powered release notes')
    .option('--package <name|all>', 'Package directory to generate manifest for: a short name or "all"', 'all')
    .option('--name <label>', 'Release label (semver, free-form, or "today")')
    .option('--yes', 'Commit and tag without asking (never pushes or deploys)')
    .option('--no-commit', 'Write the files only: no commit and no tag')
    .option('--no-tag', 'Do not create the git tag')
    .option('--json', 'Emit the result as a JSON envelope on stdout; asks nothing, so it needs --yes or --no-commit')
    .action(async (version, options) => {
      const jsonMode = !!options.json;
      const run = async () => {
        const mode = resolveReleaseMode(options);
        const config = await loadConfig();

        let releaseName = options.name || version || null;
        if (releaseName === 'today') {
          releaseName = new Date().toISOString().slice(0, 10);
        }
        if (releaseName && !/^[A-Za-z0-9._-]+$/.test(releaseName)) {
          throw new UsageError('Release name may only contain letters, numbers, dots, underscores, and hyphens.');
        }
        const pkgTarget = options.package || 'all';
        if (pkgTarget !== 'all') {
          const validPackages = (config.packageDirectories ?? []).map((p) => p.name).filter(Boolean);
          if (!validPackages.includes(pkgTarget)) {
            throw new UsageError(`Unknown package "${pkgTarget}". Valid options: all${validPackages.length ? ', ' + validPackages.join(', ') : ''}`);
          }
        }
        return runRelease(config, { version, releaseName, pkgTarget, mode, json: jsonMode });
      };
      try {
        if (jsonMode) emitJson(await withConsoleOnStderr(run));
        else await run();
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err, { data: err.releaseOutcome });
          return;
        }
        print.error(err instanceof UsageError ? err.message : `Release failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}

class UsageError extends Error {}
