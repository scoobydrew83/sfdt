import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/script-runner.js', () => ({ runScript: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), step: vi.fn() },
  emitJson: vi.fn(),
  emitJsonError: vi.fn(),
  withConsoleOnStderr: (fn) => fn(),
}));
vi.mock('../../src/lib/log-writer.js', () => ({ writeRawLog: vi.fn() }));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/smart-deploy.js', async (orig) => ({ ...(await orig()), prepareSmartDeploy: vi.fn() }));
vi.mock('../../src/lib/pr-comment.js', () => ({ postHostComment: vi.fn() }));
vi.mock('../../src/lib/pr-summary.js', async (orig) => ({ ...(await orig()), saveSummarySnapshot: vi.fn(), readSummarySnapshot: vi.fn() }));
vi.mock('../../src/lib/notifier.js', () => ({ dispatch: vi.fn(), notificationsConfigured: vi.fn() }));

import { execa } from 'execa';
import { loadConfig } from '../../src/lib/config.js';
import { print } from '../../src/lib/output.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { postHostComment } from '../../src/lib/pr-comment.js';
import { dispatch, notificationsConfigured } from '../../src/lib/notifier.js';
import { saveSummarySnapshot, readSummarySnapshot } from '../../src/lib/pr-summary.js';
import { registerDeployCommand } from '../../src/commands/deploy.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'sf-2.161.16');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const PROJECT = path.join(FIXTURES, 'agent-release', 'project');
const JOB = '0Af000000000001AAA';
const withId = (text) => text.replaceAll('"<deploy-id>"', JSON.stringify(JOB));
const REPORT = withId(fixture('project-deploy-report.notifications.json'));
const ASYNC = withId(fixture('project-deploy-start.async.json'));
const ACTIVATE_OK = fixture('agent-release/activate-ok.json');
const ACTIVATE_REFUSED = fixture('agent-release/activate-not-found.json');
const NOT_ACTIVATED =
  "The metadata was deployed, but version 2 of Good_Agent was not activated: Agent 'No_Such_Agent' not found in the org. Check that the API name is correct and that the agent exists.";

const PREP = {
  addCount: 5,
  delCount: 0,
  removed: [],
  unknown: [],
  tests: [],
  testLevel: 'NoTestRun',
  manifestPath: path.join(PROJECT, 'no-manifest', 'package.xml'),
  additive: {
    AiAgentDefinition: ['Good_Agent'],
    AiAgentDefinitionVersion: ['Good_Agent#1', 'Good_Agent#2'],
    AiAuthoringBundle: ['Good_Agent_1', 'Good_Agent_2'],
  },
};

const config = ({ failOn = [] } = {}) => ({
  _projectRoot: PROJECT,
  defaultOrg: 'uat',
  features: {},
  packageDirectories: [{ path: 'force-app', default: true }],
  deployment: { smart: { overwriteGuard: 'off', agentChecks: 'off' }, advisories: { failOn } },
});

function watched() {
  const done = new Promise((resolve) => setImmediate(() => resolve({ stdout: '', stderr: '', all: '', exitCode: 0 })));
  return Object.assign(done, { stdout: new EventEmitter(), stderr: new EventEmitter() });
}

function rejected() {
  const shortMessage = 'Command failed with exit code 1: sf project deploy start';
  return Promise.reject(Object.assign(new Error(shortMessage), { name: 'ExecaError', shortMessage, exitCode: 1, stdout: '', stderr: '' }));
}

function sf({ deploy = watched, activate = ACTIVATE_OK } = {}) {
  execa.mockImplementation((cmd, args) => {
    const kind = args.slice(0, 2).join(' ');
    if (kind === 'agent activate') return Promise.resolve({ stdout: activate, stderr: '', exitCode: JSON.parse(activate).exitCode ?? 0 });
    if (kind !== 'project deploy') return Promise.reject(new Error(`not expected: sf ${args.join(' ')}`));
    if (args[2] === 'report') return Promise.resolve({ stdout: REPORT, exitCode: 0 });
    if (args.includes('--async')) return Promise.resolve({ stdout: ASYNC, exitCode: 0 });
    return deploy(args);
  });
}

const kinds = () => execa.mock.calls.map((c) => c[1].slice(0, c[1][0] === 'project' ? 3 : 2).join(' '));
const printed = (level) => print[level].mock.calls.map((c) => c[0]).join('\n');

