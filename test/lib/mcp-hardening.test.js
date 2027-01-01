/**
 * What an agent can rely on when it calls the MCP server: structured results,
 * failures that read as failures, tools that either read or write, and a
 * confirmation by a person. The transport, the CLI child process and the
 * production lookup are stubbed; the handlers are the real ones.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'fs';

const state = vi.hoisted(() => ({
  handlers: new Map(),
  capabilities: undefined,
  elicit: null,
}));

vi.mock('@modelcontextprotocol/sdk/server/index.js', () => ({
  Server: class {
    setRequestHandler(schema, handler) {
      state.handlers.set(schema, handler);
    }
    getClientCapabilities() {
      return state.capabilities;
    }
    elicitInput(...args) {
      return state.elicit(...args);
    }
    async connect() {}
  },
}));
vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({ StdioServerTransport: vi.fn() }));
vi.mock('@modelcontextprotocol/sdk/types.js', () => ({
  CallToolRequestSchema: 'call-tool',
  ListToolsRequestSchema: 'list-tools',
}));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(async () => ({
    _projectRoot: '/project',
    _configDir: '/project/.sfdt',
    logDir: '/project/logs',
    defaultOrg: 'main-org',
  })),
  findProjectRoot: vi.fn(() => '/project'),
}));
vi.mock('../../src/lib/org-facts.js', async (original) => ({
  ...(await original()),
  isProductionOrg: vi.fn(async () => false),
}));
vi.mock('../../src/lib/org-list.js', () => ({ listOrgs: vi.fn() }));
vi.mock('../../src/lib/ledger.js', async (original) => ({
  ...(await original()),
  findChange: vi.fn(async (_dir, id) => (id === 'known' ? { id, org: 'prod' } : null)),
}));
vi.mock('../../src/lib/mcp-parking.js', () => ({
  parkIfNeeded: vi.fn((v) => v),
  getParkedResult: vi.fn(async () => ({ parked: 'data' })),
}));

import { execa } from 'execa';
import { listOrgs } from '../../src/lib/org-list.js';
import { isProductionOrg } from '../../src/lib/org-facts.js';
import { COMMAND_POLICY, MCP_INTERNAL_TOOLS } from '../../src/lib/command-policy.js';
import { parkIfNeeded } from '../../src/lib/mcp-parking.js';
import { SfdtMcpServer, TOOLS } from '../../src/lib/mcp-server.js';

const ok = (result = {}, warnings = []) => ({
  exitCode: 0, stdout: JSON.stringify({ status: 0, result, warnings }), stderr: '',
});
const failed = (message, data, code = 1) => ({
  exitCode: code,
  stdout: JSON.stringify({ status: code, name: 'Error', message, exitCode: code, warnings: [], data }),
  stderr: '',
});

async function start(options) {
  state.handlers.clear();
  await new SfdtMcpServer(options).start();
}
const call = async (name, args = {}, extra = undefined) => {
  const res = await state.handlers.get('call-tool')({ params: { name, arguments: args } }, extra);
  let body;
  try {
    body = JSON.parse(res.content[0].text);
  } catch {
    body = null;
  }
  return { isError: res.isError === true, text: res.content[0].text, body };
};
/** The sfdt arguments and environment of the last child process. */
const child = () => {
  const [, argv, opts] = execa.mock.calls.at(-1);
  return { argv: argv.slice(1), env: opts.env };
};

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  state.capabilities = undefined;
  state.elicit = vi.fn();
  execa.mockResolvedValue(ok());
  isProductionOrg.mockResolvedValue(false);
  await start();
});

