# Verdicts: VS Code extension, local dashboard shell, plugin system, CLI plumbing and packaging

Part of the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md), December 2026. Salesforce evidence refs such as `devops-06` are claim ids in [../research/](../research/); `M1`-`M6` and letters `B`-`H` are in [../evidence/mechanical-findings.md](../evidence/mechanical-findings.md); "installed:" means the command or rule was read from the installed tool ([../evidence/](../evidence/)). Upgrade ids (`U001`) are listed in [../upgrade-backlog.md](../upgrade-backlog.md); defect ids (`D01`) in [../defect-checks.md](../defect-checks.md).

<a id="vscode-command-center"></a>

## VS Code extension: command center, status views, native result rendering: Upgrade

- **Family id:** `vscode-command-center`
- **Covers (23: vscode 22, package 1):** `package:sfdt-devtools`, `vscode:sfdt.refresh`, `vscode:sfdt.searchCommands`, `vscode:sfdt.runEntry`, `vscode:sfdt.runArgs`, `vscode:sfdt.copyCommand`, `vscode:sfdt.openCommandDocs`, `vscode:sfdt.pickOrg`, `vscode:sfdt.setOrg`, `vscode:sfdt.audit`, `vscode:sfdt.monitor`, `vscode:sfdt.backup`, `vscode:sfdt.preflight`, `vscode:sfdt.quality`, `vscode:sfdt.docs`, `vscode:sfdt.review`, `vscode:sfdt.pr-description`, `vscode:sfdt.manifest`, `vscode:sfdt.changelog`, `vscode:sfdt.notifySnapshot`, `vscode:sfdt.clearDiagnostics`, `vscode:sfdt.toggleCoverage`, `vscode:sfdt.agentTest`
- **What it does:** Activity-bar extension over the sfdt CLI: Commands tree and quick-pick, Status and Org Health views, org picker, native rendering of audit, monitor, preflight and quality results (Problems pane), class-level coverage banding, agent-test CodeLens, optional per-org window tint, palette shortcuts.
- **Salesforce today:** Salesforce Extension Pack 68.21.7 (GA, engine ^1.129.0, also on Open VSX) covers Apex, testing, Org Browser, SOQL, Code Analyzer v5 and Agentforce DX. It has no view of sfdt commands or snapshots. VS Code's MCP server provider API is GA. Agent tests now have two definition types (GA).
- **Added value in sfdt:** The only editor UI for sfdt's own commands: catalog-driven tree, JSON-envelope results rendered natively, quality violations as Problems, file watchers that refresh Status and Org Health from snapshots. It reimplements no CLI logic.
- **Why this verdict:** No first-party equivalent can exist for a UI over sfdt, so its worth follows the CLI's. It lags the platform: a July 2023 engine floor, shell spawning on Windows that Salesforce removed from its own extensions, a leftover Code Analyzer v4 parser, and agent-test support for the legacy definition type only.
- **Judge confidence:** high · **Impact:** medium · **Effort:** M · **Serves:** teams, solo
- **Risk:** Raising the engine floor can cut off VS Code forks that lag upstream; fork lag was not measured.
- **Per surface:** Palette shortcuts (audit, monitor, backup, preflight, quality, docs, review, pr-description, manifest, changelog, notifySnapshot) inherit the verdict of the CLI command they pass through. pickOrg keeps sfdt.defaultOrg separate from sf's target-org.
- **sfdt evidence:** `vscode/package.json:21` (engines.vscode is ^1.80.0; @types/vscode pinned to ~1.80.0); `vscode/src/extension.ts:60` (capture() spawns sf, git and npm with shell:true on Windows); `vscode/src/lib/run-json.ts:274` (The single sfdt spawner also uses a shell on Windows); `vscode/src/extension.ts:410` (runEntry routes catalog entries to native JSON rendering or the terminal); `vscode/src/lib/render-summary.ts:247` (Still shapes the v4 sf scanner JSON result); `vscode/src/lib/agent-test-spec.ts:12` (Glob matches only aiEvaluationDefinition files); `vscode/src/extension.ts:482` (Tint update replaces or deletes workspace colorCustomizations on every refresh)
- **Salesforce evidence:** vscode-ide-01 [GA] Extension Pack 68.21.7 requires VS Code ^1.129.0; stable is 1.151; vscode-ide-11 [GA] Salesforce extensions run sf without a shell since 67.20.0, after an injection fix; vscode-ide-03 [GA] Code Analyzer v5 is in the pack; v4 described as near end of life; agentforce-dev-008 [GA] Two agent test runners: AiEvaluationDefinition and AiTestingDefinition; vscode-ide-23 [GA] Salesforce publishes its extensions to Open VSX for VS Code forks; vscode-ide-19 [GA] Extensions can register MCP servers through mcpServerDefinitionProviders
- **Upgrade items:**
  - `U170` [stale, effort S] Raise engines.vscode and @types/vscode from 1.80 to a 2026 floor; Salesforce's pack requires ^1.129.0. (`vscode/package.json:21`). Basis: H; vscode-ide-01
  - `U171` [gap, effort M] On Windows, stop passing arguments through cmd.exe (shell:true leaves org alias and class names unescaped): spawn node with the CLI entry point, or escape arguments. (`vscode/src/lib/run-json.ts:274`). Basis: vscode-ide-11
  - `U172` [stale, effort S] Delete the Code Analyzer v4 (sf scanner) result shaper; read only the v5 violations shape. (`vscode/src/lib/render-summary.ts:247`). Basis: C; vscode-ide-03
  - `U173` [gap, effort S] Match *.aiTestingDefinition-meta.xml in the activation event, CodeLens glob and input prompt, next to AiEvaluationDefinition. (`vscode/src/lib/agent-test-spec.ts:12`). Basis: agentforce-dev-008
  - `U174` / `D37` [broken, effort S] Merge the org-tint colour keys into existing workbench.colorCustomizations; the current code replaces or deletes the whole workspace value on every refresh, even with the tint off. (`vscode/src/extension.ts:482`). Basis: sfdt source check (read, not executed). Check: Confirmed
  - `U175` [gap, effort S] Publish every release to Open VSX; the step is skipped when OVSX_PAT is unset. (`.github/workflows/vscode-release.yml:86`). Basis: vscode-ide-23

