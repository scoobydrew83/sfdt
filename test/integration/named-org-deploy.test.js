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
import { spawnSync } from 'node:child_process';
import { createFakeSfProject, flagValue, NAMED_ORG, DEFAULT_ORG } from '../helpers/fake-sf.js';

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
  // sfdt's own default org is the OTHER org: on develop that is where the script deployed.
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
    // What the script was told, and what it would have fallen back to.
    expect(deploys[0].env.SFDT_TARGET_ORG).toBe(NAMED_ORG);
    expect(deploys[0].env.SFDT_DEFAULT_ORG).toBe(DEFAULT_ORG);
    expect(orgCalls().filter((c) => c.endsWith(DEFAULT_ORG))).toEqual([]);
    expect(res.stdout).toContain(`Target org: ${NAMED_ORG}`);
  });

  it('U003: the standard manifest deploy goes to the org named with --org, not to defaultOrg', () => {
    project.initGit(); // the manifest flow archives and tags through git
    const res = project.sfdt(['deploy', '--skip-preflight', '--org', NAMED_ORG], {
      env: { SFDT_TEST_LEVEL: 'NoTestRun' },
    });
    expect(res.status, res.stderr + res.stdout).toBe(0);

    const deploys = calls('project:deploy:start');
    expect(deploys).toHaveLength(1);
    expect(flagValue(deploys[0].argv, '--target-org')).toBe(NAMED_ORG);
    expect(flagValue(deploys[0].argv, '--manifest')).toMatch(/rl-1\.0\.0-package\.xml$/);
    expect(deploys[0].env.SFDT_TARGET_ORG).toBe(NAMED_ORG);
    // Production detection and everything else of the run also asked the named org.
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
  // Menu choice 3 (quick deploy only), a validation job id, then "y" to the "Are you sure?" prompt.
  // After the deploy the script goes on to post-deployment prompts and runs out of input there;
  // these tests read what happened up to the deploy.
  const INPUT = '3\n0Af000000000000AAA\ny';
  const runInteractive = (env) =>
    project.script('core/deployment-assistant.sh', {
      env: { SFDT_NON_INTERACTIVE: 'false', SFDT_DEFAULT_ORG: DEFAULT_ORG, ...env },
      input: INPUT,
    });

  it('U003: with an org from --org it does not ask for one and deploys to that org', () => {
    const res = runInteractive({ SFDT_TARGET_ORG: NAMED_ORG });
    const out = res.stdout + res.stderr;

    // It never built the org menu …
    expect(calls('org:list')).toHaveLength(0);
    expect(out).not.toContain('Select target org');
    expect(out).not.toContain('Enter target org alias');
    // … it checked and used the named org.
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
