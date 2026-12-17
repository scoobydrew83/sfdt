# Verdicts: SOQL, records, data loading, Apex logs and anonymous Apex, events, scratch orgs

Part of the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md), December 2026. Salesforce evidence refs such as `devops-06` are claim ids in [../research/](../research/); `M1`-`M6` and letters `B`-`H` are in [../evidence/mechanical-findings.md](../evidence/mechanical-findings.md); "installed:" means the command or rule was read from the installed tool ([../evidence/](../evidence/)). Upgrade ids (`U001`) are listed in [../upgrade-backlog.md](../upgrade-backlog.md); defect ids (`D01`) in [../defect-checks.md](../defect-checks.md).

<a id="apex-cli-observability"></a>

## Apex trace flags, debug logs and Anonymous Apex (CLI): Thin-wrap

- **Family id:** `apex-cli-observability` (check id V14)
- **Covers (10: cli 10):** `cli:apex`, `cli:apex trace`, `cli:apex trace start`, `cli:apex trace list`, `cli:apex trace stop`, `cli:apex logs`, `cli:apex logs list`, `cli:apex logs get`, `cli:apex logs watch`, `cli:apex run`
- **What it does:** Starts, lists and stops USER_DEBUG trace flags for any user, lists and fetches debug logs, tails new logs within a time or count bound, and runs Anonymous Apex from a file or stdin, all with a JSON envelope.
- **Salesforce today:** sf apex trace create, list and delete (GA, added October 2026), sf apex tail log, get log and list log (GA), and sf apex run with --debug-level and --category-level (GA). Trace create needs an existing debug level; tail log has no JSON output and no stop bound.
- **Added value in sfdt:** Creates its own SFDT_Trace debug level on demand, resolves the user from a username, deletes flags per user or for all users, and gives a bounded, CI-safe log tail with JSON, which sf apex tail log cannot.
- **Why this verdict:** Logs and run already shell out to sf. Trace flags are still hand-built with sf data create record on the Tooling API although first-party commands now exist. Move trace create, list and delete onto sf apex trace and keep only the debug-level bootstrap, user lookup and bounded watch.
- **Corrected after checks:** Thin-wrap stands with a guard. sf apex trace arrived in CLI 2.153.5 (October 2026) and sfdt declares no minimum sf version. The Salesforce command returns only id and success, so sfdt must keep computing start and expiry itself.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** Whether sf apex trace create takes a debug-level name or id, and its duration unit, must be checked before switching.
- **Per surface:** The MCP tools sfdt_apex_logs, sfdt_apex_trace and sfdt_apex_run use the same runner and were judged thin-wrap in agent-surface.
- **Deprecation path (corrected after checks):** No command is removed. Switch trace create, list and delete to sf apex trace only behind a command-availability check, with today's Tooling write as the fallback, or after sfdt declares sf 2.153.5 as its floor. Keep startDate and expirationDate in the JSON output.
- **sfdt evidence:** `src/lib/apex-runner.js:166` (TraceFlag is created through sf data create record --use-tooling-api, not sf apex trace create.); `src/lib/apex-runner.js:114` (ensureDebugLevel creates the sfdt-owned DebugLevel when it is missing.); `src/lib/apex-runner.js:308` (watchLogs polls sf apex list log, bounded by durationMs and maxLogs.); `src/lib/apex-runner.js:374` (Anonymous Apex runs via sf apex run --file with no debug-level flags.)
- **Salesforce evidence:** testing-debug-09 [GA] sf apex trace create, list, delete exist; create requires an existing debug level; default expiry 30 minutes.; testing-debug-10 [GA] sf apex tail log, get log and list log are in installed CLI 2.161.16.; sf-cli-011 [GA] sf apex run accepts --debug-level or repeatable --category-level.; installed: sf apex tail log [GA] Flags are --color, --debug-level, --skip-trace-flag only; no --json and no duration bound.
- **Upgrade items:**
  - `U122` [stale, effort S] Create, list and delete trace flags through sf apex trace create, list and delete instead of sf data create and delete record on TraceFlag. (`src/lib/apex-runner.js:166`). Basis: testing-debug-09
  - `U123` [gap, effort S] Add --debug-level and --category-level pass-through to sfdt apex run so callers control the returned log. (`src/lib/apex-runner.js:374`). Basis: sf-cli-011
  - `U124` [gap, effort S] Allow tracing an Apex class or trigger, which sf apex trace create supports and sfdt limits to users. (`src/lib/apex-runner.js:151`). Basis: testing-debug-09
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. sf apex trace create/list/delete are installed, unmarked and documented (release note 2.153.5, Oct 2026). trace create takes an existing debug level name and an entity ID, so sfdt bootstrap and user lookup stay useful. tail log has JSON disabled in source.
  - Claim about sfdt code accurate? **holds**. All four refs accurate. Surfaces to keep working: CLI, MCP and the VS Code Apex Observability tree entries. Chrome trace-flags feature has its own REST path and is not covered. Overlaps V19 (same apex-runner.js change).
  - Added-value argument holds? **partly**. Thin-wrap is right for logs and run, which already shell to sf. The trace swap needs a guard: sf apex trace arrived in CLI 2.153.5 (October 2026) and sfdt declares no minimum sf version. Probe for the command and fall back to the current Tooling write.

<a id="chrome-apex-debug-workbench"></a>

## Chrome: Anonymous Apex, trace flags and debug log analyzer: Keep

