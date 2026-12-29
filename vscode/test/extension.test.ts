import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    commands: new Map<string, (...args: unknown[]) => unknown>(),
    listeners: new Map<string, Array<(arg: unknown) => unknown>>(),
    watchers: [] as Array<{ pattern: string; fire: (event: string, uri?: unknown) => void }>,
    terminals: [] as unknown[],
    sent: [] as Array<{ text: string; execute: boolean }>,
    settings: {} as Record<string, unknown>,
    workspace: '' as string,
    diagnostics: [] as string[],
    mcp: undefined as { onDidChangeMcpServerDefinitions: unknown } | undefined,
    mcpFired: 0,
    captured: [] as string[],
    npmFolders: [] as (string | undefined)[],
    captureReply: (_cmd: string): string => '',
  };
  return { state, run: vi.fn(), captureSfdt: vi.fn(), refreshOrgTint: vi.fn(async () => {}) };
});

vi.mock('vscode', () => {
  const { state } = h;
  const on = (name: string) => (listener: (arg: unknown) => unknown) => {
    state.listeners.set(name, [...(state.listeners.get(name) ?? []), listener]);
    return { dispose() {} };
  };
  const nothing = async () => undefined;
  class EventEmitter {
    event = () => ({ dispose() {} });
    fire() {
      state.mcpFired++;
    }
    dispose() {}
  }
  class Plain {
    constructor(...args: unknown[]) {
      Object.assign(this, { args });
    }
  }
  const watcher = (pattern: unknown) => {
    const handlers: Record<string, Array<(uri: unknown) => void>> = {};
    const add = (event: string) => (fn: (uri: unknown) => void) => {
      (handlers[event] ??= []).push(fn);
      return { dispose() {} };
    };
    const text = typeof pattern === 'string' ? pattern : String((pattern as { args: unknown[] }).args[1]);
    state.watchers.push({ pattern: text, fire: (event, uri) => handlers[event]?.forEach((fn) => fn(uri)) });
    return { onDidCreate: add('create'), onDidChange: add('change'), onDidDelete: add('delete'), dispose() {} };
  };
  const token = { onCancellationRequested: () => ({ dispose() {} }) };
  return {
    EventEmitter,
    Range: Plain,
    RelativePattern: Plain,
    Diagnostic: Plain,
    CodeLens: Plain,
    ThemeIcon: Plain,
    ThemeColor: Plain,
    TreeItem: Plain,
    MarkdownString: Plain,
    McpStdioServerDefinition: Plain,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
    ConfigurationTarget: { Workspace: 2 },
    ProgressLocation: { Notification: 15 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    OverviewRulerLane: { Left: 1 },
    ColorThemeKind: {},
    ViewColumn: { Active: -1 },
    Uri: { file: (fsPath: string) => ({ fsPath }), parse: (value: string) => ({ value }) },
    env: {},
    lm: { registerMcpServerDefinitionProvider: (_id: string, provider: never) => ((state.mcp = provider), { dispose() {} }) },
    commands: {
      registerCommand: (id: string, fn: never) => (state.commands.set(id, fn), { dispose() {} }),
      executeCommand: nothing,
    },
    languages: {
      createDiagnosticCollection: () => ({
        clear: () => void (state.diagnostics = []),
        set: (uri: { fsPath: string }) => void state.diagnostics.push(uri.fsPath),
        dispose() {},
      }),
      registerCodeLensProvider: () => ({ dispose() {} }),
    },
    workspace: {
      get workspaceFolders() {
        return [{ uri: { fsPath: state.workspace } }];
      },
      getConfiguration: () => ({ get: (key: string) => state.settings[key], inspect: () => undefined, update: nothing }),
      createFileSystemWatcher: watcher,
      onDidChangeConfiguration: on('config'),
      onDidChangeWorkspaceFolders: on('folders'),
    },
    window: {
      visibleTextEditors: [],
      createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, clear() {}, dispose() {} }),
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      createTextEditorDecorationType: () => ({ dispose() {} }),
      createTerminal: (options: unknown) => (state.terminals.push(options), { show() {}, sendText: (text: string, execute: boolean) => state.sent.push({ text, execute }) }),
      registerTreeDataProvider: () => ({ dispose() {} }),
      setStatusBarMessage() {},
      showErrorMessage: vi.fn(nothing),
      showWarningMessage: vi.fn(nothing),
      showInformationMessage: vi.fn(nothing),
      showInputBox: nothing,
      showQuickPick: nothing,
      withProgress: (_options: unknown, task: (progress: unknown, cancel: unknown) => unknown) => task({}, token),
      onDidCloseTerminal: on('terminal'),
      onDidChangeWindowState: on('window'),
      onDidChangeVisibleTextEditors: on('editors'),
      onDidChangeActiveColorTheme: on('theme'),
    },
  };
});
vi.mock('../src/lib/capture.js', () => ({
  captureOutput: async (cmd: string, args: string[], options: { cwd?: string }) => {
    if (cmd === 'npm') h.state.npmFolders.push(options.cwd);
    h.state.captured.push([cmd, ...args].join(' '));
    return h.state.captureReply(cmd);
  },
}));
vi.mock('../src/lib/run-json.js', async (original) => ({
  ...(await original<object>()),
  runSfdtForResult: h.run,
  captureSfdt: h.captureSfdt,
}));
vi.mock('../src/lib/org-color.js', async (original) => ({ ...(await original<object>()), refreshOrgTint: h.refreshOrgTint }));

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { activate } from '../src/extension.js';

