import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  self: '#!/bin/sh\necho "$@" >> "$STUB_LOG"\nexec node -e "setInterval(() => {}, 1000)"\n',
  child: '#!/bin/sh\necho "$@" >> "$STUB_LOG"\nsleep 20\n',
};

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
  fs.rmSync(bin, { recursive: true, force: true });
});

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-guard-hang-'));
  process.env.STUB_LOG = path.join(tmp, 'sf.log');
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
});