- **Family id:** `chrome-apex-debug-workbench`
- **Covers (3: chrome 3):** `chrome:apex-anonymous`, `chrome:debug-log-viewer`, `chrome:trace-flags`
- **What it does:** In-browser Anonymous Apex runner with history and named snippets, a trace-flag manager with presets for any user, and a debug-log list with a local parser that shows the call tree, a flame layout, SOQL, DML and governor limits.
- **Salesforce today:** Web Console (GA September 2026, all editions, on by default for admins) has anonymous Apex, trace flags and debug logs; log analysis is listed as coming soon. The VS Code Apex Debug Logs panel (GA, 68.20.0) lists logs and starts tracing for the connected user only.
- **Added value in sfdt:** Log analysis today: a pure parser with invocation tree, flame layout and limit snapshots; offline analysis of a local log file; one-click Run and analyze; tracing for other users with reusable debug-level presets.
- **Why this verdict:** Salesforce covers run, trace and list at GA but not analysis, which is the part developers lack. The three features share one trace-flag library and one analyzer, so splitting them would break the loop. Re-judge when Web Console ships its log analyzer.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** solo, teams
- **Risk:** Running Apex from an extension on the browser session fails in orgs with API Access Control and is a sensitive surface in production.
- **Per surface:** All three call the API at the extension's fixed v62.0; that shared item is listed once under the Chrome SOQL verdict.
- **sfdt evidence:** `extension/lib/apex-log/README.md:3` (Pure synchronous parser builds the invocation tree, SOQL/DML inventories and governor-limit snapshots.); `extension/features/apex-anonymous.ts:339` (Run & analyze forces log capture and opens the result in the analyzer.); `extension/features/debug-log-viewer.ts:65` (A local log file is analyzed with zero Salesforce calls.); `extension/features/trace-flags.ts:146` (User lookup lets a trace session start for any user, with managed presets.)
- **Salesforce evidence:** testing-debug-11 [GA] Web Console GA; log analysis listed as coming soon via Certinia Apex Log Analyzer.; setup-admin-03 [GA] Web Console is available in all orgs including Free and Starter.; vscode-ide-05 [GA] Apex Debug Logs panel: list logs, start or extend tracing for the connected user.; testing-debug-13 [CommunityOSS] Certinia Apex Log Analyzer and its MCP package are the open-source reference for log analysis.

<a id="data-set-seeding"></a>

## Data sets: tree export and import, bulk load, bulk delete: Upgrade

- **Family id:** `data-set-seeding`
- **Covers (7: cli 6, gui 1):** `cli:data`, `cli:data list`, `cli:data export`, `cli:data import`, `cli:data load`, `cli:data delete`, `gui:data`
- **What it does:** Named, reusable data sets kept with the project: tree export and import for small related sets, Bulk API 2.0 insert and upsert from CSV with a header field map, and a confirmed bulk delete. The GUI page lists the sets.
- **Salesforce today:** sf data export tree and import tree (GA) are the CLI's only relational seeding primitive. The Bulk API 2.0 family (import, upsert, update, delete and export bulk, resume, results) is GA. Data Mask & Seed is a native sandbox seeding and masking app; licence not stated, historically an add-on.
- **Added value in sfdt:** Data sets as versioned project files, a bulk.json spec with CSV header mapping that sf lacks, ordered multi-object loads, and confirmation plus production acknowledgement gates before load and delete.
- **Why this verdict:** The wrapper adds real structure over raw sf data commands, but two paths pass flags the installed CLI does not have: delete uses --query (M1) and load --async passes a flag removed in CLI 2.103.7. Both fail closed. Fix them and add bulk export for large sets.
- **Judge confidence:** high · **Impact:** high · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** Delete fails closed today, so nothing is lost. Once fixed it is a real destructive path; the existing confirmation gates must stay.
- **Per surface:** The --async defect is new in this audit, checked against the installed flag list. MCP tools sfdt_data_load and sfdt_data_delete inherit both defects.
- **sfdt evidence:** `src/lib/data-runner.js:173` (sf data delete bulk is called with --query, which the installed command does not define.); `src/lib/data-runner.js:434` (--async is pushed onto sf data import bulk; line 450 does the same for upsert bulk.); `src/lib/data-runner.js:199` (bulk.json fieldMap rewrites CSV headers because sf data import bulk has no mapping flag.); `src/commands/data.js:89` (A non-interactive bulk delete is refused without --yes.); `gui/src/pages/Data.jsx:14` (The GUI page loads the data set list through api.data().)
- **Salesforce evidence:** sf-cli-057 [GA] Tree export and import are the CLI's only relational data-seeding primitive.; sf-cli-054 [GA] Complete Bulk API 2.0 command family in plugin-data 5.1.32.; sf-cli-040 [GA] --async removed from the bulk data commands in CLI 2.103.7; they are asynchronous by default.; installed: sf data delete bulk [GA] Flags: --file, --sobject, --wait, --line-ending, --hard-delete. No --query.; installed: sf data import bulk [GA] Flags: --file, --sobject, --wait, --line-ending, --column-delimiter. No --async, also none on upsert bulk.; devops-12 [GA] Data Mask & Seed: licence and edition not stated; historically an add-on, so not a solo replacement.
- **Upgrade items:**
  - `U125` / `D29` [broken, effort S] Replace the --query delete with sf data export bulk --query to a CSV of Ids followed by sf data delete bulk --file. Today every sfdt data delete fails. (`src/lib/data-runner.js:173`). Basis: M1. Check: Confirmed (checked by hand)
  - `U126` / `D30` [broken, effort S] Stop passing --async to sf data import bulk and upsert bulk. Omit --wait instead and return the job id for sf data import resume. (`src/lib/data-runner.js:434`). Basis: sf-cli-040. Check: Confirmed (checked by hand)
  - `U127` [gap, effort M] Add sf data export bulk as the export path for bulk data sets; tree export tops out in the low thousands of records. (`src/lib/data-runner.js:69`). Basis: sf-cli-054

<a id="scratch-org-lifecycle"></a>

## Scratch org create, delete and list: Thin-wrap

