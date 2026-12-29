/**
 * Capture stdout from an arbitrary command (sf, git, npm) for the extension's
 * status and setup checks. Never throws and never uses a shell: on Windows,
 * planSpawn resolves .cmd shims (see spawn-command.ts), so an org alias reaches
 * sf as one literal argument.
 *
 * No `vscode` import here, so it can be unit-tested.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import { planSpawn, type SpawnDeps } from './spawn-command.js';

export interface CaptureOutputOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Told when planSpawn refuses to run the command (an argument cmd.exe would expand). */
  onRefused?: (message: string) => void;
}

export interface CaptureOutputDeps {
  spawn: typeof nodeSpawn;
  spawnDeps: Partial<SpawnDeps>;
}

/**
 * Resolve with the command's stdout; '' when it cannot run, fails to start or
 * times out. A command planSpawn refuses to run is also reported to onRefused.
 */
export function captureOutput(
  cmd: string,
  args: string[],
  options: CaptureOutputOptions = {},
  deps: Partial<CaptureOutputDeps> = {},
): Promise<string> {
  const { cwd, timeoutMs = 8000 } = options;
  const spawn = deps.spawn ?? nodeSpawn;
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (v: string) => { if (!done) { done = true; resolve(v); } };
    let plan: ReturnType<typeof planSpawn>;
    try {
      plan = planSpawn(cmd, args, deps.spawnDeps);
    } catch (err) {
      // GUARD(test: vscode/test/capture.test.ts::U171: a planSpawn refusal is reported, not returned as empty output): a refused command must not read as empty output
      options.onRefused?.(`Did not run ${cmd}: ${err instanceof Error ? err.message : String(err)}`);
      finish('');
      return;
    }
    try {
      const child = spawn(plan.command, plan.args, {
        cwd,
        env: { ...process.env, SF_SKIP_NEW_VERSION_CHECK: 'true' },
        shell: false,
        windowsVerbatimArguments: plan.windowsVerbatimArguments,
      });
      const timer = setTimeout(() => { child.kill(); finish(''); }, timeoutMs);
      child.stdout?.on('data', (d) => (out += d.toString()));
      child.on('error', () => { clearTimeout(timer); finish(''); });
      child.on('close', () => { clearTimeout(timer); finish(out); });
    } catch {
      finish('');
    }
  });
}
