# Changelog

All notable changes to the **SFDT for Salesforce** VS Code extension (`sfdt.sfdt-devtools`) are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Release status:** published to the VS Code Marketplace as [`sfdt.sfdt-devtools`](https://marketplace.visualstudio.com/items?itemName=sfdt.sfdt-devtools). The npm workspace package is `sfdt-devtools` (the Marketplace requires an unscoped name; the original scoped `@sfdt/vscode` could not be published).

## [Unreleased]

## [0.10.0] - 2026-12-31

Needs VS Code 1.129 or later. Made for `@sfdt/cli` 0.33.0.

### Added

- **Org Backup pipelines** (G10): four new entries under the CI templates write the scheduled job that records a
  backup of the org as git history, for GitHub, GitLab, Azure DevOps and Bitbucket. They need `@sfdt/cli` 0.33.0
  or later.

### Fixed

- **Org Health shows the real drift result** (U024). It showed "in sync" for every drift check, also for one with
  drift or one that had failed. It now shows the number of drifted components, what was not compared, or that the
  check failed.

## [0.9.1] - 2026-12-29

Needs VS Code 1.129 or later. Made for `@sfdt/cli` 0.32.0.

### Changed

- **Browser Extension group: new wording** (V18). The CLI no longer includes the Chrome native messaging host.
  **Status** and **Uninstall Host** stay, to find and remove one that an older sfdt installed.

## [0.9.0] - 2026-12-29

Needs VS Code 1.129 or later. Made for `@sfdt/cli` 0.31.0.

### Security

- **On Windows, the extension starts `sfdt`, `sf`, `git` and `node` from `PATH` only.** With npm's `sfdt.cmd` it
  started a plain `node`, which Windows looks for in the workspace folder first, so a `node.exe` committed in a
  project could run instead of Node.js. The SFDT terminal tells Command Prompt to do the same.
- **An `.npmrc` in the workspace can no longer read environment variables.** The extension looked up the newest
  sfdt version in the workspace folder, and `sf` did the same for its own, at the registry that file names. The
  extension now looks it up in your home folder and turns the check of `sf` off.
- **A workspace can no longer choose the `sfdt` program.** `sfdt.cliPath` is now read from your user settings
  only, so a `.vscode/settings.json` in a project cannot name another program. If you set it in a workspace,
  move it to your user settings.

## [0.8.0] - 2026-12-26

Needs VS Code 1.129 or later. Made for `@sfdt/cli` 0.30.0.

### Changed

- **Smart deploy names the removed components that are not deleted** (U011). When the CLI keeps a
  removed component out of the destructive manifest because the source may still hold it, the
  summary shows one "Removed, not deleted" line for each, with the CLI's reason, also when nothing
  else changed.
- **Browser Extension group: Install Host removed** (V18). The CLI's Chrome native messaging host is
  deprecated, so the Commands tree no longer offers to install it. **Status** and **Uninstall Host**
  stay, to find and remove one you installed earlier.
- **Agent Skills export menu** (U168). "Export → Claude Code" writes `.claude/skills/`, and the
  Cursor, Codex and Windsurf entries are replaced by one "Export → Codex / Cursor / Windsurf" entry
  that writes `.agents/skills/` and `AGENTS.md` (`sfdt skills export --target agents`).
- **Deploy now promotes the validated job** (U177). After **Smart Deploy — Validate & Review**
  passes against production, **Deploy now** runs `sf project deploy quick --job-id <id>
  --target-org <org>` with the job id from the validation, instead of running `sfdt deploy --smart`
  and its tests again. The modal confirmation is the same and names the job id. A sandbox, a
  `NoTestRun` check or a validation without a job id still deploys with `sfdt deploy --smart`.
- **Smart Deploy — Validate & Review reads the CLI's JSON** (U176): it runs
  `sfdt deploy --smart --dry-run --json` and reads the envelope (delta, test level, production
  flag, validation job id) instead of parsing printed lines. It needs an sfdt CLI with
  `deploy --smart --json` and says so when the CLI prints no JSON result. The **SFDT Results**
  channel shows what `sf` reported, as the CLI prints it: each file `sf` validated and each deleted
  file, one line each and never cut, each component failure with its type, name, problem and
  line:column, test failures with their stack traces, the test summary, `sf`'s warnings and the
  deploy URL.
- **Every release is published to Open VSX** (U175), next to the VS Code Marketplace, for editors
  built on VS Code that install from there. The release job now checks both publish tokens before
  publishing anything and fails when either is missing, instead of skipping Open VSX.
- **Doctor runs the environment checks** (U186). **SFDT: Run Doctor** and the **Doctor** entry of
  the Commands tree run `sfdt doctor --core` (sf, node, git, config, AI provider, org) instead of
  plain `sfdt doctor`, which also ran the extension-stack checks and was labelled bridge-only. The
  extension-stack checks are a separate entry, **SFDT: Run Doctor (browser-extension bridge)**
  (`sfdt doctor --extension`), which expects `sfdt ui` to be running.
- **Needs VS Code 1.129 or later** (U170). `engines.vscode` moves from `^1.80.0` (July 2023) to
  `^1.129.0`, the floor of the Salesforce Extension Pack 68.21.7, and the typings move from
  `~1.80.0` to `~1.125.0`, the newest published `@types/vscode` that is not newer than the floor.
  An editor on an older VS Code base (some forks lag) keeps the last extension release that
  installs there.

### Fixed

- **No shell on Windows** (U171). The extension started `sfdt` (and `sf`, `git`, `npm`) through
  cmd.exe on Windows, which passed an org alias or test class name containing `&`, `|` or `>` on
  as a second command. It now runs npm's `sfdt.cmd` shim as `node` plus the CLI's entry point,
  spawns `.exe` files directly, and sends any other batch file (such as the Salesforce CLI
  installer's `sf.cmd`) through cmd.exe only with every argument double-quoted, refusing an
  argument that holds `"`, `%`, `!` or a line break; a refused status or setup check (`sf org
  display`, `sf --version`, …) shows that reason as an error message instead of reading as no
  output. **Open Dashboard** now also starts on Windows, where spawning the `.cmd` shim without a
  shell had failed.

### Added

- **Agent test gate pipelines** (G11): "GitHub/GitLab/Azure/Bitbucket · Agent Test Gate" in the
  CI group of "SFDT: Run Command…" run `sfdt ci init --type agent-test`; append `--agent`,
  `--agent-version` and `--spec`.
- **The sfdt MCP server in chat** (G13). The extension registers `sfdt mcp start` through VS Code's
  MCP server definition provider API (`contributes.mcpServerDefinitionProviders`). It is offered
  only when the first workspace folder is a Salesforce DX project or inside one, starts in that
  project and is pinned to it with `SFDT_MCP_PROJECT_ROOTS`, so it serves that project only; with
  no folder open, or a project only in a subfolder of the workspace folder, no server is offered.
  The `sfdt.cliPath` setting is honoured; on Windows an npm-installed `sfdt` starts as `node` and
  the CLI entry point, without a shell.
- **Agentforce Studio test definitions** (U173). The **▶ Run agent test** CodeLens, the activation
  event and the **Run Agent Test** prompt now cover `*.aiTestingDefinition-meta.xml`
  (AiTestingDefinition, the Agentforce Studio runner) next to `*.aiEvaluationDefinition-meta.xml`.
- **The agent test runner follows the file** (U085). The CodeLens and **Run Agent Test** on an open
  definition file pass the matching `--test-runner` (`agentforce-studio` or `testing-center`).
  Needs an `@sfdt/cli` with `sfdt agent-test --test-runner`.

### Removed

- **The "▶ Run test class" CodeLens on Apex test classes** (V20, DEC-23). The Salesforce Apex
  extension (in the Salesforce Extension Pack) puts its own Run Test lenses on the same files and
  runs and debugs tests from the **Testing** sidebar; use that for ad-hoc runs. **SFDT: Run This
  Test Class** stays in the command palette and runs `sfdt test --class-names <name>` for the
  active editor, so the run lands in sfdt's test history.
- **The Code Analyzer v4 (`sf scanner`) result parser** (U172, U092). Code Analyzer v4 was retired
  in August 2025. Quality output is now read only in the Code Analyzer v5 shape (`violations` with
  `locations`), on one line or indented, plus the script's skipped marker; a v4 result is no longer
  turned into Problems entries. Before this change a v5 result printed by the CLI was not read at
  all.

## [0.7.2] - 2026-12-21

### Changed
- **Rollback is described as what it does.** Its command description now reads "Redeploy
  previous manifest (does not restore earlier content)", matching `sfdt rollback` in `@sfdt/cli`
  0.29.0.

### Fixed
- **The org tint keeps your own workspace colours** (U174). Every view refresh replaced the whole
  workspace `workbench.colorCustomizations` with the tint, and with the tint off (or an
  unclassified org) deleted it, so colour customizations you set in the workspace were lost. The
  tint keys are now merged into the existing value; only keys the extension wrote are removed when
  the tint turns off or the org changes, and nothing is written when nothing changes. The tint an
  earlier version left is removed only when all five of its keys are still there with the tint's
  colours; on the first refresh in a workspace, single keys that happen to equal a tint colour
  (for example a white `statusBar.foreground`) are yours and stay.

## [0.7.1] - 2026-10-02

### Fixed
- **Packaging works again.** A development-dependency bump had raised `@types/vscode` to
  `^1.138.0` while `engines.vscode` stays `^1.80.0`, and `vsce package` refuses to build when the
  typings are newer than the engine. The typings are pinned to `~1.80.0`, and the extension still
  compiles against them, so VS Code 1.80+ support is unchanged. Dependabot no longer bumps
  `@types/vscode` minors.
- The extension now bundles the current `@sfdt/flow-core` (0.16) instead of a stale 0.13 copy.
  Coverage bands and finding text match the CLI again.


## [0.7.0] - 2026-08-24

### Added
- **Five new command groups in the "SFDT: Run Command…" picker**, tracking the CLI commands added
  in `@sfdt/cli` 0.23.0. Each is a group with its own children rather than a flat list, so the
  picker keeps saying what a command *costs* rather than only what it is called:
  - **Permissions** — Matrix (what each profile and permission set grants) and Drift vs Source
    (compare org grants against the repository).
  - **Packages** — List (installed packages with versions and notes) and Compare Orgs (version
    drift between two orgs).
  - **Platform Events** — List Channels, Tail (subscribe and print events as they arrive), and
    Publish, which is marked **destructive**: publishing fires every real subscriber.
  - **Field Usage** — Impact (what writes a field: flows, field updates, Apex), Usage Sweep
    (unreferenced fields on an object), and Usage Sweep (repo), which needs no org at all.
  - **Record** — Get (read a record and show what is editable), plus Edit and Clone, both marked
    **destructive**.
- **Data → Load (Bulk API)**, marked **destructive**, for loading a bulk data set over Bulk API v2.

### Changed
- Bumped the `@sfdt/flow-core` dependency range from `^0.10.0` to `^0.13.0`. flow-core is bundled
  into the extension at package time, so this changes what ships inside the `.vsix` rather than
  adding a runtime dependency.

> Every entry above surfaces an existing CLI command through the picker — the extension reimplements
> no logic of its own, which is why the destructive flags mirror the CLI's own gating rather than
> adding a second opinion about it.

## [0.6.0] - 2026-07-30

### Added

- **`SFDT: Open Manifest Builder`** — opens the embedded dashboard deep-linked
  to the new Manifest Builder page (changeset-style `package.xml` /
  `destructiveChanges.xml` builder), contributed alongside `SFDT: Manifest from
  Diff`. No new webview — the existing `DashboardController` iframe is reused,
  keeping the extension a thin UI over `sfdt ui`. Requires `@sfdt/cli` >= 0.21
  (the release that ships the Manifest Builder GUI page and honors URL-path
  deep links).

## [0.5.2] - 2026-07-28

### Changed

- The **Send Notification (event)** entry in "SFDT: Run Command…" now lists
  `harness-escalation` among the accepted lifecycle events, matching the CLI's
  `sfdt notify` surface. Description text only — no new command, setting, or
  capability.

## [0.5.1] - 2026-07-22

### Changed

- **Per-org window theming (`sfdt.orgColor`) is now opt-in** — the default flipped
  from `true` to `false`. Previously the extension silently wrote
  `workbench.colorCustomizations` into the workspace's `.vscode/settings.json`
  (a commonly version-controlled file) on activation. Enabling the setting still
  tints the window; disabling it now **removes** the color keys it wrote instead
  of leaving a stale block behind ([#263](https://github.com/scoobydrew83/sfdt/issues/263)).

## [0.5.0] - 2026-07-14

### Added

- **API Versions Report** — a new Commands-tree entry (and palette command) that runs `sfdt versions`, auditing the API versions of local source (Apex, Flow, LWC, Aura) and the org side against the org's max API version. Requires `@sfdt/cli` 0.18.0.
- **Run History** — a new Commands-tree entry that runs `sfdt history`, showing recent audit / monitor / quality / test / deploy runs from the local index.

### Fixed

- **Surface parity** — twelve CLI commands (`retrofit`, `notify`, `ai`, `data`, `scratch`, `config`, `feature-flags`, `mcp`, `extension`, `skills`, `plugin`, `update`) that were already invocable are now correctly reflected as VS Code-exposed in the command catalog, and the extended `audit api-versions` entry describes its Flow coverage and org-ceiling context.
- **Run History no longer passes `--org`** — the new entry is marked `noOrg`, so it doesn't append `--org <defaultOrg>` (which `sfdt history` rejects); it would otherwise exit 1 for any user with a default org configured.
- **Relicensed MIT → Apache-2.0** — `vscode/LICENSE` (which ships in the `.vsix`) now carries the Apache-2.0 text, matching the repository and the manifest's declared license.

## [0.4.1] - 2026-07-12

### Added

- **Commands-tree catalog entries for the new CLI surfaces** — the `sfdt test --lwc` runner, `deploy --smart --notify`, and `quality --output-file` (SARIF) now appear in the Commands tree, keeping the extension's catalog in step with CLI 0.17.0.

## [0.4.0] - 2026-07-09

### Added

- **Run this test class** — a **▶ Run test class** CodeLens at the top of every Apex test class (`.cls` with `@isTest`/`testMethod`) runs `sfdt test --class-names <name>`, plus a **SFDT: Run This Test Class** palette command. The extension now also activates in any Salesforce DX project (`sfdx-project.json`).
- **Agentforce agent tests** — a **▶ Run agent test** CodeLens on every `*.aiEvaluationDefinition-meta.xml` spec file runs `sfdt agent-test --spec <name>` (the spec is the file's API name), plus an **Agent Test (Agentforce)** entry in the Commands tree and a **SFDT: Run Agent Test** palette command (derives the spec from the active editor, else prompts). The extension now also activates when a workspace contains an agent-test spec.
- **Keybindings** for the marquee actions: **Run Command…** (`ctrl/cmd+alt+s`), **Smart Deploy — Validate** (`ctrl/cmd+alt+d`), **Quality Analysis** (`ctrl/cmd+alt+q`), and **Refresh** (`ctrl/cmd+alt+r`).
- **Commands-tree completeness** — added the previously-missing CLI commands: `monitor schedule`, `extension install-host`/`uninstall-host`, `skills export` (Claude/Cursor/Codex/Windsurf/`npx-skills` pack targets), and `plugin create`.
- **Source Control integration** — the git-diff commands (**Review Diff (AI)**, **Generate PR Description**, **Manifest from Diff**, **Generate Changelog**) now appear in the Source Control view's title menu, their natural home, in addition to the Commands tree.
- **Test Runs in the Status view** — recent CLI test runs (outcome, counts, org, coverage, timestamp) parsed from `logs/test-results/`, refreshing automatically; click a run to open its raw JSON.
- **SFDT: Toggle Coverage Highlights** — runs `sfdt coverage --json` and bands open Apex files (gutter border, subtle background, overview-ruler stripe, inline label) by class coverage; toggle again to clear.
- A custom `logDir` in `.sfdt/config.json` is now honoured when locating snapshots and test results.
- **Native result rendering.** Audit, monitor, coverage, quality, and preflight now run with captured `--json` output under a progress notification — from every entry point (palette shortcuts, the Commands tree, and command search) — refreshing the SFDT trees and rendering a readable summary to the new **SFDT Results** output channel, with a "Run in Terminal" fallback on any failure. Interactive commands (deploy picker, init) keep the terminal.
- **Problems-pane diagnostics.** Quality violations from the CLI's snapshot map to native VS Code diagnostics (severity 1 → Error, 2 → Warning, 3+ → Info) that open the offending file; a skipped scan (scanner not installed) produces no false-clean diagnostics. **SFDT: Clear Diagnostics** empties the collection.
- **Smart Deploy — Validate & Review** (`sfdt.smartDeployPreview`): captures `deploy --smart --dry-run`, shows the parsed delta (components, test level, overwrite protections), then offers Deploy now / Re-validate / Cancel behind a modal, org-named confirmation that warns extra-loudly for production orgs.
- **Quick Deploy** (`sfdt.quickDeploy`): promote a validated deployment by `0Af…` job ID via `sf project deploy quick` in the integrated terminal, with org picker and modal confirmation.
- **"Get started with SFDT" walkthrough** (check CLI → init → first audit → smart-deploy validate → open dashboard) and new catalog entries for `ci init`, `feature-flags`, `config get/set`, `notify <event>`, `pr-description`, and `ai prompt`.
- **Org-health tree**: per-check tooltips with summaries and a "Send snapshot to channels" action (`notify snapshot --type audit|monitor`).

### Changed

- Internal: the two parallel CLI spawn implementations were consolidated into `run-json.ts` (timeout, cancellation, Windows shell, process-group kill); `cli.ts` was removed.

### Fixed

- Commands that accept no `--org` flag (`config`, `feature-flags`, `ai prompt`, `init`, …) no longer get a default org injected into their terminal command line.
- CLI spawning works on Windows (`sfdt.cmd` shim requires a shell since Node's 2024 security patch).

## [0.3.1] - 2026-07-02

### Fixed
- **Embedded dashboard no longer renders a blank panel.** The GUI server sent `X-Frame-Options: SAMEORIGIN`, which blocked the cross-origin `vscode-webview://` frame. The fix is server-side (the CLI now sends `Content-Security-Policy: frame-ancestors 'self' vscode-webview:`), so the dashboard webview requires **`@sfdt/cli` 0.15.2 or later**.

### Changed
- Refreshed the extension icon and README wording.

## [0.3.0] - 2026-06-29

Tracks the CLI's v0.15.0 surface and hardens the embedded dashboard.

### Added
- **New command-palette entries** for the CLI's expanded surface: the new org-health sub-checks (inactive validation/workflow rules, field-level access lint, etc.), **Smart Deploy** (`deploy --smart`), **Retrofit**, **PR Comment**, **Send Org Health to Notifications**, and the **Dependencies** and **Coverage** commands under Quality & Analysis.

### Changed
- **Embedded dashboard follows the editor theme.** The dashboard webview opens with VS Code's active light/dark theme (`?theme=dark|light`) and reloads when you switch themes; standalone `sfdt ui` in a browser is unaffected.

### Fixed
- **Dashboard port-conflict recovery.** When the dashboard port can't be bound, the extension no longer hangs polling `/api/health` and silently attaching to a foreign or stale server (which then 401s every call). Success is now tied to *our* child process printing its launch token, so a squatting server can't masquerade as ours; on a real bind failure the extension finds the port owner, stops a recognized stale sfdt/node GUI server and retries once, never kills a foreign process, and otherwise surfaces an actionable error with an "Open Settings" action to change `sfdt.dashboardPort`.

## [0.2.0] - 2026-06-26

A ground-up expansion from a single Org Health viewer into a full command center
for the sfdt CLI. The extension stays a thin UI over the CLI — it spawns `sfdt`
and reads the same JSON snapshots — but it now surfaces the *entire* command
surface and the live state of your org and project.

### Added
- **Commands view** — a grouped tree of the full sfdt command surface (30+
  commands / 50+ subcommands) across six categories: Deploy & Release, Org
  Health, Quality & Analysis, Documentation, Data & Scratch Orgs, and Project &
  Tools. Click any command to run it; subcommands nest under their parent.
- **Integrated-terminal execution** — commands now run in a dedicated **SFDT**
  terminal with live, colored, streaming output and support for interactive
  prompts, instead of a hidden output channel. Destructive commands (deploy,
  rollback, backup, data delete, scratch delete) confirm first.
- **Status view** — the active target org (alias, instance URL, connection),
  the git branch, an Org Health rollup, and the installed `sfdt`/`sf` versions
  with an "update available" hint.
- **Org picker** — select the target org from `sf org list` (or type an alias)
  right from the Status view title bar; it updates `sfdt.defaultOrg`.
- **Welcome / onboarding** — when the `sfdt` CLI isn't found or the project
  isn't initialized, the views offer one-click install docs and `sfdt init`.
- **Command search** — `SFDT: Run Command…` is now a searchable quick-pick over
  every command (matches on label, detail, and argv).
- **Context menus & docs links** — right-click any command to Run, Copy the
  exact `sfdt …` invocation, or Open the matching page on https://sfdt.dev/.
- **Per-org window theming** (`sfdt.orgColor`, on by default) — tints the window
  by org type (production = red, sandbox = orange, scratch/developer = green) to
  prevent wrong-org mistakes.
- **Org Health** now also surfaces `scan` (metadata inventory) and `drift`
  sections alongside audit and monitor, and all views auto-refresh whenever a
  `logs/*-latest.json` snapshot changes.

### Fixed
- **The embedded dashboard no longer 401s.** It now captures the one-time launch
  token printed by `sfdt ui` and passes it to the webview (and can deep-link to
  a specific dashboard page), so the in-editor dashboard authenticates correctly.

## [0.1.2] - 2026-06-26

### Fixed
- **The Org Health sidebar and all `SFDT:` commands now work.** The extension bundle is now emitted as CommonJS (`dist/extension.cjs`) instead of `dist/extension.js`. Because the manifest declares `"type": "module"`, VS Code parsed the old `.js` bundle as an ES module and failed to load it, so `activate()` never ran — the sidebar showed *"There is no data provider registered that can provide view data"* and commands failed with *"command 'sfdt.refresh' not found"*. A `.cjs` bundle is always loaded as CommonJS, so the extension activates correctly. No functional code changed — only the build output format.

## [0.1.1] - 2026-06-26

### Changed
- **Marketplace listing refresh** — the README rendered on the Marketplace now shows the correct title ("SFDT for Salesforce"), version/install badges, and `code --install-extension` instructions. The 0.1.0 listing rendered an earlier draft README that was baked into that build. No functional changes to the extension.
- First automated publish via `.github/workflows/vscode-release.yml` (Marketplace + Open VSX).

## [0.1.0] - 2026-06-24

Initial version of the SFDT VS Code extension — a thin UI over the `sfdt` CLI. It spawns the `sfdt` binary and reads the same JSON snapshots the CLI writes; it reimplements no logic of its own.

### Added
- **Org Health tree view** — reads the `audit-latest.json` / `monitor-latest.json` snapshots and renders each check; click a check to re-run it.
- **Command palette integration** — a general "SFDT: Run Command…" picker plus dedicated commands for `deploy`, `preflight`, `audit`, `monitor`, `backup`, and `docs`, with a confirmation prompt before destructive operations.
- **Embedded dashboard webview** — spawns `sfdt ui` and loads the dashboard in an editor tab.
- **Status-bar item** — shows the active org and the worst current audit/monitor status.
- **`vscode`-free library modules** (`cli`, `snapshots`, `commands`, `io`) with vitest specs, so the testable logic stays decoupled from the VS Code API; the `vscode`-importing modules are esbuild-bundled.