async function run(flags, settings) {
  loadConfig.mockResolvedValue(config(settings));
  const program = new Command();
  program.exitOverride();
  registerDeployCommand(program);
  await program.parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', ...flags]);
  return {
    event: dispatch.mock.calls[0]?.[0],
    message: dispatch.mock.calls[0]?.[1]?.message,
    summary: saveSummarySnapshot.mock.calls[0]?.[2],
    comment: postHostComment.mock.calls[0]?.[0],
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  prepareSmartDeploy.mockResolvedValue(PREP);
  postHostComment.mockResolvedValue({ ok: true, action: 'created' });
  notificationsConfigured.mockReturnValue(true);
  dispatch.mockResolvedValue([{ ok: true, channel: 'slack' }]);
  readSummarySnapshot.mockResolvedValue(null);
  sf();
  return () => {
    process.exitCode = undefined;
  };
});

describe('sfdt deploy --smart: what the agent release step does to the outcome of the run (G15)', () => {
  it('G15: after a deploy that Salesforce completed, --activate-agents activates, and the run is reported as passed', async () => {
    const { event, summary, comment } = await run(['--activate-agents', '--notify', '--pr-comment']);
    expect(process.exitCode).toBeUndefined();
    expect(kinds()).toEqual(['project deploy start', 'project deploy resume', 'project deploy report', 'agent activate']);
    expect(execa.mock.calls.at(-1)[1]).toEqual(['agent', 'activate', '--api-name', 'Good_Agent', '--version', '2', '--target-org', 'uat', '--json']);
    expect(event).toBe('deploy-success');
    expect(summary).toMatchObject({ ok: true, salesforceOk: true, advisoryGate: null });
    expect('agentRelease' in summary).toBe(false);
    expect(comment).toMatch(/^### SFDT Smart Deploy: passed$/m);
    expect(comment).not.toContain('Agent release');
  });

  it('G15: a deploy that Salesforce rejected activates nothing', async () => {
    sf({ deploy: rejected });
    await run(['--activate-agents']);
    expect(process.exitCode).toBe(1);
    expect(kinds()).toEqual(['project deploy start']);
    expect(printed('error')).toContain('Smart deploy failed.');
    expect(printed('warning')).not.toContain('Agent actions not attempted');
  });

  it('G15: a deploy that the advisory gate failed activates nothing, and one line says so and that the metadata is in the org', async () => {
    await run(['--activate-agents'], { failOn: ['ApexApiVersionRetirement'] });
    expect(process.exitCode).toBe(1);
    expect(kinds()).toEqual(['project deploy start', 'project deploy resume', 'project deploy report']);
    const lines = print.warning.mock.calls.map((c) => c[0]).filter((line) => line.includes('Agent actions'));
    expect(lines).toEqual([
      'Agent actions not attempted (activate Good_Agent): the advisory gate failed the run. Salesforce completed the deploy and the metadata is in the org.',
    ]);
  });

  it('G15: a failed activation after a completed deploy sends deploy-failure with the reason, not deploy-success', async () => {
    sf({ activate: ACTIVATE_REFUSED });
    const { event, message } = await run(['--activate-agents', '--notify']);
    expect(process.exitCode).toBe(1);
    expect(kinds()).toContain('agent activate');
    expect(event).toBe('deploy-failure');
    expect(message).toContain(NOT_ACTIVATED);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('G15: a failed activation after a completed deploy is saved as ok:false with the failure, and the PR comment says what happened', async () => {
    sf({ activate: ACTIVATE_REFUSED });
    const { summary, comment } = await run(['--activate-agents', '--pr-comment']);
    expect(process.exitCode).toBe(1);
    expect(summary).toMatchObject({
      validation: false,
      ok: false,
      salesforceOk: true,
      advisoryGate: null,
      agentRelease: { failure: NOT_ACTIVATED, notAttempted: [] },
    });
    expect(comment).not.toMatch(/passed/);
    expect(comment).toMatch(/^### SFDT Smart Deploy: completed, agent release failed$/m);
    expect(comment).toContain('- **Salesforce:** the deploy completed; the metadata is in the org');
    expect(comment).toContain("- **Agent release:** failed: `The metadata was deployed, but version 2 of Good_Agent was not activated: Agent 'No_Such_Agent' not found in the org.");
  });
});