describe('structured results', () => {
  const calls = [
    ['sfdt_deploy', { targetOrg: 'uat', confirmExecution: true }, ['deploy', '--json']],
    ['sfdt_deploy', { targetOrg: 'uat', smart: true, deltaBase: 'main', confirmExecution: true }, ['deploy', '--smart', '--agent', '--json', '--org', 'uat', '--delta-base', 'main']],
    ['sfdt_quick_deploy', { targetOrg: 'uat', validationJobId: '0Af000000000001AAA', confirmExecution: true }, ['deploy', '--json']],
    ['sfdt_validate', { targetOrg: 'uat' }, ['deploy', '--skip-preflight', '--json']],
    ['sfdt_preflight', { strict: true }, ['preflight', '--json', '--strict']],
    ['sfdt_manifest_from_git', { base: 'main', name: '1.2.0' }, ['manifest', '--json', '--base', 'main', '--name', '1.2.0']],
    ['sfdt_release', { version: '1.2.0', confirmExecution: true }, ['release', '1.2.0', '--json', '--no-commit']],
  ];

  it.each(calls)('U159: %s returns the whole CLI envelope (%o)', async (name, args, argv) => {
    execa.mockResolvedValue(ok({ org: 'uat' }, ['one warning']));
    const res = await call(name, args);
    expect(child().argv).toEqual(argv);
    expect(res.isError).toBe(false);
    expect(res.body).toEqual({ status: 0, result: { org: 'uat' }, warnings: ['one warning'] });
  });

  it.each(calls)('U159: a failed %s is an error that keeps the exit code and the data (%o)', async (name, args) => {
    execa.mockResolvedValue(failed('it failed', { output: 'the log' }, 3));
    const res = await call(name, args);
    expect(res.isError).toBe(true);
    expect(res.body).toMatchObject({ status: 3, exitCode: 3, message: 'it failed', data: { output: 'the log' } });
  });

  it.each(calls)('U159: output of %s that is not an envelope is an error that says so and holds the text (%o)', async (name, args) => {
    execa.mockResolvedValue({ exitCode: 0, stdout: 'Deployment completed', stderr: 'a note' });
    const res = await call(name, args);
    expect(res.isError).toBe(true);
    expect(res.body.message).toMatch(/could not be read as JSON/);
    expect(res.body.data).toEqual({ stdout: 'Deployment completed', stderr: 'a note' });
  });

  it('U159: sfdt_release commits or tags only when the call asks for it', async () => {
    await call('sfdt_release', { version: '1.2.0', commit: true, confirmExecution: true });
    expect(child().argv).toEqual(['release', '1.2.0', '--json', '--yes', '--no-tag']);
    await call('sfdt_release', { version: '1.2.0', commit: true, tag: true, confirmExecution: true });
    expect(child().argv).toEqual(['release', '1.2.0', '--json', '--yes']);
    execa.mockClear();
    const res = await call('sfdt_release', { version: '1.2.0', tag: true, confirmExecution: true });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/commit/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U159: a quick deploy or deploy cannot be redirected by variables exported where the server runs', async () => {
    await call('sfdt_quick_deploy', { targetOrg: 'uat', validationJobId: '0Af000000000001AAA', confirmExecution: true });
    expect(child().env).toMatchObject({ SFDT_DEPLOY_SOURCE_DIR: '', SFDT_VALIDATION_JOB_ID: '0Af000000000001AAA', SFDT_DRY_RUN: 'false' });
    await call('sfdt_deploy', { targetOrg: 'uat', confirmExecution: true });
    expect(child().env).toMatchObject({ SFDT_DEPLOY_SOURCE_DIR: '', SFDT_VALIDATION_JOB_ID: '', SFDT_DRY_RUN: 'false' });
  });

  it('U159: every tool that reads an envelope reports a failure as an error', async () => {
    execa.mockResolvedValue(failed('no such org', undefined, 3));
    for (const [name, args] of [['sfdt_scan', {}], ['sfdt_soql_query', { query: 'SELECT Id FROM Account' }], ['sfdt_retrofit', { source: 'a', target: 'b', confirmExecution: true }]]) {
      const res = await call(name, args);
      expect(res.isError, name).toBe(true);
      expect(res.body, name).toMatchObject({ status: 3, message: 'no such org' });
    }
  });

  it('U159: findings with a non-zero exit code are a result that carries the code; a write that ended non-zero is an error', async () => {
    execa.mockResolvedValue({ ...ok({ summary: { fail: 2 } }), exitCode: 1 });
    const audit = await call('sfdt_audit', {});
    expect(audit.isError).toBe(false);
    expect(audit.body).toEqual({ summary: { fail: 2 }, exitCode: 1 });
    execa.mockResolvedValue({ ...ok({ outcome: 'rejected' }), exitCode: 1 });
    const publish = await call('sfdt_events_publish', { event: 'A__e', fields: {}, confirmExecution: true });
    expect(publish.isError).toBe(true);
    expect(publish.body).toEqual({ outcome: 'rejected', exitCode: 1 });
  });

  it('U159: a failure stays an error when its result is parked', async () => {
    execa.mockResolvedValue(failed('it failed', { output: 'long' }));
    parkIfNeeded.mockReturnValueOnce({ _parked: true, ref: 'parked://x' });
    const res = await call('sfdt_validate', { targetOrg: 'uat' });
    expect(res.isError).toBe(true);
    expect(res.body._parked).toBe(true);
  });

  it('U167: sfdt_test takes an org and returns counts, failures and coverage', async () => {
    const result = { org: 'uat', passed: 1, failed: 0, skipped: 0, failures: [], coverage: { testRun: 90, orgWide: 82 } };
    execa.mockResolvedValue(ok(result));
    const res = await call('sfdt_test', { org: 'uat', classNames: ['ATest', 'BTest'] });
    expect(child().argv).toEqual(['test', '--json', '--org', 'uat', '--class-names', 'ATest,BTest']);
    expect(res.body.result).toEqual(result);
    expect(res.isError).toBe(false);
  });

  it('U167: failing tests are an error with the counts in data', async () => {
    execa.mockResolvedValue(failed('1 of 2 Apex tests failed.', { passed: 1, failed: 1, failures: [{ name: 'ATest.x', message: 'm' }] }));
    const res = await call('sfdt_test', {});
    expect(res.isError).toBe(true);
    expect(res.body.data).toMatchObject({ passed: 1, failed: 1 });
  });
});

