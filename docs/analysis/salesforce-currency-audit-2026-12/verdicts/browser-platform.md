# Verdicts: Chrome extension platform, session auth, native bridge, Flow Builder and Setup enhancements

Part of the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md), December 2026. Salesforce evidence refs such as `devops-06` are claim ids in [../research/](../research/); `M1`-`M6` and letters `B`-`H` are in [../evidence/mechanical-findings.md](../evidence/mechanical-findings.md); "installed:" means the command or rule was read from the installed tool ([../evidence/](../evidence/)). Upgrade ids (`U001`) are listed in [../upgrade-backlog.md](../upgrade-backlog.md); defect ids (`D01`) in [../defect-checks.md](../defect-checks.md).

<a id="extension-platform-session-auth"></a>

## Extension platform: MV3 shell, session-cookie auth, org switcher: Upgrade

- **Family id:** `extension-platform-session-auth`
- **Covers (2: chrome 1, flow-core 1):** `chrome:org-switcher`, `flow-core:storage`
- **What it does:** Manifest V3 extension built with WXT that reuses the browser's Salesforce sid cookie, held only in the background worker, for REST, Tooling and SOAP calls; lists logged-in orgs from cookies for switching. flow-core storage keeps shared logic free of chrome.* and Node fs.
- **Salesforce today:** No official admin or developer browser extension exists (browser-ext-20, weak evidence). Web Console is the GA in-org IDE (setup-admin-02). Chrome MV2 is retired; MV3 is mandatory. API Access Control blocks session-cookie tools unless an approved app pre-authorises the user (browser-ext-17, GA). Current API is 68.0 (GA).
- **Added value in sfdt:** The only way to put tooling inside Setup, Flow Builder and record pages. The sid never leaves the worker, enforced by test and lint; one switcher across an org's three cookie domains; GovCloud, China and MCAS hosts are covered.
- **Why this verdict:** No first-party substitute, so the platform stays. Two currency problems: every API call is pinned to v62.0, six releases behind 68.0, and there is no OAuth fallback, so the extension stops working in orgs with API Access Control, where the leading OSS peer already offers PKCE with an External Client App.
- **Judge confidence:** high · **Impact:** high · **Effort:** L · **Serves:** teams, solo
- **Risk:** Salesforce could bind or hide the sid cookie; Winter '27 already broke DOM features in the peer extension.
- **Per surface:** flow-core:storage is plumbing with no Salesforce dependency. Org switcher relies on the cookies permission staying acceptable under the 2026 store policy (browser-ext-13).
- **sfdt evidence:** `extension/wxt.config.ts:25` (MV3 permissions: storage, clipboardWrite, cookies, contextMenus, sidePanel.); `extension/lib/sf-api-proxy.ts:182` (Worker sends the sid cookie as the Bearer token; this is the only auth path.); `extension/lib/api-version.ts:6` (Single API version constant pinned to v62.0.); `extension/lib/org-list.ts:1` (Org switcher derives the org list from sid cookies.); `packages/flow-core/src/storage.ts:5` (KeyValueStorage interface shared by extension, CLI and tests.); `src/lib/bridge/middleware.js:38` (Bridge origin allowlist admits chrome-extension:// ids only, no moz-extension.)
- **Salesforce evidence:** browser-ext-20 [GA] Only Sales Cloud Everywhere is official; no admin/developer extension found (snippet evidence).; browser-ext-08 [Retired] MV2 removed from Chrome 139 and the Web Store by 31 Aug 2026.; browser-ext-17 [GA] API Access Control blocks session-cookie tools without a pre-authorised app.; browser-ext-03 [CommunityOSS] Inspector Reloaded 2.0 added OAuth web-server flow with PKCE and External Client App docs.; platform-api-01 [GA] Winter '27 ships API version 68.0.; platform-api-23 [GA] PKCE required for authorization-code apps; refresh-token rotation enforced on new apps.; platform-api-22 [Deprecated] User-agent flow retires 20 Feb 2027; device flow limited to local ECAs.
- **Upgrade items:**
  - `U146` [stale, effort S] Raise SF_API_VERSION from v62.0 to v68.0, or read the org's highest version once per session from /services/data and cache it. (`extension/lib/api-version.ts:6`). Basis: platform-api-01; mechanical F
  - `U147` [gap, effort L] Add an opt-in OAuth web-server flow with PKCE against a user-created local External Client App, used when sid calls are refused under API Access Control. (`extension/lib/sf-api-proxy.ts:182`). Basis: browser-ext-02, browser-ext-17, platform-api-23
  - `U148` [gap, effort S] Decide Firefox: admit moz-extension origins in the bridge allowlist and publish, or stop emitting the sidebar_action manifest branch. (`src/lib/bridge/middleware.js:38`). Basis: browser-ext-07

<a id="command-palette-setup-nav"></a>

## Command palette and Setup tabs: Keep

- **Family id:** `command-palette-setup-nav`
- **Covers (2: chrome 2):** `chrome:command-palette`, `chrome:setup-tabs`
- **What it does:** Keyboard palette (Ctrl/Cmd+Shift+K) that jumps to any extension tool, Setup page, custom shortcut, pasted record Id, or object from the cached global describe. Setup Tabs adds persistent Flow and automation tabs to the Setup tab bar.
- **Salesforce today:** Setup with Agentforce (GA since 26 May 2026) answers questions and performs Setup tasks conversationally, but needs Agentforce and Data 360 enabled (setup-admin-01). The evidence shows no first-party keyboard navigator or user-defined Setup tab bar.
- **Added value in sfdt:** Licence-free, instant keyboard navigation in every org and edition, including record-Id and object jumps from a cached describe, and one entry point to all extension tools.
- **Why this verdict:** No GA Salesforce equivalent in the evidence; Setup with Agentforce is licence-gated and conversational, not a navigator. Nothing in the code is stale against Winter '27. The only exposure is DOM change in the Setup tab bar.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** solo, teams
- **Risk:** Setup tab bar markup can change in any release; needs a per-release check.
- **sfdt evidence:** `extension/lib/palette-sources.ts:15` (Palette categories: recent, feature, setup, shortcut, record, object.); `extension/features/command-palette.ts:139` (Objects come from the shared describe cache through the worker client.); `extension/features/setup-tabs.ts:8` (Tabs are injected after waiting for Salesforce's Setup tab bar DOM.)
- **Salesforce evidence:** setup-admin-01 [GA] Setup with Agentforce GA; requires Agentforce and Data 360 enabled.; browser-ext-06 [CommunityOSS] Winter '27 UI changes broke DOM-dependent features in the peer extension.

<a id="flow-search-overlays"></a>

## Flow Builder canvas search and Flows list search: Keep

- **Family id:** `flow-search-overlays`
- **Covers (2: chrome 2):** `chrome:canvas-search`, `chrome:flow-list-search`
- **What it does:** Canvas Search finds and highlights Flow Builder elements, connector labels and toolbox resources with a configurable shortcut. Flow List Search filters the Setup Flows list by name, API name, status and type. Both read the page DOM only.
- **Salesforce today:** Winter '27 Flow Builder added an Unused resource filter, collapsible element groups and API names in hover tooltips (setup-admin-07, GA). The evidence does not say whether Flow Builder or the Flows list now ship their own search, so overlap is unsettled.
- **Added value in sfdt:** One search box across canvas elements, connectors and toolbox, and multi-attribute filtering of the Flows list, with no API calls and no licence.
- **Why this verdict:** Cannot defer without GA evidence of native search. Kept with low confidence: both features hang on Flow Builder and list-view class names, the surface Salesforce changed in Winter '27. Re-check against the Spring '27 preview.
- **Judge confidence:** low · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** If Salesforce ships native canvas or list search these become duplicates; selectors can break each release.
- **sfdt evidence:** `extension/features/canvas-search.ts:116` (Reads .element-card label and type spans from the canvas DOM.); `extension/features/canvas-search.ts:175` (Depends on the builder_platform_interaction-alc-canvas custom element.); `extension/features/flow-list-search.ts:19` (Depends on forceListViewManager and SLDS table selectors.)
- **Salesforce evidence:** setup-admin-07 [GA] Winter '27 Flow Builder: Unused filter, element groups, API-name tooltip.; browser-ext-06 [CommunityOSS] Winter '27 UI changes broke DOM-dependent extension features.; platform-api-24 [Announced] Spring '27 sandbox preview starts 8 Jan 2027.

<a id="flow-version-manager"></a>

## Flow Version Manager (bulk delete of versions): Keep

- **Family id:** `flow-version-manager`
- **Covers (1: chrome 1):** `chrome:flow-version-manager`
- **What it does:** Adds checkboxes and a bulk Delete button to the flow detail page's versions table. After a typed DELETE confirmation it clicks Salesforce's own per-row delete links for the selected inactive versions.
- **Salesforce today:** Winter '27 improved Flow Version Comparison and added an Edit History panel with restore-as-new-version for autolaunched, record-triggered, scheduled and platform-event flows (setup-admin-06, GA). Neither deletes versions in bulk; no GA bulk clean-up appears in the evidence.
- **Added value in sfdt:** Bulk clean-up of old flow versions in one action, guarded by typed confirmation and refusing active versions, using the page's own delete links so no extra API access is involved.
- **Why this verdict:** Edit History and Version Comparison cover inspecting and restoring, not deleting, so nothing GA replaces this. Kept. The weak point is its dependence on fixed table ids on the flow detail page.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** solo, teams
- **Risk:** A Lightning rebuild of the flow detail page would silently disable it.
- **sfdt evidence:** `extension/features/flow-version-manager.ts:9` (Targets the versions table by a fixed Classic-style element id.); `extension/features/flow-version-manager.ts:174` (Deletes by clicking Salesforce's own delete link per row.); `extension/features/flow-version-manager.ts:86` (Typed DELETE confirmation; active versions cannot be selected.)
- **Salesforce evidence:** setup-admin-06 [GA] Winter '27 Version Comparison side panel and Edit History with restore.

<a id="flow-ai-context"></a>

## Flow AI assistant, prompt export and bridge AI passthrough: Keep

- **Family id:** `flow-ai-context`
- **Covers (3: chrome 2, bridge 1):** `chrome:ai-assistant`, `chrome:export-for-prompt`, `bridge:ai`
- **What it does:** In Flow Builder, fetches the open flow's Tooling metadata, cleans and summarises it, then copies it or sends it with a prompt template through the bridge to the project's own AI provider. Export for Prompt copies an object's field schema as Markdown.
- **Salesforce today:** Agentforce for Flow builds and modifies flows from plain language (reported GA Spring '26, weak evidence) and Setup with Agentforce is GA; both need Agentforce or Einstein generative AI plus Data 360 enabled (setup-admin-18, setup-admin-01). The OSS peer's flow description also needs an Agentforce org.
- **Added value in sfdt:** Works in any org with the user's own AI provider: CLI-side redaction, anti-injection preamble and read-only tool sandbox; token estimate and prompt library; copy-only mode needs no bridge at all.
- **Why this verdict:** Salesforce's AI for flows is GA but gated on Agentforce and Data 360, so it does not replace this for solo developers and consultants. sfdt's value is provider choice and clean, portable flow context for external agents. Nothing stale found.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** solo, agents
- **Risk:** Flow metadata leaves the org for a third-party model; store policy requires that to stay prominently disclosed.
- **Per surface:** bridge:ai works over the localhost transport only; the native host refuses it (host/src/index.js:529).
- **sfdt evidence:** `extension/features/ai-assistant.ts:117` (Fetches flow Metadata through the worker's Tooling client.); `extension/features/ai-assistant.ts:243` (Sends the assembled prompt via bridge kind ai.); `src/lib/bridge/routes.js:525` (ai kind gated on features.ai; runs runAiPrompt with redaction and sandbox.); `extension/features/export-for-prompt.ts:139` (Exports the sObject describe (schema only) as a Markdown table.)
- **Salesforce evidence:** setup-admin-18 [GA] Agentforce for Flow; needs Data 360 and Einstein generative AI (snippet evidence).; setup-admin-01 [GA] Setup with Agentforce GA; requires Agentforce and Data 360.; browser-ext-05 [CommunityOSS] Inspector Reloaded AI features depend on the org's Agentforce.; browser-ext-12 [GA] MV3 policy forbids executing fetched code; model output must stay data.

<a id="record-triggered-flow-conflicts"></a>

## Trigger Conflicts panel and detector: Upgrade

- **Family id:** `record-triggered-flow-conflicts`
- **Covers (2: chrome 1, flow-core 1):** `chrome:trigger-conflicts`, `flow-core:trigger-conflicts`
- **What it does:** Queries every active flow, fetches each one's metadata, and groups record-triggered flows that share object, timing and event. Shows entry-criteria summaries and Activate/Deactivate buttons that call the bridge rollback kind.
- **Salesforce today:** Flow Trigger Explorer (GA) lists record-triggered flows per object and trigger and lets admins reorder them (setup-admin-21, weak evidence). It works one object at a time; no GA org-wide overlap report appears in the evidence.
- **Added value in sfdt:** Org-wide view of every object where two or more record-triggered flows fire on the same save, entry criteria side by side; CreateOrUpdate flows correctly overlap Create-only and Update-only ones. The same detector backs `sfdt flow conflicts`.
- **Why this verdict:** Worth keeping: the cross-object overlap report has no first-party equivalent. But it tells users run order 'is not guaranteed' and never reads trigger order, which Flow Trigger Explorer sets, and its buttons change the CLI's default org, not necessarily the org on screen.
- **Judge confidence:** high · **Impact:** high · **Effort:** M · **Serves:** teams, solo
- **Risk:** A wrong-org deactivate is a production incident; the trigger-order field path needs confirming before the fix.
- **Per surface:** The trigger-order fix lands in flow-core, so `sfdt flow conflicts` (judged in another group) gets it too.
- **sfdt evidence:** `packages/flow-core/src/trigger-conflicts.ts:52` (Detector groups by object, timing, event; trigger order is never read.); `extension/features/trigger-conflicts.ts:128` (Panel text states run order is not guaranteed.); `extension/features/trigger-conflicts.ts:292` (Rollback request sent with no targetOrg or org identity, no confirmation.); `src/lib/flow-rollback-runner.js:119` (Runner only errors when neither targetOrg nor config.defaultOrg is set.); `src/lib/flow-analyzer.js:135` (CLI flow conflicts uses the same flow-core detector.)
- **Salesforce evidence:** setup-admin-21 [GA] Flow Trigger Explorer lists and reorders record-triggered flows per object (snippet evidence).; installed: sf data update record --use-tooling-api [GA] Flag exists in CLI 2.161.16; used for activation.
- **Upgrade items:**
  - `U149` [stale, effort M] Read each flow's trigger order; stop flagging groups whose members all carry distinct explicit order, and reword the 'order is not guaranteed' message. (`packages/flow-core/src/trigger-conflicts.ts:52`). Basis: setup-admin-21
  - `U150` / `D32` [broken, effort M] Send the browser org's id with Activate/Deactivate, refuse when it differs from the bridge target org, and ask for confirmation before deactivating. (`extension/features/trigger-conflicts.ts:292`). Basis: judge finding: src/lib/flow-rollback-runner.js:119 falls back to config.defaultOrg. Check: Confirmed

<a id="flow-trigger-explorer-enhancer"></a>

## Flow Trigger Explorer Enhancer (cross-object triggered-flow list): Merge

- **Family id:** `flow-trigger-explorer-enhancer` (check id V17)
- **Covers (1: chrome 1):** `chrome:flow-trigger-explorer-enhancer`
- **What it does:** On Flow Trigger Explorer, opens a cross-object panel of all active record-triggered flows from one FlowDefinitionView query, grouped by object and timing, with trigger event, process type, description and an Open in Builder link.
- **Salesforce today:** Flow Trigger Explorer (GA) shows and reorders record-triggered flows for one object and trigger at a time (setup-admin-21, weak evidence). No 2026 change to it was found.
- **Added value in sfdt:** Cross-object list from a single query, cheaper than Trigger Conflicts' one-query-per-flow fetch, plus direct Builder links.
- **Why this verdict:** It lists the same flows, grouped the same way, as Trigger Conflicts, which only filters to groups of two or more. Two side-button tools answer one question. Fold this list into the conflicts panel as its default view and reuse its single-query fetch.
- **Corrected after checks:** Merge stands. Corrections: the enhancer's list must stay instant and work without the bridge; conflict detection still needs per-flow metadata, so fetch that only for groups of two or more; the merged code carries an MIT third-party notice.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** teams, solo
- **Risk:** Users who enabled only the enhancer must get the merged panel without re-enabling anything.
- **Deprecation path (corrected after checks):** Ship the cross-object list as the 'All triggered flows' view inside Trigger Conflicts, rendered from the single query before any per-flow fetch and without requiring the bridge. Carry the MIT header and the THIRD_PARTY_NOTICES entry into the merged file. Keep the old feature id as an alias for one minor release so toggles and kill-switch entries carry over, then delete it, regenerate the feature catalog and update the store listing.
- **sfdt evidence:** `extension/features/flow-trigger-explorer-enhancer.ts:146` (Single FlowDefinitionView query for active record-triggered flows.); `extension/features/flow-trigger-explorer-enhancer.ts:4` (Header states the purpose: the cross-object view the native page lacks.); `extension/features/trigger-conflicts.ts:50` (Conflicts feature separately queries the same active flows.)
- **Salesforce evidence:** setup-admin-21 [GA] Flow Trigger Explorer is per object and trigger (snippet evidence).
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. Merge is internal. The one Salesforce claim, Flow Trigger Explorer is per object and trigger, stays consistent; a search for Summer '26 or Winter '27 changes found no cross-object view. Evidence is low-confidence.
  - Claim about sfdt code accurate? **partly**. Refs accurate, but Trigger Conflicts needs per-flow Tooling Metadata for detectTriggerConflicts, which the single FlowDefinitionView query cannot supply, so 'reuse its single-query fetch' does not work for conflicts. The enhancer header also carries MIT third-party attribution that must carry over.
  - Added-value argument holds? **holds**. Merge stands: on the Flow Trigger Explorer page both buttons list the same active record-triggered flows by object and timing. Keep the list on the single FlowDefinitionView query; conflict detection still needs per-flow metadata for entry criteria, so fetch that only for groups of two or more.

<a id="flow-explorers-scheduled-subflow"></a>

## Scheduled Flow Explorer and Subflow Caller Graph: Keep

- **Family id:** `flow-explorers-scheduled-subflow`
- **Covers (4: chrome 2, flow-core 2):** `chrome:scheduled-flow-explorer`, `flow-core:scheduled-calc`, `chrome:subflow-graph`, `flow-core:subflow-graph`
- **What it does:** Scheduled Flow Explorer lists active schedule-triggered flows with frequency, target object and a computed next run in the org's wall-clock time. Subflow Caller Graph builds a directed call graph of flows, detects cycles and renders it as SVG.
- **Salesforce today:** No GA first-party view of flow next-run times or subflow call graphs appears in the evidence. "Where is this used?" works one field at a time with no bulk export (setup-admin-19, weak evidence). Winter '27 Edit History covers scheduled-triggered flows (setup-admin-06).
- **Added value in sfdt:** Next-run calculation that corrects Salesforce's misleading Z suffix on startTime; Tarjan cycle detection and call chains across all active flows. Both are pure flow-core logic, and the graph already backs the CLI flow analyzer.
- **Why this verdict:** Nothing GA to defer to and nothing stale found: both rely on FlowDefinition and Flow Tooling queries. The value is concrete and sits in dependency-free flow-core modules that other surfaces can reuse.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** One Tooling query per active flow is slow and API-hungry on orgs with hundreds of flows.
- **Per surface:** The schedule calculator is used only by the Chrome feature; no CLI or MCP surface exposes next-run times.
- **sfdt evidence:** `extension/features/scheduled-flow-explorer.ts:69` (Queries active FlowDefinitions, then one Flow Metadata query each.); `packages/flow-core/src/scheduled-calc.ts:5` (Treats startTime as org wall-clock time, not UTC.); `extension/features/subflow-graph.ts:33` (Same active-flow fetch feeding buildSubflowGraph.); `packages/flow-core/src/subflow-graph.ts:1` (Directed graph with Tarjan SCC cycle detection and max depth.); `src/lib/flow-analyzer.js:170` (CLI flow analyzer reuses buildSubflowGraph.)
- **Salesforce evidence:** setup-admin-19 [GA] Where is this used? is one field at a time, no bulk export (snippet evidence).; setup-admin-06 [GA] Edit History covers scheduled-triggered flows; no schedule overview.

<a id="bridge-core-contract"></a>

## Bridge contract, localhost transport, kill switch and local telemetry: Keep

- **Family id:** `bridge-core-contract`
- **Covers (6: cli 2, bridge 3, flow-core 1):** `flow-core:bridge-contract`, `bridge:ping`, `bridge:version`, `bridge:telemetry.snapshot`, `cli:extension`, `cli:extension stats`
- **What it does:** Versioned request/response contract (protocol 1.4, 14 kinds) between the extension and the local CLI over http://127.0.0.1:7654, with a user-global bearer token and origin allowlist. Ping carries the remote kill-switch list; telemetry.snapshot feeds `sfdt extension stats`.
- **Salesforce today:** Nothing comparable: Salesforce ships no admin or developer browser extension (browser-ext-20, weak evidence). Salesforce-hosted MCP servers are GA for Enterprise Edition and above and serve agents, not a browser page (platform-api-26).
- **Added value in sfdt:** Lets a Salesforce page drive local sf CLI work under the developer's own CLI auth. Protocol negotiation, payload caps, retries for read-only kinds only, a per-feature kill switch, and usage counters that stay on local disk.
- **Why this verdict:** This is sfdt's own plumbing: no Salesforce dependency to go stale and no first-party substitute. The localhost transport is the one that works today and should be the only one.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** solo, teams
- **Risk:** Any local process running as the same user can read the token and call mutating kinds.
- **Per surface:** The cli:extension parent stays for stats, and should gain a bridge pairing status once the native-host subcommands go.
- **sfdt evidence:** `packages/flow-core/src/bridge-contract.ts:33` (PROTOCOL_VERSION is 1.4.); `packages/flow-core/src/bridge-contract.ts:540` (Fourteen request kinds enumerated for validation.); `src/lib/bridge/routes.js:128` (Single authenticated, rate-limited exchange endpoint.); `src/lib/bridge/token.js:4` (User-global bearer token in ~/.sfdt/bridge-token, mode 0600.); `extension/lib/sfdt-bridge.ts:29` (Only read-only kinds are retried after a transport failure.); `src/commands/extension.js:212` (stats reads .sfdt/telemetry-snapshot.json written by telemetry.snapshot.)
- **Salesforce evidence:** browser-ext-20 [GA] No official admin/developer extension found (snippet evidence).; platform-api-26 [GA] Hosted MCP servers GA, Enterprise Edition and above only.; browser-ext-13 [GA] 2026 store policy: collected data must be necessary and disclosed.

<a id="native-messaging-host"></a>

## Native messaging host installer and fallback transport: Merge

- **Family id:** `native-messaging-host` (check id V18)
- **Covers (3: cli 3):** `cli:extension install-host`, `cli:extension uninstall-host`, `cli:extension status`
- **What it does:** Registers, removes and reports a Chrome native messaging host (com.sfdt.host) for Chrome, Edge, Brave, Chromium and Vivaldi so the extension can reach the CLI without `sfdt ui` running. The host re-implements eleven read-only bridge kinds.
- **Salesforce today:** Not a Salesforce capability. The relevant platform rule: Chrome Web Store policy enforced since 1 August 2026 requires collected data to be strictly necessary to the single purpose and prominently disclosed (browser-ext-13).
- **Added value in sfdt:** None demonstrated. The extension manifest does not declare the nativeMessaging permission and bridge clients are built in content-script code, so connectNative is never available and an installed host cannot be reached.
- **Why this verdict:** A second transport and second dispatcher for the same contract that the shipped build cannot reach, that refuses deploy, rollback and ai anyway, and that needs a new store-reviewed permission to fix. Fold it into the localhost bridge.
- **Corrected after checks:** Merge stands; in substance it is a removal, because the shipped extension has no nativeMessaging permission and cannot open the host. The judge's path would have broken the CLI: doctor.js and extension.js import the host's installers.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** solo, teams
- **Risk:** If bridge access without `sfdt ui` running matters, the alternative is declaring nativeMessaging and relaying through the worker.
- **Per surface:** PRIVACY.md:18 and README.md:131 describe the native channel as working; both need correcting whichever way the owner decides.
- **Deprecation path (corrected after checks):** Announce in the next minor that the localhost bridge (sfdt ui) is the only transport. In that release: move the uninstaller into src/, migrate a stored 'native' transport setting to automatic, and stop advertising install-host in the postinstall banner, the doctor hint and the VS Code tree. Keep uninstall-host for two releases so users can remove manifests and registry keys; then drop install-host, the 'native' option, host/ and the README section.
- **sfdt evidence:** `extension/wxt.config.ts:25` (Permission list has no nativeMessaging entry; repo-wide search finds none.); `extension/features/flow-deploy.ts:20` (connectNative read by optional chaining, so absence fails silently.); `extension/entrypoints/content.ts:243` (Main bridge client is built with no native implementation at all.); `host/src/index.js:527` (Host refuses deploy, rollback and ai; read-only fallback only.); `extension/entrypoints/options/main.ts:320` (Options page still offers "Native messaging host only".); `host/installers/install-host.js:35` (Installer covers Chromium browsers only; Firefox unsupported.); `src/commands/extension.js:67` (install-host subcommand definition.)
- **Salesforce evidence:** browser-ext-13 [GA] Store policy: data handling strictly necessary and disclosed; adds review cost to a new permission.
- **Independent checks:**
  - Salesforce capability real and GA? **not-applicable**. No Salesforce capability involved. The cited fact is a Chrome Web Store policy (browser-ext-13), not Salesforce, and it is only background; the merge rests on sfdt's missing nativeMessaging permission.
  - Claim about sfdt code accurate? **partly**. Refs accurate: no nativeMessaging permission anywhere. But the deprecation path misses postinstall.js advertising install-host, doctor.js import and hint, the VS Code Install/Uninstall Host entries, and eight extension features passing connectNativeImpl.
  - Added-value argument holds? **holds**. Stands, though it is a removal in substance: with no nativeMessaging permission the shipped extension cannot open the host, and the host refuses deploy, rollback and AI anyway. The path as written would break the CLI: doctor.js and extension.js import host/installers statically and cli.js loads both.

<a id="bridge-flow-deploy-activate"></a>

## Bridge deploy and rollback (flow deploy and version activation): Upgrade

- **Family id:** `bridge-flow-deploy-activate`
- **Covers (2: bridge 2):** `bridge:deploy`, `bridge:rollback`
- **What it does:** deploy runs `sf project deploy start --metadata Flow:<name>`, optionally with --dry-run, from the local project. rollback sets FlowDefinition.activeVersionNumber through `sf data update record --use-tooling-api` to activate a version or deactivate the flow. Localhost bridge only.
- **Salesforce today:** Both underlying commands are GA in the installed CLI 2.161.16 with the flags used. Winter '27 Edit History in Flow Builder restores an earlier save as a new version for most triggered flow types (setup-admin-06, GA).
- **Added value in sfdt:** One click from the Salesforce page to push the local source of a flow or switch its active version under the developer's CLI auth, with validate-only support and a truthful before/after version report.
- **Why this verdict:** Already a thin layer over GA sf commands, so no rewrite is needed. The defect is targeting: neither request carries the browser org's identity, so the runner acts on the CLI default org even when the user is looking at a different org.
- **Judge confidence:** high · **Impact:** high · **Effort:** M · **Serves:** solo, teams
- **Risk:** Until fixed, a click in one org's tab can deploy to or deactivate a flow in whichever org the CLI defaults to.
- **Per surface:** The Chrome flow-deploy feature that calls deploy is judged in another group; this fix changes the contract it uses.
- **sfdt evidence:** `src/lib/bridge/routes.js:270` (deploy dispatches to runFlowDeploy; targetOrg is optional.); `src/lib/flow-deploy-runner.js:83` (Target org is options.targetOrg or else config.defaultOrg.); `src/lib/flow-deploy-runner.js:98` (Builds sf project deploy start --metadata; --dry-run when validateOnly.); `src/lib/flow-rollback-runner.js:196` (Tooling update of FlowDefinition via sf data update record.); `packages/flow-core/src/bridge-contract.ts:66` (DeployRequest has optional targetOrg and no org identity field.)
- **Salesforce evidence:** installed: sf project deploy start --metadata --dry-run [GA] Both flags present in CLI 2.161.16.; installed: sf data update record --use-tooling-api [GA] Flag present in CLI 2.161.16.; setup-admin-06 [GA] Edit History restores a prior save as a new version.
- **Upgrade items:**
  - `U151` / `D33` [broken, effort M] Add a required org id (or instance host) to deploy and rollback requests; the bridge resolves the target org's id and rejects a mismatch before running sf. (`packages/flow-core/src/bridge-contract.ts:66`). Basis: judge finding: src/lib/flow-deploy-runner.js:83 and flow-rollback-runner.js:119 default to config.defaultOrg. Check: Confirmed

<a id="bridge-readonly-passthroughs"></a>

## Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest): Upgrade

- **Family id:** `bridge-readonly-passthroughs`
- **Covers (8: bridge 8):** `bridge:quality`, `bridge:quality.results`, `bridge:drift`, `bridge:scan`, `bridge:compare`, `bridge:org-health`, `bridge:manifest.discover`, `bridge:manifest.render`
- **What it does:** Eight read-only kinds that show CLI results inside Salesforce: flow quality scoring, the latest Code Analyzer run, the drift snapshot, live metadata inventory and org-to-org compare, audit and monitor snapshots, and package.xml discovery and rendering through the CLI's single manifest writer.
- **Salesforce today:** No first-party browser surface for these (browser-ext-20, weak evidence). `sf org list metadata` and `sf org list metadata-types`, which sit behind discovery, are GA in the installed CLI. Current API version is 68.0 (platform-api-01).
- **Added value in sfdt:** Reuses the CLI's own parsers and manifest writer, so browser, dashboard and CLI cannot disagree; heavy jobs are read from saved snapshots instead of being triggered by a click.
- **Why this verdict:** Thin, read-only reuse of CLI logic; each kind should follow the verdict on its underlying command in the other groups. The one currency item here is the 63.0 fallback in manifest.render, five versions behind.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** If an underlying command is deferred or removed elsewhere, its bridge kind must go with it.
- **Per surface:** bridge:quality only calls flow-core's scorer, which the extension already bundles; it could run in-page and leave the contract.
- **sfdt evidence:** `src/lib/bridge/routes.js:240` (quality.results reads the last run through the dashboard's readQuality parser.); `src/lib/bridge/routes.js:367` (scan calls the same fetchInventory as the CLI scan command.); `src/lib/bridge/routes.js:411` (drift returns the saved snapshot unless refresh is requested.); `src/lib/bridge/routes.js:462` (manifest.discover uses org-inventory list helpers.); `src/lib/bridge/routes.js:512` (manifest.render falls back to API version 63.0.)
- **Salesforce evidence:** platform-api-01 [GA] Winter '27 ships API version 68.0.; installed: sf org list metadata [GA] Present in CLI 2.161.16 with sf org list metadata-types.; browser-ext-20 [GA] No official admin/developer extension found (snippet evidence).
- **Upgrade items:**
  - `U152` [stale, effort S] Replace the hard-coded 63.0 fallback in manifest.render with the api-version registry maximum (68). (`src/lib/bridge/routes.js:512`). Basis: mechanical F; platform-api-01

## Build ideas raised by this group's judge

The consolidated, ranked list is in [../build-ideas.md](../build-ideas.md).

- **Release-preview selector canary: scripted check of every DOM selector and page id the extension depends on against a pre-release or sandbox-preview org, feeding the existing kill switch.** Winter '27 broke DOM-dependent features in the peer extension. Spring '27 pre-release orgs open 17 Dec 2026 and sandbox preview 8 Jan 2027, so breakage can be caught before production. (serves: teams, solo; depends on: Announced; effort M; impact high; evidence: browser-ext-06, platform-api-24)
- **Page-context bridge kind for agents: expose the org id, record id, object or flow open in the browser to sfdt's MCP server, so agents act on what the user sees.** Salesforce-hosted MCP servers are GA only for Enterprise Edition and above and know nothing of the browser page; the peer extension's AI requires an Agentforce org. (serves: agents, solo; depends on: GA; effort M; impact medium; evidence: platform-api-26, browser-ext-05)
- **Trigger-order workbench: cross-object table of record-triggered flows with their explicit run order, flagging unset or duplicate values and exporting the proposed order as deployable flow metadata.** Flow Trigger Explorer reorders one object at a time in the UI; nothing reviews order org-wide or puts the decision under source control. (serves: teams; depends on: GA; effort M; impact medium; evidence: setup-admin-21)
- **Source round trip: a bridge kind that opens the local source file of the flow on screen in the editor, and the reverse via `sf org open --source-file`.** The installed CLI can open a metadata file in its builder, but nothing links a builder page back to the local file; the DX MCP open_org tool is non-GA. (serves: solo, agents; depends on: GA; effort S; impact medium; evidence: installed: sf org open --source-file, dx-mcp: open_org (non-GA))
- **Flow test column in the triggered-flows panel: run `sf flow run test --code-coverage` through the bridge and mark which record-triggered flows have tests.** Flow tests run from the GA just-in-time CLI plugin while Flow Test Mode in the UI is still Beta; teams lack a per-object view of untested automation. (serves: teams; depends on: GA; effort M; impact medium; evidence: installed: sf flow run test, setup-admin-17)
- **`sfdt flow schedule`: org-wide calendar of schedule-triggered flows with next run, as JSON for CI, the dashboard and MCP, reusing flow-core's calculator.** The calculator exists only behind a browser click. The OSS peer is browser-only with no CI or headless use, so a headless surface is where sfdt differs. (serves: teams, agents; depends on: GA; effort S; impact medium; evidence: browser-ext-04)

## Not settled by the evidence

- Does Flow Builder (Winter '27 or the Spring '27 preview) ship native canvas search, and does the Setup Flows list have native search and filters good enough to make canvas-search and flow-list-search duplicates?
- Is the flow detail page still served with the Classic-style versions table (id view:lists:versions) in Winter '27 and Spring '27 preview orgs? flow-version-manager depends on it.
- Exact field that holds record-triggered flow run order in Flow metadata and in FlowDefinitionView, and whether Flow Trigger Explorer changed in 2026 (setup-admin-21 is snippet-only).
- Official Salesforce statement on whether API Access Control blocks raw sid bearer calls from extensions, and whether HttpOnly or binding for sid cookies is planned (both open in the browser-ext digest).
- Confirm in a loaded build that chrome.runtime.connectNative is undefined without the nativeMessaging permission and in content scripts. This Chrome platform fact is not in the digests; the native-host verdict rests on it.
- Firefox MV3 differences (the digest could not fetch MDN) before deciding whether to publish or drop the Firefox manifest branch.
- Whether Setup (Scheduled Jobs or the Automation app) already shows next-run times for schedule-triggered flows.
- Maturity, edition and credit limits of Agentforce for Flow (setup-admin-18 is snippet-only) and whether Setup with Agentforce exposes any API or MCP surface.
- Output shape of `sf flow run test --code-coverage` (per-flow coverage or aggregate only) before building the flow test column.
