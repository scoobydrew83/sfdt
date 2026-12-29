import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { COMMAND_GROUPS, flattenCommands, findCommand, docsUrlFor, type CommandEntry } from './lib/commands.js';
import { specFromFile, AGENT_TEST_PROMPT, type AgentTestRunner } from './lib/agent-test-spec.js';
import { isApexTestClass, classNameFromFile, RUN_TEST_CLASS_HINT } from './lib/apex-test-detect.js';
import { CODELENS_SPECS } from './lib/codelens.js';
import { buildTerminalCommand } from './lib/terminal.js';
import { runSfdtForResult, captureSfdt } from './lib/run-json.js';
import { captureOutput } from './lib/capture.js';
import {
  SMART_DEPLOY_PREVIEW_ARGS,
  readSmartDeployJson,
  summaryLines,
  deployActionFor,
  isValidationJobId,
  buildQuickDeployCommand,
  type DeployAction,
} from './lib/smart-deploy-output.js';
import { MCP_PROVIDER_ID, mcpServerSpec } from './lib/mcp-provider.js';
import { renderSummary, nativeSpecFor, type NativeCommandSpec, type QualityResult } from './lib/render-summary.js';
import { qualityFromRun, qualityFromSnapshot, qualityToDiagnostics, groupByFile, type DiagnosticEntry } from './lib/diagnostics.js';
import { buildStatusTree } from './lib/status.js';
import { evaluatePrereqs } from './lib/prereqs.js';
import { classifyOrg, colorForOrg, refreshOrgTint } from './lib/org-color.js';
import { readSnapshots, readQualityLog } from './lib/io.js';
import { readTestRuns, testResultsDir } from './lib/test-runs.js';
import {
  coverageRowsFromResult,
  planCoverageDecoration,
  COVERAGE_BAND_STYLE,
  type CoverageClassRow,
} from './lib/coverage-decorations.js';
import { OrgHealthProvider } from './tree.js';
import { CommandsProvider } from './commandsTree.js';
import { StatusProvider } from './statusTree.js';
import { DashboardController } from './dashboard.js';
import { StatusBar } from './statusBar.js';

/** Workspace state key: the org tint this extension last wrote into workbench.colorCustomizations. */
const ORG_TINT_STATE_KEY = 'sfdt.orgTintApplied';

function cfg() {
  return vscode.workspace.getConfiguration('sfdt');
}
function cliPath(): string {
  return cfg().get<string>('cliPath') || 'sfdt';
}
function defaultOrg(): string | undefined {
  return cfg().get<string>('defaultOrg') || undefined;
}
function dashboardPort(): number {
  return cfg().get<number>('dashboardPort') || 7654;
}
function orgColorEnabled(): boolean {
  return cfg().get<boolean>('orgColor') === true;
}
function smartDeployTimeoutMinutes(): number {
  const v = cfg().get<number>('smartDeployTimeoutMinutes');
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}
function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/** The planSpawn refusals already shown, so a periodic refresh does not repeat one. */
const shownRefusals = new Set<string>();

/**
 * Capture stdout from an arbitrary command (sf, git, npm). Never throws. No
 * shell (see captureOutput); a command it refuses to run (an argument cmd.exe
 * would expand) is shown as an error message instead of reading as no output.
 */
