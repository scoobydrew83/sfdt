/**
 * `sfdt deploy --org` deploys to the org named on the command line.
 *
 * The real CLI and the real scripts/core/deployment-assistant.sh run in a
 * throwaway project whose sfdt default org (`defaultOrg` of .sfdt/config.json)
 * and Salesforce CLI default org are both `default-org`, while the command
 * names `named-org`. A fake `sf` on PATH records every call
 * (test/helpers/fake-sf.js).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { SFDT_BIN, createFakeSfProject, flagValue, NAMED_ORG, DEFAULT_ORG } from '../helpers/fake-sf.js';

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const PACKAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types><members>Alpha</members><name>ApexClass</name></types>
  <version>68.0</version>
</Package>
`;

let project;
const calls = (id) => project.calls().filter((c) => c.command === id);
/** Every recorded sf call that addresses an org, as "<command> → <org>". */
const orgCalls = () => project.calls().filter((c) => c.org).map((c) => `${c.command} → ${c.org}`);

beforeEach(() => {
  project = createFakeSfProject({ sfdtDefaultOrg: DEFAULT_ORG });
  fs.mkdirSync(path.join(project.dir, 'manifest', 'release'), { recursive: true });
  fs.writeFileSync(path.join(project.dir, 'manifest', 'release', 'rl-1.0.0-package.xml'), PACKAGE_XML);
});
afterEach(() => project?.cleanup());

suite('sfdt deploy --org', () => {
  it('U003: the --source-dir deploy goes to the org named with --org, not to defaultOrg', () => {
    const res = project.sfdt(['deploy', '--skip-preflight', '--org', NAMED_ORG, '--source-dir', 'force-app']);
    expect(res.status, res.stderr + res.stdout).toBe(0);

    const deploys = calls('project:deploy:start');
    expect(deploys).toHaveLength(1);
    expect(flagValue(deploys[0].argv, '--target-org')).toBe(NAMED_ORG);
    expect(flagValue(deploys[0].argv, '--source-dir')).toBe('force-app');
    expect(deploys[0].env.SFDT_TARGET_ORG).toBe(NAMED_ORG);
    expect(deploys[0].env.SFDT_DEFAULT_ORG).toBe(DEFAULT_ORG);
    expect(orgCalls().filter((c) => c.endsWith(DEFAULT_ORG))).toEqual([]);
    expect(res.stdout).toContain(`Target org: ${NAMED_ORG}`);
  });

  it('U003: the standard manifest deploy goes to the org named with --org, not to defaultOrg', () => {
    project.initGit();
    const res = project.sfdt(['deploy', '--skip-preflight', '--org', NAMED_ORG], {
      env: { SFDT_TEST_LEVEL: 'NoTestRun' },
    });
    expect(res.status, res.stderr + res.stdout).toBe(0);

    const deploys = calls('project:deploy:start');
    expect(deploys).toHaveLength(1);
    expect(flagValue(deploys[0].argv, '--target-org')).toBe(NAMED_ORG);
    expect(flagValue(deploys[0].argv, '--manifest')).toMatch(/rl-1\.0\.0-package\.xml$/);
    expect(deploys[0].env.SFDT_TARGET_ORG).toBe(NAMED_ORG);
    expect(orgCalls().length).toBeGreaterThan(1);
    expect(orgCalls().filter((c) => !c.endsWith(NAMED_ORG))).toEqual([]);
  });

  it('U003: --org wins over an exported SFDT_TARGET_ORG', () => {
    const res = project.sfdt(['deploy', '--skip-preflight', '--org', NAMED_ORG, '--source-dir', 'force-app'], {
      env: { SFDT_TARGET_ORG: DEFAULT_ORG },
    });
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(calls('project:deploy:start').map((c) => flagValue(c.argv, '--target-org'))).toEqual([NAMED_ORG]);
  });

  describe('#188: the history entry of a deploy in the terminal', () => {
    const entries = () => {
      const dir = path.join(project.dir, 'logs', 'deploy-results');
      return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) : [];
    };

    it('holds what sf printed when the deploy failed, and sfdt explain reads it', () => {
      project.setState({ deployFailure: 'Component Failures [1]\nVariable does not exist: Foo' });
      const res = project.sfdt(['deploy', '--skip-preflight', '--source-dir', 'force-app']);
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('Variable does not exist: Foo');
      expect(res.stdout).toContain('Error occurred in deployment script');
      expect(entries()).toMatchObject([{ exitCode: 1, org: DEFAULT_ORG, rawOutput: 'Component Failures [1]\nVariable does not exist: Foo' }]);
      expect(project.sfdt(['explain']).stdout).toMatch(/latest deploy-history entry[\s\S]*Foo/);
    });

    it('holds what sf printed when the deploy worked', () => {
      expect(project.sfdt(['deploy', '--skip-preflight', '--source-dir', 'force-app']).status).toBe(0);
      expect(entries()).toMatchObject([{ exitCode: 0, rawOutput: expect.stringContaining('Status: Succeeded') }]);
    });

    const interruptDeploy = async (command, args) => {
      const tmp = path.join(project.root, 'tmp');
      fs.mkdirSync(tmp);
      const child = spawn(command, args, {
        cwd: project.dir, env: { ...project.env(), TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
      });
      const ended = new Promise((resolve) => child.on('close', (_code, signal) => resolve(signal)));
      let shown = '';
      child.stderr.on('data', (text) => { shown += text; });
      child.stdout.on('data', (text) => {
        shown += text;
        if (String(text).includes('Deploying...')) process.kill(-child.pid, 'SIGINT');
      });
      const signal = await ended;
      expect(fs.readdirSync(tmp).filter((name) => name.startsWith('sfdt-deploy-'))).toEqual([]);
      return { signal, shown };
    };
    const DEPLOY = [SFDT_BIN, 'deploy', '--skip-preflight', '--source-dir', 'force-app'];

    it('is written when the deploy is interrupted, and the temporary file is gone', async () => {
      project.setState({ deployHangs: true });
      const { signal, shown } = await interruptDeploy(process.execPath, DEPLOY);
      expect(signal).toBe('SIGINT');
      expect(shown).toContain('Deployment interrupted');
      expect(entries()).toMatchObject([{ exitCode: 130, rawOutput: 'Deploying...' }]);
    });

    it('keeps what sf prints and returns after an interrupt', async () => {
      project.setState({ deployHangs: true, deployOnInterrupt: 'cleanup' });
      expect((await interruptDeploy(process.execPath, DEPLOY)).signal).toBe('SIGINT');
      expect(entries()).toMatchObject([{ exitCode: 130, rawOutput: 'Deploying...\ncleanup' }]);
    });

    it('an interrupted deploy stops the bash script around it', async () => {
      project.setState({ deployHangs: true });
      const line = [process.execPath, ...DEPLOY].map((part) => `'${part}'`).join(' ');
      expect((await interruptDeploy('bash', ['-c', `${line}; ${line}`])).signal).toBe('SIGINT');
      expect(calls('project:deploy:start')).toHaveLength(1);
    });

    it('without a file to copy to, the script still says where a deploy failed', () => {
      project.setState({ deployFailure: 'no' });
      const res = project.script('core/deployment-assistant.sh', {
        env: { SFDT_NON_INTERACTIVE: 'true', SFDT_TARGET_ORG: NAMED_ORG, SFDT_DEPLOY_SOURCE_DIR: 'force-app' },
      });
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('Error occurred in deployment script');
    });

    it('is not written when the script stopped before it deployed', () => {
      fs.rmSync(path.join(project.dir, 'manifest', 'release', 'rl-1.0.0-package.xml'));
      expect(project.sfdt(['deploy', '--skip-preflight']).status).not.toBe(0);
      expect(entries()).toEqual([]);
    });
  });

  it('without --org the deploy still goes to defaultOrg of the sfdt config', () => {
    const res = project.sfdt(['deploy', '--skip-preflight', '--source-dir', 'force-app']);
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(calls('project:deploy:start').map((c) => flagValue(c.argv, '--target-org'))).toEqual([DEFAULT_ORG]);
  });

  it('without --org an exported SFDT_TARGET_ORG still names the org', () => {
    const res = project.sfdt(['deploy', '--skip-preflight', '--source-dir', 'force-app'], {
      env: { SFDT_TARGET_ORG: NAMED_ORG },
    });
    expect(res.status, res.stderr + res.stdout).toBe(0);
    expect(calls('project:deploy:start').map((c) => flagValue(c.argv, '--target-org'))).toEqual([NAMED_ORG]);
  });
});

