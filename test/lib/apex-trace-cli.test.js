import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createScriptedSf, sfEnvelope } from '../helpers/scripted-sf.js';
import { startTrace, stopTrace, listTraceFlags } from '../../src/lib/apex-runner.js';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const NOT_A_COMMAND = { exitCode: 127, stderr: fixture('sf-2.152.14/apex-trace-create.stderr.txt') };
const USER_ID = '005000000000003AAA';
const LOOKUPS = [
  { match: ['data', 'query'], has: ['--use-tooling-api'], answers: [sfEnvelope({ records: [{ Id: '7dl000000000004AAA' }] })] },
  { match: ['data', 'query'], ...sfEnvelope({ records: [{ Id: USER_ID }] }) },
];

describe.skipIf(process.platform === 'win32')('trace flags against a Salesforce CLI on PATH', () => {
  let sf;
  let saved;
  const use = (rules) => {
    sf = createScriptedSf(rules);
    saved = { ...process.env };
    Object.assign(process.env, sf.env());
  };
  const commands = () => sf.calls().map((argv) => argv.slice(0, 3).join(' '));

  beforeEach(() => {
    sf = null;
  });
  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    sf.cleanup();
  });

  it('V14: a CLI that answers "is not a sf command" with exit code 127 gets one Tooling write', async () => {
    use([
      { match: ['apex', 'trace'], ...NOT_A_COMMAND },
      { match: ['data', 'create', 'record'], ...sfEnvelope({ id: '7tf000000000001AAA', success: true }) },
      ...LOOKUPS,
    ]);
    const out = await startTrace('dev', { user: 'admin@example.com', durationMinutes: 5 });
    expect(out).toMatchObject({ traceFlagId: '7tf000000000001AAA', userId: USER_ID, durationMinutes: 5 });
    expect(Date.parse(out.expirationDate) - Date.parse(out.startDate)).toBe(5 * 60_000);
    expect(commands()).toEqual(['data query --query', 'data query --query', 'apex trace create', 'data create record']);
  });

  it.each([
    ['refuses the create', { exitCode: 1, stdout: fixture('sf-2.161.16/apex-trace-create-already-traced.json') }, /already being traced/],
    ['loses the connection', { exitCode: 1, stderr: 'Error: read ECONNRESET\n' }, /./],
    ['is killed', { exitCode: 137, stderr: '' }, /./],
  ])('V14: a CLI that %s never leads to a second create', async (_what, answer, message) => {
    use([
      { match: ['apex', 'trace', 'create'], ...answer },
      { match: ['data', 'create', 'record'], ...sfEnvelope({ id: '7tf000000000009AAA', success: true }) },
      ...LOOKUPS,
    ]);
    await expect(startTrace('dev', { user: 'admin@example.com' })).rejects.toThrow(message);
    expect(commands().filter((c) => c === 'apex trace create')).toHaveLength(1);
    expect(commands()).not.toContain('data create record');
  });

  it('U122: start, list and stop use sf apex trace when the CLI has it', async () => {
    use([
      { match: ['apex', 'trace', 'create'], stdout: fixture('sf-2.161.16/apex-trace-create.json') },
      { match: ['apex', 'trace', 'list'], stdout: fixture('sf-2.161.16/apex-trace-list.json') },
      { match: ['apex', 'trace', 'delete'], stdout: fixture('sf-2.161.16/apex-trace-delete.json') },
      ...LOOKUPS,
    ]);
    expect((await startTrace('dev', { user: 'admin@example.com' })).traceFlagId).toBe('7tf000000000001AAA');
    expect((await listTraceFlags('dev')).traceFlags).toHaveLength(3);
    expect(await stopTrace('dev', { user: 'admin@example.com' })).toMatchObject({ deleted: 1, ids: ['7tf000000000001AAA'] });
    expect(commands().filter((c) => c.startsWith('data create') || c.startsWith('data delete'))).toEqual([]);
    expect(sf.calls().filter((argv) => argv[2] === 'delete')).toEqual([
      ['apex', 'trace', 'delete', '--trace-flag-id', '7tf000000000001AAA', '--target-org', 'dev', '--json'],
    ]);
  });
});
