import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { agentFlagsUsageError, planAgentRelease, buildPublishArgs, buildActivateArgs, runAgentRelease } from '../../src/lib/agent-release-actions.js';
import { sfArgvProblem } from '../helpers/sf-flags.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'sf-2.161.16', 'agent-release');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const ok = (name) => ({ stdout: fixture(name), stderr: '', exitCode: 0 });
const refusedBy = (name) => ({ stdout: fixture(name), stderr: '', exitCode: JSON.parse(fixture(name)).exitCode });

const model = (parts) => ({ definitions: [], versions: [], bundles: [], bots: [], botVersions: [], notSent: [], replacementErrors: [], ...parts });
const draft = (name, agent = name) => ({ name, component: `AiAuthoringBundle:${name}`, target: null, agent, version: null });
const committed = (agent, version) => ({ name: `${agent}_${version}`, component: `AiAuthoringBundle:${agent}_${version}`, target: `${agent}.v${version}`, agent, version });
const version = (agent, number) => ({ agent, version: number, component: `AiAgentDefinitionVersion:${agent}#${number}`, script: true });

const quiet = () => ({ info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), step: vi.fn() });
const sfCalls = () => execa.mock.calls.filter((c) => c[0] === 'sf').map((c) => c[1]);
const kind = (args) => args.slice(0, 2).join(' ');