- **Family id:** `scratch-org-lifecycle` (check id V15)
- **Covers (5: cli 4, gui 1):** `cli:scratch`, `cli:scratch create`, `cli:scratch delete`, `cli:scratch list`, `gui:scratch`
- **What it does:** Creates a scratch org from the configured definition file and default lifetime, deletes one after a confirmation, and lists scratch orgs. The GUI page shows the same list.
- **Salesforce today:** sf org create scratch (GA) supports --snapshot, --source-org, --release preview or previous, --edition, --target-dev-hub and --async. sf org delete scratch, org resume scratch and org list are GA. Scratch org snapshot and org shape commands ship without a beta marker in the just-in-time signups plugin.
- **Added value in sfdt:** Config defaults for the definition file and lifetime, a delete confirmation that non-interactive runs must acknowledge, and one JSON shape shared by the GUI, VS Code and MCP tools. Nothing beyond that.
- **Why this verdict:** The code is already a pass-through of three sf commands with three flags. Keep it as the plumbing the GUI, agents and the pool need, pass the missing sf flags straight through, and do not grow a second scratch-org feature set beside the CLI.
- **Corrected after checks:** Thin-wrap stands. Two corrections: the dashboard Scratch page and the VS Code pool entries use the same create path and must keep working, and scratch org snapshots were not confirmed GA, so --snapshot is passed through as optional, not relied on.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, agents, teams
- **Risk:** Low. Removing it outright would take the shared create and list helpers away from the GUI page, MCP scratch tools and the pool.
- **Per surface:** gui:scratch is a view over the same helpers. The MCP scratch tools were judged keep in agent-surface.
- **Deprecation path (corrected after checks):** Nothing is removed. Docs state that sfdt scratch is a convenience over sf org create scratch and that new sf flags are passed through, not reimplemented. The scratch pool, its dashboard page and its VS Code entries keep calling the same create path.
- **sfdt evidence:** `src/lib/scratch-pool.js:21` (Create passes only --definition-file, --alias and --duration-days to sf org create scratch.); `src/lib/scratch-pool.js:55` (List reads scratchOrgs from sf org list --json.); `src/commands/scratch.js:53` (Delete requires --yes when the run is not interactive.); `gui/src/pages/Scratch.jsx:15` (The GUI page loads its data through api.scratch().)
- **Salesforce evidence:** devops-14 [GA] sf org create scratch supports snapshot, source-org, release, track-source and edition; no first-party pooling.; sf-cli-059 [GA] Snapshot and org shape commands in plugin-signups carry no beta marker.; sf-cli-020 [GA] A Dev Hub authorised with an external client app needs SF_SCRATCH_SIGNUP_CONNECTED_APP set for scratch creation.
- **Upgrade items:**
  - `U128` [gap, effort S] Pass through --target-dev-hub, --snapshot, --release, --source-org and --edition, from flags or config.scratch, instead of only alias and days. (`src/lib/scratch-pool.js:21`). Basis: devops-14
  - `U129` [gap, effort S] When create fails on a Dev Hub authorised with an external client app, print the SF_SCRATCH_SIGNUP_CONNECTED_APP and callback URL workaround. (`src/lib/scratch-pool.js:31`). Basis: sf-cli-020
- **Independent checks:**
  - Salesforce capability real and GA? **partly**. The deciding capability is GA: sf org create scratch with --snapshot, --source-org, --release, --edition. But scratch snapshots are not clearly GA: docs show Open Beta from Spring '24 and a Dev Hub setting; absence of a CLI beta marker proves nothing. Pass-through still stands.
  - Claim about sfdt code accurate? **partly**. Refs accurate, but the GUI Scratch page is mostly the scratch pool (status, fill from .sfdt/scratch-pool.json), not just the list. Pool is outside the covers list and the What-it-does line. Thin-wrap must not break pool create path.
  - Added-value argument holds? **holds**. Thin-wrap stands. It is already three sf calls; the kept layer (config defaults, delete acknowledgement, one JSON shape) is what the pool, GUI and MCP tools build on. Salesforce has no pooling and no live MCP server to hand agents to.

<a id="scratch-pool"></a>

## Scratch org pool (fill and status): Upgrade

- **Family id:** `scratch-pool`
- **Covers (3: cli 3):** `cli:scratch pool`, `cli:scratch pool status`, `cli:scratch pool fill`
- **What it does:** pool fill creates empty scratch orgs one after another until a target count is reached and records them in .sfdt/scratch-pool.json. pool status prints that file. There is no command to take an org out of the pool.
- **Salesforce today:** No first-party scratch org pooling command exists. Scratch org snapshots (GA, 90-day expiry, bound to a Dev Hub) give fast pre-built orgs through sf org create scratch --snapshot but are not a pool. The community sfp edition that offered pooling was archived in May 2026.
- **Added value in sfdt:** A pool concept Salesforce does not ship, but only the fill half today: no claim, no pruning of expired or deleted orgs, and no provisioning of source, packages or data after creation.
- **Why this verdict:** With no Salesforce equivalent and the main open-source pooler gone, a pool is worth having for CI teams. As written it only counts orgs it once created, so status goes stale and nothing consumes the pool. Finish it, or remove the two commands.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** teams
- **Risk:** A filled pool consumes active and daily scratch org allocation; a half-built pool can exhaust a Dev Hub with nobody using the orgs.
- **Per surface:** If the owner does not fund the claim and reconcile work, remove pool fill and pool status rather than leave a pool nothing can draw from.
- **sfdt evidence:** `src/lib/scratch-pool.js:91` (ensurePool creates orgs serially up to the size and appends them to the pool file.); `src/lib/scratch-pool.js:83` (The deficit counts file members only; expired or deleted orgs are never reconciled.); `src/commands/scratch.js:117` (pool status only reads the pool file; no claim or prune command exists in the file.)
- **Salesforce evidence:** devops-14 [GA] No first-party scratch-org pooling command found in the installed CLI.; devops-13 [GA] Snapshots expire after 90 days, share scratch allocation, and are not a pooling feature.; oss-peers-18 [Retired] flxbl sfp community edition archived May 2026; development moved to proprietary sfp pro.
- **Upgrade items:**
  - `U130` [gap, effort M] Add pool claim: hand out one member, set its alias, remove it from the file, and top the pool up on the next fill. (`src/lib/scratch-pool.js:91`). Basis: devops-14
  - `U131` [gap, effort S] Reconcile the pool file with sf org list before status and fill so expired and deleted orgs are dropped. (`src/lib/scratch-pool.js:83`). Basis: devops-14
  - `U132` [gap, effort M] Provision each pooled org after creation (deploy source, assign permission sets, load a data set) or create it from a snapshot. (`src/lib/scratch-pool.js:100`). Basis: devops-13
  - `U133` [gap, effort S] Check ActiveScratchOrgs and DailyScratchOrgs with sf org list limits before filling. (`src/lib/scratch-pool.js:98`). Basis: sf-cli-060

