import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  checkOverwrites,
  runOverwriteGuard,
  recordDeploySync,
  DEFAULT_LIST_TIMEOUT_MS,
} from '../../src/lib/overwrite-guard.js';

/*
 * Real subprocesses, no execa mock: a stub `sf` on PATH whose
 * `org list metadata` never answers. The guard must give up after its
 * timeout, report the member as unverified, and never hang the deploy.
 *
 * Two stubs: one that blocks in its own process, and one that leaves a child
 * process holding stdout open (a wrapper script that does not `exec`), which
 * a plain subprocess timeout does not end.
 */

const HANGS = {
  self: '#!/bin/sh\necho "$@" >> "$STUB_LOG"\necho $$ >> "$STUB_PIDS"\nexec node -e "setInterval(() => {}, 1000)"\n',
  child: '#!/bin/sh\necho "$@" >> "$STUB_LOG"\necho $$ >> "$STUB_PIDS"\nsleep 20 &\necho $! >> "$STUB_PIDS"\nwait\n',
};

/** The stub's processes that still run (a killed one waiting to be reaped does not count). */
function running() {
  const pids = fs.readFileSync(process.env.STUB_PIDS, 'utf8').trim().split('\n').filter(Boolean);
  expect(pids.length).toBeGreaterThan(0);
  return pids.filter((pid) => {
    const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' });
    return stdout.trim() && !stdout.trim().startsWith('Z');
  });
}

let bin;
let tmp;
let savedPath;

beforeAll(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-guard-hang-bin-'));
  savedPath = process.env.PATH;
});

afterAll(() => {
  process.env.PATH = savedPath;
  delete process.env.STUB_LOG;
  delete process.env.STUB_PIDS;
  fs.rmSync(bin, { recursive: true, force: true });
});

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-guard-hang-'));
  process.env.STUB_LOG = path.join(tmp, 'sf.log');
  process.env.STUB_PIDS = path.join(tmp, 'pids');
});

afterEach(() => {
  process.env.PATH = savedPath;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function useStub(kind) {
  const dir = path.join(bin, kind);
  fs.mkdirSync(dir, { recursive: true });
  const sf = path.join(dir, 'sf');
  fs.writeFileSync(sf, HANGS[kind]);
  fs.chmodSync(sf, 0o755);
  process.env.PATH = `${dir}${path.delimiter}${savedPath}`;
}

const print = () => ({ info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn(), step: vi.fn() });
const prep = { additive: { ApexClass: ['AccountService'] }, destructive: {} };

describe('overwrite guard listing timeout', () => {
  it('G09: has a bounded default timeout for the listing call', () => {
    expect(DEFAULT_LIST_TIMEOUT_MS).toBeGreaterThan(0);
    expect(DEFAULT_LIST_TIMEOUT_MS).toBeLessThanOrEqual(5 * 60 * 1000);
  });

  for (const kind of Object.keys(HANGS)) {
    it(`G09: a listing that never returns times out and the member is unverified (stub: ${kind})`, async () => {
      useStub(kind);
      const started = Date.now();

      const report = await checkOverwrites({ org: 'uat', ...prep, cacheDir: path.join(tmp, 'cache'), timeoutMs: 400 });

      expect(Date.now() - started).toBeLessThan(8000);
      expect(report.unverified.map((m) => m.name)).toEqual(['AccountService']);
      expect(report.unverified[0].reason).toMatch(/did not answer within/i);
      expect(report.notInOrg).toHaveLength(0);
    }, 15000);
  }

  it('G09: a stuck listing stops a block-mode deploy and lets a warn-mode deploy go on, in both cases without hanging', async () => {
    useStub('child');
    const config = (mode) => ({ _configDir: tmp, deployment: { smart: { overwriteGuard: mode } } });

    const blocked = await runOverwriteGuard({ config: config('block'), org: 'uat', prep, options: {}, print: print(), listTimeoutMs: 400 });
    const warned = await runOverwriteGuard({ config: config('warn'), org: 'uat', prep, options: {}, print: print(), listTimeoutMs: 400 });

    expect(blocked.blocked).toBe(true);
    expect(warned.blocked).toBe(false);
    expect(warned.report.unverified[0].reason).toMatch(/did not answer within/i);
  }, 20000);

  it('G09: after one listing times out the remaining types are not queried', async () => {
    useStub('self');
    const many = { ApexClass: ['A'], ApexTrigger: ['B'], ApexPage: ['C'], ApexComponent: ['D'], Flow: ['E'], StaticResource: ['F'], PermissionSet: ['G'] };

    const report = await checkOverwrites({ org: 'uat', additive: many, destructive: {}, cacheDir: path.join(tmp, 'cache'), timeoutMs: 400 });

    const calls = fs.readFileSync(process.env.STUB_LOG, 'utf8').trim().split('\n');
    expect(calls.length).toBeLessThan(Object.keys(many).length);
    expect(report.unverified).toHaveLength(Object.keys(many).length);
    expect(report.unverified.some((m) => /earlier listing call timed out/i.test(m.reason))).toBe(true);
  }, 15000);

  it('G09: recording after a deploy is bounded too, and the member is kept as unverified', async () => {
    useStub('child');

    const res = await recordDeploySync({ config: { _configDir: tmp }, org: 'uat', prep, print: print(), listTimeoutMs: 400 });

    expect(res.failed).toBe(false);
    expect(res.unreadable).toBe(1);
  }, 15000);

  for (const kind of Object.keys(HANGS)) {
    it(`G09: a listing that times out leaves no process behind (stub: ${kind})`, async () => {
      useStub(kind);

      await checkOverwrites({ org: 'uat', ...prep, cacheDir: path.join(tmp, 'cache'), timeoutMs: 600 });

      await vi.waitFor(() => expect(running()).toEqual([]), { timeout: 3000, interval: 50 });
    }, 15000);
  }

  for (const [title, handler] of [
    ['', ''],
    [', also when a cleanup handler listens for the signal', "process.on('SIGINT', () => {}); "],
  ]) {
    it(`G09: interrupting sfdt while a listing runs stops the listing and the run${title}`, async () => {
      useStub('child');
      const guard = fileURLToPath(new URL('../../src/lib/overwrite-guard.js', import.meta.url));
      const wentOn = path.join(tmp, 'went-on');
      const script = `import { listOrgMembers } from ${JSON.stringify(guard)}; import fs from 'node:fs'; ${handler}
        await Promise.all([listOrgMembers('uat', 'ApexClass', null), listOrgMembers('uat', 'Flow', null)]);
        fs.writeFileSync(${JSON.stringify(wentOn)}, 'x');`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
      const ended = new Promise((resolve) => child.on('exit', (code, signal) => resolve(signal ?? code)));
      await vi.waitFor(() => expect(fs.readFileSync(process.env.STUB_PIDS, 'utf8').trim().split('\n')).toHaveLength(4), { timeout: 10000, interval: 50 });

      child.kill('SIGINT');

      expect(await ended).toBe(handler ? 130 : 'SIGINT');
      expect(fs.existsSync(wentOn)).toBe(false);
      await vi.waitFor(() => expect(running()).toEqual([]), { timeout: 3000, interval: 50 });
    }, 20000);
  }
});
