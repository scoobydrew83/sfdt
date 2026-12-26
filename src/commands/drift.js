import path from 'path';
import fs from 'fs-extra';
import { loadConfig } from '../lib/config.js';
import { runScript } from '../lib/script-runner.js';
import { print, emitJson, emitJsonError } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';

export function registerDriftCommand(program) {
  program
    .command('drift')
    .description('Detect metadata drift between local source and a target org')
    .option('--org <alias>', 'Target org alias to check for drift')
    .option('--json', 'Emit structured JSON to stdout (CI mode)')
    .action(async (options) => {
      const jsonMode = !!options.json;
      try {
        const config = await loadConfig();
        const projectRoot = config._projectRoot;
        const orgAlias = options.org || config.defaultOrg;

        if (!jsonMode) print.header(`Drift Detection (${orgAlias})`);

        const env = { SFDT_TARGET_ORG: orgAlias };

        // GUARD(test: test/commands/drift.test.js::--json captures the script output instead of letting it reach stdout): script output on stdout corrupts --json
        await runScript('ops/drift.sh', config, { cwd: projectRoot, env, ...(jsonMode && { capture: true }) });

        if (jsonMode) {
          const logDir = config.logDir ?? path.join(projectRoot, 'logs');
          const logFilePath = path.join(logDir, 'drift-latest.json');
          if (!(await fs.pathExists(logFilePath))) {
            emitJson({
              org: orgAlias,
              timestamp: new Date().toISOString(),
              driftStatus: 'in_sync',
              components: [],
            });
            return;
          }
          const logFile = await fs.readJson(logFilePath);
          const payload = logFile.data ?? logFile;
          emitJson({
            org: orgAlias,
            timestamp: logFile.timestamp ?? new Date().toISOString(),
            driftStatus: payload.status ?? null,
            components: payload.components ?? [],
          });
        } else {
          print.success(`Drift detection for ${orgAlias} completed.`);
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
