import { loadConfig } from '../lib/config.js';
import { runScript } from '../lib/script-runner.js';
import { print } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';

export function registerSmokeCommand(program) {
  program
    .command('smoke')
    .description('Run post-deployment smoke tests against a target org')
    .option('--org <alias>', 'Target org alias for smoke tests')
    .option('--dry-run', 'Show what would be executed without running')
    .action(async (options) => {
      try {
        const config = await loadConfig();
        const projectRoot = config._projectRoot;

        const orgAlias = options.org || config.defaultOrg;
        print.header(`Smoke Tests (${orgAlias})${options.dryRun ? ' [dry-run]' : ''}`);

        const env = {
          SFDT_TARGET_ORG: orgAlias,
        };

        // GUARD(test: test/commands/smoke.test.js::lets a user-exported SFDT_SMOKE_TESTS win over the configured list): exported SFDT_SMOKE_TESTS must win
        const smokeTestClasses = config.smokeTests?.testClasses;
        if (!process.env.SFDT_SMOKE_TESTS && Array.isArray(smokeTestClasses) && smokeTestClasses.length > 0) {
          env.SFDT_SMOKE_TESTS = smokeTestClasses.join(',');
        }

        await runScript('ops/smoke.sh', config, {
          cwd: projectRoot,
          env,
          dryRun: options.dryRun,
        });

        print.success(
          options.dryRun
            ? 'Dry-run complete — no changes made.'
            : `Smoke tests passed on ${orgAlias}.`,
        );
      } catch (err) {
        print.error(`Smoke tests failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