<a id="soql-toolkit"></a>

## SOQL and SOSL toolkit (CLI and GUI console): Upgrade

- **Family id:** `soql-toolkit`
- **Covers (9: cli 8, gui 1):** `cli:soql`, `cli:soql search`, `cli:soql describe`, `cli:soql relationships`, `cli:soql validate`, `cli:soql plan`, `cli:soql query`, `cli:soql sosl`, `gui:soql`
- **What it does:** Schema search and describe, parent and child relationship discovery, local plus LIMIT 0 validation, query plans from the REST explain resource, and SOQL or SOSL execution that always carries a row limit, with CSV or JSON export. The GUI console calls the same routes.
- **Salesforce today:** sf data query, data search, sobject list and describe, and api request rest are GA. The local DX MCP server with run_soql_query reached end of life on 2 November 2026. Web Console (GA) has SOQL Builder and query plans in the browser. The hosted Salesforce MCP Server needs usage-based billing in production.
- **Added value in sfdt:** Validation without running the query, query plans from the command line, a hard row ceiling (default 200, maximum 2000) that protects agent context, and relationship discovery in one call. sf data query offers none of these.
- **Why this verdict:** Keep in substance. It is already built on sf commands, so nothing is reimplemented, and the guard rails plus the validate and plan verbs are what agents and reviewers need. The only currency item is the fallback API version used for query plans.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** agents, solo, teams
- **Risk:** Low. The row ceiling must stay enforced on every surface, including the GUI console and MCP tools.
- **Per surface:** The MCP SOQL tools were judged keep in agent-surface; this verdict differs only by the one-line version fix.
- **sfdt evidence:** `src/lib/soql-runner.js:187` (validateQuery runs local checks, then a LIMIT 0 round-trip against the org.); `src/lib/soql-runner.js:362` (Query plans come from /query/?explain= through sf api request rest.); `src/lib/soql-runner.js:29` (Row bounds default to 200 with a maximum of 2000.); `src/lib/soql-runner.js:35` (DEFAULT_PLAN_API_VERSION is 64.0.); `gui/src/pages/SoqlConsole.jsx:10` (The GUI console is a thin caller of the /api/soql routes.)
- **Salesforce evidence:** installed: sf data query [GA] Flags: --query, --file, --use-tooling-api, --all-rows, --result-format, --output-file. No plan, validate or row cap.; platform-api-10 [GA] sf api request rest and graphql are GA.; dx-mcp-skills-02 [Deprecated] The local DX MCP server is unsupported after 2026-11-02.; setup-admin-02 [GA] Web Console has SOQL Builder and query plan; in-browser, single org.; dx-mcp-skills-20 [GA] Hosted Salesforce MCP Server: production use needs usage-based billing.; platform-api-06 [GA] REST URIs accept 'latest' in place of a version number from Winter '27.
- **Upgrade items:**
  - `U134` [stale, effort S] Replace the 64.0 fallback for query plans with the API version registry maximum (68) or the REST 'latest' alias. (`src/lib/soql-runner.js:35`). Basis: F; platform-api-06

<a id="chrome-soql-schema-workbench"></a>

## Chrome: SOQL runner, saved queries, schema browser, bulk delete, AI query generation: Upgrade

- **Family id:** `chrome-soql-schema-workbench`
- **Covers (5: chrome 5):** `chrome:soql-runner`, `chrome:saved-soql`, `chrome:soql-nl-generate`, `chrome:soql-bulk-delete`, `chrome:schema-browser`
- **What it does:** Browser SOQL and SOSL editor with autocomplete, query plans and CSV, JSON and Excel-copy export; saved queries, templates and history; a schema browser that feeds the query draft; opt-in guarded bulk delete of results; opt-in natural-language to SOQL through the local CLI.
- **Salesforce today:** Web Console (GA September 2026, every edition, on by default for admins) includes SOQL Builder, query plans and an Org Browser, for one org and without AI. The research found no Salesforce admin or developer browser extension. Setup with Agentforce (GA) needs Agentforce and Data 360.
- **Added value in sfdt:** Works on any Salesforce page without opening an IDE; SOSL with per-object grouping; result rows open in the record inspector; a forced backup before bulk delete; saved queries and built-in templates; AI generation from schema only, which never runs the query it wrote.
- **Why this verdict:** Core query and plan overlap Web Console, but the evidence does not show Web Console matching the SOSL, saved-query, inspector hand-off and guarded-delete layer. Keep, raise the fixed API version, and plan an OAuth path because session-cookie reuse fails under API Access Control.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** solo, teams
- **Risk:** Bulk delete acts with the user's full browser session; it and AI generation must stay off by default.
- **Per surface:** soql-bulk-delete and soql-nl-generate are off by default; AI generation also needs the local CLI bridge. Both upgrade items are extension-wide, not specific to SOQL.
- **sfdt evidence:** `extension/features/soql-runner.ts:615` (explainQuery fetches query plans through the ?explain= parameter.); `extension/features/soql-runner.ts:2246` (A result row can be opened in the record inspector; the runner itself does not edit rows.); `extension/features/saved-soql.ts:153` (Built-in read-only query templates sit beside user bookmarks and history.); `extension/features/soql-runner.ts:75` (SOSL is detected by a leading FIND, the same rule as the CLI and GUI.); `extension/features/soql-bulk-delete.ts:13` (The backup step must resolve true before the confirmation is even shown.); `extension/features/soql-nl-generate.ts:15` (The prompt is built from an allowlist of five describe properties; no record data.); `extension/features/schema-browser.ts:5` (All describes go through one shared describe cache.); `extension/lib/api-version.ts:6` (SF_API_VERSION is fixed at v62.0 for every extension API call.)
- **Salesforce evidence:** setup-admin-02 [GA] Web Console: SOQL Builder, query plan, Org Browser; single org, no AI.; browser-ext-17 [GA] API Access Control blocks session-cookie tools unless an approved app pre-authorises the user.; platform-api-01 [GA] Winter '27 ships API version 68.0.; browser-ext-03 [CommunityOSS] Inspector Reloaded 2.0 added OAuth web-server flow with PKCE through an External Client App.; browser-ext-05 [CommunityOSS] Inspector's natural-language SOQL depends on an Agentforce-enabled org.; browser-ext-20 [GA] Only Sales Cloud Everywhere found as an official extension; no admin or developer one (weak evidence).
- **Upgrade items:**
  - `U135` [stale, effort S] Move SF_API_VERSION from v62.0 to 68.0, or read the org's highest version at session start. Applies to every Chrome feature in this group. (`extension/lib/api-version.ts:6`). Basis: F; platform-api-01
  - `U136` [gap, effort L] Add an OAuth web-server flow with PKCE against a user-created External Client App for orgs with API Access Control, where session-cookie reuse fails. (`extension/wxt.config.ts:28`). Basis: browser-ext-17; browser-ext-03

