import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ handlers: new Map(), capabilities: undefined, elicit: null }));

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
vi.mock('../../src/lib/mcp-parking.js', () => ({
  parkIfNeeded: vi.fn((v) => v),
  getParkedResult: vi.fn(async () => ({ parked: 'data' })),
}));

import { execa } from 'execa';
import { SfdtMcpServer, TOOLS } from '../../src/lib/mcp-server.js';

const ok = (result = {}, warnings = []) => ({
  exitCode: 0, stdout: JSON.stringify({ status: 0, result, warnings }), stderr: '',
});
const call = async (name, args = {}) => {
  const res = await state.handlers.get('call-tool')({ params: { name, arguments: args } }, undefined);
  let body = null;
  try {
    body = JSON.parse(res.content[0].text);
  } catch {
    body = null;
  }
  return { isError: res.isError === true, text: res.content[0].text, body };
};
const childArgv = () => execa.mock.calls.at(-1)[1].slice(1);
const props = (name) => TOOLS.find((t) => t.name === name).inputSchema.properties;
const describedAs = (name) => TOOLS.find((t) => t.name === name).description;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  state.handlers.clear();
  state.elicit = vi.fn();
  execa.mockResolvedValue(ok());
  await new SfdtMcpServer().start();
});

describe('sfdt_apex_trace', () => {
  it('U165: starts and stops a class or trigger flag, and says what such a flag does', async () => {
    expect(props('sfdt_apex_trace').class.type).toBe('string');
    expect(props('sfdt_apex_trace').trigger.type).toBe('string');
    expect(describedAs('sfdt_apex_trace')).toMatch(/user trace flag is still needed to get a log/);
    await call('sfdt_apex_trace', { action: 'start', org: 'dev', class: 'XtwoCalc', duration: 30, confirmExecution: true });
    expect(childArgv()).toEqual(['apex', 'trace', 'start', '--json', '--org', 'dev', '--class', 'XtwoCalc', '--duration', '30']);
    await call('sfdt_apex_trace', { action: 'stop', org: 'dev', trigger: 'AccountTrigger', confirmExecution: true });
    expect(childArgv()).toEqual(['apex', 'trace', 'stop', '--json', '--org', 'dev', '--trigger', 'AccountTrigger']);
  });

  it('U165: a class name that starts with a dash is refused and nothing runs', async () => {
    const res = await call('sfdt_apex_trace', { action: 'start', class: '--all', confirmExecution: true });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/Nothing was run/);
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('sfdt_apex_run', () => {
  it('U166: debugLevel and categoryLevels reach sfdt apex run, so the log comes back with the result', async () => {
    expect(props('sfdt_apex_run').debugLevel.type).toBe('string');
    expect(props('sfdt_apex_run').categoryLevels).toMatchObject({ type: 'array', items: { type: 'string' } });
    expect(describedAs('sfdt_apex_run')).toMatch(/active trace flag/);
    execa.mockResolvedValue(ok({ success: true, compiled: true, logs: '68.0 APEX_CODE,FINER' }));
    const res = await call('sfdt_apex_run', { org: 'dev', apexCode: 'System.debug(1);', debugLevel: 'DETAIL', confirmExecution: true });
    expect(res.body).toMatchObject({ success: true, logs: '68.0 APEX_CODE,FINER' });
    expect(childArgv().slice(-4)).toEqual(['--org', 'dev', '--debug-level', 'DETAIL']);
    await call('sfdt_apex_run', { org: 'dev', apexCode: 'System.debug(1);', categoryLevels: ['Apex_code=FINEST', 'Db=NONE'], confirmExecution: true });
    expect(childArgv().slice(-4)).toEqual(['--category-level', 'Apex_code=FINEST', '--category-level', 'Db=NONE']);
  });

  it('U166: both inputs at once are refused and nothing runs', async () => {
    const res = await call('sfdt_apex_run', { apexCode: 'System.debug(1);', debugLevel: 'DETAIL', categoryLevels: ['Db=FINE'], confirmExecution: true });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/not both/);
    expect(execa).not.toHaveBeenCalled();
  });
});