function capture(cmd: string, args: string[], cwd?: string, timeoutMs = 8000): Promise<string> {
  return captureOutput(cmd, args, {
    cwd,
    timeoutMs,
    onRefused: (message) => {
      if (shownRefusals.has(message)) return;
      shownRefusals.add(message);
      void vscode.window.showErrorMessage(`SFDT: ${message}`);
    },
  });
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('SFDT');
  const results = vscode.window.createOutputChannel('SFDT Results');
  const diagnostics = vscode.languages.createDiagnosticCollection('sfdt');
  let latestSfdtVersion: string | undefined;

  const SEVERITY: Record<DiagnosticEntry['severity'], vscode.DiagnosticSeverity> = {
    error: vscode.DiagnosticSeverity.Error,
    warning: vscode.DiagnosticSeverity.Warning,
    info: vscode.DiagnosticSeverity.Information,
  };

  /** Replace the Problems-pane contents with the given file-anchored entries. */
  const publishDiagnostics = (entries: DiagnosticEntry[]) => {
    diagnostics.clear();
    for (const [file, fileEntries] of groupByFile(entries)) {
      const uri = vscode.Uri.file(file);
      diagnostics.set(
        uri,
        fileEntries.map((e) => {
          const lineIdx = Math.max(0, e.line - 1);
          const d = new vscode.Diagnostic(
            new vscode.Range(lineIdx, 0, lineIdx, Number.MAX_SAFE_INTEGER),
            e.message,
            SEVERITY[e.severity],
          );
          d.source = e.source;
          if (e.code) d.code = e.code;
          return d;
        }),
      );
    }
  };

  const gatherStatus = async () => {
    const root = workspaceRoot();
    const org = defaultOrg();
    const [orgJson, sfVer, sfdtVer, branch] = await Promise.all([
      capture('sf', ['org', 'display', '--json', ...(org ? ['--target-org', org] : [])], root),
      capture('sf', ['--version'], root, 5000),
      capture(cliPath(), ['--version'], root, 5000),
      capture('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root, 4000),
    ]);
    let instanceUrl: string | undefined;
    let connected: boolean | undefined;
    let orgAlias = org;
    try {
      const parsed = JSON.parse(orgJson);
      const r = parsed.result ?? {};
      instanceUrl = r.instanceUrl;
      connected = r.connectedStatus ? /connected/i.test(r.connectedStatus) : undefined;
      orgAlias = org ?? r.alias ?? r.username;
    } catch { }
    const [{ audit, monitor }, testRuns] = root
      ? await Promise.all([readSnapshots(root), readTestRuns(root)])
      : [{ audit: null, monitor: null }, []];
    return buildStatusTree({
      orgAlias,
      instanceUrl,
      connected,
      gitBranch: branch.trim() || undefined,
      audit,
      monitor,
      sfdtVersion: (sfdtVer.trim().split('\n')[0] || undefined),
      sfVersion: (sfVer.trim().split('\n')[0] || undefined),
      latestSfdtVersion,
      testRuns,
      testResultsDir: root ? testResultsDir(root) : undefined,
    });
  };

  const commands = new CommandsProvider();
  const health = new OrgHealthProvider(workspaceRoot);
  const status = new StatusProvider(gatherStatus);
  const dashboard = new DashboardController(cliPath, workspaceRoot, dashboardPort);
  const statusBar = new StatusBar(workspaceRoot);

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('sfdtCommands', commands),
    vscode.window.registerTreeDataProvider('sfdtOrgHealth', health),
    vscode.window.registerTreeDataProvider('sfdtStatus', status),
    output,
    results,
    diagnostics,
    statusBar,
    { dispose: () => dashboard.dispose() },
  );

  let terminal: vscode.Terminal | undefined;
  const sfdtTerminal = (): vscode.Terminal => {
    if (!terminal || terminal.exitStatus !== undefined) {
      terminal = vscode.window.createTerminal({
        name: 'SFDT',
        cwd: workspaceRoot(),
        env: { NoDefaultCurrentDirectoryInExePath: '1' },
      });
    }
    return terminal;
  };
  context.subscriptions.push(
    vscode.window.onDidCloseTerminal((t) => { if (t === terminal) terminal = undefined; }),
  );

  const sendToTerminal = (commandLine: string, execute = true) => {
    const term = sfdtTerminal();
    term.show(true);
    term.sendText(commandLine, execute);
  };

  // GUARD(test: vscode/test/extension.test.ts::leaves --org out where the CLI refuses it, and leaves an incomplete command): doctor, init and feature-flags refuse --org
  const runInTerminal = (args: string[], opts: { incomplete?: boolean; noOrg?: boolean } = {}) => {
    if (opts.incomplete) {
      sendToTerminal(`${buildTerminalCommand(args, { cliPath: cliPath() })} `, false);
      return;
    }
    sendToTerminal(buildTerminalCommand(args, { cliPath: cliPath(), org: opts.noOrg ? undefined : defaultOrg() }));
  };

  const chooseOrg = async (placeHolder: string): Promise<string | undefined> => {
    const json = await capture('sf', ['org', 'list', '--json'], workspaceRoot());
    let aliases: Array<{ label: string; description?: string }> = [];
    try {
      const r = JSON.parse(json).result ?? {};
      const orgs = [...(r.nonScratchOrgs ?? []), ...(r.scratchOrgs ?? [])];
      aliases = orgs.map((o: Record<string, unknown>) => ({
        label: String(o.alias || o.username),
        description: String(o.username ?? ''),
      }));
    } catch { }
    if (aliases.length > 0) {
      const pick = await vscode.window.showQuickPick(aliases, { placeHolder });
      return pick?.label;
    }
    return vscode.window.showInputBox({ prompt: 'Org alias for sfdt (--org)', value: defaultOrg() ?? '' });
  };

  const smartDeployExecute = async (action: DeployAction) => {
    const picked = await vscode.window.showWarningMessage(
      action.message,
      { modal: true, detail: action.detail },
      action.confirmLabel,
    );
    if (picked !== action.confirmLabel) return;
    if (action.kind === 'quick') sendToTerminal(action.command);
    else runInTerminal(action.args);
  };

  const smartDeployPreview = async (): Promise<void> => {
    const args = SMART_DEPLOY_PREVIEW_ARGS;
    // GUARD(test: vscode/test/extension.test.ts::has no time limit unless one is set, because production validations run for long): production validations run longer than the default limit
    const timeoutMinutes = smartDeployTimeoutMinutes();
    const abort = new AbortController();
    const cap = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'SFDT: computing delta and validating (sfdt deploy --smart --dry-run)…',
        cancellable: true,
      },
      (_progress, token) => {
        token.onCancellationRequested(() => abort.abort());
        return captureSfdt(args, {
          cliPath: cliPath(),
          cwd: workspaceRoot(),
          org: defaultOrg(),
          timeoutMs: timeoutMinutes * 60_000,
          signal: abort.signal,
        });
      },
    );
    const raw = [cap.stdout, cap.stderr].filter((s) => s && s.trim()).join('\n');
    const read = readSmartDeployJson(cap.stdout);
    results.appendLine('');
    results.appendLine(`═══ ${new Date().toISOString()} · sfdt ${args.join(' ')} ═══`);
    if (read.kind === 'summary') for (const line of read.summary.report) results.appendLine(line);
    results.appendLine(raw || '(no output)');
    results.show(true);
    if (cap.spawnError) {
      vscode.window.showErrorMessage(`Could not run the sfdt CLI: ${cap.spawnError}`);
      return;
    }
    if (cap.cancelled) {
      vscode.window.showInformationMessage(
        'Smart-deploy validation cancelled. A validation already submitted to the org keeps running there.',
      );
      return;
    }
    if (cap.timedOut) {
      vscode.window.showErrorMessage(
        `Smart-deploy validation timed out after ${timeoutMinutes} minute(s) — raise "sfdt.smartDeployTimeoutMinutes" (0 = no limit). See the SFDT Results channel.`,
      );
      return;
    }
    if (read.kind === 'none') {
      vscode.window.showErrorMessage(
        'The sfdt CLI printed no JSON result for `sfdt deploy --smart --dry-run --json`. Update the sfdt CLI; see the SFDT Results channel.',
      );
      return;
    }
    if (read.kind === 'error') {
      vscode.window.showErrorMessage(`Smart deploy: ${read.message}`);
      return;
    }
    const summary = read.summary;
    if (summary.noChanges) {
      vscode.window.showInformationMessage('Smart deploy: no metadata changes detected between refs — nothing to deploy.');
      // GUARD(test: vscode/test/extension.test.ts::reports removed components that were not deleted, even when nothing else changed): a removed component must not be dropped in silence
      if (summary.notDeleted.length > 0) {
        vscode.window.showWarningMessage(
          `Smart deploy: ${summary.notDeleted.length} removed component(s) not deleted, because the source may still hold them. ${summary.notDeleted.join('; ')}`,
        );
      }
      return;
    }
    const lines = summaryLines(summary);
    const orgName = summary.org ?? defaultOrg() ?? 'the default org';
    const validated = summary.succeeded && !summary.failed && cap.code === 0;
    const action = deployActionFor(summary, orgName);
    const items: vscode.QuickPickItem[] = [];
    if (validated) {
      items.push({
        label: summary.production ? '$(rocket) Deploy now — ⚠ PRODUCTION' : '$(rocket) Deploy now',
        description: action.description,
        detail: lines.join('  ·  '),
      });
    }
    items.push(
      { label: '$(refresh) Re-validate', description: 'Run the delta validation again' },
      { label: '$(close) Cancel' },
    );
    const placeHolder = validated
      ? `Validation passed · ${lines.join(' · ')}`
      : `Validation failed${summary.failureDetail ? ` — ${summary.failureDetail}` : ''} · see SFDT Results`;
    const pick = await vscode.window.showQuickPick(items, { placeHolder, ignoreFocusOut: true, matchOnDetail: true });
    if (!pick) return;
    if (pick.label.startsWith('$(rocket)')) return smartDeployExecute(action);
    if (pick.label.startsWith('$(refresh)')) return smartDeployPreview();
  };

  const quickDeploy = async (): Promise<void> => {
    const jobId = (
      await vscode.window.showInputBox({
        prompt: 'Salesforce validation job ID from a prior validate run (starts with 0Af)',
        placeHolder: '0Af… (15 or 18 characters)',
        validateInput: (v) =>
          isValidationJobId(v.trim()) ? undefined : 'Enter a 15- or 18-character deploy request ID starting with "0Af"',
      })
    )?.trim();
    if (!jobId) return;
    const org = await chooseOrg('Target org for the quick deploy');
    if (!org) return;
    const picked = await vscode.window.showWarningMessage(
      `Quick Deploy validation job ${jobId} to "${org}"?`,
      {
        modal: true,
        detail:
          'Promotes the already-validated deployment without re-running tests. The org must match the one the validation ran against.',
      },
      'Quick Deploy',
    );
    if (picked !== 'Quick Deploy') return;
    sendToTerminal(buildQuickDeployCommand({ org, jobId }));
  };

  const refreshViews = async () => {
    await Promise.all([health.refresh(), status.refresh(), statusBar.refresh(defaultOrg())]);
    await applyOrgColor();
  };
  // GUARD(test: vscode/test/extension.test.ts::one snapshot write costs one refresh, however often it is reported): a run and the file watcher both ask; each refresh calls the org
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefreshViews = () => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshTimer = undefined; void refreshViews(); }, 300);
  };
  context.subscriptions.push({ dispose: () => { if (refreshTimer) clearTimeout(refreshTimer); } });

  const runNative = async (args: string[], spec: NativeCommandSpec, label?: string): Promise<void> => {
    const startedAt = new Date().toISOString();
    const run = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `SFDT: running \`sfdt ${args.join(' ')}\`…`,
        cancellable: false,
      },
      () =>
        runSfdtForResult(args, {
          cliPath: cliPath(),
          cwd: workspaceRoot(),
          org: spec.org ? defaultOrg() : undefined,
          json: spec.json,
        }),
    );
    // GUARD(test: vscode/test/extension.test.ts::a quality run without a result clears the problems of the run before): stale problems must go when a run has no result
    let quality: QualityResult | null = null;
    if (spec.kind === 'quality') {
      const root = workspaceRoot();
      const snapshot = root ? await readQualityLog(root) : null;
      quality = qualityFromRun(run, { snapshot, since: startedAt });
      publishDiagnostics(qualityToDiagnostics(quality, root));
    }
    scheduleRefreshViews();
    const summary = renderSummary(spec.kind, run, { label, quality });
    results.appendLine('');
    results.appendLine(`═══ ${new Date().toISOString()} · sfdt ${args.join(' ')} ═══`);
    results.appendLine(summary.markdown);
    results.show(true);
    const show =
      summary.severity === 'error'
        ? vscode.window.showErrorMessage
        : summary.severity === 'warn'
          ? vscode.window.showWarningMessage
          : vscode.window.showInformationMessage;
    const actions = run.ok ? [] : ['Run in Terminal'];
    const picked = await show(summary.headline, ...actions);
    if (picked === 'Run in Terminal') runInTerminal(args, { noOrg: !spec.org });
  };

  const runEntry = async (entry: CommandEntry) => {
    if (entry.action === 'dashboard') return dashboard.open();
    if (!entry.args) return;
    const spec = nativeSpecFor(entry);
    if (spec) return runNative(entry.args, spec, entry.label);
    if (entry.destructive) {
      const ok = await vscode.window.showWarningMessage(
        `Run "sfdt ${entry.args.join(' ')}"? This can modify the org or your project.`,
        { modal: true },
        'Run',
      );
      if (ok !== 'Run') return;
    }
    runInTerminal(entry.args, { incomplete: entry.argsIncomplete, noOrg: entry.noOrg });
  };

  const publishFromQualitySnapshot = async () => {
    const r = workspaceRoot();
    if (!r) return;
    publishDiagnostics(qualityToDiagnostics(qualityFromSnapshot(await readQualityLog(r)), r));
  };
  const root = workspaceRoot();
  if (root) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, 'logs/*-latest.json'),
    );
    const onSnapshot = (uri: vscode.Uri) => {
      scheduleRefreshViews();
      if (path.basename(uri.fsPath) === 'quality-latest.json') void publishFromQualitySnapshot();
    };
    watcher.onDidCreate(onSnapshot);
    watcher.onDidChange(onSnapshot);
    context.subscriptions.push(watcher);

    const testRunWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, 'logs/test-results/*.json'),
    );
    testRunWatcher.onDidCreate(scheduleRefreshViews);
    testRunWatcher.onDidChange(scheduleRefreshViews);
    testRunWatcher.onDidDelete(scheduleRefreshViews);
    context.subscriptions.push(testRunWatcher);
  }

  async function applyOrgColor(): Promise<void> {
    let customizations: Record<string, string> | null = null;
    if (orgColorEnabled()) {
      const org = defaultOrg();
      const orgJson = await capture('sf', ['org', 'display', '--json', ...(org ? ['--target-org', org] : [])], workspaceRoot());
      try {
        const r = JSON.parse(orgJson).result ?? {};
        customizations = colorForOrg(classifyOrg({
          instanceUrl: r.instanceUrl,
          isSandbox: r.isSandbox,
          isScratch: r.isScratchOrg,
          isDevEdition: typeof r.edition === 'string' && /developer/i.test(r.edition),
        }));
      } catch { }
    }
    try {
      await cfg().update('orgColorCustomizations', undefined, vscode.ConfigurationTarget.Workspace).then(undefined, () => {});
      const workbench = vscode.workspace.getConfiguration('workbench');
      const next = customizations && Object.keys(customizations).length ? customizations : null;
      await refreshOrgTint({
        current: () => workbench.inspect<Record<string, string>>('colorCustomizations')?.workspaceValue,
        applied: () => context.workspaceState.get<Record<string, string> | null>(ORG_TINT_STATE_KEY),
        writeColors: async (value) => {
          await workbench.update('colorCustomizations', value, vscode.ConfigurationTarget.Workspace);
        },
        writeApplied: async (value) => {
          await context.workspaceState.update(ORG_TINT_STATE_KEY, value);
        },
      }, next);
    } catch { }
  }

  let coverageRows: CoverageClassRow[] | null = null;
  const coverageTypes = new Map<string, vscode.TextEditorDecorationType>();
  const coverageListeners: vscode.Disposable[] = [];

  const coverageType = (band: keyof typeof COVERAGE_BAND_STYLE): vscode.TextEditorDecorationType => {
    let type = coverageTypes.get(band);
    if (!type) {
      const style = COVERAGE_BAND_STYLE[band];
      type = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: style.background,
        borderWidth: '0 0 0 2px',
        borderStyle: 'solid',
        borderColor: style.color,
        overviewRulerColor: style.color,
        overviewRulerLane: vscode.OverviewRulerLane.Left,
      });
      coverageTypes.set(band, type);
    }
    return type;
  };

  const decorateCoverage = (editor: vscode.TextEditor) => {
    if (!coverageRows) return;
    for (const type of coverageTypes.values()) editor.setDecorations(type, []);
    const plan = planCoverageDecoration(editor.document.uri.fsPath, coverageRows);
    if (!plan) return;
    const lastLine = Math.max(0, editor.document.lineCount - 1);
    editor.setDecorations(coverageType(plan.band), [
      { range: new vscode.Range(0, 0, lastLine, Number.MAX_SAFE_INTEGER), hoverMessage: plan.label },
      {
        range: new vscode.Range(0, 0, 0, Number.MAX_SAFE_INTEGER),
        renderOptions: {
          after: {
            contentText: `  ${plan.label}`,
            color: COVERAGE_BAND_STYLE[plan.band].color,
            fontStyle: 'italic',
          },
        },
      },
    ]);
  };

  const clearCoverage = () => {
    coverageRows = null;
    for (const listener of coverageListeners.splice(0)) listener.dispose();
    for (const type of coverageTypes.values()) type.dispose();
    coverageTypes.clear();
  };

  let coverageFetchInFlight = false;
  const toggleCoverage = async (): Promise<void> => {
    if (coverageRows) {
      clearCoverage();
      vscode.window.setStatusBarMessage('SFDT: coverage highlights cleared', 4000);
      return;
    }
    // GUARD(test: vscode/test/extension.test.ts::a second toggle while coverage is being read starts no second run): the progress notice does not block a second call
    if (coverageFetchInFlight) return;
    coverageFetchInFlight = true;
    const run = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'SFDT: fetching Apex coverage (sfdt coverage)…',
        cancellable: false,
      },
      () =>
        runSfdtForResult(['coverage'], {
          cliPath: cliPath(),
          cwd: workspaceRoot(),
          org: defaultOrg(),
        }),
    );
    coverageFetchInFlight = false;
    if (!run.ok) {
      vscode.window.showErrorMessage(`SFDT coverage failed: ${run.error ?? 'unknown error'}`);
      return;
    }
    const rows = coverageRowsFromResult(run.result);
    if (!rows) {
      vscode.window.showErrorMessage('SFDT coverage returned an unexpected result shape — update the sfdt CLI.');
      return;
    }
    coverageRows = rows;
    coverageListeners.push(
      vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach(decorateCoverage)),
    );
    vscode.window.visibleTextEditors.forEach(decorateCoverage);
    const orgWide = (run.result as { orgWide?: number | null } | null)?.orgWide;
    vscode.window.showInformationMessage(
      `SFDT coverage highlights on${typeof orgWide === 'number' ? ` — org-wide ${orgWide}%` : ''} (${rows.length} classes). Run the command again to clear.`,
    );
  };
  context.subscriptions.push({ dispose: clearCoverage });

  let prereqsReady = false;
  const refreshPrereqs = async () => {
    const r = workspaceRoot();
    const hasSf = (await capture('sf', ['--version'], r, 5000)).trim().length > 0;
    const hasSfdt = (await capture(cliPath(), ['--version'], r, 5000)).trim().length > 0;
    const hasConfig = !!r && fs.existsSync(path.join(r, '.sfdt', 'config.json'));
    const state = evaluatePrereqs({ hasSf, hasSfdt, hasConfig });
    prereqsReady = state.ready;
    await vscode.commands.executeCommand('setContext', 'sfdt:ready', state.ready);
    await vscode.commands.executeCommand('setContext', 'sfdt:hasSfdt', hasSfdt);
  };

  const refreshLatestVersion = () => {
    void capture('npm', ['view', '@sfdt/cli', 'version'], os.homedir(), 6000).then((v) => {
      const trimmed = v.trim();
      if (trimmed) { latestSfdtVersion = trimmed; void status.refresh(); }
    });
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('sfdt.runEntry', (arg: CommandEntry | { entry: CommandEntry }) => {
      const entry = arg && 'entry' in arg ? arg.entry : (arg as CommandEntry);
      return runEntry(entry);
    }),
    vscode.commands.registerCommand('sfdt.runArgs', (args: string[]) => {
      // GUARD(test: vscode/test/extension.test.ts::a tree node gets the same rendered run): tree nodes need the same rendered result
      const spec = nativeSpecFor({ id: args[0] ?? '', args });
      return spec ? runNative(args, spec) : runInTerminal(args);
    }),
    vscode.commands.registerCommand('sfdt.refresh', () => { refreshLatestVersion(); return refreshViews(); }),
    vscode.commands.registerCommand('sfdt.openDashboard', () => dashboard.open()),
    vscode.commands.registerCommand('sfdt.manifestBuilder', () => dashboard.open('manifest-builder')),

    vscode.commands.registerCommand('sfdt.searchCommands', async () => {
      const pick = await vscode.window.showQuickPick(
        flattenCommands().map((e) => ({ label: e.label, detail: e.detail, description: e.args?.join(' '), entry: e })),
        { placeHolder: 'Run an sfdt command…', matchOnDetail: true, matchOnDescription: true },
      );
      if (pick) await runEntry(pick.entry);
    }),

    vscode.commands.registerCommand('sfdt.copyCommand', async (node?: { entry?: CommandEntry }) => {
      const entry = node?.entry;
      if (!entry?.args) return;
      await vscode.env.clipboard.writeText(
        buildTerminalCommand(entry.args, { cliPath: cliPath(), org: entry.noOrg ? undefined : defaultOrg() }),
      );
      vscode.window.showInformationMessage('Command copied to clipboard');
    }),

    vscode.commands.registerCommand('sfdt.openCommandDocs', async (node?: { entry?: CommandEntry }) => {
      const url = node?.entry ? docsUrlFor(node.entry.id) : 'https://sfdt.dev/cli/commands';
      if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
    }),

    vscode.commands.registerCommand('sfdt.pickOrg', async () => {
      const chosen = await chooseOrg('Select the target org');
      if (chosen !== undefined) {
        await cfg().update('defaultOrg', chosen, vscode.ConfigurationTarget.Workspace);
        await refreshViews();
      }
    }),

    vscode.commands.registerCommand('sfdt.setOrg', () => vscode.commands.executeCommand('sfdt.pickOrg')),

    vscode.commands.registerCommand('sfdt.notifySnapshot', (node?: { snapshotType?: 'audit' | 'monitor' }) => {
      const type = node?.snapshotType;
      if (!type) return;
      runInTerminal(['notify', 'snapshot', '--type', type]);
    }),

    vscode.commands.registerCommand('sfdt.agentTest', async (specArg?: string, runnerArg?: AgentTestRunner) => {
      let spec = typeof specArg === 'string' && specArg ? specArg : undefined;
      let runner = spec && typeof runnerArg === 'string' ? runnerArg : undefined;
      if (!spec) {
        const active = vscode.window.activeTextEditor?.document.uri.fsPath;
        const fromFile = active ? specFromFile(active) : null;
        spec = fromFile?.name;
        runner = fromFile?.testRunner;
      }
      if (!spec) {
        spec =
          (await vscode.window.showInputBox({
            prompt: AGENT_TEST_PROMPT,
            placeHolder: 'e.g. SupportAgent_Eval',
          })) || undefined;
      }
      if (!spec) return;
      runInTerminal(['agent-test', '--spec', spec, ...(runner ? ['--test-runner', runner] : [])]);
    }),

    vscode.commands.registerCommand('sfdt.runTestClass', async (classArg?: string) => {
      let name = typeof classArg === 'string' && classArg ? classArg : undefined;
      if (!name) {
        const doc = vscode.window.activeTextEditor?.document;
        const candidate = doc ? classNameFromFile(doc.uri.fsPath) : null;
        if (candidate && doc && isApexTestClass(doc.getText())) name = candidate;
      }
      if (!name) {
        vscode.window.showWarningMessage(RUN_TEST_CLASS_HINT);
        return;
      }
      runInTerminal(['test', '--class-names', name]);
    }),

    vscode.commands.registerCommand('sfdt.smartDeployPreview', () => smartDeployPreview()),
    vscode.commands.registerCommand('sfdt.quickDeploy', () => quickDeploy()),
    vscode.commands.registerCommand('sfdt.toggleCoverage', () => toggleCoverage()),
    vscode.commands.registerCommand('sfdt.init', () => runInTerminal(['init'], { noOrg: true })),

    // GUARD(test: vscode/test/extension.test.ts::checks the CLIs with --version, which also works before there is a project): doctor needs a project, which a new user does not have
    vscode.commands.registerCommand('sfdt.checkCli', () => {
      sendToTerminal(buildTerminalCommand(['--version'], { cliPath: cliPath() }));
      sendToTerminal('sf --version');
      void refreshPrereqs();
    }),
    vscode.commands.registerCommand('sfdt.clearDiagnostics', () => diagnostics.clear()),

    ...(['audit', 'monitor', 'deploy', 'preflight', 'quality', 'backup', 'docs-generate', 'doctor', 'doctor-extension',
      'review', 'pr-description', 'manifest', 'changelog-generate'].map((id) =>
      vscode.commands.registerCommand(`sfdt.${id.replace('-generate', '')}`, () => {
        const entry = findCommand(id);
        if (!entry) return;
        return runEntry(entry);
      }),
    )),
  );

  for (const spec of CODELENS_SPECS) {
    context.subscriptions.push(
      vscode.languages.registerCodeLensProvider(
        { pattern: spec.pattern },
        {
          provideCodeLenses(document) {
            const arg = spec.argFor(document.uri.fsPath);
            if (!arg) return [];
            const args = [arg, ...(spec.extraArgsFor?.(document.uri.fsPath) ?? [])];
            const top = new vscode.Range(0, 0, 0, 0);
            return [new vscode.CodeLens(top, { title: spec.title, command: spec.command, arguments: args })];
          },
        },
      ),
    );
  }

  const mcpChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(
    mcpChanged,
    vscode.lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, {
      onDidChangeMcpServerDefinitions: mcpChanged.event,
      provideMcpServerDefinitions: () => {
        const spec = mcpServerSpec({ cliPath: cliPath(), workspaceRoot: workspaceRoot() });
        if (!spec) return [];
        const server = new vscode.McpStdioServerDefinition(spec.label, spec.command, spec.args, spec.env);
        server.cwd = vscode.Uri.file(spec.cwd);
        return [server];
      },
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => mcpChanged.fire()),
  );
  // GUARD(test: vscode/test/extension.test.ts::offers the MCP server again when a project file appears or goes): a new project file changes whether there is a server
  const projectFileWatcher = vscode.workspace.createFileSystemWatcher('**/sfdx-project.json', false, true, false);
  context.subscriptions.push(
    projectFileWatcher,
    projectFileWatcher.onDidCreate(() => mcpChanged.fire()),
    projectFileWatcher.onDidDelete(() => mcpChanged.fire()),
  );

  void refreshPrereqs();
  refreshLatestVersion();
  void refreshViews();

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('sfdt.defaultOrg') || e.affectsConfiguration('sfdt.orgColor')) {
        void refreshViews();
      }
      if (e.affectsConfiguration('sfdt.cliPath')) {
        void refreshPrereqs();
        mcpChanged.fire();
      }
    }),
  );

  // GUARD(test: vscode/test/extension.test.ts::checks the prerequisites again on focus only while something is missing): the CLI may be installed in another terminal meanwhile
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((ws) => {
      if (ws.focused && !prereqsReady) void refreshPrereqs();
    }),
  );

  void COMMAND_GROUPS.length;
}

export function deactivate(): void {
}