<a id="vscode-apex-test-codelens"></a>

## VS Code 'Run test class' CodeLens: Upgrade (judge said Defer)

- **Family id:** `vscode-apex-test-codelens` (check id V20)
- **Covers (1: vscode 1):** `vscode:sfdt.runTestClass`
- **What it does:** Puts a 'Run test class' CodeLens on every .cls containing @isTest (plus a palette command) and sends `sfdt test --class-names <Class>` to the integrated terminal.
- **Salesforce today:** The Apex Testing extension in the Salesforce Extension Pack (GA, also on Open VSX) runs and debugs Apex tests from the VS Code Testing sidebar; Flow tests appear in the same runner as of 68.21.7. `sf apex run test` is GA in the installed CLI. No licence limit was noted in the research.
- **Added value in sfdt:** None demonstrated in the editor: the lens only types a command into the terminal, with no result tree, failure navigation or debug. Run history comes from `sfdt test` itself, which stays reachable from the Commands tree.
- **Why this verdict:** Anyone editing Apex in VS Code is likely to have the Extension Pack (about 2.0M installs), which offers a real test UI. A second lens on the same file adds clutter, and the test-quality group reports that class targeting is unreliable under the default test level.
- **Changed after checks:** Changed from defer by the added-value check. Remove the CodeLens, which duplicates the lens Salesforce's Apex extension puts on the same files, or show it only when that extension is absent. Keep the sfdt.runTestClass palette command once class targeting is fixed: it is the only in-editor single-class run that reaches sfdt's test history, and the only shortcut for users without the Extension Pack.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** Users without the Salesforce pack lose one-click single-class runs; the Testing sidebar evidence is medium confidence.
- **Deprecation path (corrected after checks):** Next extension minor: remove the CodeLens, or hide it when the Salesforce Apex extension is installed. Keep sfdt.runTestClass in the command palette after the --class-names fix. Changelog and README point to the Salesforce Testing sidebar for ad-hoc runs.
- **sfdt evidence:** `vscode/src/extension.ts:709` (Handler only sends sfdt test --class-names to the terminal); `vscode/src/extension.ts:766` (CodeLens provider registered for every **/*.cls file); `vscode/src/lib/apex-test-detect.ts:18` (Test classes detected by regex on @isTest or testMethod)
- **Salesforce evidence:** vscode-ide-08 [GA] Apex tests run and debug from the Testing sidebar; evidence confidence medium; vscode-ide-02 [GA] Extension Pack includes the apex-testing extension; vscode-ide-23 [GA] Salesforce extensions are published to Open VSX; installed: sf apex run test [GA] The command both tools end up calling
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. Official Apex extension supports a Testing sidebar run plus 'Run Test' and 'Run All Tests' CodeLenses, with clickable failures and coverage setting; Salesforce docs and changelog support it. Ships in the Extension Pack and Open VSX. Strengthens the defer.
  - Claim about sfdt code accurate? **holds**. All three refs accurate. Removal touches vscode/package.json:160, generated/vscode-commands.json:84 and apex-test-detect.ts plus its test; isApexTestClass is used only by this feature. No CLI change needed.
  - Added-value argument holds? **partly**. Defer the CodeLens: Salesforce's Apex extension puts its own Run Test lenses on the same files, and sfdt's lens runs every local test under the default config. Keep the palette command once class targeting is fixed; it is the only in-editor single-class run that lands in sfdt's results store.

<a id="vscode-smart-deploy"></a>

## VS Code Smart Deploy (validate and review) and Quick Deploy: Upgrade

- **Family id:** `vscode-smart-deploy`
- **Covers (3: vscode 3):** `vscode:sfdt.deploy`, `vscode:sfdt.smartDeployPreview`, `vscode:sfdt.quickDeploy`
- **What it does:** Validate & Review runs `sfdt deploy --smart --dry-run`, parses the printed summary, then offers Deploy now (extra confirmation for production), Re-validate or Cancel. Quick Deploy asks for a 0Af job id and org and runs `sf project deploy quick`.
- **Salesforce today:** `sf project deploy validate`, `quick`, `start` and `report` are GA in the installed CLI. `sf project deploy pipeline *` (DevOps Center) is Beta. The research found no first-party VS Code flow that computes a git delta, validates it and offers a reviewed deploy.
- **Added value in sfdt:** One keystroke from the editor to a validated git-delta deployment with a review step and an explicit PRODUCTION confirmation, all computed by the CLI's smart-deploy code.
- **Why this verdict:** Keep as the editor face of smart deploy. It is brittle: the summary is scraped from human-readable text because `sfdt deploy` has no JSON mode, and 'Deploy now' re-runs the whole deployment instead of promoting the job it just validated.
- **Judge confidence:** high · **Impact:** medium · **Effort:** M · **Serves:** teams, solo
- **Risk:** Any change to the CLI's printed summary silently breaks the review step until a JSON mode exists.
- **Per surface:** vscode:sfdt.deploy is the plain passthrough to `sfdt deploy`; its behaviour follows deploy-core's deploy-command verdict.
- **sfdt evidence:** `vscode/src/lib/smart-deploy-output.ts:5` (Comment: sfdt deploy has no --json mode; output is text-parsed); `vscode/src/extension.ts:233` (Preview captures deploy --smart --dry-run stdout and stderr); `vscode/src/extension.ts:229` (Deploy now re-runs sfdt deploy --smart in the terminal); `vscode/src/lib/smart-deploy-output.ts:196` (Quick Deploy calls sf project deploy quick directly, bypassing sfdt)
- **Salesforce evidence:** installed: sf project deploy validate [GA] Validation command the CLI wraps; installed: sf project deploy quick [GA] Promotes a validated deployment by job id; installed: sf project deploy pipeline start [Beta] DevOps Center pipeline deploy; watch only
- **Upgrade items:**
  - `U176` [gap, effort M] Add a --json envelope to `sfdt deploy --smart --dry-run` (delta counts, test level, production flag, validation job id) and read it instead of parsing printed lines. (`vscode/src/lib/smart-deploy-output.ts:5`). Basis: sfdt source check
  - `U177` [gap, effort M] After a passed validation that qualifies, promote that job with `sf project deploy quick --job-id` instead of running `sfdt deploy --smart` again with tests. (`vscode/src/extension.ts:303`). Basis: installed: sf project deploy quick

<a id="local-dashboard-shell"></a>

## Local dashboard shell (sfdt ui, GUI home, logs, settings, VS Code embed): Upgrade

- **Family id:** `local-dashboard-shell`
- **Covers (7: cli 1, vscode 2, gui 3, package 1):** `cli:ui`, `gui:dashboard`, `gui:logs`, `gui:settings`, `package:@sfdt/gui`, `vscode:sfdt.openDashboard`, `vscode:sfdt.manifestBuilder`
- **What it does:** `sfdt ui` starts an Express server bound to 127.0.0.1 with a per-launch token, CSRF and origin guards, serving the React dashboard (home, logs, settings, feature pages) and the Chrome bridge. The VS Code extension embeds it in a webview and deep-links pages.
- **Salesforce today:** No first-party local dashboard. Salesforce's GA surfaces are in-org (Lifecycle Center, the Winter '27 rename of DevOps Center) or editor-bound (Extension Pack, Agentforce Vibes IDE, Web Console GA since September 2026).
- **Added value in sfdt:** A local view of sfdt's snapshots, history and config that needs no org package or licence, and the HTTP host for the Chrome bridge. Localhost-only bind, launch token and frame-ancestors policy are in the server code.
- **Why this verdict:** The shell hosts many kept features and the bridge, and nothing first-party shows sfdt's own data. Two currency fixes: API version fallbacks of 63.0 against a GA of 68.0, and a retained Code Analyzer v4 parser.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** teams, solo
- **Risk:** Low; the fallback only applies when sfdx-project.json has no sourceApiVersion.
- **Per surface:** gui:dashboard, gui:logs and gui:settings are shell pages over the server API. vscode:sfdt.manifestBuilder only deep-links the dashboard's manifest page, judged in deploy-core (manifest-from-git).
- **sfdt evidence:** `src/lib/gui-server/index.js:4022` (Server listens on 127.0.0.1 only); `src/lib/gui-server/index.js:1703` (Fallback API version is the literal '63.0'); `src/commands/ui.js:55` (Tokened URL built from a per-launch token); `vscode/src/dashboard.ts:58` (Webview panel iframes the local server); `src/lib/gui-server/parsers.js:60` (parseQualityLines still accepts the v4 sf scanner shape)
- **Salesforce evidence:** devops-01 [GA] DevOps Center rebuilt as native Lifecycle Center; in-org, not local; vscode-ide-14 [GA] Agentforce Vibes IDE is browser VS Code launched from Setup; testing-debug-11 [GA] Web Console GA in September 2026; platform-api-01 [GA] Winter '27 ships API version 68.0
- **Upgrade items:**
  - `U178` [stale, effort S] Replace the hard-coded '63.0' fallbacks with the API version registry's current value or the org's maximum. (`src/lib/gui-server/index.js:1703`). Basis: F; platform-api-01
  - `U179` [stale, effort S] Remove the Code Analyzer v4 (sf scanner) shape from parseQualityLines. (`src/lib/gui-server/parsers.js:60`). Basis: C; vscode-ide-03

<a id="project-init"></a>

## sfdt init (project setup wizard): Upgrade

- **Family id:** `project-init`
- **Covers (2: cli 1, vscode 1):** `cli:init`, `vscode:sfdt.init`
- **What it does:** Interactive wizard that requires an existing sfdx-project.json, asks for project name, default org alias, coverage threshold, AI provider and an MCP toggle, scans for Apex classes, and writes .sfdt/config.json plus environments, test and pull config.
- **Salesforce today:** `sf template generate project` is GA (`project generate` is a deprecated alias) and creates the DX project itself; nothing first-party writes sfdt's config. The local DX MCP Server (@salesforce/mcp) reached end of life on 2 Nov 2026 and is deprecated on npm; the installed CLI has no `sf mcp` command.
- **Added value in sfdt:** Sets up sfdt's own config in one pass, with detected package directories and test classes. No Salesforce tool can do that.
- **Why this verdict:** Keep: it only writes sfdt's own files. Three items are stale: the MCP prompt and template point at `sf mcp start`, a command that does not exist for a server that is end-of-life; help text names a deprecated alias; the org alias is typed free-hand.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** solo, teams, agents
- **Risk:** The MCP client that consumes this config belongs to agent-surface; coordinate the removal with that group's verdict.
- **sfdt evidence:** `src/commands/init.js:189` (Prompt offers 'DevOps Center MCP integration (requires sf mcp)'); `src/templates/sfdt.config.json:70` (Template default command is sf with args mcp start); `src/commands/init.js:91` (Help text says sf project generate); `src/commands/init.js:128` (Default org is a free-text prompt with no org lookup); `vscode/src/extension.ts:715` (VS Code command runs sfdt init in the terminal)
- **Salesforce evidence:** dx-mcp-skills-01 [Deprecated] @salesforce/mcp flagged deprecated on npm; dx-mcp-skills-02 [Deprecated] DX MCP end of life 2 Nov 2026; repos archived; installed: sf template generate project [GA] Current name; project generate is a deprecated alias; installed: sf org list [GA] Lists authenticated orgs as JSON for a picker
- **Upgrade items:**
  - `U180` / `D38` [broken, effort S] Remove the 'DevOps Center MCP (requires sf mcp)' prompt and the `sf mcp start` template default, or repoint them at a supported server. (`src/commands/init.js:189`). Basis: dx-mcp-skills-01; dx-mcp-skills-02; installed CLI has no sf mcp. Check: Confirmed (checked by hand)
  - `U181` [stale, effort S] Change the help text to `sf template generate project`. (`src/commands/init.js:91`). Basis: B
  - `U182` [gap, effort S] Offer authenticated orgs from `sf org list --json`, defaulting to sf's target-org, and add flags so agents and CI can run init without prompts. (`src/commands/init.js:128`). Basis: installed: sf org list; installed: sf config get

<a id="sfdt-config-and-kill-switch"></a>

## sfdt config get/set and the feature-flags kill switch: Keep

- **Family id:** `sfdt-config-and-kill-switch`
- **Covers (8: cli 8):** `cli:config`, `cli:config set`, `cli:config get`, `cli:feature-flags`, `cli:feature-flags list`, `cli:feature-flags disable`, `cli:feature-flags enable`, `cli:feature-flags clear`
- **What it does:** `sfdt config get|set` reads and writes dot-notation keys in .sfdt/config.json. `sfdt feature-flags list|disable|enable|clear` edits .sfdt/feature-flags.json, the kill switch the Chrome extension reads on each bridge ping, with JSON output for scripts.
- **Salesforce today:** `sf config get|set|list|unset` and `sf alias *` are GA, but they manage the Salesforce CLI's own variables (target-org, API version), not a third-party tool's project config.
- **Added value in sfdt:** Scriptable access to sfdt's own settings, and a kill switch that lets an operator turn off individual Chrome extension features without waiting for a store release.
- **Why this verdict:** Pure sfdt plumbing: no Salesforce dependency to go stale and no first-party substitute. Feature ids are validated. `config set` writes without schema validation, which is a code-health note rather than a currency issue.
- **Judge confidence:** high · **Impact:** low · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** A mistyped `config set` key is written silently and only surfaces when a later command misbehaves.
- **sfdt evidence:** `src/commands/config.js:23` (set writes config.json directly, with no schema validation); `src/commands/feature-flags.js:22` (Feature ids are checked against a bounded pattern)
- **Salesforce evidence:** installed: sf config set [GA] Manages the sf CLI's own configuration variables only

<a id="doctor"></a>

## sfdt doctor (environment and extension-stack diagnosis): Upgrade

- **Family id:** `doctor`
- **Covers (3: cli 1, vscode 2):** `cli:doctor`, `vscode:sfdt.doctor`, `vscode:sfdt.checkCli`
- **What it does:** Read-only diagnosis in two groups. Core: sf, node and git presence, config validity, AI provider, org reachability. Extension: `sfdt ui` bridge ping, native host install, feature-flags file, telemetry snapshot. Exits 1 only on a FAIL check; JSON output available.
- **Salesforce today:** `sf doctor` is GA in the installed CLI (plugin-info): it gathers CLI configuration, runs diagnostic tests and accepts --plugin and --command. It knows nothing about .sfdt config, the bridge or AI providers.
- **Added value in sfdt:** The only check of sfdt's own stack: config schema, AI provider, bridge reachability and the extension kill-switch file, with CI-safe exit codes.
- **Why this verdict:** Keep: `sf doctor` covers the Salesforce CLI, not sfdt. But the sf check tests presence only, so doctor reports OK on CLI versions where sfdt features are known to fail (redacted access token, missing just-in-time plugins). It should test what sfdt depends on.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** solo, teams, agents
- **Risk:** Capability probes add sf calls; keep them within the existing five-second budget.
- **Per surface:** vscode:sfdt.checkCli only prints `sfdt --version` and `sf --version` for the onboarding walkthrough.
- **sfdt evidence:** `src/lib/doctor-runner.js:28` (checkSf only tests that sf is on PATH and prints its version); `src/lib/doctor-runner.js:136` (Six core checks: sf, node, git, config, AI, org); `src/commands/doctor.js:81` (Extension group checks the native messaging host install); `vscode/src/lib/commands.ts:135` (VS Code entry runs plain doctor but is labelled bridge-only)
- **Salesforce evidence:** installed: sf doctor [GA] Diagnoses the sf CLI environment; flags --plugin, --command, --output-dir; installed: sf org auth show-access-token [GA] Only source of the access token now that org display redacts it (M6)
- **Upgrade items:**
  - `U183` [gap, effort S] Check the sf capabilities sfdt relies on (`sf org auth show-access-token`, Code Analyzer v5 plugin, `sf agent test run`) and warn with the fix when one is missing. (`src/lib/doctor-runner.js:28`). Basis: M6; D
  - `U184` [gap, effort S] On an sf-level failure, point to (or run) `sf doctor` instead of growing sfdt's own environment checks. (`src/lib/doctor-runner.js:31`). Basis: installed: sf doctor
  - `U185` [stale, effort S] Remove the native-host check once the native messaging host is folded into the localhost bridge. (`src/commands/doctor.js:81`). Basis: browser-platform verdict native-messaging-host (merge)
  - `U186` [stale, effort S] In VS Code, run `doctor --core` by default and offer the extension group separately; the entry is labelled bridge-only and expects `sfdt ui` to be running. (`vscode/src/lib/commands.ts:135`). Basis: sfdt source check

<a id="cli-core-packaging"></a>

## CLI binary, version, update, shell completion and shared shell library: Upgrade

- **Family id:** `cli-core-packaging`
- **Covers (5: cli 3, script 1, package 1):** `cli:version`, `cli:update`, `cli:completion`, `package:@sfdt/cli`, `script:utils/shared.sh`
- **What it does:** The published `sfdt` binary (Commander, Node >=22.15), its version command, `sfdt update` (global npm install of the latest release), static bash, zsh and fish completion scripts, and the shared shell library that checks sf and resolves the target org for scripts.
- **Salesforce today:** `sf autocomplete`, `sf update`, `sf version` and `sf plugins update` are GA, but they act on the Salesforce CLI and its plugins. They reach sfdt only when it is installed as the sf plugin (`sf sfdt ...`).
- **Added value in sfdt:** Required for a standalone binary: sf's self-management cannot update or complete a separate npm CLI.
- **Why this verdict:** Plumbing that must exist. Completion is stale against sfdt itself: a hand-written map of 21 of about 52 top-level commands, still offering flags other groups marked for removal. Update assumes a global npm install and ignores the sf-plugin and Docker routes.
- **Judge confidence:** high · **Impact:** low · **Effort:** M · **Serves:** solo, teams, agents
- **Risk:** Generated completion needs the catalog shipped in the npm tarball or built into the script at release.
- **Per surface:** shared.sh calls only current commands (`sf org list`, `sf config get target-org`). When nothing is configured it falls back to an org alias literally named 'dev'.
- **sfdt evidence:** `src/commands/completion.js:8` (Hand-written command and flag map, 21 entries); `src/commands/update.js:54` (Always runs npm install --global @sfdt/cli@latest); `src/cli.js:71` (Version flag and subcommand read package.json); `scripts/utils/shared.sh:113` (Uses current sf config get target-org; falls back to alias 'dev'); `bin/sfdt.js:13` (Entry point loads plugins before parsing every command)
- **Salesforce evidence:** installed: sf autocomplete [GA] Completion for sf and installed plugins only; installed: sf plugins update [GA] Correct update route when sfdt is installed as an sf plugin; installed: sf config get [GA] Spelling used by shared.sh is current; oss-peers-09 [CommunityOSS] Peer sfdx-git-delta v7 also moved to a Node 22 floor
- **Upgrade items:**
  - `U187` [stale, effort M] Generate completion from generated/commands.json (all commands, subcommands and flags) instead of the hand-written map; drop `deploy --managed` and `test --legacy` with those features. (`src/commands/completion.js:8`). Basis: sfdt source check; deploy-core and test-quality remove verdicts
  - `U188` [gap, effort S] Make `sfdt update` detect its install route and print `sf plugins update` or the new image tag instead of always running a global npm install. (`src/commands/update.js:54`). Basis: installed: sf plugins update

<a id="sf-plugin-wrapper"></a>

## @sfdt/plugin (sf sfdt <command>): Keep

- **Family id:** `sf-plugin-wrapper`
- **Covers (1: package 1):** `package:@sfdt/plugin`
- **What it does:** Published oclif plugin that exposes every sfdt command as `sf sfdt <command>`. Command files are generated from the CLI catalog and forward raw argv to the bundled @sfdt/cli, passing output and exit code through unchanged.
- **Salesforce today:** The sf plugin architecture is GA: `sf plugins install`, `update`, `link` and `discover`, `sf autocomplete`, `sf search`, and signature checks through `sf plugins trust`. Unsigned third-party plugins show a one-time install prompt unless allowlisted.
- **Added value in sfdt:** Puts sfdt inside the tool every Salesforce developer already has, with sf-native install, update, autocomplete and search, for a 66-line forwarder plus a generator.
- **Why this verdict:** This is 'defer to Salesforce' applied to distribution: it rides the GA plugin system instead of competing with it. Nothing stale found. It is also the natural home for team extensions if the bespoke sfdt plugin system is retired.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** The unsigned-plugin prompt blocks unattended CI installs unless allowlisted; listing in `sf plugins discover` was not checked.
- **sfdt evidence:** `packages/plugin/src/lib/forward.ts:59` (forward() runs the bundled CLI with inherited stdio and its exit code); `packages/plugin/package.json:39` (Depends on @sfdt/cli >=0.14.1 <1.0.0; reimplements no logic); `packages/plugin/README.md:18` (Documents the unsigned-plugin install prompt)
- **Salesforce evidence:** installed: sf plugins install [GA] Standard install route for third-party plugins; installed: sf plugins trust verify [GA] Signature validation; unsigned plugins prompt; installed: sf plugins discover [GA] Lists third-party plugins users can install

<a id="sfdt-plugin-system"></a>

## Bespoke sfdt plugin system (plugin create and loader): Defer

- **Family id:** `sfdt-plugin-system` (check id V21)
- **Covers (2: cli 2):** `cli:plugin`, `cli:plugin create`
- **What it does:** `sfdt plugin create` scaffolds an npm package exporting `register(program)`. At every start the CLI loads such modules from config.plugins, or from node_modules and .sfdt/plugins when auto-discovery is on, so they can add Commander subcommands. Loading needs SFDT_ALLOW_UNSAFE_CONFIG=1.
- **Salesforce today:** The sf CLI plugin system is GA: `sf plugins install`, `link`, `update`, `discover`, signature checks through `sf plugins trust`, and a scaffolder, `sf dev generate plugin` (just-in-time plugin-dev). sfdt already ships its commands there as @sfdt/plugin. No licence needed; unsigned plugins show an install prompt.
- **Added value in sfdt:** None demonstrated. A plugin receives only the Commander program, no sfdt API; its commands do not appear in the VS Code tree or the sf plugin, which are built from static catalogs; and loading is refused without an environment opt-in.
- **Why this verdict:** sfdt always runs beside the sf CLI, so every user already has a GA plugin system with install, update, trust checks and discovery. A second, bespoke one adds a startup code-execution surface for little reach. Team commands belong in an sf plugin next to `sf sfdt`.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** teams, solo
- **Risk:** Adoption is unknown: a team relying on a private sfdt plugin would have to port it to an sf plugin.
- **Deprecation path:** Mark `sfdt plugin create`, config.plugins and pluginOptions deprecated in the next minor, pointing to `sf dev generate plugin` and `sf plugins link`. Keep the loader for two minors (it is already opt-in), then remove loader, scaffolder and docs/PLUGINS.md.
- **sfdt evidence:** `src/commands/plugin.js:119` (Scaffold: the plugin gets only the Commander program); `src/lib/plugin-loader.js:82` (Auto-discovery of project-local code is opt-in); `docs/PLUGINS.md:41` (Since 0.22.0 config.plugins also needs an environment opt-in); `bin/sfdt.js:13` (loadPlugins runs before every command is parsed); `vscode/src/lib/commands.ts:2` (Extension command catalog is static data; plugin commands never appear)
- **Salesforce evidence:** installed: sf plugins install [GA] Install and update of third-party plugins; installed: sf plugins link [GA] Links a local plugin without publishing it; installed: sf dev generate plugin [GA] Plugin scaffolder; plugin-dev installs just in time; installed: sf plugins trust verify [GA] Signature validation that sfdt's loader lacks
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. sf plugins install, link, discover, trust verify and sf dev generate plugin are all installed and unmarked. Unsigned plugins prompt; CI can use an allowlist file. Limit: sf plugins add commands under sf, not under the sfdt binary.
  - Claim about sfdt code accurate? **holds**. Refs accurate (bin line is 14, one off). Loader runs before every command; config keys plugins and pluginOptions sit in template, schema and config-trust, so removal needs the three-place lockstep. @sfdt/plugin is separate and does not use the loader.
  - Added-value argument holds? **holds**. Defer stands: a plugin gets only the Commander program, reaches no MCP, VS Code or catalog surface, and loading already needs two opt-ins. State one real difference in the notice: sf plugins are per user, not per project, so CI must install them and allowlist unsigned ones.

<a id="flow-core-library"></a>

## @sfdt/flow-core (shared pure-TypeScript core, public npm package): Upgrade

- **Family id:** `flow-core-library`
- **Covers (2: flow-core 1, package 1):** `flow-core:index`, `package:@sfdt/flow-core`
- **What it does:** Public npm package (v0.16.0, zero runtime dependencies) holding the shared core used by the CLI, GUI, Chrome extension, host and VS Code extension: Flow rules and scoring, coverage bands, dependency and field-usage models, streaming, record and release helpers, and the bridge contract.
- **Salesforce today:** No first-party shared library of this kind. Salesforce's Flow analysis is the Code Analyzer flow engine (GA, 15 rules, Python-based), reached through the CLI or the VS Code extension rather than as an embeddable browser-safe module.
- **Added value in sfdt:** One implementation of each rule and model that runs in Node, a browser and a service worker, so every surface gives the same answer. 46 files import it.
- **Why this verdict:** Foundational; its modules are judged in their own groups. As a published package it carries two stale markers: the exported VERSION constant says 0.0.1 against package 0.16.0, and the default API version for the outdated-version rule is 65 while GA is 68.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** The name says Flow but the package is the general shared core; outside consumers may not expect the breadth.
- **Per surface:** The API-version item repeats test-quality's flow-quality upgrade; fix once.
- **sfdt evidence:** `packages/flow-core/src/index.ts:1` (Exported VERSION is the literal '0.0.1'); `packages/flow-core/src/flow-quality.ts:14` (FALLBACK_API_VERSION is 65); `packages/flow-core/src/org-release.ts:28` (expectedGaApiVersion() already yields 68 for December 2026)
- **Salesforce evidence:** platform-api-01 [GA] Winter '27 ships API version 68.0; code-quality-07 [GA] Code Analyzer flow engine ships 15 rules; oss-peers-13 [GA] That engine is Python-based and separate from Lightning Flow Scanner
- **Upgrade items:**
  - `U189` [stale, effort S] Derive the exported VERSION from package.json at build time. (`packages/flow-core/src/index.ts:1`). Basis: sfdt source check
  - `U190` [stale, effort S] Replace FALLBACK_API_VERSION 65 with expectedGaApiVersion() from the same package so the default cannot lag a release. (`packages/flow-core/src/flow-quality.ts:14`). Basis: F; platform-api-01

<a id="chrome-extension-package"></a>

## @sfdt/extension workspace (Chrome MV3 build): Upgrade

- **Family id:** `chrome-extension-package`
- **Covers (1: package 1):** `package:@sfdt/extension`
- **What it does:** Private workspace (v0.17.0) that builds the Chrome Manifest V3 extension with WXT and TypeScript, depending on flow-core and zod. It is distributed through the browser store, not npm.
- **Salesforce today:** The research found no official Salesforce admin or developer browser extension (weak, search-snippet evidence). Winter '27 API is 68.0. With API Access Control on, session-cookie tools are blocked unless a pre-authorised app exists.
- **Added value in sfdt:** Carries every in-browser feature judged in the browser-platform, data-dev, org-health and test-quality groups; it has no packaging-level value of its own.
- **Why this verdict:** Packaging follows browser-platform's verdict on the extension platform. The build already targets Manifest V3; its single API version constant is v62.0, six releases behind, and there is no OAuth fallback. No separate packaging defect found.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** solo, teams
- **Risk:** None beyond those recorded in the browser-platform verdict.
- **sfdt evidence:** `extension/lib/api-version.ts:6` (SF_API_VERSION is 'v62.0' for every proxied call); `extension/wxt.config.ts:25` (MV3 permissions: storage, clipboardWrite, cookies, contextMenus, sidePanel)
- **Salesforce evidence:** platform-api-01 [GA] Winter '27 ships API version 68.0; browser-ext-17 [GA] API Access Control blocks session-cookie tools without a pre-authorised app; browser-ext-20 [GA] No official admin or developer extension found; low-confidence evidence
- **Upgrade items:**
  - `U191` [stale, effort S] Raise SF_API_VERSION from v62.0 to v68.0 or read the org's highest version once per session; the full list is in browser-platform's extension-platform-session-auth verdict. (`extension/lib/api-version.ts:6`). Basis: F; platform-api-01

<a id="native-host-package"></a>

## @sfdt/host workspace (native messaging host): Merge

- **Family id:** `native-host-package` (check id V22)
- **Covers (1: package 1):** `package:@sfdt/host`
- **What it does:** Private workspace (v0.11.0) bundled inside the @sfdt/cli tarball: a Chrome native messaging host with per-browser installers, meant as a fallback transport between the Chrome extension and the CLI when `sfdt ui` is not running.
- **Salesforce today:** Not a Salesforce capability. The only related external fact in the research is the 2026 Chrome Web Store policy update tightening data-use and disclosure rules for store-distributed extensions.
- **Added value in sfdt:** None reachable today: the extension manifest does not request the nativeMessaging permission, so the shipped build cannot open the host.
- **Why this verdict:** Follows browser-platform's verdict on the native messaging host: a second transport for the same bridge contract that the shipped extension cannot use. Fold it into the localhost bridge and stop shipping host/ in the CLI tarball.
- **Corrected after checks:** Merge stands with the native messaging host. The uninstaller lives in host/installers and two CLI commands import it, so it must move before host/ is deleted or every sfdt command fails to load.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** Users who cannot run a localhost server lose the planned fallback, which the shipped build never delivered.
- **Deprecation path (corrected after checks):** Same timeline as the native messaging host. First relocate the installer's status and uninstall code into src/ and repoint doctor.js and extension.js. Then remove host/ from the npm workspaces, the test:host script, the package files list and the package catalog, drop the postinstall banner line and the import guard test.
- **sfdt evidence:** `package.json:23` (host/ installers, manifests and src ship in the @sfdt/cli tarball); `extension/wxt.config.ts:25` (Permissions list has no nativeMessaging entry); `src/commands/doctor.js:26` (doctor imports the host installer by relative path)
- **Salesforce evidence:** browser-ext-13 [GA] Chrome Web Store 2026 policy on data use and disclosure
- **Independent checks:**
  - Salesforce capability real and GA? **not-applicable**. No Salesforce capability involved; the only cited fact is the Chrome Web Store policy. Merge follows V18 and depends on sfdt's own manifest permissions.
  - Claim about sfdt code accurate? **partly**. Refs accurate, but deleting host/ breaks src/commands/doctor.js and extension.js, which import host/installers by relative path; the deprecation path omits both. Also host is an npm workspace (package.json:35) with test:host script, postinstall banner and generated/packages.json.
  - Added-value argument holds? **holds**. Stands with V18: the workspace ships a transport the extension cannot reach. The ordering is right (keep uninstall-host two releases, then delete host/), but the uninstaller lives in host/installers, so it must move into src/ first or every sfdt command fails to load.

<a id="trailhead-client"></a>

## @sfdt/trailhead-client workspace (public Trailhead profile client): Keep

- **Family id:** `trailhead-client`
- **Covers (1: package 1):** `package:@sfdt/trailhead-client`
- **What it does:** Private workspace (v0.1.0, zero dependencies): a typed client for the unauthenticated Trailhead profile GraphQL endpoint (rank, points, badges, certifications), written for the planned public sfdt web app. No CLI, GUI, extension or web source imports the package yet.
- **Salesforce today:** Not covered: no research claim addresses a supported public Trailhead profile API, its terms or its stability.
- **Added value in sfdt:** None for the toolkit's three audiences; it feeds a community web site (leaderboard, profile pages), not Salesforce development work.
- **Why this verdict:** Outside the audit's subject: not shipped, not a Salesforce DX capability, and no evidence either way on the endpoint. 'Keep' here means no action from this audit. Judge it with the web app and keep it out of the CLI's release and catalogs.
- **Judge confidence:** low · **Impact:** low · **Effort:** S · **Serves:** solo
- **Risk:** Depends on an endpoint whose support status and terms of use were not researched.
- **sfdt evidence:** `packages/trailhead-client/README.md:5` (Built for the sfdt web app's leaderboard and profile pages); `packages/trailhead-client/README.md:3` (Client for the public Trailhead profile GraphQL API)

## Build ideas raised by this group's judge

The consolidated, ranked list is in [../build-ideas.md](../build-ideas.md).

- **Register sfdt's MCP server from the VS Code extension through contributes.mcpServerDefinitionProviders, so in-editor agents get sfdt tools with no manual configuration.** The provider API is GA, and Salesforce's local DX MCP server reached end of life in November 2026, leaving editor agents without a maintained local Salesforce DevOps tool server. Needs the engine-floor upgrade first. (serves: agents, solo; depends on: GA; effort S; impact high; evidence: vscode-ide-19, dx-mcp-skills-02)
- **Package sfdt as an agent plugin (skills plus `sfdt mcp`) installable from a plugin marketplace, mirroring the layout of Salesforce's salesforce-development plugin.** VS Code deprecated chat participants in favour of agent plugins that bundle skills and an MCP server, and Salesforce distributes its own tooling this way. May overlap an agent-surface idea; merge there if so. (serves: agents, teams; depends on: GA; effort M; impact medium; evidence: vscode-ide-21, dx-mcp-skills-07, dx-mcp-skills-08)
- **Generate an AGENTS.md and llms.txt for a project from the command catalog, listing sfdt commands, JSON modes and non-interactive flags.** sfdx-hardis added an --agent flag to 100+ commands and generates AGENTS.md so coding agents can discover and drive it; sfdt already has the catalog to generate from. (serves: agents; depends on: CommunityOSS; effort S; impact medium; evidence: sfdx-hardis (oss-peers-03))
- **Hook @sfdt/plugin into `sf doctor --plugin` so Salesforce's own diagnostic run includes sfdt's checks and report.** The installed `sf doctor` accepts --plugin; users filing CLI issues already run it. One report covering both tools shortens support loops. The hook contract needs confirming. (serves: solo, teams; depends on: GA; effort S; impact low; evidence: installed: sf doctor --plugin)
- **Test and document the extension and CLI inside Agentforce Vibes IDE and VS Code forks, installed from Open VSX.** Salesforce moved its browser IDE to Agentforce Vibes IDE, free in Developer Edition with caps, and publishes its extensions to Open VSX. sfdt's Open VSX publish is optional today and untested there. (serves: solo, agents; depends on: GA; effort S; impact medium; evidence: vscode-ide-14, vscode-ide-13, vscode-ide-23)

## Not settled by the evidence

- Does the Salesforce Apex or Apex Testing extension offer coverage highlighting that would make vscode:sfdt.toggleCoverage a duplicate? No vscode-ide claim covers it.
- Does the Agentforce DX VS Code extension run agent tests (AiEvaluationDefinition and AiTestingDefinition) from the editor? vscode-ide-02 only lists the extension in the pack.
- Which VS Code version first shipped mcpServerDefinitionProviders as stable, and which engine versions Cursor and Windsurf track, to choose the new engines.vscode floor.
- Are any sfdt-plugin-* packages published on npm or used in customer repositories? Needed before retiring the bespoke plugin system.
- How a third-party plugin gets listed in `sf plugins discover` or onto Salesforce's plugin allowlist, and whether @sfdt/plugin is listed or signed.
- The `sf doctor --plugin` hook contract for third-party plugins.
- Is the Trailhead profile GraphQL endpoint a supported public API whose terms allow a leaderboard?
- Agentforce Vibes and Vibes IDE licensing outside Developer Edition (open in the vscode-ide digest), to judge it as a host for solo developers.
- Whether the Extension Pack is licence-free in all editions; the digest records no limit but does not state it.
