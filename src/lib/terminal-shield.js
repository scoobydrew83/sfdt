import { AsyncLocalStorage } from 'node:async_hooks';

const shield = new AsyncLocalStorage();
const running = new Set();
let endsWithProcess = false;
let outlivesWriteErrors = false;

export const awayFromTerminalSignals = (fn) => shield.run(true, fn);

export function outliveWriteErrors() {
  if (outlivesWriteErrors) return;
  outlivesWriteErrors = true;
  let stdoutLost = false;
  // GUARD(test: test/lib/apex-capture-cli.test.js::G21: with stderr closed from the start the command runs, the flag is deleted, the log is saved and the exit code is the command's): Node passes over the first write of console.error that fails and ends the process at the second, because nobody listens for the error of the stream
  process.stderr.on('error', () => {});
  // GUARD(test: test/lib/apex-capture-cli.test.js::G21: --json to a closed pipe: the flag is deleted, the log is saved, stderr says that stdout could not be written): the envelope is the only thing sfdt writes to stdout, and one that nobody got must not end with 0
  process.stdout.on('error', (err) => {
    stdoutLost = true;
    console.error(`sfdt could not write to stdout: ${err.message}`);
  });
  process.once('exit', () => {
    if (stdoutLost) process.exitCode ||= 1;
  });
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