suite('deployment-assistant.sh, interactive', () => {
  const INPUT = '3\n0Af000000000000AAA\ny';
  const runInteractive = (env) =>
    project.script('core/deployment-assistant.sh', {
      env: { SFDT_NON_INTERACTIVE: 'false', SFDT_DEFAULT_ORG: DEFAULT_ORG, ...env },
      input: INPUT,
    });

  it('U003: with an org from --org it does not ask for one and deploys to that org', () => {
    const res = runInteractive({ SFDT_TARGET_ORG: NAMED_ORG });
    const out = res.stdout + res.stderr;

    expect(calls('org:list')).toHaveLength(0);
    expect(out).not.toContain('Select target org');
    expect(out).not.toContain('Enter target org alias');
    expect(out).toContain(`Connected to org: ${NAMED_ORG}`);
    expect(out).toContain(`You are about to deploy to: ${NAMED_ORG}`);
    const quick = calls('project:deploy:quick');
    expect(quick).toHaveLength(1);
    expect(flagValue(quick[0].argv, '--target-org')).toBe(NAMED_ORG);
    expect(flagValue(quick[0].argv, '--job-id')).toBe('0Af000000000000AAA');
    expect(orgCalls().filter((c) => !c.endsWith(NAMED_ORG))).toEqual([]);
  });

  it('U003: an org from --org that is not signed in stops the script before any deploy', () => {
    const res = runInteractive({ SFDT_TARGET_ORG: 'not-signed-in' });
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).toContain('Cannot connect to org: not-signed-in');
    expect(calls('project:deploy:quick')).toHaveLength(0);
  });

  it('without an org from --org it still asks which org to use', () => {
    const res = runInteractive({});
    expect(calls('org:list')).toHaveLength(1);
    expect(res.stdout + res.stderr).toContain('Select target org');
  });
});