function orgWithVersions(versionsAfterPublish) {
  let published = false;
  execa.mockImplementation(async (_cmd, args) => {
    if (kind(args) === 'agent publish') {
      published = true;
      return ok('publish-ok.json');
    }
    if (kind(args) === 'agent activate') return ok('activate-ok.json');
    const answer = JSON.parse(fixture('bot-definitions.json'));
    const third = answer.result.records.find((r) => r.DeveloperName === 'Third_Agent');
    if (published) third.BotVersions.records = versionsAfterPublish.map((n) => ({ VersionNumber: n, Status: 'Inactive', DeveloperName: `v${n}` }));
    return { stdout: JSON.stringify(answer), stderr: '', exitCode: 0 };
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('publishing and activating agents after a smart deploy (G15)', () => {
  it('G15: --publish-agents and --activate-agents without --smart are a usage error', () => {
    expect(agentFlagsUsageError({ smart: true, publishAgents: true, activateAgents: true })).toBe(null);
    expect(agentFlagsUsageError({})).toBe(null);
    const publish = agentFlagsUsageError({ publishAgents: true });
    expect(publish.exitCode).toBe(2);
    expect(publish.message).toBe('--publish-agents needs --smart. Nothing was run.');
    expect(agentFlagsUsageError({ publishAgents: true, activateAgents: true }).message).toBe('--publish-agents and --activate-agents need --smart. Nothing was run.');
    expect(agentFlagsUsageError({ activateAgents: true }).message).toBe('--activate-agents needs --smart. Nothing was run.');
  });

  it('G15: nothing is planned unless a flag asks for it', () => {
    const delta = model({ versions: [version('Good_Agent', 2)], bundles: [draft('Third_Agent')] });
    expect(planAgentRelease(delta, {})).toEqual({ publish: [], activate: [] });
  });

  it('G15: each draft bundle is published, unless the delta carries a committed version of its agent', () => {
    const delta = model({
      versions: [version('Good_Agent', 2)],
      bundles: [draft('Third_Agent'), draft('Good_Agent'), committed('Good_Agent', 2), draft('Side_Draft', 'Fourth_Agent'), committed('Fourth_Agent', 1)],
    });
    const plan = planAgentRelease(delta, { publishAgents: true });
    expect(plan.activate).toEqual([]);
    expect(plan.publish).toEqual([
      { bundle: 'Third_Agent', agent: 'Third_Agent', status: 'planned' },
      {
        bundle: 'Good_Agent',
        agent: 'Good_Agent',
        status: 'skipped',
        reason: 'the delta carries a committed version of Good_Agent, and publishing would add a duplicate version',
      },
      {
        bundle: 'Side_Draft',
        agent: 'Fourth_Agent',
        status: 'skipped',
        reason: 'the delta carries a committed version of Fourth_Agent, and publishing would add a duplicate version',
      },
    ]);
  });

  it('G15: the highest deployed version of each agent is activated, and a published bundle its new version', () => {
    const delta = model({
      versions: [version('Good_Agent', 1), version('Good_Agent', 3), version('Good_Agent', 2), version('Other_Agent', 5)],
      bundles: [draft('Third_Agent')],
    });
    expect(planAgentRelease(delta, { activateAgents: true }).activate).toEqual([
      { agent: 'Good_Agent', version: 3, status: 'planned' },
      { agent: 'Other_Agent', version: 5, status: 'planned' },
    ]);
    expect(planAgentRelease(delta, { publishAgents: true, activateAgents: true }).activate).toEqual([
      { agent: 'Good_Agent', version: 3, status: 'planned' },
      { agent: 'Other_Agent', version: 5, status: 'planned' },
      { agent: 'Third_Agent', version: null, bundle: 'Third_Agent', status: 'planned' },
    ]);
  });

  it('G15: a name that is not an API name is never handed to sf', () => {
    const delta = model({ versions: [version('Bad Agent', 1)], bundles: [draft('--json', 'Fine_Agent'), draft('Fine_Bundle', "x'y")] });
    const plan = planAgentRelease(delta, { publishAgents: true, activateAgents: true });
    expect(plan.publish.map((p) => [p.bundle, p.status, p.reason])).toEqual([
      ['--json', 'skipped', 'the bundle or agent name is not an API name'],
      ['Fine_Bundle', 'skipped', 'the bundle or agent name is not an API name'],
    ]);
    expect(plan.activate).toEqual([{ agent: 'Bad Agent', version: 1, status: 'skipped', reason: 'the agent name is not an API name' }]);
    expect(() => buildPublishArgs('--json', 'uat')).toThrow('not an API name');
    expect(() => buildActivateArgs('Bad Agent', 1, 'uat')).toThrow('not an API name');
    expect(() => buildActivateArgs('Good_Agent', '1; rm', 'uat')).toThrow('not a version number');
  });

  it('G15: the sf commands carry flags the installed CLI accepts, and publish skips the retrieve', () => {
    const publish = buildPublishArgs('Third_Agent', 'uat');
    expect(publish).toEqual(['agent', 'publish', 'authoring-bundle', '--api-name', 'Third_Agent', '--target-org', 'uat', '--skip-retrieve', '--json']);
    expect(sfArgvProblem(publish)).toBe(null);
    const activate = buildActivateArgs('Good_Agent', 2, 'uat');
    expect(activate).toEqual(['agent', 'activate', '--api-name', 'Good_Agent', '--version', '2', '--target-org', 'uat', '--json']);
    expect(sfArgvProblem(activate)).toBe(null);
  });

  it('G15: a published bundle gets its new version number from the org, and that version is activated', async () => {
    orgWithVersions([1, 2]);
    const plan = planAgentRelease(model({ versions: [version('Good_Agent', 2)], bundles: [draft('Third_Agent')] }), { publishAgents: true, activateAgents: true });
    const done = await runAgentRelease(plan, { org: 'uat', cwd: '/project', print: quiet() });
    expect(done.failure).toBe(null);
    expect(done.published).toEqual([{ bundle: 'Third_Agent', agent: 'Third_Agent', version: 2, status: 'published' }]);
    expect(done.activated).toEqual([
      { agent: 'Good_Agent', version: 2, status: 'activated' },
      { agent: 'Third_Agent', version: 2, bundle: 'Third_Agent', status: 'activated' },
    ]);
    expect(sfCalls().map(kind)).toEqual(['data query', 'agent publish', 'data query', 'agent activate', 'agent activate']);
    expect(sfCalls()[3]).toEqual(buildActivateArgs('Good_Agent', 2, 'uat'));
    expect(sfCalls()[4]).toEqual(buildActivateArgs('Third_Agent', 2, 'uat'));
    const publishCall = execa.mock.calls.find((c) => kind(c[1]) === 'agent publish');
    expect(publishCall[2].cwd).toBe('/project');
  });

  it('G15: when the org shows no new version after a publish, nothing is activated for it and the run says so', async () => {
    orgWithVersions([1]);
    const plan = planAgentRelease(model({ bundles: [draft('Third_Agent')] }), { publishAgents: true, activateAgents: true });
    const print = quiet();
    const done = await runAgentRelease(plan, { org: 'uat', cwd: '/project', print });
    expect(done.published).toEqual([
      { bundle: 'Third_Agent', agent: 'Third_Agent', version: null, status: 'published', reason: 'the org shows no new version of Third_Agent' },
    ]);
    expect(done.activated).toEqual([
      { agent: 'Third_Agent', version: null, bundle: 'Third_Agent', status: 'skipped', reason: 'the new version number is not known' },
    ]);
    expect(sfCalls().map(kind)).not.toContain('agent activate');
    expect(done.failure).toBe(
      'The metadata was deployed and Third_Agent was published, but its new version number is not known (the org shows no new version of Third_Agent), so it was not activated.',
    );
  });

  it('G15: when the org shows more than one new version after a publish, none is activated, because another publish may have added one', async () => {
    orgWithVersions([1, 2, 3]);
    const reason = 'the org shows the new versions 2 and 3 of Third_Agent, and sfdt cannot tell which one this run published';
    const plan = planAgentRelease(model({ bundles: [draft('Third_Agent')] }), { publishAgents: true, activateAgents: true });
    const done = await runAgentRelease(plan, { org: 'uat', cwd: '/project', print: quiet() });
    expect(done.published).toEqual([{ bundle: 'Third_Agent', agent: 'Third_Agent', version: null, status: 'published', reason }]);
    expect(done.activated).toEqual([
      { agent: 'Third_Agent', version: null, bundle: 'Third_Agent', status: 'skipped', reason: 'the new version number is not known' },
    ]);
    expect(sfCalls().map(kind)).toEqual(['data query', 'agent publish', 'data query']);
    expect(done.failure).toBe(`The metadata was deployed and Third_Agent was published, but its new version number is not known (${reason}), so it was not activated.`);

    vi.resetAllMocks();
    orgWithVersions([3, 1, 2, 4]);
    const print = quiet();
    const publishOnly = await runAgentRelease(planAgentRelease(model({ bundles: [draft('Third_Agent')] }), { publishAgents: true }), { org: 'uat', cwd: '/project', print });
    expect(publishOnly.failure).toBe(null);
    expect(publishOnly.published[0]).toMatchObject({ version: null, status: 'published' });
    expect(print.warning.mock.calls).toEqual([
      ['Published Third_Agent, but its new version number is not known: the org shows the new versions 2, 3 and 4 of Third_Agent, and sfdt cannot tell which one this run published.'],
    ]);
  });

  it('G15: without --activate-agents a version number that cannot be read is a warning, not a failure', async () => {
    orgWithVersions([1]);
    const plan = planAgentRelease(model({ bundles: [draft('Third_Agent')] }), { publishAgents: true });
    const print = quiet();
    const done = await runAgentRelease(plan, { org: 'uat', cwd: '/project', print });
    expect(done.failure).toBe(null);
    expect(done.published[0].version).toBe(null);
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('the org shows no new version of Third_Agent'));
  });

  it('G15: a failed publish fails the run, says the metadata was deployed, and is not tried again', async () => {
    execa.mockImplementation(async (_cmd, args) => {
      if (kind(args) === 'agent publish') return refusedBy('publish-not-found.json');
      if (kind(args) === 'agent activate') return ok('activate-ok.json');
      return ok('bot-definitions.json');
    });
    const delta = model({ versions: [version('Good_Agent', 2)], bundles: [draft('No_Such'), draft('Third_Agent')] });
    const plan = planAgentRelease(delta, { publishAgents: true, activateAgents: true });
    const done = await runAgentRelease(plan, { org: 'uat', cwd: '/project', print: quiet() });
    expect(done.failure).toBe(
      "The metadata was deployed, but the bundle No_Such was not published: Cannot find an authoring bundle named 'No_Such' in the project. Searched in: /project/force-app/",
    );
    expect(sfCalls().filter((a) => kind(a) === 'agent publish')).toHaveLength(1);
    expect(sfCalls().map(kind)).not.toContain('agent activate');
    expect(done.published.map((p) => [p.bundle, p.status])).toEqual([
      ['No_Such', 'failed'],
      ['Third_Agent', 'not-attempted'],
    ]);
    expect(done.activated.map((a) => [a.agent, a.status])).toEqual([
      ['Good_Agent', 'not-attempted'],
      ['No_Such', 'not-attempted'],
      ['Third_Agent', 'not-attempted'],
    ]);
  });

  it('G15: a failed activation fails the run and says the metadata was deployed', async () => {
    execa.mockImplementation(async (_cmd, args) => {
      if (kind(args) === 'agent activate') return refusedBy('activate-not-found.json');
      return ok('bot-definitions.json');
    });
    const plan = planAgentRelease(model({ versions: [version('No_Such_Agent', 1), version('Good_Agent', 2)] }), { activateAgents: true });
    const done = await runAgentRelease(plan, { org: 'uat', cwd: '/project', print: quiet() });
    expect(done.failure).toBe(
      "The metadata was deployed, but version 1 of No_Such_Agent was not activated: Agent 'No_Such_Agent' not found in the org. Check that the API name is correct and that the agent exists.",
    );
    expect(done.activated.map((a) => [a.agent, a.status])).toEqual([
      ['No_Such_Agent', 'failed'],
      ['Good_Agent', 'not-attempted'],
    ]);
  });

  it('G15: an answer of sf that cannot be read is a failure, not a success', async () => {
    execa.mockResolvedValue({ stdout: 'not json', stderr: '', exitCode: 0 });
    const plan = planAgentRelease(model({ versions: [version('Good_Agent', 2)] }), { activateAgents: true });
    const done = await runAgentRelease(plan, { org: 'uat', cwd: '/project', print: quiet() });
    expect(done.activated[0].status).toBe('failed');
    expect(done.failure).toContain('the answer of sf could not be read');
  });

  it('G15: a publish that sf ends with exit code 0 and an answer that cannot be read may have been published, and the run says to check the org', async () => {
    execa.mockImplementation(async (_cmd, args) => {
      if (kind(args) === 'agent publish') return { stdout: 'Published.\n', stderr: '', exitCode: 0 };
      return ok('bot-definitions.json');
    });
    const plan = planAgentRelease(model({ bundles: [draft('Third_Agent'), draft('Other_Agent')] }), { publishAgents: true, activateAgents: true });
    const done = await runAgentRelease(plan, { org: 'uat', cwd: '/project', print: quiet() });
    expect(done.failure).toBe(
      'The metadata was deployed. The bundle Third_Agent may have been published: sf ended with exit code 0, and its answer could not be read. Check the versions of Third_Agent in uat before you run this again: a publish adds a version each time.',
    );
    expect(done.failure).not.toContain('was not published');
    expect(done.published.map((p) => [p.bundle, p.status])).toEqual([
      ['Third_Agent', 'unknown'],
      ['Other_Agent', 'not-attempted'],
    ]);
    expect(sfCalls().filter((a) => kind(a) === 'agent publish')).toHaveLength(1);
    expect(sfCalls().map(kind)).not.toContain('agent activate');

    execa.mockImplementation(async (_cmd, args) => {
      if (kind(args) === 'agent publish') return { stdout: 'no json', stderr: 'it broke', exitCode: 1 };
      return ok('bot-definitions.json');
    });
    const failed = await runAgentRelease(planAgentRelease(model({ bundles: [draft('Third_Agent')] }), { publishAgents: true }), { org: 'uat', cwd: '/project', print: quiet() });
    expect(failed.failure).toBe('The metadata was deployed, but the bundle Third_Agent was not published: it broke');
    expect(failed.published[0].status).toBe('failed');
  });
});