describe('a tool either reads or writes', () => {
  it('U156: sfdt_deploy with dryRun: true runs nothing and names sfdt_validate, confirmed or not', async () => {
    for (const args of [{ dryRun: true }, { dryRun: true, smart: true, confirmExecution: true }]) {
      const res = await call('sfdt_deploy', { targetOrg: 'uat', ...args });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/sfdt_validate/);
    }
    expect(execa).not.toHaveBeenCalled();
    await call('sfdt_deploy', { targetOrg: 'uat', dryRun: false, confirmExecution: true });
    expect(child().env.SFDT_DRY_RUN).toBe('false');
  });

  it('G15: sfdt_deploy hands publishAgents and activateAgents to a confirmed smart deploy', async () => {
    const tool = TOOLS.find((t) => t.name === 'sfdt_deploy');
    expect(tool.inputSchema.properties.publishAgents.type).toBe('boolean');
    expect(tool.inputSchema.properties.activateAgents.type).toBe('boolean');
    expect(tool.inputSchema.required).toContain('confirmExecution');

    await call('sfdt_deploy', { targetOrg: 'uat', smart: true, publishAgents: true, activateAgents: true, confirmExecution: true });
    expect(child().argv).toEqual(['deploy', '--smart', '--agent', '--json', '--org', 'uat', '--publish-agents', '--activate-agents']);
    await call('sfdt_deploy', { targetOrg: 'uat', smart: true, activateAgents: true, publishAgents: false, confirmExecution: true });
    expect(child().argv).toEqual(['deploy', '--smart', '--agent', '--json', '--org', 'uat', '--activate-agents']);
  });

  it('G15: sfdt_deploy runs nothing for publishAgents or activateAgents without confirmExecution or without smart', async () => {
    const unconfirmed = await call('sfdt_deploy', { targetOrg: 'uat', smart: true, publishAgents: true, activateAgents: true });
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.text).toMatch(/confirmExecution/);
    for (const flag of ['publishAgents', 'activateAgents']) {
      const res = await call('sfdt_deploy', { targetOrg: 'uat', [flag]: true, confirmExecution: true });
      expect(res.isError).toBe(true);
      expect(res.text).toContain(`${flag} needs smart: true. Nothing was run.`);
    }
    expect(execa).not.toHaveBeenCalled();
  });

  it('G15: sfdt_validate does not publish or activate, whatever it is handed', async () => {
    const tool = TOOLS.find((t) => t.name === 'sfdt_validate');
    expect(tool.inputSchema.properties.publishAgents).toBeUndefined();
    expect(tool.inputSchema.properties.activateAgents).toBeUndefined();
    await call('sfdt_validate', { targetOrg: 'uat', smart: true, publishAgents: true, activateAgents: true });
    expect(child().argv).toEqual(['deploy', '--smart', '--agent', '--json', '--dry-run', '--org', 'uat']);
  });

  it('U156: sfdt_validate takes over the smart validation and never deploys', async () => {
    await call('sfdt_validate', { targetOrg: 'uat', smart: true, deltaBase: 'main', deltaHead: 'HEAD' });
    expect(child().argv).toEqual(['deploy', '--smart', '--agent', '--json', '--dry-run', '--org', 'uat', '--delta-base', 'main', '--delta-head', 'HEAD']);
    await call('sfdt_validate', { targetOrg: 'uat', destructiveTiming: 'pre' });
    expect(child().env).toMatchObject({ SFDT_DRY_RUN: 'true', SFDT_DESTRUCTIVE_TIMING: 'pre' });
  });

  it.each([
    ['sfdt_apex_trace', [{}, { action: 'list' }, { action: 'other', confirmExecution: true }], 'sfdt_apex_trace_list', ['apex', 'trace', 'list', '--json', '--org', 'uat']],
    ['sfdt_scratch_pool', [{}, { action: 'status' }, { action: 'other', confirmExecution: true }], 'sfdt_scratch_pool_status', ['scratch', 'pool', 'status', '--json']],
  ])('U156: the read-only half of %s is a tool of its own, and the old call names it', async (tool, reads, readTool, argv) => {
    for (const args of reads) {
      const res = await call(tool, args);
      expect(res.isError).toBe(true);
      expect(res.text).toContain(readTool);
    }
    expect(execa).not.toHaveBeenCalled();
    const res = await call(readTool, { org: 'uat' });
    expect(res.isError).toBe(false);
    expect(child().argv).toEqual(argv);
  });

  it('U156: sfdt_quality reads only: generateStubs is refused with the replacement', async () => {
    const res = await call('sfdt_quality', { generateStubs: true });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('sf template generate apex class');
    expect(execa).not.toHaveBeenCalled();
  });

  it('U156: no schema offers an argument that turns a tool from one kind into the other', () => {
    const props = (name) => TOOLS.find((t) => t.name === name).inputSchema.properties;
    expect(props('sfdt_deploy').dryRun).toBeUndefined();
    expect(props('sfdt_quality').generateStubs).toBeUndefined();
    expect(props('sfdt_apex_trace').action.enum).toEqual(['start', 'stop']);
    expect(props('sfdt_scratch_pool').action.enum).toEqual(['fill']);
  });
});

const POLICY_TOOLS = Object.fromEntries(Object.values(COMMAND_POLICY).flatMap((p) => Object.entries(p.mcpTools ?? {})));
const list = async () => state.handlers.get('list-tools')({ params: {} });
const names = async () => (await list()).tools.map((t) => t.name);

