import { AsyncLocalStorage } from 'node:async_hooks';

const shield = new AsyncLocalStorage();
const running = new Set();
let endsWithProcess = false;

export const awayFromTerminalSignals = (fn) => shield.run(true, fn);

export function endShieldedPrograms() {
  for (const child of running) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill?.('SIGTERM');
    }
  }
}

export function startShielded(start, launch, { platform = process.platform } = {}) {
  if (!shield.getStore() || platform === 'win32') return start(...launch);
  const [file, ...rest] = launch;
  const [args, options] = Array.isArray(rest[0]) ? rest : [[], rest[0]];
  // GUARD(test: test/lib/apex-capture-cli.test.js::G21: a second Ctrl+C for the whole process group while the flag is being deleted does not stop the delete): a terminal sends Ctrl+C to every program of its process group
  const child = start(file, args, { detached: true, ...options });
  if (!child?.pid || options?.detached === false) return child;
  // GUARD(test: test/lib/apex-capture-cli.test.js::G21: a third signal during a delete that hangs ends the wait: its sf call is ended, and the output names the flag and how to delete it): a program in a group of its own outlives sfdt unless sfdt ends it
  if (!endsWithProcess) {
    endsWithProcess = true;
    process.once('exit', endShieldedPrograms);
  }
  running.add(child);
  const forget = () => running.delete(child);
  Promise.resolve(child).then(forget, forget);
  return child;
}
