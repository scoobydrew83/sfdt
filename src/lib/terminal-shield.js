import { AsyncLocalStorage } from 'node:async_hooks';

const shield = new AsyncLocalStorage();
const running = new Set();
let endsWithProcess = false;
let outlivesTerminal = false;

export const awayFromTerminalSignals = (fn) => shield.run(true, fn);

export function outliveClosedTerminal() {
  if (outlivesTerminal) return;
  outlivesTerminal = true;
  for (const stream of [process.stdout, process.stderr]) {
    // GUARD(test: test/lib/apex-capture.test.js::G21: a write to a closed terminal, which fails with EIO, does not end sfdt after a capture; any other write error still does): the write fails after console.error returned, and an error that nobody listens for ends sfdt with 1
    stream.on('error', (err) => {
      if (err?.code !== 'EIO') throw err;
    });
  }
}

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
  // GUARD(test: test/lib/terminal-shield.test.js::G21: a program that still runs when sfdt exits is ended with it): a program in a group of its own outlives sfdt unless sfdt ends it
  if (!endsWithProcess) {
    endsWithProcess = true;
    process.once('exit', endShieldedPrograms);
  }
  running.add(child);
  const forget = () => running.delete(child);
  Promise.resolve(child).then(forget, forget);
  return child;
}
