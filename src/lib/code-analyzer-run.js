import path from 'path';
import os from 'os';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { analyzerConfigText, analyzerPath, refusedAnalyzerConfig } from './code-analyzer-config.js';

const CODE_ANALYZER_PLUGIN = '@salesforce/plugin-code-analyzer';
export const SF_ENV = { SF_DISABLE_AUTOUPDATE: 'true' };

export async function codeAnalyzerInstalled(execaFn = execa) {
  let list;
  try {
    const res = await execaFn('sf', ['plugins', '--json'], { reject: false, timeout: 30_000, env: SF_ENV });
    list = JSON.parse(String(res?.stdout ?? ''));
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) return { installed: false, reason: 'could not list the plugins of the Salesforce CLI (`sf plugins --json`)' };
  const plugin = list.find((p) => p?.name === CODE_ANALYZER_PLUGIN);
  const major = parseInt(String(plugin?.version ?? '').split('.')[0], 10);
  // GUARD(test: test/lib/review-runner.test.js::is not run, so review never installs it): running a just-in-time plugin installs it
  if (!plugin || plugin.type === 'jit') {
    return { installed: false, reason: 'Code Analyzer v5 is not installed (install it with `sf plugins install code-analyzer`)' };
  }
  if (!(major >= 5)) {
    return { installed: false, reason: `Code Analyzer ${plugin.version} is older than v5 (install v5 with \`sf plugins install code-analyzer\`)` };
  }
  return { installed: true, version: plugin.version };
}

const ENGINE_ERROR_RULES = new Set(['UninstantiableEngineError', 'UnexpectedEngineError']);

export const engineErrors = (results) => (results?.violations ?? []).filter((violation) => ENGINE_ERROR_RULES.has(violation?.rule));

export function enginesThatRan(results) {
  const failed = new Set(engineErrors(results).map((violation) => violation.engine));
  return Object.keys(results?.versions ?? {}).filter((name) => name !== 'code-analyzer' && !failed.has(name));
}

export async function runCodeAnalyzerOnce(projectRoot, targets, { args: more = [], timeout } = {}) {
  // GUARD(test: test/lib/code-analyzer-config.test.js::the quality gate does not start Code Analyzer and fails): the config of the repository can run its code
  const refused = refusedAnalyzerConfig(projectRoot);
  if (refused) return { status: 'skipped', reason: refused };
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-gate-'));
  const out = path.join(tmpDir, 'results.json');
  const configFile = path.join(tmpDir, 'code-analyzer.json');
  try {
    const configText = analyzerConfigText(projectRoot);
    if (configText) await fs.writeFile(configFile, configText);
    const args = ['code-analyzer', 'run', '--workspace', '.', ...targets.flatMap((t) => ['--target', analyzerPath(t)]), ...more, '--output-file', out, ...(configText ? ['--config-file', configFile] : [])];
    let res;
    try {
      res = await execa('sf', args, { cwd: projectRoot, reject: false, ...(timeout ? { timeout } : {}) });
    } catch (err) {
      return { status: 'skipped', reason: `sf could not run (${err.code || err.message})` };
    }
    if (!(await fs.pathExists(out))) {
      // GUARD(test: test/lib/apexguru-runner.test.js::U089: a scan that does not finish within the time limit is skipped): an org-side scan can hang
      if (res?.timedOut) return { status: 'skipped', reason: `sf code-analyzer run did not finish within ${Math.round(timeout / 1000)} seconds` };
      const why = String(res?.stderr || '').trim().split('\n')[0] || (res?.code ?? `exit code ${res?.exitCode}`);
      return { status: 'skipped', reason: `sf code-analyzer run produced no results: ${why.slice(0, 200)}` };
    }
    return { status: 'ok', results: await fs.readJson(out) };
  } catch (err) {
    return { status: 'skipped', reason: `could not read the results (${err.message})` };
  } finally {
    await fs.remove(tmpDir).catch(() => {});
  }
}