<a id="record-inspect-edit"></a>

## Single-record read, edit and clone (CLI, shared model, Chrome inspector): Upgrade

- **Family id:** `record-inspect-edit`
- **Covers (9: cli 4, chrome 4, flow-core 1):** `cli:record`, `cli:record get`, `cli:record edit`, `cli:record clone`, `flow-core:record-edit`, `chrome:inspect-record`, `chrome:context-menu-inspect`, `chrome:record-delete`, `chrome:show-api-names`
- **What it does:** Reads one record with a per-field verdict on whether it can be edited and why not, patches only changed fields, and clones from createable fields, with dry-run. The Chrome inspector uses the same model and adds right-click inspect, API-name labels and opt-in delete.
- **Salesforce today:** sf data get record, update record, create record and delete record are GA, with --skip-assignment-rules since CLI 2.148.3. They take raw field=value pairs and report the org's error after the call. The research found no Salesforce admin or developer browser extension for record inspection.
- **Added value in sfdt:** One editability classifier shared by CLI, MCP and extension: non-editable fields are refused locally with a named reason, the PATCH body is a dirty diff, clone builds from createable fields, and save errors map back to fields.
- **Why this verdict:** The sf record commands cover transport only. The shared editability model is concrete value for agents (fewer failed writes) and for the inspector. The CLI falls back to API v62.0, and the record-page label overlay depends on Lightning markup that changed in Winter '27 for a peer tool.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** agents, solo, teams
- **Risk:** The DOM-dependent overlay can break silently on a Salesforce release; record writes from the extension use the browser session.
- **Per surface:** chrome:record-delete is off by default. chrome:show-api-names is a rebuilt clone of a Web Store extension and covers Lightning record pages only.
- **sfdt evidence:** `packages/flow-core/src/record-edit.ts:185` (classifyFieldEditability returns editable or a named reason.); `src/lib/record-runner.js:194` (Non-editable fields are refused before any org call, with the reason.); `src/lib/record-runner.js:26` (DEFAULT_API_VERSION is v62.0.); `extension/features/inspect-record.ts:612` (The inspector calls the same classifyFieldEditability from flow-core.); `extension/features/show-api-names.ts:357` (The API-name overlay is driven by DOM selectors and a MutationObserver on record pages.); `extension/features/record-delete.ts:16` (Delete is its own feature id, disabled by default and remotely kill-switchable.)
- **Salesforce evidence:** installed: sf data update record [GA] Flags: --sobject, --record-id, --where, --values, --use-tooling-api, --skip-assignment-rules.; sf-cli-014 [GA] create record and update record gained --skip-assignment-rules in CLI 2.148.3.; platform-api-01 [GA] Current GA API version is 68.0.; browser-ext-06 [CommunityOSS] Inspector 2.0 needed a fix for missing record details in Winter '27.
- **Upgrade items:**
  - `U137` [stale, effort S] Replace the v62.0 fallback in record-runner with the API version registry maximum or the REST 'latest' alias. (`src/lib/record-runner.js:26`). Basis: platform-api-01; platform-api-06
  - `U138` [gap, effort S] Re-verify show-api-names selectors on Winter '27 record pages and show a 'layout not recognised' state instead of doing nothing. (`extension/features/show-api-names.ts:220`). Basis: browser-ext-06
  - `U139` [gap, effort S] Offer a skip-assignment-rules option on record edit and clone, matching sf data update record. (`src/lib/record-runner.js:216`). Basis: sf-cli-014

<a id="events-streaming"></a>

## Platform Events and Change Data Capture: list, tail, publish: Upgrade