describe('toolsets and read-only mode', () => {
  it('U154: without options a client still gets every tool', async () => {
    expect((await names()).sort()).toEqual(TOOLS.map((t) => t.name).sort());
  });

  it('U154: --toolsets keeps the tools of those groups and those that serve every group', async () => {
    await start({ toolsets: 'metadata, core' });
    const got = await names();
    const expected = Object.values(COMMAND_POLICY)
      .filter((p) => ['metadata', 'core'].includes(p.docsCategory))
      .flatMap((p) => Object.keys(p.mcpTools));
    expect(got.sort()).toEqual([...expected, ...MCP_INTERNAL_TOOLS].sort());
    expect(got).not.toContain('sfdt_data_delete');
  });

  it('U154: read-only mode offers no mutating tool, and refuses a call to one before anything runs', async () => {
    await start({ readOnly: true });
    const got = await names();
    expect(got).toContain('sfdt_audit');
    expect(got.filter((n) => POLICY_TOOLS[n]?.mutating)).toEqual([]);
    for (const name of Object.keys(POLICY_TOOLS).filter((n) => POLICY_TOOLS[n].mutating)) {
      const res = await call(name, { confirmExecution: true });
      expect(res.isError, name).toBe(true);
      expect(res.text, name).toMatch(/read-only/);
    }
    expect(execa).not.toHaveBeenCalled();
    expect(isProductionOrg).not.toHaveBeenCalled();
  });

  it('U154: a call to a tool outside the chosen toolsets is refused, not only hidden', async () => {
    await start({ toolsets: 'core' });
    const res = await call('sfdt_data_delete', { set: 'x', confirmExecution: true });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/toolsets/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U154: the environment sets both, and a flag never turns read-only off', async () => {
    vi.stubEnv('SFDT_MCP_TOOLSETS', 'core');
    vi.stubEnv('SFDT_MCP_READ_ONLY', 'true');
    try {
      await start({ readOnly: false });
      const got = await names();
      expect(got).toContain('sfdt_validate');
      expect(got).not.toContain('sfdt_deploy');
      expect(got).not.toContain('sfdt_scan');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('U154: an unknown toolset or read-only value stops the start and names the choices', async () => {
    await expect(start({ toolsets: 'core,mistyped' })).rejects.toThrow(/mistyped.*core.*testing-quality/s);
    vi.stubEnv('SFDT_MCP_READ_ONLY', 'ture');
    try {
      await expect(start()).rejects.toThrow(/SFDT_MCP_READ_ONLY/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('U154: a toolset list that is given but empty stops the start, on the command line and in the environment', async () => {
    for (const toolsets of ['', ' ', ',', ' , ,']) {
      await expect(start({ toolsets }), JSON.stringify(toolsets)).rejects.toThrow(/--toolsets.*names no toolset.*all,.*core/s);
    }
    try {
      for (const value of ['', ',']) {
        vi.stubEnv('SFDT_MCP_TOOLSETS', value);
        await expect(start()).rejects.toThrow(/SFDT_MCP_TOOLSETS.*names no toolset/s);
        await start({ toolsets: 'core' });
      }
      vi.unstubAllEnvs();
      vi.stubEnv('SFDT_MCP_READ_ONLY', '');
      await expect(start()).rejects.toThrow(/SFDT_MCP_READ_ONLY/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('U154: the tool list is not advertised as shareable: it depends on how the server was started', async () => {
    expect((await list()).cacheScope).toBe('session');
  });
});

describe('the arguments are checked against the declared schema before anything else', () => {
  const bad = {
    boolean: ['true', 'false', 1, 0, {}],
    number: ['5', -1, true, [1]],
    integer: ['5', -1, 1.5],
    string: ['--notify', '-x', ' --notify', 7, true, ['x'], {}],
    array: ['x', [7], ['--org'], [['x']]],
    object: ['x', ['x'], { '--x': 'y' }, { 'A=1,B': 'y' }, { A: { b: 1 } }, { A: null }],
  };
  const ARGUMENTS = TOOLS.flatMap((tool) => Object.entries(tool.inputSchema.properties)
    .filter(([key]) => key !== 'projectRoot')
    .map(([key, schema]) => [tool.name, key, schema]));

  it('U154: every argument of every tool declares a type', () => {
    expect(ARGUMENTS.length).toBeGreaterThan(150);
    expect(ARGUMENTS.filter(([, , schema]) => !bad[schema.type])).toEqual([]);
  });

  it.each(ARGUMENTS)('U154: %s refuses a wrong %s, and runs and asks nothing', async (name, key, schema) => {
    const freeText = ['sfdt_packages_note.notes', 'sfdt_apex_run.apexCode'].includes(`${name}.${key}`);
    const values = bad[schema.type].filter((v) => (!freeText || typeof v !== 'string')
      && !(`${name}.${key}` === 'sfdt_pr_comment.pr' && v === 7));
    if (schema.enum) values.push('other', schema.enum[0].toUpperCase(), `${schema.enum[0]} --notify`);
    for (const value of values) {
      const res = await call(name, { confirmExecution: true, [key]: value });
      expect(res.isError, JSON.stringify(value)).toBe(true);
      expect(res.text, JSON.stringify(value)).toContain(`Argument "${key}" of ${name}`);
      expect(res.text).toMatch(/Nothing was run/);
      if (typeof value === 'string' && value.includes('--')) expect(res.text).not.toContain('--notify');
    }
    expect(execa).not.toHaveBeenCalled();
    expect(isProductionOrg).not.toHaveBeenCalled();
  });

  it('U154: the text "false" is no yes: nothing is committed, enabled or run', async () => {
    for (const [name, args] of [
      ['sfdt_release', { commit: 'false', confirmExecution: true }],
      ['sfdt_release', { confirmExecution: 'false' }],
      ['sfdt_automation_set', { type: 'flow', name: 'Example', enable: 'false', confirmExecution: true }],
      ['sfdt_retrofit', { source: 'a', target: 'b', execute: 'false', confirmExecution: true }],
    ]) expect((await call(name, args)).isError, name).toBe(true);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U154: a class name cannot smuggle a second word into the list the scripts split', async () => {
    for (const [name, key] of [['sfdt_validate', 'testClasses'], ['sfdt_deploy', 'testClasses'], ['sfdt_test', 'classNames']]) {
      for (const value of ['ATest --test-level NoTestRun', 'ATest,BTest', '']) {
        expect((await call(name, { targetOrg: 'uat', [key]: [value], confirmExecution: true })).isError, `${name} ${value}`).toBe(true);
      }
      expect((await call(name, { targetOrg: 'uat', [key]: ['ATest', 'ns__BTest', 'ns.CTest'], confirmExecution: true })).isError, name).toBe(false);
    }
  });

  it('U154: a tool that writes refuses an argument it does not have, because it may be the one that was to stop it', async () => {
    for (const args of [{ dryRun: true }, { checkOnly: 'yes' }, { targetOrg: 'uat' }]) {
      const res = await call('sfdt_data_delete', { set: 'x', org: 'uat', confirmExecution: true, ...args });
      expect(res.isError).toBe(true);
      expect(res.text).toContain(`has no argument "${Object.keys(args)[0]}"`);
    }
    expect(execa).not.toHaveBeenCalled();
    expect((await call('sfdt_data_delete', { set: 'x', org: 'uat', dryRun: false, production: true, confirmExecution: true })).isError).toBe(false);
    expect((await call('sfdt_scan', { org: null, verbose: true })).isError).toBe(false);
    expect(child().argv).toEqual(['scan', '--json']);
  });

  it('U154: a required argument that is missing is named', async () => {
    const res = await call('sfdt_field_usage', {});
    expect(res.text).toContain('needs "object"');
    expect((await call('sfdt_data_import', { confirmExecution: true })).text).toContain('needs "set"');
    expect(execa).not.toHaveBeenCalled();
  });

  it('U154: every declared example passes', async () => {
    for (const tool of TOOLS) {
      for (const { input } of tool.examples ?? []) {
        const res = await call(tool.name, { ...input, ...(input.confirmExecution && { confirmOrg: 'x' }) });
        expect(res.text, tool.name).not.toMatch(/^Error executing tool .*(Argument|has no argument|needs ")/);
      }
    }
  });

  it('U154: sfdt_events_tail takes the replay codes -1 and -2, and nothing else that begins with a dash', async () => {
    for (const replay of ['-1', '-2', 'all', 'new', '12345']) {
      expect((await call('sfdt_events_tail', { channel: 'Example__e', replay })).isError, replay).toBe(false);
      expect(child().argv).toEqual(['events', 'tail', 'Example__e', '--json', '--replay', replay]);
    }
    execa.mockClear();
    for (const replay of ['-3', '-2 --org', '-2\n', ' -2', '--org', '-o', ['-2'], -2]) {
      expect((await call('sfdt_events_tail', { channel: 'Example__e', replay })).isError, JSON.stringify(replay)).toBe(true);
    }
    expect((await call('sfdt_events_tail', { channel: '-2' })).isError).toBe(true);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U154: sfdt_pr_comment takes the number of a pull request as a number too, if it can be one', async () => {
    for (const pr of [7, '7']) {
      expect((await call('sfdt_pr_comment', { pr, confirmExecution: true })).isError).toBe(false);
      expect(child().argv.slice(-2)).toEqual(['--pr', '7']);
    }
    execa.mockClear();
    for (const pr of [0, -7, 1.5, 1e21, true, [7], '-7', '--host']) {
      expect((await call('sfdt_pr_comment', { pr, confirmExecution: true })).isError, JSON.stringify(pr)).toBe(true);
    }
    expect((await call('sfdt_pr_comment', { type: 7, confirmExecution: true })).isError).toBe(true);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U154: free text may begin with a dash', async () => {
    expect((await call('sfdt_packages_note', { namespace: 'abc', notes: '- a list', confirmExecution: true })).isError).toBe(false);
    expect((await call('sfdt_apex_run', { apexCode: '-1;', confirmExecution: true })).isError).toBe(false);
  });
});

describe('annotations', () => {
  it('U155: every tool says whether it only reads and whether it can destroy', async () => {
    for (const tool of (await list()).tools) {
      const { readOnlyHint, destructiveHint } = tool.annotations;
      const { mutating, writesFiles } = POLICY_TOOLS[tool.name] ?? {};
      expect(readOnlyHint, tool.name).toBe(!mutating && !writesFiles);
      expect(typeof destructiveHint, tool.name).toBe('boolean');
      if (readOnlyHint) expect(destructiveHint, tool.name).toBe(false);
    }
  });

  it('U155: what overwrites or deletes is destructive; what only adds is not', async () => {
    const byName = Object.fromEntries((await list()).tools.map((t) => [t.name, t.annotations.destructiveHint]));
    for (const name of ['sfdt_deploy', 'sfdt_quick_deploy', 'sfdt_rollback', 'sfdt_data_delete', 'sfdt_record_edit', 'sfdt_apex_run', 'sfdt_scratch_delete', 'sfdt_retrieve']) {
      expect(byName[name], name).toBe(true);
    }
    for (const name of ['sfdt_scratch_create', 'sfdt_record_clone', 'sfdt_data_import', 'sfdt_permissions_assign']) {
      expect(byName[name], name).toBe(false);
    }
  });
});

describe('a person confirms a write to an org that may be production', () => {
  const ARGS = {
    sfdt_deploy: { targetOrg: 'prod' },
    sfdt_quick_deploy: { targetOrg: 'prod', validationJobId: '0Af000000000001AAA' },
    sfdt_rollback: { org: 'prod' },
    sfdt_apex_trace: { org: 'prod', action: 'start' },
    sfdt_agent_test: { org: 'prod', spec: 'ExampleEval' },
    sfdt_apex_run: { org: 'prod', apexCode: 'Integer i = 1;' },
    sfdt_record_edit: { org: 'prod', id: '001000000000001AAA', fields: { Name: 'x' } },
    sfdt_record_clone: { org: 'prod', id: '001000000000001AAA' },
    sfdt_permissions_grant: { org: 'prod', parent: 'Example', fields: ['Account.Name'], level: 'read' },
    sfdt_permissions_fix: { org: 'prod', object: 'Account' },
    sfdt_automation_set: { org: 'prod', type: 'flow', name: 'Example', enable: true },
    sfdt_events_publish: { org: 'prod', event: 'Example__e', fields: { Status__c: 'x' } },
    sfdt_data_import: { org: 'prod', set: 'example' },
    sfdt_data_load: { org: 'prod', set: 'example' },
    sfdt_data_delete: { org: 'prod', set: 'example' },
    sfdt_ledger_undo: { id: 'known' },
    sfdt_permissions_assign: { org: 'prod', parent: 'Example', user: 'user@example.invalid' },
    sfdt_retrofit: { source: 'dev', target: 'prod', execute: true },
  };
  const WRITERS = Object.keys(ARGS);

  it('U158: every mutating tool says which argument names the org it writes to, or that it writes to none', () => {
    for (const [name, meta] of Object.entries(POLICY_TOOLS)) {
      if (!meta.mutating) continue;
      expect(meta, name).toHaveProperty('orgArg');
    }
    const writers = Object.keys(POLICY_TOOLS).filter((n) => POLICY_TOOLS[n].orgArg);
    expect(WRITERS.filter((n) => !writers.includes(n))).toEqual([]);
    expect(writers.filter((n) => !ARGS[n])).toEqual([]);
  });

  it.each(WRITERS)('U155, U158: %s asks the person through the client, naming the org, and runs nothing before the answer', async (name) => {
    isProductionOrg.mockResolvedValue(true);
    state.capabilities = { elicitation: { form: {} } };
    state.elicit = vi.fn(async () => {
      expect(execa).not.toHaveBeenCalled();
      return { action: 'accept', content: { org: 'prod' } };
    });
    const res = await call(name, { ...ARGS[name], confirmExecution: true });
    expect(res.isError, res.text).toBe(false);
    expect(isProductionOrg).toHaveBeenCalledWith('prod', expect.objectContaining({ fresh: true }));
    expect(state.elicit).toHaveBeenCalledTimes(1);
    expect(state.elicit.mock.calls[0][0].message).toContain('"prod"');
    expect(state.elicit.mock.calls[0][0].message).toContain(name);
    expect(execa).toHaveBeenCalled();
  });

  it.each(WRITERS)('U155, U158: %s with every value a model can set (confirmExecution, production, confirmOrg) still needs the person', async (name) => {
    isProductionOrg.mockResolvedValue(true);
    state.capabilities = { elicitation: { form: {} } };
    for (const answer of [
      { action: 'decline' },
      { action: 'cancel' },
      { action: 'accept', content: { org: 'other' } },
      { action: 'accept' },
    ]) {
      state.elicit = vi.fn(async () => answer);
      const res = await call(name, { ...ARGS[name], confirmExecution: true, production: true, confirmOrg: 'prod' });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/Nothing was run/);
    }
    state.elicit = vi.fn(async () => { throw new Error('Request timed out'); });
    const res = await call(name, { ...ARGS[name], confirmExecution: true, confirmOrg: 'prod' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/Request timed out/);
    expect(execa).not.toHaveBeenCalled();
  });

  it.each(WRITERS)('U158: %s on a client that cannot ask needs confirmOrg with the alias; production: true is not enough', async (name) => {
    isProductionOrg.mockResolvedValue(true);
    for (const extra of [{}, { production: true }, { confirmOrg: 'other' }]) {
      const res = await call(name, { ...ARGS[name], confirmExecution: true, ...extra });
      expect(res.isError).toBe(true);
      expect(res.text).toContain('confirmOrg: "prod"');
      expect(res.text).toMatch(/Nothing was run/);
    }
    expect((await call(name, { ...ARGS[name], confirmExecution: true, confirmOrg: true })).isError).toBe(true);
    expect(execa).not.toHaveBeenCalled();
    const res = await call(name, { ...ARGS[name], confirmExecution: true, confirmOrg: 'prod' });
    expect(res.isError, res.text).toBe(false);
    expect(execa).toHaveBeenCalled();
  });

  it.each(WRITERS)('U158: %s on a confirmed sandbox needs only confirmExecution', async (name) => {
    isProductionOrg.mockResolvedValue(false);
    state.capabilities = { elicitation: { form: {} } };
    const res = await call(name, { ...ARGS[name], confirmExecution: true });
    expect(res.isError, res.text).toBe(false);
    expect(state.elicit).not.toHaveBeenCalled();
    expect(execa).toHaveBeenCalled();
  });

  it.each(['dev-edition', 'lookup-fails'])('U158: a client that cannot ask can still work in %s: confirmOrg opens it', async (org) => {
    isProductionOrg.mockResolvedValue(true);
    const refused = await call('sfdt_record_edit', { ...ARGS.sfdt_record_edit, org, confirmExecution: true });
    expect(refused.isError).toBe(true);
    expect(execa).not.toHaveBeenCalled();
    const res = await call('sfdt_record_edit', { ...ARGS.sfdt_record_edit, org, confirmExecution: true, confirmOrg: org });
    expect(res.isError).toBe(false);
    expect(child().argv).toEqual(expect.arrayContaining(['--org', org]));
  });

  it('U158, I130: the prompt and the refusal say whether the org answered or could not be asked', async () => {
    isProductionOrg.mockResolvedValue(true);
    expect((await call('sfdt_record_edit', { ...ARGS.sfdt_record_edit, confirmExecution: true })).text)
      .toContain('"prod" says it is not a sandbox, so it is treated as production.');
    isProductionOrg.mockImplementation(async (alias, { onUnknown }) => {
      await onUnknown(`Could not tell whether "${alias}" is a sandbox (no\u001b[31m answer). Treating it as production.`);
      return true;
    });
    const refused = await call('sfdt_record_edit', { ...ARGS.sfdt_record_edit, confirmExecution: true });
    state.capabilities = { elicitation: { form: {} } };
    state.elicit = vi.fn(async () => ({ action: 'decline' }));
    await call('sfdt_record_edit', { ...ARGS.sfdt_record_edit, confirmExecution: true });
    for (const text of [refused.text, state.elicit.mock.calls[0][0].message]) {
      expect(text).toContain('Could not tell whether "prod" is a sandbox');
      expect(text).not.toContain('says it is not a sandbox');
      expect(text).not.toContain('\u001b');
    }
  });

  it('U158: the default org is asked about by name, and is the org that is then used', async () => {
    isProductionOrg.mockResolvedValue(true);
    const { org: _org, ...args } = ARGS.sfdt_record_edit;
    const refused = await call('sfdt_record_edit', { ...args, confirmExecution: true });
    expect(refused.text).toContain('confirmOrg: "main-org"');
    await call('sfdt_record_edit', { ...args, confirmExecution: true, confirmOrg: 'main-org' });
    expect(child().argv).toEqual(expect.arrayContaining(['--org', 'main-org']));
  });

  it('U158: the CLI is told about the confirmation, so it does not ask again', async () => {
    isProductionOrg.mockResolvedValue(true);
    for (const [name, flag] of [['sfdt_events_publish', '--production'], ['sfdt_data_load', '--production'], ['sfdt_ledger_undo', '--production'], ['sfdt_rollback', '--confirm-org']]) {
      await call(name, { ...ARGS[name], confirmExecution: true, confirmOrg: 'prod' });
      expect(child().argv, name).toContain(flag);
    }
    await call('sfdt_permissions_grant', { ...ARGS.sfdt_permissions_grant, confirmExecution: true, confirmOrg: 'prod' });
    const { argv } = child();
    expect(argv.indexOf('--production')).toBeLessThan(argv.indexOf('--'));
  });

  it('U158: a dry run writes nothing and is not asked about; reading tools are not either', async () => {
    isProductionOrg.mockResolvedValue(true);
    for (const name of ['sfdt_permissions_assign', 'sfdt_record_edit', 'sfdt_events_publish', 'sfdt_automation_set', 'sfdt_permissions_grant', 'sfdt_permissions_fix', 'sfdt_record_clone']) {
      const res = await call(name, { ...ARGS[name], dryRun: true, confirmExecution: true });
      expect(res.isError, name).toBe(false);
      expect(child().argv, name).toContain('--dry-run');
    }
    execa.mockClear();
    expect((await call('sfdt_data_delete', { ...ARGS.sfdt_data_delete, dryRun: true, confirmExecution: true })).isError).toBe(true);
    expect(execa).not.toHaveBeenCalled();
    await call('sfdt_validate', { targetOrg: 'prod' });
    await call('sfdt_retrofit', { source: 'dev', target: 'prod', confirmExecution: true });
    expect(execa).toHaveBeenCalledTimes(2);
  });

  it('U158: a call that would be refused anyway is refused before the person or sf is asked', async () => {
    state.capabilities = { elicitation: { form: {} } };
    for (const [name, args] of [
      ['sfdt_deploy', { targetOrg: 'prod' }],
      ['sfdt_deploy', { targetOrg: 'prod', dryRun: true, confirmExecution: true }],
      ['sfdt_data_delete', { org: 'prod', set: '--all', confirmExecution: true }],
    ]) {
      expect((await call(name, args)).isError).toBe(true);
    }
    expect(isProductionOrg).not.toHaveBeenCalled();
    expect(state.elicit).not.toHaveBeenCalled();
  });

  it('U158: a request the client cancelled or stopped waiting for runs nothing, even when the person agrees later', async () => {
    isProductionOrg.mockResolvedValue(true);
    state.capabilities = { elicitation: { form: {} } };
    for (const name of WRITERS) {
      const request = new AbortController();
      let sent;
      state.elicit = vi.fn(async (_params, options) => {
        sent = options.signal;
        request.abort();
        return { action: 'accept', content: { org: 'prod' } };
      });
      const res = await call(name, { ...ARGS[name], confirmExecution: true }, { signal: request.signal });
      expect(sent, name).toBe(request.signal);
      expect(res.isError, name).toBe(true);
      expect(res.text, name).toMatch(/cancelled.*Nothing was run/);
    }
    expect(execa).not.toHaveBeenCalled();
  });

  it('U158: a request cancelled before the question is not asked about, and a cancelled read does not start', async () => {
    isProductionOrg.mockResolvedValue(true);
    state.capabilities = { elicitation: { form: {} } };
    const during = new AbortController();
    isProductionOrg.mockImplementation(async () => { during.abort(); return true; });
    expect((await call('sfdt_deploy', { ...ARGS.sfdt_deploy, confirmExecution: true }, { signal: during.signal })).isError).toBe(true);
    expect((await call('sfdt_scan', {}, { signal: AbortSignal.abort() })).isError).toBe(true);
    expect(state.elicit).not.toHaveBeenCalled();
    expect(execa).not.toHaveBeenCalled();
  });

  it('U158: a long argument is cut with a note, and inline Apex is named with its full length', async () => {
    isProductionOrg.mockResolvedValue(true);
    state.capabilities = { elicitation: { form: {} } };
    state.elicit = vi.fn(async () => ({ action: 'decline' }));
    await call('sfdt_apex_run', { org: 'prod', apexCode: `${'// pad\n'.repeat(600)}delete x;`, confirmExecution: true });
    const { message } = state.elicit.mock.calls[0][0];
    expect(message).toMatch(/\d+ more characters are not shown/);
    expect(message).toContain('The inline Apex code is 4209 characters long.');
    expect(message).not.toContain('delete x');
  });

  it('U158: a ledger entry that does not exist is refused, because nobody knows its org', async () => {
    const res = await call('sfdt_ledger_undo', { id: 'gone', confirmExecution: true, confirmOrg: 'prod' });
    expect(res.isError).toBe(true);
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('tools for what the retired DX MCP server covered', () => {
  it('G07: sfdt_org_list returns the orgs without their secrets, whatever the toolset', async () => {
    listOrgs.mockResolvedValue([{ alias: 'uat', username: 'user@example.invalid', kind: 'sandbox' }]);
    await start({ toolsets: 'metadata', readOnly: true });
    const res = await call('sfdt_org_list');
    expect(res.isError).toBe(false);
    expect(JSON.parse(res.text)).toEqual({ orgs: [{ alias: 'uat', username: 'user@example.invalid', kind: 'sandbox' }] });
    listOrgs.mockRejectedValue(new Error('sf org list failed: no readable answer'));
    expect((await call('sfdt_org_list')).isError).toBe(true);
  });

  it('G07: sfdt_retrieve overwrites local source, so it needs confirmExecution, and passes the selection on', async () => {
    const refused = await call('sfdt_retrieve', { metadata: ['ApexClass:One'] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/confirmExecution/);
    expect(execa).not.toHaveBeenCalled();
    await call('sfdt_retrieve', { metadata: ['ApexClass:One', 'Layout'], org: 'uat', confirmExecution: true });
    expect(child().argv).toEqual(['pull', '--json', '--metadata', 'ApexClass:One', '--metadata', 'Layout', '--org', 'uat']);
    expect(isProductionOrg).not.toHaveBeenCalled();
  });

  it('G07: sfdt_retrieve takes no path outside the project', async () => {
    for (const manifest of ['/etc/passwd', '../package.xml']) {
      const res = await call('sfdt_retrieve', { manifest, confirmExecution: true });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/manifest/);
    }
    expect(execa).not.toHaveBeenCalled();
  });

  it('G07: sfdt_agent_test passes its arguments on, and a failed test is an error with the cases', async () => {
    execa.mockResolvedValue(failed('Pass rate 50.0%', { outcome: 'fail', passed: false, testCases: [{}] }));
    const res = await call('sfdt_agent_test', { spec: 'ExampleEval', org: 'uat', wait: 5, threshold: 80, confirmExecution: true });
    expect(child().argv).toEqual(['agent-test', '--json', '--spec', 'ExampleEval', '--org', 'uat', '--wait', '5', '--threshold', '80']);
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.text).data.outcome).toBe('fail');
  });

  it('G07: sfdt_permissions_assign runs the command that records the change', async () => {
    await call('sfdt_permissions_assign', { parent: 'Example', user: 'user@example.invalid', org: 'uat', confirmExecution: true });
    expect(child().argv).toEqual(['permissions', 'assign', '--json', '--yes', '--parent', 'Example', '--user', 'user@example.invalid', '--org', 'uat']);
  });
});

describe('inline Apex of sfdt_apex_run', () => {
  it('U158, U159: the file with the code is there when the command runs, also after a person took time to answer, and is gone afterwards', async () => {
    isProductionOrg.mockResolvedValue(true);
    state.capabilities = { elicitation: { form: {} } };
    state.elicit = vi.fn(async () => {
      await new Promise((r) => { setTimeout(r, 50); });
      return { action: 'accept', content: { org: 'prod' } };
    });
    let file;
    execa.mockImplementation(async (_node, argv) => {
      file = argv[argv.indexOf('--file') + 1];
      await new Promise((r) => { setTimeout(r, 20); });
      expect(readFileSync(file, 'utf8')).toBe('Integer i = 1;');
      return ok();
    });
    const res = await call('sfdt_apex_run', { org: 'prod', apexCode: 'Integer i = 1;', confirmExecution: true });
    expect(res.isError, res.text).toBe(false);
    expect(existsSync(file)).toBe(false);
  });
});

describe('sfdt_rollback after a person agreed', () => {
  it('passes the agreed org to the CLI as its confirmation', async () => {
    isProductionOrg.mockResolvedValue(true);
    state.capabilities = { elicitation: { form: {} } };
    state.elicit = vi.fn(async () => ({ action: 'accept', content: { confirmOrg: 'prod', org: 'prod', alias: 'prod', confirm: 'prod' } }));
    await call('sfdt_rollback', { org: 'prod', confirmExecution: true });
    const { argv } = child();
    expect(argv[argv.indexOf('--confirm-org') + 1]).toBe('prod');
    expect(argv).toContain('--confirm-org');
  });
});

it('a confirmed sfdt_ledger_undo passes --yes, without which the CLI refuses', async () => {
  await call('sfdt_ledger_undo', { id: 'known', confirmExecution: true });
  expect(child().argv).toEqual(expect.arrayContaining(['ledger', 'undo', 'known', '--yes']));
});
