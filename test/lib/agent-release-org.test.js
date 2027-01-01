import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { readOrgApiVersion, readOrgAgents, readOrgUsers, readAgentOrgState } from '../../src/lib/agent-release-org.js';
import { sfArgvProblem } from '../helpers/sf-flags.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'sf-2.161.16', 'agent-release');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const answer = (name) => ({ stdout: fixture(name), stderr: '', exitCode: 0 });
const queryOf = (call) => call[1][call[1].indexOf('--query') + 1];
const sfCalls = () => execa.mock.calls.filter((c) => c[0] === 'sf');

beforeEach(() => {
  vi.resetAllMocks();
});

describe('what the agent checks ask the target org (G15)', () => {
  it('G15: the API version of the target org is read from sf org display', async () => {
    execa.mockResolvedValueOnce(answer('org-display-apiversion.json'));
    expect(await readOrgApiVersion('uat')).toEqual({ known: true, value: 68 });
    const [call] = sfCalls();
    expect(call[1]).toEqual(['org', 'display', '--target-org', 'uat', '--json']);
    expect(sfArgvProblem(call[1])).toBe(null);
  });

  it('G15: an org that does not say its API version is not known, with the reason', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ status: 0, result: {} }), stderr: '', exitCode: 0 });
    expect(await readOrgApiVersion('uat')).toEqual({ known: false, value: null, reason: 'sf org display gave no API version' });
    execa.mockRejectedValueOnce(Object.assign(new Error('Command failed: sf org display\nNamedOrgNotFound'), { stdout: '', stderr: '' }));
    expect(await readOrgApiVersion('uat')).toEqual({ known: false, value: null, reason: 'Command failed: sf org display' });
  });

  it('G15: the agents of the delta are read with their versions and status', async () => {
    execa.mockResolvedValueOnce(answer('bot-definitions.json'));
    const agents = await readOrgAgents('uat', ['Good_Agent', 'check_agent', 'New_Agent']);
    expect(agents.known).toBe(true);
    expect([...agents.byName.keys()]).toEqual(['check_agent', 'good_agent']);
    expect(agents.byName.get('good_agent')).toEqual({
      name: 'Good_Agent',
      versions: [
        { number: 1, status: 'Inactive' },
        { number: 2, status: 'Active' },
      ],
    });
    expect(agents.byName.has('new_agent')).toBe(false);
    const [call] = sfCalls();
    expect(queryOf(call)).toBe(
      "SELECT DeveloperName, (SELECT VersionNumber, Status FROM BotVersions) FROM BotDefinition WHERE DeveloperName IN ('Good_Agent','check_agent','New_Agent')",
    );
    expect(call[1]).toContain('uat');
    expect(sfArgvProblem(call[1])).toBe(null);
  });

  it('G15: a name that is not a plain API name does not reach the query and is reported as not looked up', async () => {
    execa.mockResolvedValueOnce(answer('bot-definitions.json'));
    const agents = await readOrgAgents('uat', ['Good_Agent', "x') OR Name != ('", 'ns__Agent', 'Bad Name']);
    expect(queryOf(sfCalls()[0])).toContain("IN ('Good_Agent')");
    expect([...agents.notLookedUp].sort()).toEqual(['bad name', 'ns__agent', "x') or name != ('"]);

    vi.resetAllMocks();
    const none = await readOrgAgents('uat', ['ns__Agent']);
    expect(none.known).toBe(true);
    expect(sfCalls()).toEqual([]);
  });

  it('G15: an agent query the org refuses leaves the agents unknown', async () => {
    const refusal = JSON.stringify({ status: 1, name: 'INVALID_TYPE', message: "sObject type 'BotDefinition' is not supported.\nsecond line" });
    execa.mockRejectedValueOnce(Object.assign(new Error('Command failed'), { stdout: refusal, stderr: '' }));
    const agents = await readOrgAgents('uat', ['Good_Agent']);
    expect(agents.known).toBe(false);
    expect(agents.reason).toBe("sObject type 'BotDefinition' is not supported.");
    execa.mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 0 });
    expect((await readOrgAgents('uat', ['Good_Agent'])).known).toBe(false);
  });

  it('G15: the users are asked by username, with the quote escaped, and sorted into active and inactive', async () => {
    const users = JSON.parse(fixture('users.json'));
    users.result.records.push({ attributes: { type: 'User' }, Username: 'left@example.com', IsActive: false });
    execa.mockResolvedValueOnce({ stdout: JSON.stringify(users), stderr: '', exitCode: 0 });
    const read = await readOrgUsers('uat', ['agent.target@example.com', 'left@example.com', "o'neil\\@example.com"]);
    expect(read).toEqual({ known: true, active: new Set(['agent.target@example.com']), inactive: new Set(['left@example.com']) });
    const [call] = sfCalls();
    expect(queryOf(call)).toBe(
      "SELECT Username, IsActive FROM User WHERE Username IN ('agent.target@example.com','left@example.com','o\\'neil\\\\@example.com')",
    );
    expect(sfArgvProblem(call[1])).toBe(null);
  });

  it('G15: without a user or an agent to ask about, the org is not asked', async () => {
    expect(await readOrgUsers('uat', [])).toEqual({ known: true, active: new Set(), inactive: new Set() });
    expect((await readOrgAgents('uat', [])).known).toBe(true);
    expect(sfCalls()).toEqual([]);
  });

  it('G15: the org state asks for the API version only when told to', async () => {
    execa.mockImplementation(async (cmd, args) => {
      if (args[0] === 'org') return answer('org-display-apiversion.json');
      if (queryOf([cmd, args]).includes('FROM User')) return answer('users.json');
      return answer('bot-definitions.json');
    });
    const state = await readAgentOrgState('uat', { agents: ['Good_Agent'], usernames: ['agent.target@example.com'], apiVersion: false });
    expect(state.apiVersion).toEqual({ known: false, value: null, reason: 'not asked' });
    expect(state.agents.byName.has('good_agent')).toBe(true);
    expect(state.users.active.has('agent.target@example.com')).toBe(true);
    expect(sfCalls().map((c) => c[1].slice(0, 2).join(' ')).sort()).toEqual(['data query', 'data query']);

    vi.clearAllMocks();
    const full = await readAgentOrgState('uat', { agents: ['Good_Agent'], usernames: [], apiVersion: true });
    expect(full.apiVersion).toEqual({ known: true, value: 68 });
    expect(sfCalls().map((c) => c[1].slice(0, 2).join(' ')).sort()).toEqual(['data query', 'org display']);
  });
});
