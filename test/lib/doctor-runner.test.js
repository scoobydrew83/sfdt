import { describe, it, expect, vi, beforeEach } from 'vitest';

const isToolAvailableSpy = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/tool-check.js', () => ({ isToolAvailable: isToolAvailableSpy }));

const execaSpy = vi.hoisted(() => vi.fn());
vi.mock('execa', () => ({ execa: execaSpy }));

const pathExistsSpy = vi.hoisted(() => vi.fn());
const getConfigDirSpy = vi.hoisted(() => vi.fn());
const validateConfigSpy = vi.hoisted(() => vi.fn());
const loadConfigSpy = vi.hoisted(() => vi.fn());
const isAiAvailableSpy = vi.hoisted(() => vi.fn());

vi.mock('fs-extra', () => ({ default: { pathExists: pathExistsSpy } }));
vi.mock('../../src/lib/config.js', () => ({
  getConfigDir: getConfigDirSpy,
  validateConfig: validateConfigSpy,
  loadConfig: loadConfigSpy,
}));
vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: isAiAvailableSpy,
  aiUnavailableMessage: () => 'Claude Code CLI not installed',
}));

const checkOrgInfoSpy = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/monitor-runner.js', () => ({ checkOrgInfo: checkOrgInfoSpy }));

import fs from 'node:fs';
import {
  checkSf,
  checkNode,
  checkGit,
  checkConfig,
  checkAi,
  checkOrg,
  runCoreDoctor,
  checkSfCapabilities,
  checkSfNodeFloor,
} from '../../src/lib/doctor-runner.js';