- **Family id:** `events-streaming`
- **Covers (6: cli 4, chrome 1, flow-core 1):** `cli:events`, `cli:events list`, `cli:events tail`, `cli:events publish`, `flow-core:streaming`, `chrome:event-monitor`
- **What it does:** Lists subscribable Platform Event and Change Data Capture channels, tails a channel over CometD with replay, timeout, count and field expectations, and publishes one event by REST. The Chrome monitor runs the same Bayeux client in its service worker.
- **Salesforce today:** The installed CLI has no command that subscribes to or publishes events; only sf schema generate platformevent exists. Since CLI 2.136.8 sf org display no longer returns access tokens; sf org auth show-access-token does. Docs recommend Pub/Sub API for new work; no CometD retirement was found.
- **Added value in sfdt:** The only scriptable event tail in the toolchain: bounded by --timeout and --max, --expect turns it into a CI assertion, replay ids are supported, and one protocol client serves CLI and extension.
- **Why this verdict:** There is no first-party replacement and it is useful for testing event-driven automation. But sfdt events tail takes its token from sf org display, which now returns a redaction string, so the CLI path cannot authenticate (M6). Fix the token source first, then assess a Pub/Sub transport.
- **Judge confidence:** high · **Impact:** high · **Effort:** S · **Serves:** teams, agents, solo
- **Risk:** The token must now be requested explicitly; keep it in memory only and out of logs and JSON output.
- **Per surface:** The Chrome event monitor is not hit by M6; it uses the browser session. events list (SOQL through sf) and publish (sf api request rest) need no token and still work. MCP events tools were judged upgrade.
- **sfdt evidence:** `src/lib/org-session.js:144` (accessToken is read from the sf org display result.); `src/lib/events-runner.js:208` (tailEvents takes its bearer token from getOrgSession.); `src/lib/org-session.js:159` (The CometD API version falls back to 62.0.); `packages/flow-core/src/streaming.ts:1` (Shared CometD/Bayeux client with replay extension and reconnect backoff.); `src/lib/events-runner.js:133` (Publish is a REST POST to the event sObject; it needs no streaming token.); `extension/features/event-monitor.ts:23` (The Chrome monitor keeps the session id and long-poll inside the service worker.)
- **Salesforce evidence:** sf-cli-012 [GA] Tokens removed from org display output since CLI 2.136.8; the override was removed in 2.156.8.; platform-api-11 [GA] Tools that parse accessToken from sf org display get 401s.; installed: sf org auth show-access-token [GA] Present in CLI 2.161.16 with --target-org and --no-prompt.; installed: sf schema generate platformevent [GA] The only event-related command in the installed CLI; nothing subscribes or publishes.
- **Upgrade items:**
  - `U140` / `D31` [broken, effort S] Read the token from sf org auth show-access-token --json --no-prompt instead of sf org display. Until then sfdt events tail cannot authenticate. (`src/lib/org-session.js:144`). Basis: M6. Check: Confirmed (checked by hand)
  - `U141` [stale, effort S] Replace the 62.0 CometD fallback with the org's reported version or the registry maximum. (`src/lib/org-session.js:159`). Basis: F
  - `U142` [gap, effort L] Assess a Pub/Sub API transport for the CLI tail; Salesforce docs recommend Pub/Sub for new work. (`packages/flow-core/src/streaming.ts:1`). Basis: platform-api digest note (Pub/Sub recommended, no CometD retirement found)

<a id="chrome-api-explorers"></a>

## Chrome: REST and SOAP API explorers: Keep

- **Family id:** `chrome-api-explorers`
- **Covers (2: chrome 2):** `chrome:rest-explore`, `chrome:soap-explore`
- **What it does:** In-browser request builders with history: a REST explorer for any method with a confirmation on DELETE, PATCH and PUT, and a SOAP explorer with sample operations for the Partner, Enterprise, Metadata, Tooling and Apex WSDLs.
- **Salesforce today:** sf api request rest and graphql are GA on the command line. SOAP login() for API 31.0 to 64.0 retires in Summer '27 and API versions 31.0 to 40.0 stop working in Summer '28; the SOAP API itself continues and accepts JWT access tokens. The evidence shows no first-party in-browser explorer.
- **Added value in sfdt:** Ad hoc REST and SOAP calls against the current org with no terminal or client app, with request history and a confirmation before writes.
- **Why this verdict:** The REST explorer is a cheap, standard inspector feature with no first-party browser equivalent in the evidence. The SOAP explorer sends the session id and never calls login(), so the retirement does not break it, but its use is narrow: freeze it rather than invest.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** An open request builder on a live session can change org data; the write confirmation must stay.
- **Per surface:** soap-explore: freeze. Its Apex executeAnonymous sample overlaps the Anonymous Apex feature. Both explorers inherit the v62.0 constant listed under the Chrome SOQL verdict.
- **sfdt evidence:** `extension/features/rest-explore.ts:65` (DELETE, PATCH and PUT go through a confirmation (test seam documents it).); `extension/features/soap-explore.ts:31` (Supports the Partner, Metadata, Tooling, Enterprise and Apex WSDLs.); `extension/features/soap-explore.ts:19` (SOAP version is derived from the shared SF_API_VERSION, currently 62.0.)
- **Salesforce evidence:** platform-api-10 [GA] sf api request rest and graphql are GA, command line only.; platform-api-03 [Retired] SOAP login() for API 31.0 to 64.0 retires in Summer '27.; platform-api-09 [GA] SOAP API accepts JWT access tokens in the sessionId header.; browser-ext-04 [CommunityOSS] Inspector Reloaded 2.0 ships a REST Explorer.

<a id="chrome-data-import"></a>

## Chrome: paste-and-load data import: Keep

