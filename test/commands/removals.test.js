/**
 * N12-R: features removed after their notices shipped in 0.29.0.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { spawnSync } from 'child_process';
import { Command } from 'commander';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/script-runner.js', () => ({ runScript: vi.fn() }));
vi.mock('../../src/lib/apexguru-runner.js', () => ({
  runApexGuruCheck: vi.fn().mockResolvedValue({ status: 'skipped', summary: 'x', findings: [] }),
  persistApexGuruSnapshot: vi.fn(),
}));
vi.mock('../../src/lib/smart-deploy.js', async (importActual) => ({
  ...(await importActual()),
  prepareSmartDeploy: vi.fn(),
}));

import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { registerDeployCommand } from '../../src/commands/deploy.js';
import { registerTestCommand } from '../../src/commands/test.js';
import { registerQualityCommand } from '../../src/commands/quality.js';
import { TOOLS } from '../../src/lib/mcp-server.js';
import { createCli } from '../../src/cli.js';
import { completionScript, SHELLS } from '../../src/lib/completion.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const exists = (rel) => fs.existsSync(path.join(root, rel));

/** Every file under `dir` (relative to the package root), recursively. */
function files(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    return e.isDirectory() ? files(rel) : [rel];
  });
}

/** Files that run or describe what ships, naming any of `needles`. */
function mentions(dirs, needles) {
  return dirs
    .flatMap(files)
    .filter((f) => needles.some((n) => fs.readFileSync(path.join(root, f), 'utf8').includes(n)));
}

const longFlags = (name) => createCli().commands.find((c) => c.name() === name).options.map((o) => o.long);

let tmp;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-removals-'));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Run the real CLI in an empty directory. */
function sfdt(...args) {
  const env = { ...process.env };
  delete env.SFDX_AUTH_URL;
  delete env.SFDT_DRY_RUN;
  return spawnSync(process.execPath, [path.join(root, 'bin', 'sfdt.js'), ...args], {
    cwd: tmp,
    encoding: 'utf8',
    env,
    timeout: 60_000,
  });
}

function expectUnknownOption(command, flag) {
  const res = sfdt(command, flag);
  expect(res.status, `${command} ${flag}`).not.toBe(0);
  expect(res.stderr, `${command} ${flag}`).toContain(`unknown option '${flag}'`);
}

describe('removed: sfdt deploy --managed', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.exitCode = undefined;
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {} });
    runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
  });

  const program = () => {
    const p = new Command();
    p.exitOverride();
    registerDeployCommand(p);
    return p;
  };

  it('V01: the CLI refuses --managed as an unknown option', { timeout: 60_000 }, () => {
    expectUnknownOption('deploy', '--managed');
  });

  it('V01: help and shell completion do not offer --managed', () => {
    expect(longFlags('deploy')).not.toContain('--managed');
    for (const shell of SHELLS) expect(completionScript(shell, createCli()), shell).not.toContain('managed');
  });

  it('V01: the deployment manager script is gone and nothing names it', () => {
    expect(exists('scripts/core/deploy-manager.sh')).toBe(false);
    expect(mentions(['src', 'scripts', 'skills', 'agent-plugin/hooks'], ['deploy-manager', "'--managed'"])).toEqual([]);
  });

  it('V01: plain sfdt deploy still runs the deployment assistant after preflight', async () => {
    await program().parseAsync(['node', 'sfdt', 'deploy']);
    expect(runScript.mock.calls.map((c) => c[0])).toEqual(['ops/preflight.sh', 'core/deployment-assistant.sh']);
    expect(process.exitCode).toBeUndefined();
  });

  it('V01: sfdt deploy --smart still takes the delta path and runs no deploy script', async () => {
    prepareSmartDeploy.mockResolvedValue({ addCount: 0, delCount: 0, removed: [], unknown: [], tests: [] });
    await program().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight']);
    expect(prepareSmartDeploy).toHaveBeenCalledTimes(1);
    expect(runScript).not.toHaveBeenCalled();
  }, 30_000);
});