// Captured from the installed Salesforce CLI 2.161.16 (`sf commands --json`, `sf plugins --json`),
// reduced to the fields doctor reads (command ids; plugin name/version/type). No org data in them.
const fixture = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}.json`, import.meta.url), 'utf8'));
const jsonOut = (value) => ({ exitCode: 0, stdout: JSON.stringify(value) });

/** Route the two probes: `sf commands --json` and `sf plugins --json`. */
function mockSfProbes({ commands = fixture('commands'), plugins = fixture('plugins') } = {}) {
  execaSpy.mockImplementation(async (bin, args) => {
    if (bin === 'sf' && args[0] === 'commands') return typeof commands === 'function' ? commands() : jsonOut(commands);
    if (bin === 'sf' && args[0] === 'plugins') return typeof plugins === 'function' ? plugins() : jsonOut(plugins);
    return { exitCode: 0, stdout: '' };
  });
}


beforeEach(() => vi.resetAllMocks());

describe('checkSf', () => {
  it('ok when sf is present', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: true, version: '@salesforce/cli/2.100.0' });
    const r = await checkSf();
    expect(r.name).toBe('sf CLI');
    expect(r.status).toBe('ok');
    expect(r.detail).toContain('2.100.0');
  });
  it('warn when present but version is unparseable', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: true, version: null });
    expect((await checkSf()).status).toBe('warn');
  });
  it('fail when sf is absent', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: false, version: null });
    const r = await checkSf();
    expect(r.status).toBe('fail');
    expect(r.detail).toMatch(/not found|install/i);
  });
});

describe('checkNode', () => {
  it('ok when the running node satisfies the engines floor', async () => {
    // The test process runs node >=22.19.0 (repo engines), so this is ok here.
    expect((await checkNode()).status).toBe('ok');
  });
  it('ok for an explicit version at/above the floor', async () => {
    expect((await checkNode('22.19.0')).status).toBe('ok');
    expect((await checkNode('24.0.0')).status).toBe('ok');
  });
  it('X1-node: ok at 22.19.0, the floor a dependency of the Salesforce deploy library sets', async () => {
    const r = await checkNode('22.19.0');
    expect(r.status).toBe('ok');
    expect(r.detail).toContain('>=22.19.0');
  });
  it('X1-node: warns below 22.19.0, including the old 22.15 floor', async () => {
    for (const v of ['22.18.9', '22.15.0']) {
      const r = await checkNode(v);
      expect(r.status).toBe('warn');
      expect(r.detail).toMatch(/below the supported floor >=22\.19\.0/);
    }
  });
  it('X1-node: the doctor floor is the engines.node floor of package.json', async () => {
    const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'));
    const floor = pkg.engines.node.match(/>=\s*(\d+\.\d+\.\d+)/)[1];
    expect((await checkNode(floor)).detail).toContain(`>=${floor}`);
  });
  it('warn when the node version is below the floor', async () => {
    const r = await checkNode('18.20.0');
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/below the supported floor/);
  });
  it('warn (not silently ok) when a version segment is unparseable', async () => {
    // Guards the NaN fall-through: "22.x.0" must not be treated as satisfying.
    expect((await checkNode('22.x.0')).status).toBe('warn');
  });
});

describe('checkGit', () => {
  it('ok when git is present and inside a repo', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: true, version: 'git version 2.44' });
    execaSpy.mockResolvedValue({ exitCode: 0, stdout: 'true', stderr: '' });
    expect((await checkGit()).status).toBe('ok');
  });
  it('warn when git is present but not inside a repo', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: true, version: 'git version 2.44' });
    execaSpy.mockResolvedValue({ exitCode: 128, stdout: '', stderr: 'not a git repository' });
    expect((await checkGit()).status).toBe('warn');
  });
  it('fail when git is absent', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: false, version: null });
    expect((await checkGit()).status).toBe('fail');
  });
});

describe('checkConfig', () => {
  it('warn when no .sfdt/ project is found', async () => {
    getConfigDirSpy.mockImplementation(() => { throw new Error('no project'); });
    const r = await checkConfig(null, new Error('no project'));
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/sfdt init/);
  });
  it('warn when config.json is absent (not initialized)', async () => {
    getConfigDirSpy.mockReturnValue('/proj/.sfdt');
    pathExistsSpy.mockResolvedValue(false);
    expect((await checkConfig(null, new Error('not found'))).status).toBe('warn');
  });
  it('fail when config.json exists but failed to load', async () => {
    getConfigDirSpy.mockReturnValue('/proj/.sfdt');
    pathExistsSpy.mockResolvedValue(true);
    const r = await checkConfig(null, new Error('Failed to parse config.json'));
    expect(r.status).toBe('fail');
  });
  it('fail when config loaded but is schema-invalid', async () => {
    getConfigDirSpy.mockReturnValue('/proj/.sfdt');
    pathExistsSpy.mockResolvedValue(true);
    validateConfigSpy.mockImplementation(() => { throw new Error('unknown key "foo"'); });
    expect((await checkConfig({ any: 'thing' }, null)).status).toBe('fail');
  });
  it('ok when config is present and valid', async () => {
    getConfigDirSpy.mockReturnValue('/proj/.sfdt');
    pathExistsSpy.mockResolvedValue(true);
    validateConfigSpy.mockReturnValue(undefined);
    expect((await checkConfig({ any: 'thing' }, null)).status).toBe('ok');
  });
});

describe('checkAi', () => {
  it('warn when AI features are disabled', async () => {
    const r = await checkAi({ features: { ai: false } });
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/disabled/i);
  });
  it('warn when config is unavailable', async () => {
    expect((await checkAi(null)).status).toBe('warn');
  });
  it('ok when AI is enabled and the provider is available', async () => {
    isAiAvailableSpy.mockResolvedValue(true);
    expect((await checkAi({ features: { ai: true } })).status).toBe('ok');
  });
  it('warn with the provider message when AI is enabled but unavailable', async () => {
    isAiAvailableSpy.mockResolvedValue(false);
    const r = await checkAi({ features: { ai: true } });
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/not installed/);
  });
});

describe('checkOrg', () => {
  it('warn when no org alias is available', async () => {
    const r = await checkOrg(undefined, 1000);
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/no default org|--org/i);
  });
  it('ok when checkOrgInfo reports ok', async () => {
    checkOrgInfoSpy.mockResolvedValue({ status: 'ok', summary: 'Production on NA123' });
    const r = await checkOrg('myOrg', 1000);
    expect(r.status).toBe('ok');
    expect(r.detail).toContain('NA123');
  });
  it('gives checkOrgInfo half the budget so its two sequential sf calls total <= timeoutMs', async () => {
    // checkOrgInfo runs query + detectOrgRelease back-to-back, each bounded by the timeout it
    // receives; halving keeps the combined wall-clock within timeoutMs and prevents an orphaned
    // subprocess from lingering after doctor prints (bin/sfdt.js never calls process.exit()).
    checkOrgInfoSpy.mockResolvedValue({ status: 'ok', summary: 'Production on NA123' });
    await checkOrg('myOrg', 1234);
    expect(checkOrgInfoSpy).toHaveBeenCalledWith('myOrg', { timeoutMs: 617 });
  });
  it('downgrades a checkOrgInfo error to warn (never fail)', async () => {
    checkOrgInfoSpy.mockResolvedValue({ status: 'error', summary: 'No authorized org' });
    expect((await checkOrg('myOrg', 1000)).status).toBe('warn');
  });
  it('warn on timeout when checkOrgInfo hangs', async () => {
    checkOrgInfoSpy.mockImplementation(() => new Promise(() => {})); // never resolves
    const r = await checkOrg('myOrg', 20);
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/timed out/i);
  });
  it('clears the timeout timer when checkOrgInfo resolves first (no dangling handle)', async () => {
    vi.useFakeTimers();
    try {
      checkOrgInfoSpy.mockResolvedValue({ status: 'ok', summary: 'Prod' });
      await checkOrg('myOrg', 5000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('runCoreDoctor', () => {
  it('returns seven results (sf absent skips the capability probe) and ok=false when any check fails', async () => {
    loadConfigSpy.mockResolvedValue({ defaultOrg: 'myOrg', features: { ai: false } });
    getConfigDirSpy.mockReturnValue('/proj/.sfdt');
    pathExistsSpy.mockResolvedValue(true);
    validateConfigSpy.mockReturnValue(undefined);
    isToolAvailableSpy.mockResolvedValue({ available: false, version: null }); // sf+git fail
    execaSpy.mockResolvedValue({ exitCode: 0, stdout: 'true', stderr: '' });
    checkOrgInfoSpy.mockResolvedValue({ status: 'ok', summary: 'Prod' });

    const { results, ok } = await runCoreDoctor({ timeoutMs: 50 });
    expect(results).toHaveLength(7);
    expect(ok).toBe(false); // sf absent → fail
  });

  it('ok=true when nothing fails (warns allowed)', async () => {
    loadConfigSpy.mockResolvedValue({ defaultOrg: 'myOrg', features: { ai: false } });
    getConfigDirSpy.mockReturnValue('/proj/.sfdt');
    pathExistsSpy.mockResolvedValue(true);
    validateConfigSpy.mockReturnValue(undefined);
    isToolAvailableSpy.mockResolvedValue({ available: true, version: 'x/1.2.3' });
    execaSpy.mockResolvedValue({ exitCode: 0, stdout: 'true', stderr: '' });
    checkOrgInfoSpy.mockResolvedValue({ status: 'ok', summary: 'Prod' });

    const { ok } = await runCoreDoctor({ timeoutMs: 50 });
    expect(ok).toBe(true);
  });
});

describe('sf capability probe', () => {
  it('U183: reports ok for each capability the installed sf 2.161.16 provides', async () => {
    mockSfProbes();
    const results = await checkSfCapabilities();
    const byName = Object.fromEntries(results.map((r) => [r.name, r]));
    expect(byName['sf: org auth show-access-token'].status).toBe('ok');
    expect(byName['sf: agent test run'].status).toBe('ok');
    // Code Analyzer ships as a just-in-time plugin in 2.161.16 (installs on first use): not a warning.
    expect(byName['sf: Code Analyzer v5'].status).toBe('ok');
    expect(byName['sf: Code Analyzer v5'].detail).toMatch(/5\.17\.0/);
  });

  it('U183: warns with the fix when `sf org auth show-access-token` is missing', async () => {
    mockSfProbes({ commands: fixture('commands').filter((c) => c.id !== 'org:auth:show-access-token') });
    const r = (await checkSfCapabilities()).find((x) => x.name === 'sf: org auth show-access-token');
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/sf update|npm install --global @salesforce\/cli/);
  });

  it('U183: warns with the fix when `sf agent test run` is missing', async () => {
    mockSfProbes({ commands: fixture('commands').filter((c) => c.id !== 'agent:test:run') });
    const r = (await checkSfCapabilities()).find((x) => x.name === 'sf: agent test run');
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/sf update|npm install --global @salesforce\/cli/);
  });

  it('U183: warns to install Code Analyzer v5 when the plugin is absent', async () => {
    mockSfProbes({ plugins: fixture('plugins').filter((p) => !/code-analyzer/.test(p.name)) });
    const r = (await checkSfCapabilities()).find((x) => x.name === 'sf: Code Analyzer v5');
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('sf plugins install code-analyzer');
  });

  it('U183: warns when only the legacy v4 scanner is installed', async () => {
    mockSfProbes({
      plugins: [
        ...fixture('plugins').filter((p) => !/code-analyzer/.test(p.name)),
        { name: '@salesforce/sfdx-scanner', version: '4.12.0', type: 'user' },
      ],
    });
    const r = (await checkSfCapabilities()).find((x) => x.name === 'sf: Code Analyzer v5');
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('sf plugins install code-analyzer');
  });

  it('U183: a capability probe never fails the run (warn at worst)', async () => {
    mockSfProbes({ commands: [], plugins: [] });
    const results = await checkSfCapabilities();
    expect(results.every((r) => r.status !== 'fail')).toBe(true);
  });

  it('U183: runCoreDoctor includes the capability results when sf is present', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: true, version: '@salesforce/cli/2.161.16' });
    execaSpy.mockImplementation(async (bin, args) => {
      if (args?.[0] === 'commands') return jsonOut(fixture('commands'));
      if (args?.[0] === 'plugins') return jsonOut(fixture('plugins'));
      return { exitCode: 0, stdout: '' };
    });
    loadConfigSpy.mockResolvedValue({ features: {} });
    getConfigDirSpy.mockImplementation(() => {
      throw new Error('none');
    });
    checkOrgInfoSpy.mockResolvedValue({ status: 'ok', summary: 'x' });
    const { results } = await runCoreDoctor();
    expect(results.map((r) => r.name)).toEqual(
      expect.arrayContaining(['sf: org auth show-access-token', 'sf: agent test run', 'sf: Code Analyzer v5']),
    );
  });

  it('U183: runCoreDoctor skips the probe when sf is absent', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: false, version: null });
    execaSpy.mockResolvedValue({ exitCode: 0, stdout: '' });
    loadConfigSpy.mockResolvedValue({ features: {} });
    getConfigDirSpy.mockImplementation(() => {
      throw new Error('none');
    });
    const { results } = await runCoreDoctor();
    expect(results.some((r) => r.name.startsWith('sf: '))).toBe(false);
  });

  it('U183: the sf listings use the timeoutMs given to runCoreDoctor, 5000 by default', async () => {
    const seen = [];
    const setup = () => {
      seen.length = 0;
      isToolAvailableSpy.mockResolvedValue({ available: true, version: '@salesforce/cli/2.161.16' });
      execaSpy.mockImplementation(async (bin, args, opts) => {
        if (args?.[0] === 'commands' || args?.[0] === 'plugins') {
          seen.push([args[0], opts?.timeout]);
          return jsonOut(fixture(args[0]));
        }
        return { exitCode: 0, stdout: '' };
      });
      loadConfigSpy.mockResolvedValue({ features: {} });
      getConfigDirSpy.mockImplementation(() => {
        throw new Error('none');
      });
    };
    setup();
    await runCoreDoctor({ timeoutMs: 1234 });
    expect(seen.sort()).toEqual([['commands', 1234], ['plugins', 1234]]);
    setup();
    await runCoreDoctor();
    expect(seen.sort()).toEqual([['commands', 5000], ['plugins', 5000]]);
    setup();
    await checkSfCapabilities();
    expect(seen.every(([, t]) => t === 5000)).toBe(true);
  });

  it('U183: a listing that times out is reported as a timeout, still a warning pointing to `sf doctor`', async () => {
    mockSfProbes({ commands: () => ({ exitCode: undefined, timedOut: true, stdout: '' }) });
    const results = await checkSfCapabilities(1000);
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('warn');
    expect(results[0].detail).toMatch(/timed out after 1000ms/);
    expect(results[0].detail).toContain('sf doctor');
  });

  // A listing whose child never settles (a wrapper whose own child outlives the kill signal, or a
  // process that ignores SIGTERM): the probe must still deliver its result by timeoutMs.
  const withinMs = (promise, ms) =>
    Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('__still_pending__'), ms))]);
  const neverSettles = () => new Promise(() => {});

  it('U183: the probe resolves by timeoutMs with the timeout warning when the listing never settles', async () => {
    mockSfProbes({ commands: neverSettles, plugins: neverSettles });
    const results = await withinMs(checkSfCapabilities(50), 1000);
    expect(results).not.toBe('__still_pending__');
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('warn');
    expect(results[0].detail).toMatch(/timed out after 50ms/);
    expect(results[0].detail).toContain('sf doctor');
  });

  it('U183: runCoreDoctor resolves by timeoutMs with the timeout warning when the listing never settles', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: true, version: '@salesforce/cli/2.161.16' });
    mockSfProbes({ commands: neverSettles });
    loadConfigSpy.mockResolvedValue({ features: {} });
    getConfigDirSpy.mockImplementation(() => {
      throw new Error('none');
    });
    const out = await withinMs(runCoreDoctor({ timeoutMs: 50 }), 1000);
    expect(out).not.toBe('__still_pending__');
    const probe = out.results.find((r) => r.name === 'sf capabilities');
    expect(probe.status).toBe('warn');
    expect(probe.detail).toMatch(/timed out after 50ms/);
    expect(probe.detail).toContain('sf doctor');
    expect(out.ok).toBe(true);
  });

  it('U184: points to `sf doctor` when the capability listing fails', async () => {
    mockSfProbes({ commands: () => ({ exitCode: 2, stdout: '', stderr: 'boom' }) });
    const results = await checkSfCapabilities();
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('warn');
    expect(results[0].detail).toContain('sf doctor');
  });

  it('U184: points to `sf doctor` when the listing is not JSON', async () => {
    mockSfProbes({ plugins: () => ({ exitCode: 0, stdout: 'not json' }) });
    const results = await checkSfCapabilities();
    expect(results[0].detail).toContain('sf doctor');
  });

  it('U184: points to `sf doctor` when sf is present but its version is unparseable', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: true, version: null });
    expect((await checkSf()).detail).toContain('sf doctor');
  });

  it('U184: points to `sf doctor` when the capability probe throws', async () => {
    execaSpy.mockRejectedValue(new Error('spawn failed'));
    const results = await checkSfCapabilities();
    expect(results[0].status).toBe('warn');
    expect(results[0].detail).toContain('sf doctor');
  });
});

describe('Node.js against the Salesforce CLI floor', () => {
  it('N10-a: warns on 22.19, at the sfdt floor but below the 22.20 floor of Salesforce CLI 2.162.7', async () => {
    for (const v of ['22.19.0', '22.19.9']) {
      const r = await checkSfNodeFloor(v);
      expect(r.status).toBe('warn');
      expect(r.detail).toContain('22.20');
    }
  });
  it('N10-a: a version outside the supported range but not below it is not called below', async () => {
    const r = await checkSfNodeFloor('23.5.0');
    expect(r.status).toBe('warn');
    expect(r.detail).not.toMatch(/below/);
    expect(r.detail).toMatch(/outside the Salesforce CLI's supported range/);
    expect(r.detail).toContain('22.20');
  });
  it('N10-a: warns on the 24 line below 24.5', async () => {
    const r = await checkSfNodeFloor('24.4.9');
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('24.5');
  });
  it('N10-a: ok at or above the Salesforce CLI floor', async () => {
    for (const v of ['22.20.0', '22.23.5', '24.5.0', '24.9.1', '25.0.0', 'v22.20.0']) {
      expect((await checkSfNodeFloor(v)).status).toBe('ok');
    }
  });
  it('N10-a: warns below Node 22', async () => {
    expect((await checkSfNodeFloor('20.19.0')).status).toBe('warn');
  });
  it('N10-a: runCoreDoctor includes the comparison and it never fails the run', async () => {
    isToolAvailableSpy.mockResolvedValue({ available: false, version: null });
    loadConfigSpy.mockResolvedValue({ features: {} });
    getConfigDirSpy.mockImplementation(() => {
      throw new Error('none');
    });
    const { results } = await runCoreDoctor();
    const r = results.find((x) => x.name === 'node (Salesforce CLI floor)');
    expect(r).toBeDefined();
    expect(r.status).not.toBe('fail');
  });
});
