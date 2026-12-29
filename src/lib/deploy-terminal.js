import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { print } from './output.js';
import { runScript } from './script-runner.js';
import { plainOutput } from './script-json.js';
import { writeRawLog } from './log-writer.js';

const SCRIPT = 'core/deployment-assistant.sh';

export async function runTerminalDeploy(config, { org, env, dryRun, validateOnly }) {
  const options = { cwd: config._projectRoot, dryRun, env };
  if (dryRun || validateOnly) return runScript(SCRIPT, config, options);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-deploy-')).catch(() => null);
  if (!tmpDir) return runScript(SCRIPT, config, options);

  const outputFile = path.join(tmpDir, 'output.txt');
  const started = Date.now();
  let interrupted = false;
  const onInterrupt = () => {
    interrupted = true;
  };
  process.on('SIGINT', onInterrupt);
  try {
    const result = await runScript(SCRIPT, config, { ...options, env: { ...env, SFDT_DEPLOY_OUTPUT_FILE: outputFile } });
    await saveDeploy(config, { outputFile, org, exitCode: 0, started });
    return result;
  } catch (err) {
    interrupted ||= err.signal === 'SIGINT';
    await saveDeploy(config, { outputFile, org, exitCode: interrupted ? 130 : err.exitCode || 1, started });
    throw err;
  } finally {
    await fs.remove(tmpDir).catch(() => {});
    process.off('SIGINT', onInterrupt);
    if (interrupted) {
      print.error('Deployment interrupted. A deployment that had started can go on in the org.');
      // GUARD(test: test/integration/named-org-deploy.test.js::an interrupted deploy stops the bash script around it): bash runs the next command unless this process ends by the signal
      process.kill(process.pid, 'SIGINT');
    }
  }
}

async function saveDeploy(config, { outputFile, org, exitCode, started }) {
  try {
    if (!(await fs.pathExists(outputFile))) return;
    const [sfExitCode, sfOrg] = (await fs.readFile(`${outputFile}.result`, 'utf8').catch(() => '')).split('\n');
    await writeRawLog(path.resolve(config._projectRoot, config.logDir ?? 'logs'), 'deploy', plainOutput(await fs.readFile(outputFile, 'utf8')), {
      org: sfOrg || org,
      exitCode: sfExitCode ? Number(sfExitCode) : exitCode,
      durationMs: Date.now() - started,
      retention: config.logRetention ?? 50,
    });
  } catch (err) {
    console.debug('Log write failed:', err.message);
  }
}
