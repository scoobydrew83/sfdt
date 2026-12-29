import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { MCP_PROVIDER_ID, mcpServerSpec } from '../src/lib/mcp-provider.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  contributes: { mcpServerDefinitionProviders?: Array<{ id: string; label: string }> };
};
const extensionSource = readFileSync(new URL('../src/extension.ts', import.meta.url), 'utf8');

const NPM_DIR = 'C:\\Users\\dev\\AppData\\Roaming\\npm';
const NPM_SHIM =
  '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@sfdt\\cli\\bin\\sfdt.js" %*\r\n';

function fakeWindows(files: Record<string, string>) {
  const lower = new Map(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    platform: 'win32' as NodeJS.Platform,
    env: { Path: `C:\\Windows\\System32;${NPM_DIR}`, PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    exists: (f: string) => lower.has(f.toLowerCase()),
    readFile: (f: string) => {
      const v = lower.get(f.toLowerCase());
      if (v === undefined) throw new Error('ENOENT');
      return v;
    },
  };
}

describe('sfdt MCP server definition provider', () => {
  it('G13: package.json contributes the MCP server definition provider the extension registers', () => {
    expect(pkg.contributes.mcpServerDefinitionProviders).toEqual([
      { id: MCP_PROVIDER_ID, label: expect.stringContaining('SFDT') },
    ]);
    expect(extensionSource).toMatch(/vscode\.lm\.registerMcpServerDefinitionProvider\(\s*MCP_PROVIDER_ID/);
    expect(extensionSource).toContain('new vscode.McpStdioServerDefinition(');
  });

  const onDisk = (...files: string[]) => ({ exists: (f: string) => files.includes(f) });

  it('G13: a project at the workspace root: `sfdt mcp start` there, pinned to it with SFDT_MCP_PROJECT_ROOTS', () => {
    expect(
      mcpServerSpec({ cliPath: 'sfdt', workspaceRoot: '/work/acme' }, { platform: 'linux', ...onDisk('/work/acme/sfdx-project.json') }),
    ).toEqual({
      label: 'sfdt',
      command: 'sfdt',
      args: ['mcp', 'start'],
      cwd: '/work/acme',
      env: { SFDT_MCP_PROJECT_ROOTS: '/work/acme' },
    });
  });

  it('G13: a workspace folder inside a project: the server starts in, and is pinned to, that project (as the CLI resolves it)', () => {
    expect(
      mcpServerSpec(
        { cliPath: '/opt/sfdt/bin/sfdt.js', workspaceRoot: '/work/acme/force-app' },
        { platform: 'darwin', ...onDisk('/work/acme/sfdx-project.json') },
      ),
    ).toMatchObject({ cwd: '/work/acme', env: { SFDT_MCP_PROJECT_ROOTS: '/work/acme' } });
  });

  it('G13: a project nested below the workspace folder: no server, so none can serve another checkout', () => {
    expect(
      mcpServerSpec({ cliPath: 'sfdt', workspaceRoot: '/work' }, { platform: 'linux', ...onDisk('/work/apps/acme/sfdx-project.json') }),
    ).toBeNull();
  });

  it('G13: no folder open: no server', () => {
    expect(mcpServerSpec({ cliPath: 'sfdt' }, { platform: 'linux', ...onDisk('/sfdx-project.json') })).toBeNull();
  });

  it('G13: a project path that SFDT_MCP_PROJECT_ROOTS cannot hold as one entry gets no server', () => {
    expect(
      mcpServerSpec({ cliPath: 'sfdt', workspaceRoot: '/work/a:b' }, { platform: 'linux', ...onDisk('/work/a:b/sfdx-project.json') }),
    ).toBeNull();
  });

  it('G13: the extension offers the definition only when there is a project, with the pinning env', () => {
    expect(extensionSource).toMatch(/if \(!spec\) return \[\];/);
    expect(extensionSource).toMatch(/new vscode\.McpStdioServerDefinition\(spec\.label, spec\.command, spec\.args, spec\.env\)/);
  });

  it('G13: on Windows the npm shim is started as node and the CLI entry point, without a shell', () => {
    const spec = mcpServerSpec(
      { cliPath: 'sfdt', workspaceRoot: 'C:\\work\\acme' },
      fakeWindows({
        [`${NPM_DIR}\\sfdt.cmd`]: NPM_SHIM,
        [`${NPM_DIR}\\node_modules\\@sfdt\\cli\\bin\\sfdt.js`]: '',
        [`${NPM_DIR}\\node.exe`]: '',
        'C:\\work\\acme\\sfdx-project.json': '{}',
      }),
    );
    expect(spec).toEqual({
      label: 'sfdt',
      command: `${NPM_DIR}\\node.exe`,
      args: [`${NPM_DIR}\\node_modules\\@sfdt\\cli\\bin\\sfdt.js`, 'mcp', 'start'],
      cwd: 'C:\\work\\acme',
      env: { SFDT_MCP_PROJECT_ROOTS: 'C:\\work\\acme' },
    });
  });

  it('on Windows a batch file is named by its full path, not looked up in the project', () => {
    const files = { [`${NPM_DIR}\\sfdt.cmd`]: '@echo off', 'C:\\work\\acme\\sfdx-project.json': '{}' };
    const spec = mcpServerSpec({ cliPath: 'sfdt', workspaceRoot: 'C:\\work\\acme' }, fakeWindows(files));
    expect(spec).toMatchObject({ command: `${NPM_DIR}\\sfdt.cmd`, args: ['mcp', 'start'] });
  });
});
