import { loadConfig } from '../lib/config.js';
import { runScript } from '../lib/script-runner.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { checkDeployAdvisories } from '../lib/deploy-advisories.js';
import { runPreflightJson } from '../lib/preflight-run.js';

export function registerPreflightCommand(program) {
  program
    .command('preflight')
    .description('Run pre-deployment validation checks')
    .option('--strict', 'Fail on any warning')
    .option('--dry-run', 'Show what would be executed without running')
    .option('--deploy-result <file>', 'Saved deploy or validate JSON (sf project deploy validate --json) whose advisories deployment.advisories.failOn gates (default: the job sfdt deploy --smart saved for the default org)')
    .option('--json', 'Emit every check with its status as one JSON envelope on stdout (not with --dry-run)')
    .action(async (options) => {
      if (options.json) {
        try {
          if (options.dryRun) throw new Error('--json is not supported with --dry-run, which runs no check.');
          const { result, warnings } = await withConsoleOnStderr(async () =>
            runPreflightJson(await loadConfig(), options));
          emitJson(result, { warnings });
        } catch (err) {
          emitJsonError(err, { data: err.data, warnings: err.warnings });
        }
        return;
      }
      try {
        const config = await loadConfig();
        const projectRoot = config._projectRoot;

        print.header(`Pre-flight Checks${options.dryRun ? ' [dry-run]' : ''}`);

        const env = {};
        if (options.strict) {
          env.SFDT_PREFLIGHT_STRICT = 'true';
        }

        await runScript('ops/preflight.sh', config, {
          cwd: projectRoot,
          env,
          dryRun: options.dryRun,
        });

        // Advisory gate: fail on the DeployNotification types listed in
        // deployment.advisories.failOn, or on a result it cannot read
        // (nothing listed = no gate, no sf call).
        if (!options.dryRun) {
          const gate = await checkDeployAdvisories(config, { file: options.deployResult });
          if (gate.warning) print.warning(gate.warning);
          if (gate.failed) {
            print.error(gate.message);
            process.exitCode = 1;
            return;
          }
        }

        print.success(
          options.dryRun ? 'Dry-run complete — no changes made.' : 'Pre-flight checks passed.',
        );
      } catch (err) {
        print.error(`Pre-flight checks failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