- **Family id:** `chrome-data-import`
- **Covers (1: chrome 1):** `chrome:data-import`
- **What it does:** Paste CSV or TSV into the browser, map columns to fields, and run create, update, upsert, delete or undelete in batches of up to 200 with configurable concurrency, then download an errors CSV.
- **Salesforce today:** sf data import bulk, upsert bulk, update bulk and delete bulk are GA on the command line. The research found no new first-party in-browser import tooling beyond the long-standing Data Import Wizard and Data Loader, and did not assess those two.
- **Added value in sfdt:** Quick paste-and-load for small corrections from any Salesforce page, including delete and undelete, with no client install.
- **Why this verdict:** A defer cannot be justified: the evidence does not cover Salesforce's own Data Import Wizard or Data Loader. Keep as is and do not extend until that comparison exists. The feature carries the same name as Salesforce's Setup tool, which will confuse users.
- **Judge confidence:** low · **Impact:** low · **Effort:** S · **Serves:** solo
- **Risk:** No confirmation or backup wording was found in the file, yet it can delete in bulk; the SOQL bulk delete has three gates.
- **Per surface:** Rename it (for example 'Paste Import') and give delete the same backup-then-confirm gate as soql-bulk-delete if it stays on by default.
- **sfdt evidence:** `extension/features/data-import.ts:133` (Operations are create, update, upsert, delete and undelete.); `extension/features/data-import.ts:480` (Batch size is capped at 200; line 484 caps concurrency at 10.); `extension/features/data-import.ts:374` (The view title is 'Data Import Wizard', the name of Salesforce's own Setup tool.)
- **Salesforce evidence:** sf-cli-054 [GA] Bulk API 2.0 import, upsert, update and delete commands are GA in the CLI.; browser-ext-04 [CommunityOSS] Inspector Reloaded 2.0 includes data import.

<a id="chrome-field-creator"></a>

## Chrome: bulk custom field creator: Keep

- **Family id:** `chrome-field-creator`
- **Covers (1: chrome 1):** `chrome:field-creator`
- **What it does:** Table-driven creation of many custom fields on an object through the Tooling API, with field-level security set per profile or permission set in the same pass.
- **Salesforce today:** Setup with Agentforce (GA May 2026) creates objects from a prompt but needs Agentforce and Data 360 enabled. sf schema generate field (GA) writes local source for one field. Salesforce's Claude Code plugin has custom object and field generation skills that work in source.
- **Added value in sfdt:** Many fields plus their field-level security in one pass, in the browser, with no Agentforce requirement.
- **Why this verdict:** The GA Salesforce routes are either gated on Agentforce and Data 360 or one field at a time in source, so this is not a clean defer. It does write metadata straight to the org outside source control, against the toolkit's deploy discipline. Keep, do not extend.
- **Judge confidence:** low · **Impact:** low · **Effort:** S · **Serves:** solo
- **Risk:** Direct org metadata writes on the browser session bypass source control and review; drift shows up on the next retrieve.
- **Per surface:** Not a full replacement by Salesforce for solo developers because Setup with Agentforce needs Agentforce and Data 360. See the source-export build idea.
- **sfdt evidence:** `extension/features/field-creator.ts:896` (Fields are created by POST to tooling/sobjects/CustomField.); `extension/features/field-creator.ts:820` (Field-level security is written by POST to sobjects/FieldPermissions per permission set.)
- **Salesforce evidence:** setup-admin-01 [GA] Setup with Agentforce GA 2026-05-26; requires Agentforce and Data 360 enabled.; installed: sf schema generate field [GA] Generates metadata source files for a new custom field on an object.; dx-mcp-skills-09 [GA] The official plugin bundles custom object, field and metadata generation skills.; browser-ext-04 [CommunityOSS] Inspector Reloaded 2.0 includes a Field Creator.

<a id="flow-api-name-generator"></a>

## Flow Builder API name generator: Keep

- **Family id:** `flow-api-name-generator`
- **Covers (3: chrome 1, flow-core 2):** `chrome:api-name-generator`, `flow-core:api-name`, `flow-core:api-name-defaults`
- **What it does:** In Flow Builder, generates element and resource API names from a label using a team naming pattern (Snake_Case, PascalCase or camelCase) and a per-element-type prefix table that can be imported and exported.
- **Salesforce today:** Winter '27 Flow Builder shows the element type and API name in a hover tooltip and adds an unused-resources filter (GA). Nothing in the evidence generates or enforces API names by convention.
- **Added value in sfdt:** Consistent, prefix-by-type Flow API names with a shareable prefix file: a naming-convention aid Flow Builder does not have.
- **Why this verdict:** Small, self-contained, with no Salesforce equivalent in the evidence and no API version to go stale. It depends on Flow Builder markup, so each Salesforce release needs a smoke check. It derives from the MIT SF Flow Utility Toolkit, with the notice in place.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** Flow Builder markup changes can break injection without any API error.
- **sfdt evidence:** `packages/flow-core/src/api-name.ts:11` (NamingPattern is Snake_Case, PascalCase or camelCase.); `packages/flow-core/src/api-name-defaults.ts:8` (PrefixEntry holds one prefix per element type and pattern.); `extension/features/api-name-generator.ts:1` (Derived from SF Flow Utility Toolkit, MIT, with a third-party notice.)
- **Salesforce evidence:** setup-admin-07 [GA] Winter '27 Flow Builder shows element type and API name in a hover tooltip.; browser-ext-06 [CommunityOSS] Winter '27 UI changes broke a DOM-dependent feature in a peer extension.

<a id="skills-data-scratch"></a>

## Agent skills: sf-data and sf-scratch-org: Thin-wrap

- **Family id:** `skills-data-scratch` (check id V16)
- **Covers (2: skill 2):** `skill:sf-data`, `skill:sf-scratch-org`
- **What it does:** Two agent skills of sf command recipes: SOQL writing, CSV and tree import and export, bulk upsert and delete, anonymous Apex data fixes; and scratch org create, push and pull, permission sets, seeding and delete.
- **Salesforce today:** Salesforce's salesforce-development plugin for Claude Code (v2.11.0, GA) bundles SOQL authoring, data manage, anonymous Apex, and scratch org and snapshot skills. Its hooks block raw sf data writes until its own skill runs. The sf-skills README warns that skills may be renamed or removed between releases.
- **Added value in sfdt:** Pointers to sfdt data sets, safety wording on confirming the org before deletes, and coverage for agents that cannot install the Salesforce plugin.
- **Why this verdict:** Generic sf recipes now duplicate Salesforce's own skills, and where both are installed Salesforce's skills-first hook will block this skill's raw data writes. Cut each skill down to the sfdt-specific layer plus a short raw-sf fallback. One old command name remains.
- **Corrected after checks:** Thin-wrap stands. Correction: both skills already route to sfdt commands (sfdt scratch create, delete, list and pool; sfdt data export and import), so the layer to keep is larger than the judge described.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** agents
- **Risk:** Salesforce's skills carry no stability guarantee, so the fallback recipes must stay correct for agents without the plugin.
- **Per surface:** Same treatment as skill-sf-deploy in deploy-core. skill:sf-data's bulk recipes are current; sfdt's own runner is the part that is broken (M1).
- **Deprecation path (corrected after checks):** Keep both skill names. In the next minor release shrink only the generic sf recipes, keep the existing sfdt routing, and point Claude Code users to Salesforce's plugin for raw sf recipes; keep a short raw-sf fallback for other agents.
- **sfdt evidence:** `skills/sf-data/SKILL.md:119` (Raw sf data delete bulk recipe, in the correct --file form.); `skills/sf-scratch-org/SKILL.md:38` (Generic sf org create scratch recipes with no sfdt-specific content.); `skills/sf-scratch-org/SKILL.md:185` (Uses the old spelling sf limits api display.)
- **Salesforce evidence:** dx-mcp-skills-09 [GA] Plugin bundles SOQL authoring, data manage, anonymous Apex, scratch org and snapshot skills.; dx-mcp-skills-15 [GA] Skills-first hook blocks raw sf data writes and anonymous Apex until the owning skill runs.; dx-mcp-skills-05 [GA] afv-skills 1.75.0; README warns skills may be renamed or removed, no stability guarantee.; sf-cli-060 [GA] limits api display was renamed sf org list limits; the old name is a deprecated alias.
- **Upgrade items:**
  - `U143` [stale, effort S] Replace sf limits api display with sf org list limits. (`skills/sf-scratch-org/SKILL.md:185`). Basis: B; sf-cli-060
  - `U144` [gap, effort S] Add sf data export bulk and snapshot-based scratch creation (--snapshot) to the fallback recipes. (`skills/sf-data/SKILL.md:119`). Basis: sf-cli-054; devops-14
  - `U145` [gap, effort S] State that where Salesforce's plugin is installed its skills own raw data writes, and route sfdt users to sfdt data commands. (`skills/sf-data/SKILL.md:119`). Basis: dx-mcp-skills-15
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. Plugin bundles SOQL, data-manage, anonymous Apex, scratch and snapshot skills; skills-first hook defaults to 'enforce' on Claude Code and blocks raw sf data writes. sf org list limits is the real name; old name is a deprecated alias.
  - Claim about sfdt code accurate? **partly**. Refs accurate, but sf-scratch-org also routes to sfdt (line 18: sfdt scratch create|delete|list plus pool), so it is not only generic recipes as the added-value line says. The sfdt layer to keep is larger than described.
  - Added-value argument holds? **holds**. Thin-wrap stands. Each skill's sfdt layer is one line today, but it routes to data sets and the scratch pool, which Salesforce lacks. Do not route deletes to sfdt data delete until M1 is fixed, and keep the confirm-the-org wording for agents that have no hook.

## Build ideas raised by this group's judge

The consolidated, ranked list is in [../build-ideas.md](../build-ideas.md).

- **Move the extension's Apex log parser into flow-core and add sfdt apex logs analyze plus an MCP tool returning call tree, SOQL and DML counts and limit usage.** Salesforce lists Web Console log analysis as coming soon, and its skills cover log debugging without an analyzer. The parser already exists and is pure, so agents and CI could use it. (serves: agents, solo, teams; depends on: GA; effort M; impact high; evidence: testing-debug-11, testing-debug-13, dx-mcp-skills-09, Certinia Apex Log Analyzer)
- **sfdt apex capture: start a trace, run a given command (test run, deploy, anonymous script), collect only the logs it produced, stop the trace, save them as artifacts.** The CLI now has trace create, list and delete but no command that ties a trace window to one action; CI failures would arrive with their logs attached. (serves: teams, agents; depends on: GA; effort M; impact medium; evidence: testing-debug-09, testing-debug-10, sf-cli-053)
- **sfdt scratch up: one command that creates the org (optionally from a snapshot), deploys source, assigns permission sets and loads a named data set.** Salesforce ships the separate steps and snapshots but no single recipe; sfdt already owns data sets and config, and the same routine is what a real pool needs. (serves: solo, teams, agents; depends on: GA; effort M; impact medium; evidence: devops-13, devops-14, sf-cli-057, sf-cli-059)
- **Optional SFDMU engine for data sets: run a declared multi-object migration with external-id matching between two orgs from the same data set folder.** Tree import is the CLI's only relational primitive and tops out in the low thousands; Data Mask & Seed has unclear licensing. SFDMU is maintained and listed in sf plugins discover. (serves: teams, solo; depends on: CommunityOSS; effort M; impact medium; evidence: oss-peers-19, sf-cli-057, sf-cli-066, devops-12, SFDMU)
- **Field creator source export: produce CustomField and permission set source files for download or a pull request, as an alternative to writing to the org.** Keeps the bulk-entry convenience while putting the change under source control, in line with Salesforce's own source-first field generation command and skills. (serves: teams, solo; depends on: GA; effort M; impact medium; evidence: installed: sf schema generate field, dx-mcp-skills-09)
- **Add record counts to sfdt soql search and describe output using sf org list sobject record-counts, so agents can judge table size before querying.** The command is GA and sfdt never calls it. Size is the missing input when an agent chooses filters and limits, and it complements the existing plan verb. (serves: agents, solo; depends on: GA; effort S; impact medium; evidence: sf-cli-060, mechanical findings section E)

## Not settled by the evidence

- Web Console feature depth: does its SOQL Builder offer SOSL, export, saved queries and a guarded bulk delete, can it run anonymous Apex in production, and can it trace other users? This decides whether any Chrome SOQL or Apex feature can later be deferred.
- When Web Console log analysis (via Certinia Apex Log Analyzer) ships and at what maturity; it is the trigger to re-judge the Chrome log analyzer.
- Exact semantics of sf apex trace create: whether --debug-level takes a name or an id, and the unit of --duration, before the wrapper switches to it.
- Salesforce's own Data Import Wizard and Data Loader were not assessed; needed before chrome:data-import can be judged for defer.
- Whether API Access Control blocks session-id bearer calls from browser extensions as official policy in Winter '27 (the official page was not retrievable), and whether Salesforce plans to bind or hide the sid cookie.
- Pub/Sub API versus CometD: no retirement announcement was found; confirm before investing in a second transport for sfdt events tail.
- Data Mask & Seed licence and edition requirements (not stated in the source), to say plainly whether it replaces sfdt data sets for teams.
- Licence terms of Certinia's Apex Log Analyzer and @certinia/apex-log-mcp, in case adopting them beats maintaining sfdt's own parser.
- First GA release and edition availability of scratch org snapshots, before the pool or scratch up is built on them.
