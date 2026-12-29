import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { runScript } from './script-runner.js';
import { plainOutput } from './script-json.js';
import { writeRawLog } from './log-writer.js';

const SCRIPT = 'core/deployment-assistant.sh';

export async function runTerminalDeploy(config, { org, env, dryRun, validateOnly }) {
  const options = { cwd: config._projectRoot, dryRun, env };
  if (dryRun || validateOnly) return runScript(SCRIPT, config, options);

  const started = Date.now();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-deploy-'));
  const outputFile = path.join(tmpDir, 'output.txt');
  const save = async (exitCode) => {
    const output = plainOutput(await fs.readFile(outputFile, 'utf8').catch(() => ''));
    if (exitCode !== 0 && !output) return;
    await writeRawLog(config.logDir ?? path.join(config._projectRoot, 'logs'), 'deploy', output, {
      org,
      exitCode,
      durationMs: Date.now() - started,
      retention: config.logRetention ?? 50,
    }).catch((e) => console.debug('Log write failed:', e.message));
  };
  try {
    const result = await runScript(SCRIPT, config, { ...options, env: { ...env, SFDT_DEPLOY_OUTPUT_FILE: outputFile } });
    await save(0);
    return result;
  } catch (err) {
    await save(err.exitCode || 1);
    throw err;
  } finally {
    await fs.remove(tmpDir).catch(() => {});
  }
}
