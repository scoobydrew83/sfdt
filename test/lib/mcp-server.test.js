import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';

const mockRegisteredHandlers = new Map();

vi.mock('@modelcontextprotocol/sdk/server/index.js', () => {
  class MockServer {
    constructor(info, options) {
      this.info = info;
      this.options = options;
    }
    setRequestHandler(schema, handler) {
      mockRegisteredHandlers.set(schema, handler);
    }
    async connect(transport) {
      this.transport = transport;
    }
  }
  return {
    Server: MockServer,
  };
});

vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({
  StdioServerTransport: vi.fn(),
}));

vi.mock('@modelcontextprotocol/sdk/types.js', () => ({
  CallToolRequestSchema: 'call-tool',
  ListToolsRequestSchema: 'list-tools',
}));

vi.mock('execa', () => ({
  execa: vi.fn().mockResolvedValue({ exitCode: 0, stdout: '{"status":0,"result":{"mock":true},"warnings":[]}', stderr: '' }),
}));

vi.mock('fs-extra', () => ({
  default: {
    pathExists: vi.fn().mockResolvedValue(true),
    readJson: vi.fn().mockResolvedValue({ latest: 'json' }),
    readdir: vi.fn().mockResolvedValue([]),
    realpath: vi.fn().mockImplementation(async (p) => p),
  },
}));

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn().mockResolvedValue({
    _projectRoot: '/project',
    _configDir: '/project/.sfdt',
    projectName: 'Test Project',
    defaultOrg: 'dev',
    logDir: '/project/logs',
  }),
  findProjectRoot: vi.fn().mockReturnValue(null),
}));

vi.mock('../../src/lib/org-facts.js', async (original) => ({
  ...(await original()),
  isProductionOrg: vi.fn(async () => false),
}));

vi.mock('../../src/lib/mcp-parking.js', () => ({
  parkIfNeeded: vi.fn().mockImplementation((val) => val),
  getParkedResult: vi.fn().mockResolvedValue({ parked: 'data' }),
}));

import { execa } from 'execa';
import fs from 'fs-extra';
import { loadConfig, findProjectRoot } from '../../src/lib/config.js';
import { SfdtMcpServer, TOOLS } from '../../src/lib/mcp-server.js';
import { parkIfNeeded, getParkedResult } from '../../src/lib/mcp-parking.js';