const { state } = h;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const call = (id: string, ...args: unknown[]) => state.commands.get(id)!(...args);
const watcherFor = (text: string) => state.watchers.find((w) => w.pattern.includes(text))!;
const RUN = { ok: true, code: 0, result: null, warnings: [], raw: '', noEnvelope: false };
const versionProbes = () => state.captured.filter((line) => line === 'sf --version').length;

beforeEach(async () => {
  vi.clearAllMocks();
  Object.assign(state, {
    commands: new Map(), listeners: new Map(), watchers: [], sent: [], settings: {}, diagnostics: [], captured: [], npmFolders: [], mcpFired: 0,
    captureReply: () => '', workspace: fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-vscode-'))),
  });
  h.run.mockResolvedValue(RUN);
  activate({ subscriptions: [], workspaceState: { get: () => undefined, update: async () => {} } } as never);
  await settle();
});
afterEach(() => fs.rmSync(state.workspace, { recursive: true, force: true }));

describe('commands in the terminal', () => {
  it('leaves --org out where the CLI refuses it, and leaves an incomplete command unsent', async () => {
    state.settings = { defaultOrg: 'dev' };
    await call('sfdt.runEntry', { id: 'a', label: 'a', args: ['notify', 'x'] });
    await call('sfdt.runEntry', { id: 'b', label: 'b', args: ['init'], noOrg: true });
    await call('sfdt.runEntry', { id: 'c', label: 'c', args: ['config', 'get'], argsIncomplete: true });
    expect(state.terminals.at(-1)).toMatchObject({ env: { NoDefaultCurrentDirectoryInExePath: '1' } });
    expect(state.sent).toEqual([
      { text: 'sfdt notify x --org dev', execute: true },
      { text: 'sfdt init', execute: true },
      { text: 'sfdt config get ', execute: false },
    ]);
  });
});

describe('walkthrough', () => {
  it('checks the CLIs with --version, which also works before there is a project', async () => {
    await call('sfdt.checkCli');
    expect(state.sent.map((line) => line.text)).toEqual(['sfdt --version', 'sf --version']);
  });
});

