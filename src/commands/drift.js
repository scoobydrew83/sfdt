import path from 'path';
import fs from 'fs-extra';
import { loadConfig } from '../lib/config.js';
import { runScript } from '../lib/script-runner.js';
import { print, emitJson, emitJsonError } from '../lib/output.js';
import { ExitCode, resolveExitCode } from '../lib/exit-codes.js';
import { NOT_COMPARED } from '../lib/drift-status.js';

const DIRECTIONS = ['pull', 'deploy'];

export function registerDriftCommand(program) {
  program
    .command('drift')
    .description('Detect metadata drift between local source and a target org')
    .option('--org <alias>', 'Target org alias to check for drift')
    .option('--direction <pull|deploy>', 'pull: what a retrieve from the org would change in the local source; deploy: what a deploy of the local source would change in the org', 'pull')
    .option('--fail-on-drift', 'Exit 1 when drift is found')
    .option('--json', 'Emit structured JSON to stdout (CI mode)')
    .action(async (options) => {
      const jsonMode = !!options.json;
      try {
        if (!DIRECTIONS.includes(options.direction)) throw new Error(`Unknown --direction "${options.direction}": use pull or deploy.`);
        const config = await loadConfig();
        const projectRoot = config._projectRoot;
        const orgAlias = options.org || config.defaultOrg;

        if (!jsonMode) print.header(`Drift Detection (${orgAlias})`);

        const env = { SFDT_TARGET_ORG: orgAlias, SFDT_DRIFT_DIRECTION: options.direction };

        // GUARD(test: test/commands/drift.test.js::--json captures the script output instead of letting it reach stdout): script output on stdout corrupts --json
        await runScript('ops/drift.sh', config, { cwd: projectRoot, env, ...(jsonMode && { capture: true }) });

        const logDir = config.logDir ?? path.join(projectRoot, 'logs');
        const logFilePath = path.join(logDir, 'drift-latest.json');
        // GUARD(test: test/commands/drift.test.js::U024: a run that left no snapshot is an error, never in sync): a run without a result compared nothing that can be shown
        if (!(await fs.pathExists(logFilePath))) throw new Error('The drift check wrote no result; drift is unknown.');
        const logFile = await fs.readJson(logFilePath);
        const payload = logFile.data ?? logFile;
        const components = payload.components ?? [];
        const notCompared = components.filter((c) => c?.drift === NOT_COMPARED).length;
        const differing = components.length - notCompared;
        const failed = Boolean(options.failOnDrift) && payload.status === 'drift';

        if (jsonMode) {
          emitJson(
            {
              org: orgAlias,
              timestamp: logFile.timestamp ?? new Date().toISOString(),
              driftStatus: payload.status ?? null,
              direction: payload.direction ?? options.direction,
              ...(payload.comparedBy ? { comparedBy: payload.comparedBy } : {}),
              notCompared,
              components,
            },
            { exitCode: failed ? ExitCode.ERROR : ExitCode.SUCCESS },
          );
          return;
        }
        print.success(`Drift detection for ${orgAlias} completed.`);
        if (failed) {
          print.error(`--fail-on-drift: ${differing} component(s) differ between ${orgAlias} and the local source.`);
          process.exitCode = ExitCode.ERROR;
        } else if (options.failOnDrift && notCompared > 0) {
          print.warning(`--fail-on-drift: nothing that was compared differs, but ${notCompared} component(s) were not compared, so the result is incomplete, not clean.`);
        }
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err, err.all ? { data: { output: err.all } } : undefined);
        } else {
          print.error(`Drift detection failed: ${err.message}`);
          process.exitCode = resolveExitCode(err);
        }
      }
    });
}
