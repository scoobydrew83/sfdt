import { loadConfig } from '../lib/config.js';
import { runSmoke } from '../lib/smoke.js';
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
        print.header(`Smoke Tests (${options.org || config.defaultOrg})${options.dryRun ? ' [dry-run]' : ''}`);

        const smoke = await runSmoke(config, options);

        if (smoke.status === 'dry-run') {
          print.success('Dry-run complete — no changes made.');
        } else if (smoke.status === 'failed') {
          print.error(`Smoke tests failed on ${smoke.org}: ${smoke.failed} failure(s).`);
          process.exitCode = 1;
        } else if (smoke.status === 'skipped') {
          print.warning(`Smoke tests SKIPPED on ${smoke.org}: no smoke test classes are configured, so nothing was tested.`);
        } else {
          print.success(`Smoke tests passed on ${smoke.org}.`);
        }
      } catch (err) {
        print.error(`Smoke tests failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