describe('smart deploy preview', () => {
  it('has no time limit unless one is set, because production validations run for long', async () => {
    h.captureSfdt.mockResolvedValue({ code: 0, stdout: '', stderr: '' });
    await call('sfdt.smartDeployPreview');
    state.settings = { smartDeployTimeoutMinutes: 5 };
    await call('sfdt.smartDeployPreview');
    expect(h.captureSfdt.mock.calls.map(([, options]) => options.timeoutMs)).toEqual([0, 300_000]);
  });

  it('reports removed components that were not deleted, even when nothing else changed', async () => {
    h.captureSfdt.mockResolvedValue({
      code: 0,
      stderr: '',
      stdout: JSON.stringify({ status: 0, warnings: [], result: { ok: true, noChanges: true, notDeleted: [{ type: 'ApexClass', member: 'Old', reason: 'still in pkg2' }] } }),
    });
    await call('sfdt.smartDeployPreview');
    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls.flat().join(' ')).toContain('ApexClass:Old');
  });
});

describe('refresh', () => {
  it('one snapshot write costs one refresh, however often it is reported', async () => {
    h.refreshOrgTint.mockClear();
    const watcher = watcherFor('-latest.json');
    for (const event of ['create', 'change', 'change']) watcher.fire(event, { fsPath: '/x/audit-latest.json' });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(h.refreshOrgTint).toHaveBeenCalledTimes(1);
  });

  it('checks the prerequisites again on focus only while something is missing', async () => {
    const focus = async () => {
      const before = versionProbes();
      state.listeners.get('window')!.forEach((listener) => listener({ focused: true }));
      await settle();
      return versionProbes() - before;
    };
    expect(await focus()).toBe(1);
    state.captureReply = () => '1.0.0';
    fs.mkdirSync(path.join(state.workspace, '.sfdt'));
    fs.writeFileSync(path.join(state.workspace, '.sfdt', 'config.json'), '{}');
    expect(await focus()).toBe(1);
    expect(await focus()).toBe(0);
  });

  it('looks up the newest version outside the workspace, whose .npmrc could name another registry', () => {
    expect(state.npmFolders.length).toBeGreaterThan(0);
    expect(new Set(state.npmFolders)).toEqual(new Set([os.homedir()]));
  });

  it('offers the MCP server again when a project file appears or goes', () => {
    state.mcpFired = 0;
    const watcher = watcherFor('sfdx-project.json');
    watcher.fire('create');
    watcher.fire('delete');
    expect(state.mcpFired).toBe(2);
  });
});

describe('results', () => {
  const quality = (violations: unknown[]) => {
    fs.mkdirSync(path.join(state.workspace, 'logs'), { recursive: true });
    fs.writeFileSync(
      path.join(state.workspace, 'logs', 'quality-latest.json'),
      JSON.stringify({ schemaVersion: '1', type: 'quality', timestamp: new Date(Date.now() + 5000).toISOString(), data: { status: 'FAIL', summary: { high: 1 }, violations } }),
    );
  };

  it('a quality run without a result clears the problems of the run before', async () => {
    quality([{ file: 'classes/A.cls', line: 1, rule: 'r', severity: 2, message: 'm' }]);
    await call('sfdt.runArgs', ['quality']);
    expect(state.diagnostics).toHaveLength(1);
    fs.rmSync(path.join(state.workspace, 'logs'), { recursive: true });
    await call('sfdt.runArgs', ['quality']);
    expect(state.diagnostics).toEqual([]);
  });

  it('a tree node gets the same rendered run as the command in the Commands view', async () => {
    await call('sfdt.runArgs', ['audit', 'all']);
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(state.sent).toEqual([]);
  });

  it('a second toggle while coverage is being read starts no second run', async () => {
    let finish!: (value: unknown) => void;
    h.run.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const first = call('sfdt.toggleCoverage');
    await call('sfdt.toggleCoverage');
    expect(h.run).toHaveBeenCalledTimes(1);
    finish(RUN);
    await first;
  });
});