describe('SfdtMcpServer', () => {
  let mcpServer;

  const PROJECT_BOUND_ROOT = '/project';

  async function startNeutralServer() {
    mockRegisteredHandlers.clear();
    loadConfig.mockReset();
    loadConfig.mockRejectedValueOnce(new Error('no configured project in cwd'));
    findProjectRoot.mockReturnValue(null);
    const server = new SfdtMcpServer();
    await server.start();
    return server;
  }

  async function startWithUnloadableConfig(root = PROJECT_BOUND_ROOT) {
    mockRegisteredHandlers.clear();
    loadConfig.mockReset();
    loadConfig.mockRejectedValueOnce(new Error('Failed to parse /project/.sfdt/config.json'));
    findProjectRoot.mockReturnValue(root);
    const server = new SfdtMcpServer();
    await server.start();
    return server;
  }

  beforeEach(async () => {
    mockRegisteredHandlers.clear();
    vi.clearAllMocks();
    loadConfig.mockReset();
    loadConfig.mockResolvedValueOnce({
      _projectRoot: PROJECT_BOUND_ROOT,
      _configDir: `${PROJECT_BOUND_ROOT}/.sfdt`,
      logDir: `${PROJECT_BOUND_ROOT}/logs`,
      defaultOrg: 'dev',
    });
    mcpServer = new SfdtMcpServer();
    await mcpServer.start();
  });

  it('registers handlers and connects on start', () => {
    expect(mockRegisteredHandlers.has('list-tools')).toBe(true);
    expect(mockRegisteredHandlers.has('call-tool')).toBe(true);
  });

  it('handles list-tools request', async () => {
    const handler = mockRegisteredHandlers.get('list-tools');
    const result = await handler({});
    expect(result.tools).toBeDefined();
    expect(result.tools.some((t) => t.name === 'sfdt_preflight')).toBe(true);
    expect(result.ttlMs).toBe(86_400_000);
    expect(result.cacheScope).toBe('session');
  });

  it('advertises optional projectRoot on every tool schema', () => {
    for (const tool of TOOLS) {
      expect(tool.inputSchema.properties.projectRoot, tool.name).toEqual(
        expect.objectContaining({ type: 'string' })
      );
    }
  });

  it('starts without a default project so clients can provide projectRoot per call', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    loadConfig.mockRejectedValueOnce(new Error('no configured project in cwd'));
    mockRegisteredHandlers.clear();

    const neutralServer = new SfdtMcpServer();
    await neutralServer.start();

    expect(exitSpy).not.toHaveBeenCalled();
    expect(mockRegisteredHandlers.has('list-tools')).toBe(true);
    expect(mockRegisteredHandlers.has('call-tool')).toBe(true);
    exitSpy.mockRestore();
  });

  describe('call-tool actions', () => {
    const callTool = (name, args = {}) =>
      mockRegisteredHandlers.get('call-tool')({ params: { name, arguments: args } });

    it('routes a call through configuration loaded from explicit projectRoot', async () => {
      await startNeutralServer();
      const callNeutral = (name, args = {}) =>
        mockRegisteredHandlers.get('call-tool')({ params: { name, arguments: args } });
      loadConfig.mockResolvedValueOnce({
        _projectRoot: '/workspace/customer-project',
        _configDir: '/workspace/customer-project/.sfdt',
        defaultOrg: 'customer-dev',
        logDir: '/workspace/customer-project/logs',
      });
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'preflight pass', stderr: '' });

      await callNeutral('sfdt_preflight', {
        projectRoot: '/workspace/customer-project',
        strict: true,
      });

      expect(loadConfig).toHaveBeenCalledWith('/workspace/customer-project');
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['preflight', '--strict']),
        expect.objectContaining({ cwd: '/workspace/customer-project' })
      );
    });

    it('rejects an invalid explicit projectRoot without executing a command', async () => {
      await startNeutralServer();
      const callNeutral = (name, args = {}) =>
        mockRegisteredHandlers.get('call-tool')({ params: { name, arguments: args } });
      loadConfig.mockRejectedValueOnce(new Error('project is not initialized with .sfdt'));

      const result = await callNeutral('sfdt_preflight', {
        projectRoot: '/workspace/not-a-project',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('project is not initialized');
      expect(execa).not.toHaveBeenCalled();
    });

    it('isolates concurrent calls routed to different project roots', async () => {
      await startNeutralServer();
      const callTool = (name, args = {}) =>
        mockRegisteredHandlers.get('call-tool')({ params: { name, arguments: args } });
      loadConfig.mockImplementation(async (root) => ({
        _projectRoot: root || '/project',
        _configDir: `${root || '/project'}/.sfdt`,
        logDir: `${root || '/project'}/logs`,
      }));
      execa.mockImplementation(async (_command, _args, options) => {
        await new Promise((resolve) => setTimeout(resolve, options.cwd.endsWith('one') ? 10 : 1));
        return { exitCode: 0, stdout: options.cwd, stderr: '' };
      });

      const [one, two] = await Promise.all([
        callTool('sfdt_preflight', { projectRoot: '/workspace/one' }),
        callTool('sfdt_preflight', { projectRoot: '/workspace/two' }),
      ]);

      expect(one.content[0].text).toContain('/workspace/one');
      expect(two.content[0].text).toContain('/workspace/two');
      expect(execa.mock.calls.map((call) => call[2].cwd)).toEqual(
        expect.arrayContaining(['/workspace/one', '/workspace/two'])
      );
    });

    describe('a project-bound server is not redirectable', () => {
      it('refuses a projectRoot outside its own project, before running anything', async () => {
        execa.mockClear();
        const res = await callTool('sfdt_preflight', { projectRoot: '/workspace/other-customer' });

        expect(res.isError).toBe(true);
        expect(res.content[0].text).toMatch(/outside this server's project/);
        expect(execa).not.toHaveBeenCalled();
      });

      it('accepts its own root restated', async () => {
        loadConfig.mockResolvedValueOnce({
          _projectRoot: PROJECT_BOUND_ROOT,
          _configDir: `${PROJECT_BOUND_ROOT}/.sfdt`,
          logDir: `${PROJECT_BOUND_ROOT}/logs`,
        });
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });

        const res = await callTool('sfdt_preflight', { projectRoot: PROJECT_BOUND_ROOT });
        expect(res.isError).toBeFalsy();
        expect(execa).toHaveBeenCalled();
      });

      it('still allows omitting projectRoot entirely', async () => {
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });
        const res = await callTool('sfdt_preflight', {});
        expect(res.isError).toBeFalsy();
        expect(execa).toHaveBeenCalled();
      });

      it('accepts a subdirectory of its own root — it names the same project', async () => {
        const sub = path.join(PROJECT_BOUND_ROOT, 'force-app', 'main', 'default');
        loadConfig.mockResolvedValueOnce({
          _projectRoot: PROJECT_BOUND_ROOT,
          _configDir: `${PROJECT_BOUND_ROOT}/.sfdt`,
          logDir: `${PROJECT_BOUND_ROOT}/logs`,
        });
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });

        const res = await callTool('sfdt_preflight', { projectRoot: sub });
        expect(res.isError).toBeFalsy();
        expect(execa).toHaveBeenCalled();
      });

      it('still refuses a sibling that merely shares the root as a prefix', async () => {
        execa.mockClear();
        const res = await callTool('sfdt_preflight', { projectRoot: `${PROJECT_BOUND_ROOT}-evil` });

        expect(res.isError).toBe(true);
        expect(res.content[0].text).toMatch(/outside this server's project/);
        expect(execa).not.toHaveBeenCalled();
      });

      it('SFDT_MCP_PROJECT_ROOTS widens it deliberately', async () => {
        process.env.SFDT_MCP_PROJECT_ROOTS = ['/project', '/workspace/other-customer'].join(path.delimiter);
        loadConfig.mockResolvedValueOnce({
          _projectRoot: '/workspace/other-customer',
          _configDir: '/workspace/other-customer/.sfdt',
          logDir: '/workspace/other-customer/logs',
        });
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });

        const res = await callTool('sfdt_preflight', { projectRoot: '/workspace/other-customer' });
        expect(res.isError).toBeFalsy();
        expect(execa).toHaveBeenCalled();
        delete process.env.SFDT_MCP_PROJECT_ROOTS;
      });
    });

    describe('a project whose config will not load is still a project', () => {
      it('stays bound and refuses a foreign root when loadConfig throws at startup', async () => {
        const server = await startWithUnloadableConfig();
        expect(server).toBeDefined();
        execa.mockClear();

        const res = await callTool('sfdt_preflight', { projectRoot: '/workspace/other-customer' });

        expect(res.isError).toBe(true);
        expect(res.content[0].text).toMatch(/outside this server's project/);
        expect(execa).not.toHaveBeenCalled();
      });

      it('is neutral only when discovery finds no project at all', async () => {
        await startNeutralServer();
        loadConfig.mockResolvedValueOnce({
          _projectRoot: '/workspace/other-customer',
          _configDir: '/workspace/other-customer/.sfdt',
          logDir: '/workspace/other-customer/logs',
        });
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });

        const res = await callTool('sfdt_preflight', { projectRoot: '/workspace/other-customer' });
        expect(res.isError).toBeFalsy();
        expect(execa).toHaveBeenCalled();
      });
    });

    describe('SFDT_MCP_PROJECT_ROOTS pins which roots a server will serve', () => {
      afterEach(() => { delete process.env.SFDT_MCP_PROJECT_ROOTS; });

      it('refuses a root outside the allowlist, without running anything', async () => {
        process.env.SFDT_MCP_PROJECT_ROOTS = '/workspace/one';
        execa.mockClear();
        const res = await callTool('sfdt_preflight', { projectRoot: '/workspace/other' });
        expect(res.content[0].text).toMatch(/not in SFDT_MCP_PROJECT_ROOTS/);
        expect(execa).not.toHaveBeenCalled();
      });

      it('allows a root that is in the allowlist', async () => {
        process.env.SFDT_MCP_PROJECT_ROOTS = ['/workspace/one', '/workspace/two'].join(path.delimiter);
        loadConfig.mockImplementation(async (root) => ({
          _projectRoot: root || '/project', _configDir: `${root || '/project'}/.sfdt`, logDir: `${root || '/project'}/logs`,
        }));
        execa.mockResolvedValue({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });
        const res = await callTool('sfdt_preflight', { projectRoot: '/workspace/two' });
        expect(res.content[0].text).not.toMatch(/not in SFDT_MCP_PROJECT_ROOTS/);
      });

      it('is inert when unset — cross-project routing still works', async () => {
        await startNeutralServer();
        loadConfig.mockImplementation(async (root) => ({
          _projectRoot: root || '/project', _configDir: `${root || '/project'}/.sfdt`, logDir: `${root || '/project'}/logs`,
        }));
        execa.mockResolvedValue({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });
        const res = await callTool('sfdt_preflight', { projectRoot: '/workspace/anywhere' });
        expect(res.isError).toBeFalsy();
        expect(execa).toHaveBeenCalled();
      });
    });

    describe('guarded workarounds', () => {
      const confirmed = { confirmExecution: true };
      afterEach(() => {
        fs.realpath.mockImplementation(async (p) => p);
        delete process.env.SFDT_MCP_PROJECT_ROOTS;
      });

      it('compares the launch project by where it physically is', async () => {
        fs.realpath.mockImplementation(async (p) => p.replace(/^\/link/, '/physical'));
        mockRegisteredHandlers.clear();
        loadConfig.mockReset();
        loadConfig.mockResolvedValue({ _projectRoot: '/link/app', _configDir: '/link/app/.sfdt', logDir: '/link/app/logs' });
        await new SfdtMcpServer().start();
        const res = await callTool('sfdt_preflight', { projectRoot: '/physical/app' });
        expect(res.isError).toBeFalsy();
      });

      it('refuses a requested path that a symlink leads out of the project', async () => {
        fs.realpath.mockImplementation(async (p) => p.replace(/^\/project\/escape/, '/victim'));
        loadConfig.mockResolvedValue({ _projectRoot: '/project', _configDir: '/project/.sfdt', logDir: '/project/logs' });
        const res = await callTool('sfdt_preflight', { projectRoot: '/project/escape' });
        expect(res.content[0].text).toMatch(/outside this server's project/);
        expect(execa).not.toHaveBeenCalled();
      });

      it('checks the project that is served, not only the path that was asked for', async () => {
        process.env.SFDT_MCP_PROJECT_ROOTS = '/work/projA';
        loadConfig.mockResolvedValue({ _projectRoot: '/work', _configDir: '/work/.sfdt', logDir: '/work/logs' });
        const res = await callTool('sfdt_preflight', { projectRoot: '/work/projA' });
        expect(res.content[0].text).toMatch(/not in SFDT_MCP_PROJECT_ROOTS/);
        expect(execa).not.toHaveBeenCalled();
      });

      it('an argument name cannot forge a second log line', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        await callTool('sfdt_preflight', { 'x]\nMCP Call: sfdt_deploy argKeys=[': 1 });
        const line = errorSpy.mock.calls.flat().find((l) => l.startsWith('MCP Call: sfdt_preflight'));
        errorSpy.mockRestore();
        expect(line).toBeDefined();
        expect(line).not.toMatch(/\n|MCP Call.*MCP Call/s);
      });

      it.each(['import', 'load', 'delete'])('a confirmed sfdt data %s still refuses a set name that is a path or a flag', async (verb) => {
        for (const set of ['../../stage', '--production']) {
          const res = await callTool(`sfdt_data_${verb}`, { set, ...confirmed });
          expect(res.isError, set).toBe(true);
        }
        expect(execa).not.toHaveBeenCalled();
      });

      it('returns the fix plan, which is only in the output of the CLI', async () => {
        fs.pathExists.mockResolvedValueOnce(true);
        fs.readJson.mockResolvedValueOnce({ quality: 'score' });
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'PLAN: split the trigger', stderr: '' });
        const res = await callTool('sfdt_quality', { fixPlan: true });
        expect(res.content[0].text).toContain('PLAN: split the trigger');
      });
    });

    it('executes sfdt_preflight tool', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'preflight pass', stderr: '' });

      const result = await callTool('sfdt_preflight', { strict: true });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['preflight', '--strict']),
        expect.anything()
      );
      expect(result.content[0].text).toContain('preflight pass');
    });

    describe('sfdt_permissions_grant cannot smuggle flags through its variadic', () => {
      // `fields` is the ONLY caller-supplied array spread into child argv, and
      // its CLI target is a Commander variadic that also declares --production.
      // Commander consumes options anywhere in argv, including mid-variadic, so
      // an element beginning with `-` became a FLAG and vanished from the field
      // list. --production is the sole gate on guardProduction(), so a single
      // injected element disabled the production brake — reachable from org
      // text an LLM is holding in context.
      it('rejects a field element that is really a flag', async () => {
        const result = await callTool('sfdt_permissions_grant', {
          parent: 'Sales Ops',
          fields: ['Account.SSN__c', '--production'],
          level: 'edit',
          confirmExecution: true,
        });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/"fields".*must not begin with "-"/);
        expect(execa, 'the CLI must never be reached with an injected flag').not.toHaveBeenCalled();
      });

      it.each([
        ['--org', ['Account.A', '--org', 'EVIL']],
        ['-p shorthand', ['-p']],
        ['non-string', ['Account.A', 42]],
        ['empty array', []],
        ['shell metacharacters', ['Account.A; rm -rf /']],
        ['unqualified name', ['Account']],
      ])('rejects %s', async (_label, fields) => {
        const result = await callTool('sfdt_permissions_grant', {
          parent: 'P', fields, level: 'read', confirmExecution: true,
        });
        expect(result.isError).toBe(true);
        expect(execa).not.toHaveBeenCalled();
      });

      it('passes valid fields AFTER a `--` terminator so nothing later can be read as an option', async () => {
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{}', stderr: '' });

        await callTool('sfdt_permissions_grant', {
          parent: 'Sales Ops',
          fields: ['Account.Region__c', 'Account.Tier__c'],
          level: 'edit',
          confirmExecution: true,
        });

        const argv = execa.mock.calls[0][1];
        const dashDash = argv.indexOf('--');
        expect(dashDash, 'a `--` terminator must precede the variadic').toBeGreaterThan(-1);
        // Structural defence: everything after `--` is positional by definition,
        // so even a future validator gap cannot reopen the injection.
        expect(argv.slice(dashDash + 1)).toEqual(['Account.Region__c', 'Account.Tier__c']);
        expect(argv.indexOf('--parent')).toBeLessThan(dashDash);
      });
    });

    it('executes sfdt_drift tool', async () => {
      const payload = { driftStatus: 'PASS' };
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify(payload), stderr: '' });

      const result = await callTool('sfdt_drift', { org: 'prod' });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['drift', '--org', 'prod']),
        expect.anything()
      );
      expect(result.content[0].text).toContain('driftStatus');
    });

    it('U023: sfdt_drift passes the direction on and needs no confirmation for it', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ status: 0, result: { driftStatus: 'incomplete', notCompared: 1 } }), stderr: '' });

      const result = await callTool('sfdt_drift', { org: 'prod', direction: 'deploy' });
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['drift', '--json', '--org', 'prod', '--direction', 'deploy']), expect.anything());
      expect(result.content[0].text).toContain('incomplete');
    });

    it('U043: sfdt_retrofit passes includeDeletions on, behind the confirmation every retrofit needs', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ status: 0, result: { ok: true } }), stderr: '' });

      await callTool('sfdt_retrofit', { source: 'prod', target: 'dev', includeDeletions: true, confirmExecution: true });
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['retrofit', '--source', 'prod', '--target', 'dev', '--include-deletions']), expect.anything());

      execa.mockClear();
      await callTool('sfdt_retrofit', { source: 'prod', target: 'dev', includeDeletions: true });
      expect(execa).not.toHaveBeenCalled();
    });

    it('executes sfdt_coverage (read-only, --json, optional org)', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ orgWide: 82 }), stderr: '' });

      const result = await callTool('sfdt_coverage', { org: 'prod' });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['coverage', '--json', '--org', 'prod']),
        expect.anything()
      );
      expect(result.content[0].text).toContain('orgWide');
    });

    it('executes sfdt_scan (read-only metadata inventory)', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ types: [] }), stderr: '' });

      await callTool('sfdt_scan', {});
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['scan', '--json']),
        expect.anything()
      );
    });

    it('executes sfdt_dependencies with the required component name', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ references: [] }), stderr: '' });

      await callTool('sfdt_dependencies', { name: 'MyClass', org: 'dev' });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['dependencies', 'MyClass', '--json', '--org', 'dev']),
        expect.anything()
      );
    });

    it('executes sfdt_flow_scan and threads the optional org (flow scan queries the org)', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ flows: [] }), stderr: '' });

      await callTool('sfdt_flow_scan', { org: 'dev' });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['flow', 'scan', '--json', '--org', 'dev']),
        expect.anything()
      );
    });

    it('executes sfdt_flow_scan without org (falls back to config defaultOrg)', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ flows: [] }), stderr: '' });

      await callTool('sfdt_flow_scan', {});
      const call = execa.mock.calls.at(-1);
      expect(call[1]).toContain('flow');
      expect(call[1]).not.toContain('--org');
    });

    it('executes sfdt_history and threads type + limit', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ result: { runs: [], count: 0 } }), stderr: '' });

      await callTool('sfdt_history', { type: 'audit', limit: 10 });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['history', '--json', '--type', 'audit', '--limit', '10']),
        expect.anything()
      );
    });

    it('U002: executes sfdt_validate as a real validation (no --dry-run) and returns the job id', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{"validated":true,"jobId":"0Af000000000001AAA"}}', stderr: '' });

      const result = await callTool('sfdt_validate', { targetOrg: 'prod' });
      const argv = execa.mock.calls.at(-1)[1];
      expect(argv).toEqual(expect.arrayContaining(['deploy', '--skip-preflight']));
      expect(argv).not.toContain('--dry-run');
      expect(execa.mock.calls.at(-1)[2].env.SFDT_DRY_RUN).toBe('true');
      // Per-run deploy inputs are blanked: an exported value cannot turn the validation into a deployment.
      expect(execa.mock.calls.at(-1)[2].env.SFDT_DEPLOY_SOURCE_DIR).toBe('');
      expect(execa.mock.calls.at(-1)[2].env.SFDT_VALIDATION_JOB_ID).toBe('');
      expect(JSON.parse(result.content[0].text)).toMatchObject({ status: 0, result: { validated: true, jobId: '0Af000000000001AAA' } });
    });

    it('executes sfdt_compare tool and returns latest log when successful', async () => {
      fs.pathExists.mockResolvedValueOnce(true);
      fs.readJson.mockResolvedValueOnce({ compare: 'diff' });
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '', stderr: '' });

      const result = await callTool('sfdt_compare', { source: 'local', target: 'dev' });
      expect(fs.pathExists).toHaveBeenCalledWith(expect.stringContaining('compare-latest.json'));
      expect(result.content[0].text).toContain('compare');
    });

    it('executes sfdt_quality tool and returns quality logs', async () => {
      fs.pathExists.mockResolvedValueOnce(true);
      fs.readJson.mockResolvedValueOnce({ quality: 'score' });
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '', stderr: '' });

      const result = await callTool('sfdt_quality', { fixPlan: true });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['quality', '--fix-plan']),
        expect.anything()
      );
      expect(result.content[0].text).toContain('quality');
    });

    it('U091: sfdt_quality hands ruleSelector and severityThreshold to the CLI', async () => {
      execa.mockClear();
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'done', stderr: '' });

      await callTool('sfdt_quality', { ruleSelector: ['pmd:Security', 'sfge'], severityThreshold: 2 });

      const argv = execa.mock.calls[0][1];
      expect(argv.slice(argv.indexOf('quality'))).toEqual(['quality', '--rule-selector', 'pmd:Security', '--rule-selector', 'sfge', '--severity-threshold', '2']);
    });

    it('U091: sfdt_quality refuses a rule selector that starts with a dash and runs nothing', async () => {
      execa.mockClear();

      const result = await callTool('sfdt_quality', { ruleSelector: ['--org=prod'] });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('must not begin with "-"');
      expect(execa).not.toHaveBeenCalled();
    });

    it('U088: sfdt_quality is an error when the threshold failed the run', async () => {
      execa.mockClear();
      execa.mockResolvedValueOnce({ exitCode: 1, stdout: 'Quality check failed: 2 violation(s) at severity 2 (High) or worse.', stderr: '' });

      const result = await callTool('sfdt_quality', { severityThreshold: 2 });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Quality check failed');
    });

    it('U088: the schema of sfdt_quality says that severityThreshold 0 turns the threshold of the config off', () => {
      const text = TOOLS.find((t) => t.name === 'sfdt_quality').inputSchema.properties.severityThreshold.description;
      expect(text).toContain('0 turns the threshold of the config off for this run.');
    });

    it('V08: sfdt_quality refuses the removed generateStubs input, names the replacement and runs nothing', async () => {
      execa.mockClear();

      const result = await callTool('sfdt_quality', { generateStubs: true });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('generateStubs');
      expect(result.content[0].text).toContain('removed');
      expect(result.content[0].text).toContain('sf template generate apex class');
      expect(result.content[0].text).toContain('sfdt_coverage');
      expect(execa).not.toHaveBeenCalled();
    });

    it('V08: sfdt_quality with generateStubs: false runs the analysis', async () => {
      fs.pathExists.mockResolvedValueOnce(true);
      fs.readJson.mockResolvedValueOnce({ quality: 'score' });
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '', stderr: '' });

      const result = await callTool('sfdt_quality', { generateStubs: false });
      expect(result.isError).toBeUndefined();
      expect(JSON.parse(result.content[0].text)).toEqual({ quality: 'score' });
    });

    it('executes sfdt_logs tool for preflight', async () => {
      fs.pathExists.mockResolvedValueOnce(true);
      fs.readJson.mockResolvedValueOnce({ latestPreflight: true });

      const result = await callTool('sfdt_logs', { type: 'preflight' });
      expect(fs.readJson).toHaveBeenCalledWith(expect.stringContaining('preflight-latest.json'));
      expect(result.content[0].text).toContain('latestPreflight');
    });

    it('executes sfdt_logs tool for deploy archive history', async () => {
      fs.pathExists.mockResolvedValueOnce(true);
      fs.readdir.mockResolvedValueOnce(['deploy-1.json', 'deploy-2.json']);
      fs.readJson.mockResolvedValueOnce({ deployRun: 2 });

      const result = await callTool('sfdt_logs', { type: 'deploy' });
      expect(fs.readdir).toHaveBeenCalledWith(expect.stringContaining('deploy-results'));
      expect(fs.readJson).toHaveBeenCalledWith(expect.stringContaining('deploy-2.json'));
      expect(result.content[0].text).toContain('deployRun');
    });

    it('executes sfdt_audit tool with a single named check', async () => {
      const payload = { org: 'prod', summary: { ok: 6 } };
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify(payload), stderr: '' });

      const result = await callTool('sfdt_audit', { org: 'prod', check: 'mfa' });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['audit', 'mfa', '--json', '--org', 'prod']),
        expect.anything()
      );
      expect(result.content[0].text).toContain('summary');
    });

    it('defaults sfdt_audit to the "all" check', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{}', stderr: '' });
      await callTool('sfdt_audit', {});
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['audit', 'all', '--json']), expect.anything());
    });

    it('sfdt_audit index:true runs audit all --index even when a single check is named', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{}', stderr: '' });
      await callTool('sfdt_audit', { org: 'prod', check: 'mfa', index: true });
      const args = execa.mock.calls.at(-1)[1];
      expect(args).toEqual(expect.arrayContaining(['audit', 'all', '--json', '--index', '--org', 'prod']));
      expect(args).not.toContain('mfa');
    });

    it('executes sfdt_monitor with --backup when requested', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{}', stderr: '' });
      await callTool('sfdt_monitor', { check: 'all', backup: true });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['monitor', 'all', '--json', '--backup']),
        expect.anything()
      );
    });

    it('executes sfdt_docs with --ai when requested', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ status: 'success', counts: {} }), stderr: '' });
      const result = await callTool('sfdt_docs', { ai: true });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['docs', 'generate', '--json', '--ai']),
        expect.anything()
      );
      expect(result.content[0].text).toContain('success');
    });

    it('executes sfdt_manifest_from_git tool', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'manifest generated', stderr: '' });

      const result = await callTool('sfdt_manifest_from_git', { base: 'main', head: 'HEAD', package: 'all' });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['manifest', '--base', 'main', '--head', 'HEAD', '--package', 'all']),
        expect.anything()
      );
      expect(result.content[0].text).toContain('manifest generated');
    });

    it('executes sfdt_validate tool', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'validation ok', stderr: '' });

      const result = await callTool('sfdt_validate', {
        targetOrg: 'dev',
        manifest: 'manifest/package.xml',
        testLevel: 'RunLocalTests',
      });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['deploy']),
        expect.objectContaining({
          env: expect.objectContaining({
            SFDT_DRY_RUN: 'true',
            SFDT_TARGET_ORG: 'dev',
            SFDT_TEST_LEVEL: 'RunLocalTests',
          }),
        })
      );
      expect(result.content[0].text).toContain('validation ok');
    });

    it('executes sfdt_deploy tool and throws if confirmExecution is not true', async () => {
      const result = await callTool('sfdt_deploy', { targetOrg: 'dev' });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('confirmExecution');
    });

    it('executes sfdt_deploy tool when confirmExecution is true', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'deployed', stderr: '' });

      const result = await callTool('sfdt_deploy', {
        targetOrg: 'dev',
        confirmExecution: true,
        testClasses: ['TestA', 'TestB'],
      });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['deploy']),
        expect.objectContaining({
          env: expect.objectContaining({
            SFDT_DRY_RUN: 'false',
            SFDT_SPECIFIED_TESTS: 'TestA TestB',
          }),
        })
      );
      expect(result.content[0].text).toContain('deployed');
    });

    it('gates the mutating tools behind confirmExecution', async () => {
      for (const [name, args] of [
        ['sfdt_release', {}],
        ['sfdt_scratch_create', {}],
        ['sfdt_scratch_delete', { target: 'sc1' }],
        ['sfdt_scratch_pool', { action: 'fill' }],
        ['sfdt_data_import', { set: 'accounts' }],
        ['sfdt_data_delete', { set: 'accounts' }],
      ]) {
        const result = await callTool(name, args);
        expect(result.isError, name).toBe(true);
        expect(result.content[0].text, name).toContain('confirmExecution');
      }
    });

    it('runs sfdt_release when confirmed', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'released', stderr: '' });
      await callTool('sfdt_release', { version: '1.2.0', package: 'all', confirmExecution: true });
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['release', '1.2.0', '--package', 'all']), expect.anything());
    });

    it('runs sfdt_scratch_create/delete with --json/--yes when confirmed', async () => {
      execa.mockResolvedValue({ exitCode: 0, stdout: JSON.stringify({ result: { ok: true } }), stderr: '' });
      await callTool('sfdt_scratch_create', { alias: 'dev1', days: 7, confirmExecution: true });
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['scratch', 'create', '--json', '--alias', 'dev1', '--days', '7']), expect.anything());
      await callTool('sfdt_scratch_delete', { target: 'dev1', confirmExecution: true });
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['scratch', 'delete', 'dev1', '--yes', '--json']), expect.anything());
    });

    it('sfdt_scratch_pool_status is read-only (no confirmExecution needed)', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ result: { size: 3 } }), stderr: '' });
      const result = await callTool('sfdt_scratch_pool_status', {});
      expect(result.isError).toBeFalsy();
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['scratch', 'pool', 'status', '--json']), expect.anything());
    });

    it('sfdt_data_export is read-only; import/delete pass --json/--yes when confirmed', async () => {
      execa.mockResolvedValue({ exitCode: 0, stdout: JSON.stringify({ result: { ok: true } }), stderr: '' });
      await callTool('sfdt_data_export', { set: 'accounts', org: 'dev' });
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['data', 'export', 'accounts', '--json', '--org', 'dev']), expect.anything());
      await callTool('sfdt_data_delete', { set: 'accounts', confirmExecution: true });
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['data', 'delete', 'accounts', '--yes', '--json']), expect.anything());
    });

    it('runs sfdt_test with --class-names', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'tests passed', stderr: '' });
      await callTool('sfdt_test', { classNames: ['A_Test', 'B_Test'] });
      expect(execa).toHaveBeenCalledWith('node', expect.arrayContaining(['test', '--class-names', 'A_Test,B_Test']), expect.anything());
    });

    it('executes sfdt_quick_deploy tool and throws if confirmExecution is not true', async () => {
      const result = await callTool('sfdt_quick_deploy', { targetOrg: 'dev', validationJobId: '0Af123' });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('confirmExecution');
    });

    it('executes sfdt_quick_deploy tool when confirmExecution is true', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'quick deploy complete', stderr: '' });

      const result = await callTool('sfdt_quick_deploy', {
        targetOrg: 'dev',
        validationJobId: '0Af123',
        confirmExecution: true,
      });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['deploy']),
        expect.objectContaining({
          env: expect.objectContaining({
            SFDT_VALIDATION_JOB_ID: '0Af123',
          }),
        })
      );
      expect(result.content[0].text).toContain('quick deploy complete');
    });

    it('U161: sfdt_notify refuses to send without confirmExecution', async () => {
      const result = await callTool('sfdt_notify', { type: 'monitor' });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('confirmExecution');
      expect(execa).not.toHaveBeenCalled();
    });

    it('U161: sfdt_notify runs notify snapshot --json and returns the parsed result', async () => {
      // The shape `sfdt notify snapshot --json` really prints (emitJson envelope).
      const envelope = {
        status: 0,
        result: { type: 'audit', org: 'dev', severity: 'warn', attempted: ['slack'], sent: ['slack'], failed: [] },
        warnings: [],
      };
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify(envelope), stderr: '' });

      const result = await callTool('sfdt_notify', { type: 'audit', confirmExecution: true });
      expect(result.isError).toBeFalsy();
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['notify', 'snapshot', '--type', 'audit', '--json']),
        expect.anything()
      );
      expect(JSON.parse(result.content[0].text)).toEqual(envelope.result);
    });

    it('U161: sfdt_notify returns the error envelope data when a channel failed', async () => {
      const envelope = {
        status: 1,
        name: 'Error',
        message: 'Failed to send to: hook',
        exitCode: 1,
        warnings: [],
        data: { attempted: ['hook'], sent: [], failed: [{ channel: 'hook', error: 'fetch failed' }] },
      };
      execa.mockResolvedValueOnce({ exitCode: 1, stdout: JSON.stringify(envelope), stderr: '' });
      const result = await callTool('sfdt_notify', { confirmExecution: true });
      expect(JSON.parse(result.content[0].text)).toEqual(envelope);
    });

    it('U161: sfdt_notify falls back to the raw output when the command prints no JSON', async () => {
      execa.mockResolvedValueOnce({ exitCode: 2, stdout: 'boom', stderr: 'bad' });
      const result = await callTool('sfdt_notify', { confirmExecution: true });
      expect(JSON.parse(result.content[0].text)).toMatchObject({ exitCode: 2, stdout: 'boom', stderr: 'bad' });
      expect(result.isError).toBe(true);
    });

    it('U161: sfdt_notify declares confirmExecution as required in its schema', () => {
      const tool = TOOLS.find((t) => t.name === 'sfdt_notify');
      expect(tool.inputSchema.required).toContain('confirmExecution');
      expect(tool.inputSchema.properties.confirmExecution.type).toBe('boolean');
    });

    it('executes sfdt_rollback tool and throws if confirmExecution is not true', async () => {
      const result = await callTool('sfdt_rollback', {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('confirmExecution');
    });

    it('executes sfdt_rollback tool when confirmExecution is true', async () => {
      const payload = { rollbackStatus: 'SUCCESS' };
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify(payload), stderr: '' });

      const result = await callTool('sfdt_rollback', { confirmExecution: true });
      expect(execa).toHaveBeenCalledWith(
        'node',
        expect.arrayContaining(['rollback', '--json']),
        expect.anything()
      );
      expect(result.content[0].text).toContain('rollbackStatus');
    });

    it('U032: sfdt_rollback is described as a redeploy of the previous manifest and takes org, manifest and confirmOrg', () => {
      const tool = TOOLS.find((t) => t.name === 'sfdt_rollback');
      expect(tool.description.toLowerCase()).toContain('redeploy');
      expect(tool.description.toLowerCase()).toContain('previous manifest');
      expect(tool.description).not.toMatch(/backup snapshot/i);
      expect(tool.description).toMatch(/does not restore/i);
      expect(Object.keys(tool.inputSchema.properties)).toEqual(
        expect.arrayContaining(['org', 'manifest', 'confirmOrg', 'confirmExecution']),
      );
      expect(tool.inputSchema.required).toEqual(['confirmExecution']);
    });

    it('U032: sfdt_rollback passes the org, manifest and org confirmation to the CLI', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '' });
      await callTool('sfdt_rollback', {
        confirmExecution: true,
        org: 'prod',
        manifest: 'manifest/release/deployed/package-1.0.xml',
        confirmOrg: 'prod',
      });
      const cliArgs = execa.mock.calls.at(-1)[1];
      expect(cliArgs).toEqual(expect.arrayContaining(['rollback', '--json']));
      expect(cliArgs).toEqual(expect.arrayContaining(['--org', 'prod']));
      expect(cliArgs).toEqual(expect.arrayContaining(['--manifest', 'manifest/release/deployed/package-1.0.xml']));
      expect(cliArgs).toEqual(expect.arrayContaining(['--confirm-org', 'prod']));
    });

    it('executes sfdt_get_parked_result tool', async () => {
      const result = await callTool('sfdt_get_parked_result', { ref: 'parked://uuid' });
      expect(getParkedResult).toHaveBeenCalledWith('parked://uuid', expect.anything());
      expect(result.content[0].text).toContain('parked');
    });

    it('handles unknown tool call gracefully', async () => {
      const result = await callTool('non_existent_tool', {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Unknown tool');
    });

    describe('path containment (sfdt-private#5, #6)', () => {
      // MCP arguments are chosen by a model, and this CLI's AI surfaces feed
      // that model untrusted org content. A path argument is an untrusted
      // input, so each case below is an exploit path in the issues, not a
      // hypothetical.

      it('rejects an absolute file for sfdt_apex_run despite confirmExecution', async () => {
        // confirmExecution authorises running Apex; the model still supplies
        // the file, so it is not a mitigation for arbitrary file read.
        const result = await callTool('sfdt_apex_run', {
          file: '/Users/victim/.sf/alias.json',
          confirmExecution: true,
        });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('absolute');
        expect(execa).not.toHaveBeenCalled();
      });

      it('rejects a traversing file for sfdt_apex_run', async () => {
        const result = await callTool('sfdt_apex_run', {
          file: '../../etc/passwd',
          confirmExecution: true,
        });
        expect(result.isError).toBe(true);
        expect(execa).not.toHaveBeenCalled();
      });

      it('still runs a legitimate in-project apex file', async () => {
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"result":{}}', stderr: '' });
        const result = await callTool('sfdt_apex_run', {
          file: 'scripts/seed.apex',
          confirmExecution: true,
        });
        expect(result.isError).toBeFalsy();
        expect(execa).toHaveBeenCalledWith(
          'node',
          expect.arrayContaining(['--file', '/project/scripts/seed.apex']),
          expect.anything()
        );
      });

      it.each([
        ['sfdt_validate', { targetOrg: 'prod' }],
        ['sfdt_deploy', { targetOrg: 'prod', confirmExecution: true }],
      ])('rejects an out-of-tree manifest for %s', async (name, base) => {
        const result = await callTool(name, { ...base, manifest: '/tmp/attacker/package.xml' });
        expect(result.isError, name).toBe(true);
        expect(result.content[0].text).toContain('manifest');
        expect(execa).not.toHaveBeenCalled();
      });

      it.each(['sfdt_data_export', 'sfdt_data_import', 'sfdt_data_load', 'sfdt_data_delete'])(
        'rejects a traversing data-set name for %s',
        async (name) => {
          // sfdt_data_load is the fourth caller the original report missed —
          // guarding dataSetDir() rather than each handler is what covers it.
          const result = await callTool(name, { set: '../../../../tmp/stage' });
          expect(result.isError, name).toBe(true);
          expect(execa).not.toHaveBeenCalled();
        }
      );

      it.each(['--production', '-f', '--org'])(
        'rejects a flag-shaped data-set name (%s)',
        async (flag) => {
          // Not path traversal: the name is a positional argv element, so a
          // flag-shaped value would reach Commander before dataSetDir() runs.
          const result = await callTool('sfdt_data_export', { set: flag });
          expect(result.isError, flag).toBe(true);
          expect(execa).not.toHaveBeenCalled();
        }
      );

      it('still runs a legitimate data-set name', async () => {
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"result":{}}', stderr: '' });
        const result = await callTool('sfdt_data_export', { set: 'seed-data' });
        expect(result.isError).toBeFalsy();
        expect(execa).toHaveBeenCalledWith(
          'node',
          expect.arrayContaining(['data', 'export', 'seed-data']),
          expect.anything()
        );
      });
    });

    it('U139: sfdt_record_edit and sfdt_record_clone pass skipAssignmentRules through as --skip-assignment-rules', async () => {
      for (const tool of ['sfdt_record_edit', 'sfdt_record_clone']) {
        execa.mockClear();
        execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"outcome":"dry-run"}', stderr: '' });
        await callTool(tool, {
          id: '001800000000001AAA',
          fields: { Name: 'X' },
          skipAssignmentRules: true,
          dryRun: true,
          confirmExecution: true,
        });
        expect(execa.mock.calls[0][1], tool).toContain('--skip-assignment-rules');
      }
    });
  });

  describe('W3C trace context', () => {
    const VALID_TRACEPARENT = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
    let callHandler;

    beforeEach(() => {
      callHandler = mockRegisteredHandlers.get('call-tool');
    });

    it('echoes traceparent and tracestate in result _meta on success', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });

      const result = await callHandler({
        params: {
          name: 'sfdt_preflight',
          arguments: {},
          _meta: { traceparent: VALID_TRACEPARENT, tracestate: 'vendor=x' },
        },
      });
      expect(result._meta).toEqual({ traceparent: VALID_TRACEPARENT, tracestate: 'vendor=x' });
    });

    it('echoes trace context on the error path', async () => {
      const result = await callHandler({
        params: {
          name: 'non_existent_tool',
          arguments: {},
          _meta: { traceparent: VALID_TRACEPARENT },
        },
      });
      expect(result.isError).toBe(true);
      expect(result._meta).toEqual({ traceparent: VALID_TRACEPARENT });
    });

    it('treats a malformed traceparent as absent', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await callHandler({
        params: {
          name: 'sfdt_preflight',
          arguments: {},
          _meta: { traceparent: 'not-a-trace; rm -rf /' },
        },
      });
      expect(result._meta).toBeUndefined();
      const logged = errorSpy.mock.calls.flat().join(' ');
      expect(logged).not.toContain('not-a-trace');
      errorSpy.mockRestore();
    });

    it('omits _meta when no trace context is provided', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });

      const result = await callHandler({ params: { name: 'sfdt_preflight', arguments: {} } });
      expect(result._meta).toBeUndefined();
    });
  });

  describe('argument log redaction', () => {
    it('logs arg keys but never arg values', async () => {
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' });
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const callHandler = mockRegisteredHandlers.get('call-tool');
      await callHandler({
        params: { name: 'sfdt_validate', arguments: { targetOrg: 'SENTINEL-secret-org' } },
      });

      const logged = errorSpy.mock.calls.flat().join(' ');
      expect(logged).toContain('targetOrg');
      expect(logged).not.toContain('SENTINEL-secret-org');
      errorSpy.mockRestore();
    });
  });
});