describe('removed: the legacy test runner, test analyzer and test stubs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = undefined;
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {} });
    runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
  });

  const scripts = async (register, ...argv) => {
    const p = new Command();
    p.exitOverride();
    register(p);
    await p.parseAsync(['node', 'sfdt', ...argv]);
    return runScript.mock.calls.map((c) => c[0]);
  };

  const REMOVED = [
    ['test', '--legacy'],
    ['test', '--analyze'],
    ['quality', '--tests'],
    ['quality', '--generate-stubs'],
    ['quality', '--dry-run'],
  ];

  it.each(REMOVED)('V08: the CLI refuses sfdt %s %s as an unknown option', { timeout: 60_000 }, (command, flag) => {
    expectUnknownOption(command, flag);
  });

  it('V08: help and shell completion do not offer the removed flags', () => {
    for (const [command, flag] of REMOVED) expect(longFlags(command), `${command} ${flag}`).not.toContain(flag);
    for (const shell of SHELLS) {
      const script = completionScript(shell, createCli());
      for (const word of ['--legacy', '--analyze', '--generate-stubs']) expect(script, `${shell} ${word}`).not.toContain(word);
    }
  });

  it('V08: the sfdt_quality schema, description and examples do not name stubs or test quality', () => {
    const tool = TOOLS.find((t) => t.name === 'sfdt_quality');
    expect(Object.keys(tool.inputSchema.properties)).not.toContain('generateStubs');
    expect(JSON.stringify(tool)).not.toMatch(/stub|test[- ]quality/i);
  });

  it('V08: the three scripts are gone and nothing calls them', () => {
    const gone = ['scripts/core/run-tests.sh', 'scripts/quality/test-analyzer.sh', 'scripts/quality/generate-test-stubs.sh'];
    for (const rel of gone) expect(exists(rel), rel).toBe(false);
    const names = ['run-tests.sh', 'test-analyzer', 'generate-test-stubs'];
    expect(mentions(['src', 'scripts', 'skills', 'agent-plugin/hooks', 'gui/src', 'vscode/src'], names)).toEqual([]);
  });

  it('V08: the enhanced runner menu no longer offers the test analysis', () => {
    const src = fs.readFileSync(path.join(root, 'scripts/core/enhanced-test-runner.sh'), 'utf8');
    expect(src).not.toMatch(/quality analy/i);
  });

  it('the enhanced runner offers no menu entry that does nothing', () => {
    const src = fs.readFileSync(path.join(root, 'scripts/core/enhanced-test-runner.sh'), 'utf8');
    const offered = [...src.matchAll(/^ +echo "(\d)\. /gm)].map((m) => m[1]);
    const handled = [...src.matchAll(/^ {4}(\d)(?:\|"")?\) +(run_parallel_tests|rm) /gm)].map((m) => m[1]);
    expect(offered).toEqual(['1', '2', '5']);
    expect(handled).toEqual(offered);
  });

  it('V08: the sf-test skill no longer tells an agent to run sfdt test --analyze', () => {
    expect(fs.readFileSync(path.join(root, 'skills/sf-test/SKILL.md'), 'utf8')).not.toContain('--analyze');
  });

  it('V08: no bundled skill names a removed flag', () => {
    const removed = /--(managed|legacy|analyze|generate-stubs)(?![\w-])|sfdt quality\b.*--(tests|dry-run)(?![\w-])/;
    const hits = files('skills').flatMap((f) =>
      fs
        .readFileSync(path.join(root, f), 'utf8')
        .split('\n')
        .flatMap((line, i) => (removed.test(line) ? [`${f}:${i + 1}`] : [])),
    );
    expect(hits).toEqual([]);
  });

  it('V08: sfdt test still runs the enhanced runner alone', async () => {
    expect(await scripts(registerTestCommand, 'test')).toEqual(['core/enhanced-test-runner.sh']);
  });

  it.each([[[]], [['--all']]])('V08: sfdt quality %j still runs the code analyzer alone', async (flags) => {
    expect(await scripts(registerQualityCommand, 'quality', ...flags)).toEqual(['quality/code-analyzer.sh']);
  });
});
