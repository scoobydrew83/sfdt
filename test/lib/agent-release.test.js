import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../src/lib/agent-release-source.js', () => ({ readAgentSource: vi.fn() }));
vi.mock('../../src/lib/agent-release-org.js', () => ({ readAgentOrgState: vi.fn(), readAgentVersionNumbers: vi.fn() }));
vi.mock('../../src/lib/agent-release-actions.js', async (importOriginal) => ({ ...(await importOriginal()), runAgentRelease: vi.fn() }));

import { readAgentSource } from '../../src/lib/agent-release-source.js';
import { readAgentOrgState } from '../../src/lib/agent-release-org.js';
import { runAgentRelease } from '../../src/lib/agent-release-actions.js';
import { prepareAgentRelease, finishAgentRelease } from '../../src/lib/agent-release.js';

const quiet = () => ({ info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), step: vi.fn() });
const said = (print) => Object.values(print).flatMap((fn) => fn.mock.calls.flat()).join('\n');
const config = { _projectRoot: '/project', deployment: { smart: {} } };

const versionFile = { path: 'v-meta.xml', raw: '<isScriptCompatibleAgent>false</isScriptCompatibleAgent>', text: '', error: null };
const additive = { AiAgentDefinitionVersion: ['Good_Agent#3'] };
const components = [{ type: 'AiAgentDefinitionVersion', name: 'Good_Agent#3', files: [versionFile] }];
const orgState = {
  apiVersion: { known: true, value: 68 },
  agents: { known: true, byName: new Map([['good_agent', { name: 'Good_Agent', versions: [{ number: 2, status: 'Active' }] }]]), notLookedUp: new Set() },
  users: { known: true, active: new Set(), inactive: new Set() },
};

let manifestPath;

beforeEach(() => {
  vi.resetAllMocks();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-agent-release-unit-'));
  manifestPath = path.join(dir, 'package.xml');
  fs.writeFileSync(manifestPath, '<Package><version>68.0</version></Package>');
  readAgentSource.mockResolvedValue({ components });
  readAgentOrgState.mockResolvedValue(orgState);
  return () => fs.rmSync(dir, { recursive: true, force: true });
});

describe('the agent release step of a smart deploy (G15)', () => {
  it('G15: a delta without agent metadata reads nothing and returns nothing', async () => {
    const print = quiet();
    expect(await prepareAgentRelease({ config, org: 'uat', prep: { additive: { ApexClass: ['A'] }, manifestPath }, print })).toBe(null);
    expect(readAgentSource).not.toHaveBeenCalled();
    expect(readAgentOrgState).not.toHaveBeenCalled();
    expect(said(print)).toBe('');
    expect(await finishAgentRelease(null, { config, org: 'uat', deployed: true, print })).toBe(null);
  });

  it('G15: an unknown agentChecks mode is a usage error before the org is asked', async () => {
    const bad = { ...config, deployment: { smart: { agentChecks: 'strict' } } };
    await expect(prepareAgentRelease({ config: bad, org: 'uat', prep: { additive, manifestPath }, print: quiet() })).rejects.toMatchObject({ exitCode: 2 });
    expect(readAgentOrgState).not.toHaveBeenCalled();
  });

  it('G15: agent metadata the project cannot be read for is reported as not checked, and nothing is planned', async () => {
    readAgentSource.mockRejectedValue(new Error('UnexpectedForceIgnore: the bundle is ignored\nat somewhere'));
    const print = quiet();
    const release = await prepareAgentRelease({ config, org: 'uat', prep: { additive, manifestPath }, options: { activateAgents: true }, print });
    expect(release.blocked).toBe(false);
    expect(release.checks.problems).toEqual([]);
    expect(release.checks.notChecked).toEqual([
      { rule: 'source', component: 'agent metadata', message: 'Not checked: the agent metadata could not be read from the project (UnexpectedForceIgnore: the bundle is ignored).' },
    ]);
    expect(release.plan).toEqual({ publish: [], activate: [] });
    expect(readAgentOrgState).not.toHaveBeenCalled();
    expect(said(print)).toContain('no problem found in what could be checked');
  });

  it('G15: the org is asked for its API version only for a definition or a version, and for the users the delta names', async () => {
    await prepareAgentRelease({ config, org: 'uat', prep: { additive, manifestPath }, print: quiet() });
    expect(readAgentOrgState).toHaveBeenCalledWith('uat', { agents: ['Good_Agent'], usernames: [], apiVersion: true });
  });

  it('G15: after a real deploy the plan is run; after a failed one it is not attempted', async () => {
    const release = await prepareAgentRelease({ config, org: 'uat', prep: { additive, manifestPath }, options: { activateAgents: true }, print: quiet() });
    expect(release.plan.activate).toEqual([{ agent: 'Good_Agent', version: 3, status: 'planned' }]);

    const failed = await finishAgentRelease(release, { config, org: 'uat', options: { activateAgents: true }, deployed: false, print: quiet() });
    expect(failed.activated).toEqual([{ agent: 'Good_Agent', version: 3, status: 'not-attempted' }]);
    expect(failed.failure).toBe(null);
    expect(runAgentRelease).not.toHaveBeenCalled();

    runAgentRelease.mockResolvedValue({ published: [], activated: [{ agent: 'Good_Agent', version: 3, status: 'activated' }], failure: null });
    const done = await finishAgentRelease(release, { config, org: 'uat', options: { activateAgents: true }, deployed: true, print: quiet() });
    expect(runAgentRelease).toHaveBeenCalledWith(release.plan, expect.objectContaining({ org: 'uat', cwd: '/project' }));
    expect(done).toEqual({ checks: release.checks, published: [], activated: [{ agent: 'Good_Agent', version: 3, status: 'activated' }], failure: null });
  });

  it('G15: a validation runs nothing: a passed one keeps the plan, a failed one marks it not attempted', async () => {
    const options = { activateAgents: true, dryRun: true };
    const print = quiet();
    const release = await prepareAgentRelease({ config, org: 'uat', prep: { additive, manifestPath }, options, print });
    expect(said(print)).toContain('Would activate version 3 of Good_Agent.');
    const passed = await finishAgentRelease(release, { config, org: 'uat', options, deployed: true, print });
    expect(passed.activated).toEqual([{ agent: 'Good_Agent', version: 3, status: 'planned' }]);
    const failed = await finishAgentRelease(release, { config, org: 'uat', options, deployed: false, print });
    expect(failed.activated).toEqual([{ agent: 'Good_Agent', version: 3, status: 'not-attempted' }]);
    expect(runAgentRelease).not.toHaveBeenCalled();
  });

  it('G15: a failed action is said out loud with what was left undone', async () => {
    const release = await prepareAgentRelease({ config, org: 'uat', prep: { additive, manifestPath }, options: { activateAgents: true }, print: quiet() });
    runAgentRelease.mockResolvedValue({
      published: [{ bundle: 'B', agent: 'B', status: 'not-attempted' }],
      activated: [{ agent: 'Good_Agent', version: 3, status: 'failed' }, { agent: 'Other', version: 1, status: 'not-attempted' }],
      failure: 'The metadata was deployed, but version 3 of Good_Agent was not activated: no\u001b[31m',
    });
    const print = quiet();
    const done = await finishAgentRelease(release, { config, org: 'uat', options: { activateAgents: true }, deployed: true, print });
    expect(done.failure).toBe('The metadata was deployed, but version 3 of Good_Agent was not activated: no\\x1b[31m');
    expect(print.error).toHaveBeenCalledWith(done.failure);
    expect(print.warning).toHaveBeenCalledWith('Not attempted after this failure: publish B, activate Other.');
  });
});