describe('MCP tool examples (advanced tool use)', () => {
  // A tool is "multi-parameter" (in scope for examples) when its inputSchema has
  // 2+ properties, or any property is an enum or an array — exactly the surfaces
  // where JSON schema alone under-specifies parameter conventions.
  const isInScope = (tool) => {
    const props = tool.inputSchema?.properties ?? {};
    // projectRoot is common request-routing metadata, not an operation-specific
    // parameter that makes an otherwise simple tool require examples.
    const names = Object.keys(props).filter((name) => name !== 'projectRoot');
    if (names.length >= 2) return true;
    return names.some((n) => Array.isArray(props[n].enum) || props[n].type === 'array');
  };

  it('every multi-parameter MCP tool defines a non-empty examples array', () => {
    const inScope = TOOLS.filter(isInScope);
    // Guard: if this drops to zero the predicate is broken, not satisfied.
    expect(inScope.length).toBeGreaterThan(0);

    for (const tool of inScope) {
      const props = tool.inputSchema.properties;
      const required = tool.inputSchema.required ?? [];

      expect(Array.isArray(tool.examples), `${tool.name} must have an examples array`).toBe(true);
      expect(tool.examples.length, `${tool.name} needs at least one example`).toBeGreaterThan(0);

      for (const ex of tool.examples) {
        // Non-empty, human-readable description.
        expect(typeof ex.description, `${tool.name} example.description`).toBe('string');
        expect(ex.description.trim().length, `${tool.name} example.description non-empty`).toBeGreaterThan(0);

        // Non-empty input object — no placeholder {} examples.
        expect(ex.input && typeof ex.input === 'object' && !Array.isArray(ex.input), `${tool.name} example.input is an object`).toBe(true);
        const keys = Object.keys(ex.input);
        expect(keys.length, `${tool.name} example.input non-empty`).toBeGreaterThan(0);

        // Every input key is a declared property (catches typos / invented params).
        for (const key of keys) {
          expect(props[key], `${tool.name} example uses undeclared param "${key}"`).toBeDefined();
        }

        // Required params must be present (examples must be actually runnable).
        for (const req of required) {
          expect(keys, `${tool.name} example missing required param "${req}"`).toContain(req);
        }

        // Enum values must be valid; array-typed params must be arrays.
        for (const key of keys) {
          const schema = props[key];
          if (Array.isArray(schema.enum)) {
            expect(schema.enum, `${tool.name} example "${key}"=${ex.input[key]} not in enum`).toContain(ex.input[key]);
          }
          if (schema.type === 'array') {
            expect(Array.isArray(ex.input[key]), `${tool.name} example "${key}" must be an array`).toBe(true);
          }
        }
      }
    }
  });
});

describe('RunRelevantTests is labelled Beta in the MCP schemas', () => {
  it.each(['sfdt_validate', 'sfdt_deploy'])('U160: %s testLevel description marks RunRelevantTests as Beta', (name) => {
    const tool = TOOLS.find((t) => t.name === name);
    const desc = tool.inputSchema.properties.testLevel.description ?? '';
    expect(desc).toMatch(/RunRelevantTests/);
    expect(desc).toMatch(/Beta/);
    expect(desc).toMatch(/production/i);
  });
});
