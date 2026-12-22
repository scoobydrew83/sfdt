# Verdicts: MCP server (59 tools), agent skills pack, AI command and prompt library

Part of the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md), December 2026. Salesforce evidence refs such as `devops-06` are claim ids in [../research/](../research/); `M1`-`M6` and letters `B`-`H` are in [../evidence/mechanical-findings.md](../evidence/mechanical-findings.md); "installed:" means the command or rule was read from the installed tool ([../evidence/](../evidence/)). Upgrade ids (`U001`) are listed in [../upgrade-backlog.md](../upgrade-backlog.md); defect ids (`D01`) in [../defect-checks.md](../defect-checks.md).

<a id="mcp-server-core"></a>

## MCP server runtime, result parking, logs and history: Upgrade

- **Family id:** `mcp-server-core`
- **Covers (6: cli 3, mcp 3):** `cli:mcp`, `cli:mcp start`, `cli:mcp cleanup`, `mcp:sfdt_get_parked_result`, `mcp:sfdt_logs`, `mcp:sfdt_history`
- **What it does:** Local stdio MCP server exposing 59 tools; each call spawns the sfdt CLI. Adds project-root binding, argument containment, confirmExecution gates, parking of oversized results, and readers for run logs and history.
- **Salesforce today:** The local Salesforce DX MCP server is Deprecated (end of life 2026-11-02). Salesforce points to sf-skills (shipping, but its README disclaims stability) and hosted MCP servers (GA; Enterprise Edition and above, admin-enabled, usage-based billing in production).
- **Added value in sfdt:** The only maintained local MCP path on CLI credentials after the DX MCP end of life; works on any edition with no hosted-MCP billing. Project binding and path containment defend against prompt-injected arguments.
- **Why this verdict:** No GA first-party local equivalent remains, so the server stays. It must change: a dead Salesforce MCP client default, a flat 59-tool catalog with no toolsets or read-only mode, confirmation the model grants itself, and stale docs.
- **Judge confidence:** high · **Impact:** high · **Effort:** M · **Serves:** agents, teams, solo
- **Risk:** Agents with org write access pass a gate that the model itself sets; a prompt-injected model can set it.
- **Per surface:** sfdt_logs and sfdt_history overlap as run-record readers; fold logs into history when toolsets land. SalesforceMcpClient only feeds GUI chat and is off by default.
- **sfdt evidence:** `src/lib/mcp-server.js:1990` (Every tool spawns node bin/sfdt.js with captured stdio.); `src/lib/mcp-server.js:1148` (Results pass through parkIfNeeded before returning.); `src/lib/mcp-client.js:26` (Client default spawns 'sf mcp start'; the installed CLI has no such command.); `src/templates/sfdt.config.json:69` (Config template ships the same default (mcp.enabled is false).); `src/lib/mcp-server.js:1351` (Comment: confirmExecution is enforced only in the handler; the model supplies it.); `src/lib/mcp-server.js:1121` (tools/list returns the whole static TOOLS array; no filtering.)
- **Salesforce evidence:** dx-mcp-skills-01 [Deprecated] @salesforce/mcp flagged deprecated on npm; last version 0.30.15.; dx-mcp-skills-02 [Deprecated] End of life 2026-11-02; repositories archived read-only.; dx-mcp-skills-18 [GA] Hosted Salesforce MCP Server; production needs usage-based billing and a registered agent.; platform-api-26 [GA] Hosted MCP servers GA for Enterprise Edition and above only.; dx-mcp-skills-19 [Beta] Headless 360 MCP Server retires 2027-03-08.; installed: @salesforce/cli 2.161.16 command list (no 'sf mcp' topic; only 'sf agent mcp', preview) [GA] Zero matches for an sf mcp start command.; dx-mcp-skills-13 [GA] Salesforce's production deploy gate needs a phrase typed by the user.; oss-peers-15 [Deprecated] DX MCP (now deprecated) grouped its 60-plus tools into selectable toolsets.
- **Upgrade items:**
  - `U153` / `D34` [broken, effort S] Remove SalesforceMcpClient and the mcp.salesforce.* config, or rebuild DevOps context on sf devops JSON. Default 'sf mcp start' does not exist and its tool-name patterns match no current Salesforce server. (`src/lib/mcp-client.js:26`). Basis: installed CLI 2.161.16; dx-mcp-skills-01; dx-mcp-skills-19; devops-04. Check: Confirmed with correction (checked by hand)
  - `U154` [gap, effort M] Add toolsets and a read-only mode so a client can load a subset of the 59 tools and exclude every mutating tool. (`src/lib/mcp-server.js:1121`). Basis: oss-peers-15; dx-mcp-skills-20; dx-mcp-skills-22
  - `U155` [gap, effort M] Declare read-only and destructive annotations on every tool, and for production orgs require confirmation from the human through the client instead of a model-set boolean. (`src/lib/mcp-server.js:1351`). Basis: dx-mcp-skills-13
  - `U156` [gap, effort S] Split tools that mix read and write by argument (sfdt_deploy dryRun duplicates sfdt_validate; apex_trace list; scratch_pool status) so each tool is either read-only or mutating. (`src/lib/mcp-server.js:1836`). Basis: dx-mcp-skills-22 (Salesforce scopes reads, mutations and deletes into separate servers)
  - `U157` [stale, effort S] Correct docs/MCP.md: it says the SDK is pinned at ~1.29.0 while package.json pins ~1.32.1; re-check the client setup examples against current agent clients. (`docs/MCP.md:511`). Basis: package.json:101

<a id="mcp-deploy-release-tools"></a>

## MCP deploy, validate, rollback and release tools: Upgrade

- **Family id:** `mcp-deploy-release-tools`
- **Covers (8: mcp 8):** `mcp:sfdt_preflight`, `mcp:sfdt_manifest_from_git`, `mcp:sfdt_validate`, `mcp:sfdt_deploy`, `mcp:sfdt_quick_deploy`, `mcp:sfdt_rollback`, `mcp:sfdt_retrofit`, `mcp:sfdt_release`
- **What it does:** Agent entry points for preflight checks, git-diff manifests, validation, manifest or smart-delta deploys, quick deploy, snapshot rollback, org-to-org retrofit and release builds. Mutating calls need confirmExecution; manifest paths are contained to the project.
- **Salesforce today:** The Salesforce Development plugin (shipping, no beta label) has deploy and retrieve skills, including production validate then quick deploy and destructive deploys, plus a hook that blocks production deploys until the user types a confirmation phrase. No delta-deploy skill was found. DX MCP deploy tools are Deprecated.
- **Added value in sfdt:** Git-delta deploy with test selection, preflight, snapshot rollback and retrofit, callable from any MCP client rather than only Claude Code or Codex with POSIX hooks.
- **Why this verdict:** The commands themselves are judged in deploy-core and release-ci; this surface is the only agent route to delta deploy and rollback. Its production gate is weaker than Salesforce's hook, and most of these tools return raw stdout.
- **Judge confidence:** medium · **Impact:** high · **Effort:** M · **Serves:** agents, teams
- **Risk:** An agent can deploy to production on its own confirmation; Salesforce's own plugin does not allow that.
- **Per surface:** Follow the deploy-core and release-ci verdicts for the commands. Hand-written metadata type lists (mechanical finding G) affect manifest_from_git.
- **sfdt evidence:** `src/lib/mcp-server.js:1836` (A real deploy requires confirmExecution, a boolean the model supplies.); `src/lib/mcp-server.js:1842` (Smart mode calls deploy --smart --agent with delta refs.); `src/lib/mcp-server.js:1863` (Deploy returns raw exitCode, stdout and stderr.); `src/lib/mcp-server.js:140` (testLevel enum offers RunRelevantTests with no Beta note.); `src/lib/mcp-server.js:1927` (Retrofit is gated even without execute because it commits to the checkout.)
- **Salesforce evidence:** dx-mcp-skills-09 [GA] Plugin skills cover deploy, retrieve, validate then quick deploy; no delta-deploy skill seen.; dx-mcp-skills-13 [GA] Production deploy needs a user-typed phrase; covers one deploy, expires in ten minutes.; sf-cli-032 [Beta] RunRelevantTests test level is still Beta.; dx-mcp-skills-01 [Deprecated] DX MCP server, including its deploy tools, is deprecated.
- **Upgrade items:**
  - `U158` [gap, effort M] For production targets require a human confirmation that names the org alias (client prompt or typed phrase), not only confirmExecution. (`src/lib/mcp-server.js:1836`). Basis: dx-mcp-skills-13
  - `U159` [gap, effort M] Return the CLI JSON envelope from deploy, validate, quick deploy, preflight, manifest and release instead of raw stdout and stderr. (`src/lib/mcp-server.js:1863`). Basis: agent fit: sibling tools already parse --json output
  - `U160` [stale, effort S] Mark RunRelevantTests as Beta in the testLevel description. (`src/lib/mcp-server.js:140`). Basis: sf-cli-032; devops-06

<a id="mcp-metadata-intelligence-tools"></a>

## MCP metadata inventory, drift, impact and package tools: Keep

- **Family id:** `mcp-metadata-intelligence-tools`
- **Covers (11: mcp 11):** `mcp:sfdt_drift`, `mcp:sfdt_compare`, `mcp:sfdt_scan`, `mcp:sfdt_dependencies`, `mcp:sfdt_field_impact`, `mcp:sfdt_field_usage`, `mcp:sfdt_packages_list`, `mcp:sfdt_packages_compare`, `mcp:sfdt_packages_note`, `mcp:sfdt_api_versions`, `mcp:sfdt_docs`
- **What it does:** Analysis tools: local-versus-org drift, two-org compare, full metadata inventory, component dependencies, field write-impact, whole-object field-usage sweep, installed-package list and compare, API-version audit and MkDocs generation.
- **Salesforce today:** afv-skills dx-org-analyze gives a two-org drift score and inventory as agent guidance (GA). Metadata Grounding MCP is GA but needs Data 360, Salesforce Catalog and billing; Metadata API Context MCP is Beta. Setup's Where is this used works one field at a time (GA).
- **Added value in sfdt:** Deterministic JSON on CLI credentials: confirmed-versus-possible field writers, batched field-usage sweeps, cross-org package version compare with committed annotations, and API-version distributions. No Data 360 or hosted MCP needed.
- **Why this verdict:** Salesforce's equivalents are prompt guidance, licence-gated, Beta, or one-record-at-a-time UI. These tools give agents bulk, structured answers on any edition. Nothing stale was found on the MCP surface itself.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** agents, teams, solo
- **Risk:** sfdt_docs writes files into the repo without a confirmation gate.
- **Per surface:** Command-level currency (hand-written metadata type lists, fallback API literals) is judged in deploy-core and org-health.
- **sfdt evidence:** `src/lib/mcp-server.js:1317` (field impact and usage shell to sfdt field with --json.); `src/lib/mcp-server.js:416` (packages_list description states update status is human-recorded, never API-checked.); `src/lib/mcp-server.js:1382` (packages_note is gated because it writes a committed file.); `src/lib/mcp-server.js:1748` (compare reads compare-latest.json after the CLI run.)
- **Salesforce evidence:** dx-mcp-skills-10 [GA] dx-org-analyze skill: drift score and inventory; guidance driving existing tools.; dx-mcp-skills-24 [GA] Metadata Grounding MCP needs Data 360, Catalog and usage-based billing.; platform-api-14 [Beta] Metadata API Context MCP server is Beta.; setup-admin-19 [GA] Where is this used: one field at a time, no bulk export (weak evidence).

<a id="mcp-org-health-reporting"></a>

## MCP org audit, monitor, notify and PR comment tools: Upgrade

- **Family id:** `mcp-org-health-reporting`
- **Covers (4: mcp 4):** `mcp:sfdt_audit`, `mcp:sfdt_monitor`, `mcp:sfdt_notify`, `mcp:sfdt_pr_comment`
- **What it does:** Runs read-only org health and monitoring checks as JSON, then pushes the latest snapshot to chat, email or webhook channels or to a pull-request comment.
- **Salesforce today:** Security Center Essentials (GA, free dashboard, 30-day retention) and Scale Center (GA) are Setup UI only. Salesforce Optimizer is Retired. The research found no first-party CLI command, skill or MCP tool that produces org-health snapshots for agents.
- **Added value in sfdt:** A scriptable check suite (audit trail, licences, MFA, unused Apex, limits, job failures) whose snapshots agents can post to pull requests and to Slack, Teams, Google Chat, email or webhooks.
- **Why this verdict:** No GA first-party agent-callable equivalent. One change is needed: notify sends org data to external channels with no confirmation, while the PR comment tool is gated for the same reason.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, agents
- **Risk:** Ungated notify lets a prompt-injected agent broadcast org health data to every configured channel.
- **Per surface:** The checks themselves and their Salesforce currency are judged in org-health.
- **sfdt evidence:** `src/lib/mcp-server.js:1911` (notify handler has no confirmExecution check and returns raw stdout.); `src/lib/mcp-server.js:1943` (pr_comment is gated: it publishes an org snapshot under the user's identity.); `src/lib/mcp-server.js:1895` (audit runs sfdt audit <check> --json.)
- **Salesforce evidence:** code-quality-21 [GA] Security Center Essentials: free dashboard, 30-day retention.; setup-admin-12 [GA] Scale Center is GA across major editions; UI insights.; setup-admin-16 [Retired] Salesforce Optimizer retired in Winter '26.
- **Upgrade items:**
  - `U161` [gap, effort S] Gate sfdt_notify with confirmExecution, matching sfdt_pr_comment, and return parsed JSON; it sends org snapshots to external channels. (`src/lib/mcp-server.js:1911`). Basis: same disclosure risk the code already gates at mcp-server.js:1943

<a id="mcp-permissions-automation-ledger"></a>

## MCP permissions, automation switch and undo ledger tools: Keep

- **Family id:** `mcp-permissions-automation-ledger`
- **Covers (8: mcp 8):** `mcp:sfdt_permissions_matrix`, `mcp:sfdt_permissions_drift`, `mcp:sfdt_permissions_grant`, `mcp:sfdt_permissions_fix`, `mcp:sfdt_automation_list`, `mcp:sfdt_automation_set`, `mcp:sfdt_ledger_list`, `mcp:sfdt_ledger_undo`
- **What it does:** Shows what profiles and permission sets grant on an object, compares org grants with repo source, grants or fixes field access on permission sets, switches automation on or off, and lists or undoes recorded org changes.
- **Salesforce today:** Field Access Summary and Object Access Summary (GA) are Setup UI views. sf-skills has permission-set authoring skills (GA guidance). The hosted Salesforce MCP Server can run DML under admin controls (GA; billed in production). No first-party repo-versus-org permission drift, automation switch or undo ledger was found.
- **Added value in sfdt:** Repo-driven permission drift and bulk fix, permission-set-only grants with flag-injection validation, automation switches with prior state recorded, and a ledger whose undo appends compensating entries.
- **Why this verdict:** A distinct capability with no GA first-party counterpart for agents. Writes are gated, most support dry-run and a production flag, and recorded changes can be undone through the ledger.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, agents, solo
- **Risk:** Org-wide behaviour changes rest on a model-set boolean; see the server-level confirmation upgrade.
- **Per surface:** Runner-level Salesforce currency (Tooling and Metadata API calls) is judged with the owning CLI commands.
- **sfdt evidence:** `src/lib/mcp-server.js:1053` (Field names validated against a strict regex before reaching child argv.); `src/lib/mcp-server.js:1436` (Fields passed after a -- terminator to block flag injection.); `src/lib/mcp-server.js:1414` (automation_set refuses without confirmExecution.); `src/lib/mcp-server.js:1464` (ledger undo runs with --yes only after confirmExecution.)
- **Salesforce evidence:** setup-admin-10 [GA] Field Access Summary in Object Manager; UI only.; dx-mcp-skills-09 [GA] Plugin has permission-set skills; guidance wrapping the sf CLI.; dx-mcp-skills-20 [GA] Hosted Dispatch tools run DML; admins can disable or require user approval; metered.

<a id="mcp-events-tools"></a>

## MCP platform event list, tail and publish tools: Upgrade

- **Family id:** `mcp-events-tools`
- **Covers (3: mcp 3):** `mcp:sfdt_events_list`, `mcp:sfdt_events_tail`, `mcp:sfdt_events_publish`
- **What it does:** Lists subscribable channels (platform events, custom channels, Change Data Capture), tails a channel for a bounded time with optional expected-field matching, and publishes one event behind a confirmation gate.
- **Salesforce today:** The installed CLI has no command to subscribe to or publish platform events; sf schema generate platformevent (GA) only scaffolds source. Since CLI 2.136.8 sf org display redacts access tokens, permanently from 2.156.8 (GA); tokens now come from sf org auth show-access-token.
- **Added value in sfdt:** A bounded, assertion-capable event tail and a gated publish that let agents verify event-driven automation end to end. Nothing first-party does this from a terminal.
- **Why this verdict:** Worth keeping, but tail is broken on every current CLI: it sends the redaction text from sf org display as its bearer token. Fix the token source and the 62.0 fallback; list and publish do not use that path.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** agents, solo, teams
- **Risk:** Until fixed, agents get authentication failures that look like org or permission problems.
- **Per surface:** The same fix repairs the CLI command and every other surface of events tail; coordinate with the group that owns cli:events.
- **sfdt evidence:** `src/lib/org-session.js:144` (accessToken is read from the sf org display result.); `src/lib/org-session.js:159` (API version falls back to the literal 62.0.); `src/lib/events-runner.js:208` (tailEvents is the only caller of getOrgSession.); `src/lib/mcp-server.js:1338` (events_tail shells to sfdt events tail with timeout, max and expect.); `src/lib/mcp-server.js:1353` (events_publish refuses without confirmExecution.)
- **Salesforce evidence:** sf-cli-012 [GA] Tokens redacted in org display since 2.136.8; override removed in 2.156.8.; installed: sf org auth show-access-token [GA] Replacement command that returns the access token.; platform-api-11 [GA] org display and org list no longer print access tokens.; installed: sf schema generate platformevent [GA] Only event-related command in CLI 2.161.16; generates source, no subscribe or publish.
- **Upgrade items:**
  - `U162` / `D35` [broken, effort S] Obtain the session token from sf org auth show-access-token --json; sf org display now returns redaction text, so the CometD handshake cannot authenticate. (`src/lib/org-session.js:144`). Basis: M6; sf-cli-012. Check: Confirmed (checked by hand)
  - `U163` [stale, effort S] Replace the 62.0 API fallback with the version the org reports or the registry maximum (68). (`src/lib/org-session.js:159`). Basis: mechanical finding F

<a id="mcp-soql-tools"></a>

## MCP SOQL search, describe, validate, plan and query tools: Keep

- **Family id:** `mcp-soql-tools`
- **Covers (5: mcp 5):** `mcp:sfdt_soql_search`, `mcp:sfdt_soql_describe`, `mcp:sfdt_soql_validate`, `mcp:sfdt_soql_plan`, `mcp:sfdt_soql_query`
- **What it does:** Schema search by name, sObject describe, SOQL validation without execution (static checks plus a LIMIT 0 round-trip), query-plan fetch through the REST explain endpoint, and bounded SELECT execution with truncation metadata.
- **Salesforce today:** sf data query, sf sobject describe, sf sobject list and sf api request rest are GA. Hosted SObject Reads MCP is GA but limited to Enterprise Edition and above, admin-enabled, with usage-based billing in production. sf-skills has SOQL authoring guidance. DX MCP run_soql_query is Deprecated.
- **Added value in sfdt:** A row bound that is always enforced, validation and query plans without running the query, and schema search: a complete write, check, run loop for agents on CLI credentials.
- **Why this verdict:** The CLI primitives exist, but nothing first-party bundles bounded execution, validation and plans for agents outside licence-gated hosted servers. Solo developers on smaller editions have no hosted alternative.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** agents, solo
- **Risk:** Query results can carry personal data into agent context; the bound limits size, not sensitivity.
- **Per surface:** The 64.0 plan fallback (mechanical finding F) is a one-line fix owned by the data-dev soql verdict.
- **sfdt evidence:** `src/lib/mcp-server.js:958` (soql_query description: row bound enforced, never unbounded.); `src/lib/mcp-server.js:1727` (Query runs through sfdt soql query --json with a limit.); `src/lib/soql-runner.js:35` (Query-plan fallback API version is the literal 64.0.)
- **Salesforce evidence:** dx-mcp-skills-22 [GA] Hosted SObject servers; admin must enable; production needs billing.; platform-api-26 [GA] Hosted MCP servers limited to Enterprise Edition and above.; sf-cli-013 [GA] sf api request rest is GA since CLI 2.148.3.; installed: sf sobject describe [GA] Describe and list commands present with no beta marker.; oss-peers-15 [Deprecated] DX MCP run_soql_query belongs to the deprecated server.

<a id="mcp-record-data-tools"></a>

## MCP record get, edit, clone and data set tools: Upgrade

- **Family id:** `mcp-record-data-tools`
- **Covers (7: mcp 7):** `mcp:sfdt_record_get`, `mcp:sfdt_record_edit`, `mcp:sfdt_record_clone`, `mcp:sfdt_data_export`, `mcp:sfdt_data_import`, `mcp:sfdt_data_load`, `mcp:sfdt_data_delete`
- **What it does:** Reads one record with per-field editability, edits or clones it, and exports, imports, bulk-loads or bulk-deletes named data sets. Writes need confirmExecution; set names are validated before reaching the CLI.
- **Salesforce today:** sf data get, create and update record, tree export and import, and the Bulk API 2.0 commands are GA. Hosted SObject All, Mutations and Deletes MCP servers are GA but Enterprise Edition and above, admin-enabled and billed in production. sf-skills adds data-management guidance.
- **Added value in sfdt:** Local refusal of non-editable fields with the reason, clone from createable fields, and named committed data sets with a production flag, on any edition with CLI credentials.
- **Why this verdict:** Keep the editability and data-set layer. data_delete is broken: it passes --query to sf data delete bulk, which accepts only --file, so every delete fails closed.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** agents, solo, teams
- **Risk:** Once fixed, bulk delete from an agent becomes real; keep the production flag and the gate.
- **Per surface:** data-dev owns the command verdicts. Hosted SObject servers are an alternative only for Enterprise orgs that accept usage billing.
- **sfdt evidence:** `src/lib/data-runner.js:173` (Calls sf data delete bulk with --query, a flag that does not exist.); `src/lib/mcp-server.js:1615` (Set name asserted before it becomes a child argv element.); `src/lib/mcp-server.js:1527` (record_get shells to sfdt record get --json.); `src/lib/mcp-server.js:688` (record_edit tool definition; refuses non-editable fields locally.)
- **Salesforce evidence:** installed: sf data delete bulk [GA] Flags: --file --sobject --wait --line-ending --hard-delete; no --query.; installed: sf data export bulk [GA] Exports by --query to a file that delete bulk can consume.; sf-cli-054 [GA] Complete Bulk API 2.0 command family in plugin-data.; dx-mcp-skills-22 [GA] Hosted SObject servers; admin enablement; billing in production.
- **Upgrade items:**
  - `U164` / `D36` [broken, effort S] Make data delete export matching Ids with sf data export bulk --query to CSV, then call sf data delete bulk --file. (`src/lib/data-runner.js:173`). Basis: M1. Check: Confirmed (checked by hand)

<a id="mcp-apex-debug-tools"></a>

## MCP Apex logs, trace flags and anonymous Apex tools: Thin-wrap

- **Family id:** `mcp-apex-debug-tools` (check id V19)
- **Covers (3: mcp 3):** `mcp:sfdt_apex_logs`, `mcp:sfdt_apex_trace`, `mcp:sfdt_apex_run`
- **What it does:** Lists or fetches Apex debug logs, starts, stops or lists user trace flags, and runs anonymous Apex from a contained project file or inline code. Org writes need confirmExecution.
- **Salesforce today:** sf apex trace create, list and delete are GA since CLI 2.153.5 but need an existing DebugLevel. sf apex list log, get log, tail log and run are GA; run accepts --debug-level. sf-skills ships anonymous Apex and log-debugging skills (GA guidance).
- **Added value in sfdt:** Creates an sfdt-owned DebugLevel on demand (the CLI will not), proves anonymous Apex files sit inside the project before sf opens them, and gates org writes.
- **Why this verdict:** Logs and run already call sf. Trace flags are hand-built with sf data create record on the Tooling API although Salesforce now ships them at GA. Call sf apex trace and keep the DebugLevel bootstrap, path containment and gates.
- **Corrected after checks:** Thin-wrap stands with the same guard as the CLI trace commands: sf apex trace is only in CLI 2.153.5 and later, and agents rely on the expiry fields the Salesforce command does not return.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** agents, solo
- **Risk:** sf apex trace needs CLI 2.153.5 or later; keep the Tooling path as a fallback for older CLIs.
- **Per surface:** This verdict covers the agent surface; the group that owns cli:apex decides the command itself.
- **Deprecation path:** No tool is removed. Switch the trace transport only behind a command-availability check with the Tooling write as fallback, and keep startDate and expirationDate in the tool result.
- **sfdt evidence:** `src/lib/apex-runner.js:166` (TraceFlag created via sf data create record --use-tooling-api.); `src/lib/apex-runner.js:134` (DebugLevel created on demand the same way.); `src/lib/apex-runner.js:258` (Log listing already uses sf apex list log.); `src/lib/mcp-server.js:1658` (Apex file path resolved inside the project before it is handed to sf.)
- **Salesforce evidence:** sf-cli-009 [GA] sf apex trace create, delete, list in core plugin-apex; needs an existing DebugLevel.; installed: sf apex trace create [GA] Flags: --traced-entity-id --debug-level --log-type --duration.; sf-cli-011 [GA] sf apex run accepts --debug-level and --category-level.; dx-mcp-skills-09 [GA] Plugin skills cover anonymous Apex run and log debugging.
- **Upgrade items:**
  - `U165` [stale, effort S] Replace Tooling record writes for TraceFlag with sf apex trace create, list and delete; keep ensureDebugLevel. (`src/lib/apex-runner.js:166`). Basis: sf-cli-009
  - `U166` [gap, effort S] Expose sf apex run --debug-level through sfdt_apex_run so agents get the log together with the result. (`src/lib/apex-runner.js:374`). Basis: sf-cli-011
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. Same Salesforce facts as V14: sf apex trace create/list/delete GA and needing an existing DebugLevel, sf apex run --debug-level GA. The skills (platform-apex-logs-debug, anonymous Apex) exist but carry the library's no-stability warning.
  - Claim about sfdt code accurate? **holds**. All four refs accurate; MCP tools only shell to sfdt apex, so the fix is the same apex-runner.js change as V14. sfdt_apex_trace start/stop already require confirmExecution; path containment at 1658 is real.
  - Added-value argument holds? **partly**. Thin-wrap fits; the gates, path containment and DebugLevel bootstrap are the value, and with Salesforce's DX MCP server at end of life these tools have no first-party MCP equivalent. The trace swap shares V14's flaw: sf apex trace is ten weeks old and sfdt sets no sf floor.

<a id="mcp-scratch-tools"></a>

## MCP scratch org create, delete and pool tools: Keep

- **Family id:** `mcp-scratch-tools`
- **Covers (3: mcp 3):** `mcp:sfdt_scratch_create`, `mcp:sfdt_scratch_delete`, `mcp:sfdt_scratch_pool`
- **What it does:** Creates a scratch org from the configured definition file, deletes one by alias, and reports or tops up a pool tracked in .sfdt/scratch-pool.json. Creation, deletion and pool fill need confirmExecution.
- **Salesforce today:** sf org create scratch and delete scratch are GA, with --snapshot and --source-org options; scratch org snapshots are GA. sf-skills has scratch org and snapshot skills (guidance). The research found no first-party scratch pool; the community sfp edition, an open-source pooling option, was Retired in May 2026.
- **Added value in sfdt:** A pre-warmed pool that agents can check and fill, plus gated create and delete, in a thin layer over sf org create scratch.
- **Why this verdict:** Create and delete already call GA commands; the pool is the added layer, with no first-party equivalent found and the main open-source one retired. Nothing stale; the tool passes only alias and days, not snapshots.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** teams, agents
- **Risk:** Pool fill consumes Dev Hub scratch allocations on an agent request.
- **Per surface:** Snapshot-backed pool fill (devops-13, devops-14) is a small follow-up for the group that owns cli:scratch.
- **sfdt evidence:** `src/lib/scratch-pool.js:9` (Wrapper over sf org create, delete and list scratch plus a pool file.); `src/lib/scratch-pool.js:21` (Create argv carries definition file, alias and duration only.); `src/lib/mcp-server.js:1517` (Pool fill requires confirmExecution; status is read-only.)
- **Salesforce evidence:** devops-14 [GA] sf org create scratch supports --snapshot, --source-org and --release.; devops-13 [GA] Scratch org snapshots; expire after 90 days.; oss-peers-18 [Retired] sfp community edition archived in May 2026.; dx-mcp-skills-09 [GA] Plugin skills cover scratch orgs and snapshots as guidance.

<a id="mcp-test-quality-tools"></a>

## MCP Apex test, coverage, quality and Flow scan tools: Upgrade

- **Family id:** `mcp-test-quality-tools`
- **Covers (4: mcp 4):** `mcp:sfdt_test`, `mcp:sfdt_coverage`, `mcp:sfdt_quality`, `mcp:sfdt_flow_scan`
- **What it does:** Runs Apex tests through the sfdt runner, reports org-wide and per-class coverage, analyses test quality with stub and fix-plan generation or ApexGuru, and scans active org Flows with flow-core rules.
- **Salesforce today:** afv-skills platform-apex-test-run covers test runs, coverage and fix loops as guidance, with no history (GA). dx-code-analyzer-run drives PMD, the 15-rule Flow engine and ApexGuru (GA). Code Analyzer MCP tools are no longer supported since June 2026 (Deprecated).
- **Added value in sfdt:** Coverage and Flow findings as structured JSON, test-quality analysis with stub and fix-plan output, and results recorded in run history that agents can trend.
- **Why this verdict:** Useful because Salesforce replaced callable tools with prompt guidance. sfdt_test is the weak spot: no org argument, no JSON, raw stdout only. Whether Flow scan and ApexGuru become thin wraps of Code Analyzer is for test-quality to settle.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** agents, teams
- **Risk:** Agents parsing free-text test output can misread failures; long test runs may exceed client tool timeouts.
- **Per surface:** Mirror the test-quality verdicts for flow scan and the ApexGuru option; if those become Code Analyzer wraps, these tools follow.
- **sfdt evidence:** `src/lib/mcp-server.js:1676` (sfdt_test runs sfdt test without --json or an org argument.); `src/lib/mcp-server.js:1681` (Returns raw exitCode, stdout and stderr.); `src/lib/mcp-server.js:1758` (quality forwards --apexguru to the CLI.); `src/lib/mcp-server.js:1477` (flow_scan shells to sfdt flow scan --json.)
- **Salesforce evidence:** dx-mcp-skills-12 [GA] Apex test skill: guidance only, no dashboards or history.; dx-mcp-skills-10 [GA] dx-code-analyzer-run covers PMD, Flow, SFGE and ApexGuru.; code-quality-12 [Deprecated] Code Analyzer MCP tools unsupported since June 2026.; code-quality-09 [GA] ApexGuru runs natively through sf code-analyzer run.
- **Upgrade items:**
  - `U167` [gap, effort M] Give sfdt_test an org argument and structured output (pass and fail counts, failures, coverage) instead of raw stdout. (`src/lib/mcp-server.js:1676`). Basis: dx-mcp-skills-12 (test-fix loops need parseable failures)

<a id="ai-prompt-command"></a>

## sfdt ai prompt command: Keep

- **Family id:** `ai-prompt-command`
- **Covers (2: cli 2):** `cli:ai`, `cli:ai prompt`
- **What it does:** Sends one free-form prompt to the configured AI provider (Claude, Gemini or Codex CLI, or any OpenAI-compatible HTTP endpoint) and prints the answer. Also offered in the VS Code command palette.
- **Salesforce today:** Agentforce Vibes 2.0 is GA as a VS Code extension and cloud IDE with Salesforce-supplied Claude and GPT models, skills and MCP. Developer Edition gets a capped allocation; production licensing was not confirmed. No Salesforce CLI command runs a prompt against a model the user chooses.
- **Added value in sfdt:** Bring-your-own model, including local endpoints, with secret redaction before sending. It adds no Salesforce or project context.
- **Why this verdict:** A 28-line passthrough to the shared provider layer. Nothing in it can go stale against Salesforce and it costs nothing to keep, but it is not a product feature. Do not invest unless it gains project context.
- **Judge confidence:** low · **Impact:** low · **Effort:** S · **Serves:** solo
- **Risk:** Users may expect org-aware answers; the command sends only their text.
- **Per surface:** The provider library behind it also serves explain, review, docs and GUI chat, which other groups judge.
- **sfdt evidence:** `src/commands/ai.js:24` (Forwards the text straight to runAiPrompt; no context added.); `src/lib/ai.js:650` (Prompt is redacted before it is sent.); `src/lib/ai.js:188` (HTTP provider targets any OpenAI-compatible endpoint, for example Ollama.); `vscode/src/lib/commands.ts:198` (VS Code palette entry AI Prompt calls ai prompt.)
- **Salesforce evidence:** vscode-ide-12 [GA] Agentforce Vibes 2.0 GA; release page does not state licensing.; vscode-ide-14 [GA] Developer Edition allocation capped; production use paid per unverified snippet.

<a id="flow-prompt-library"></a>

## Flow AI prompt library (flow-core): Keep

- **Family id:** `flow-prompt-library`
- **Covers (2: flow-core 2):** `flow-core:default-prompts`, `flow-core:prompts`
- **What it does:** Five built-in Flow prompts (summarise, describe elements, draw.io diagram, improvements, test scenarios) plus a custom prompt library with categories, enable and disable, validation, and import with skip, overwrite or copy. Used by the Chrome extension Flow assistant.
- **Salesforce today:** Agentforce for Flow builds and modifies flows conversationally; it is reported GA since Spring 26 on weak evidence and said to need Data 360 and Einstein generative AI. Agentforce for Flow Headless test generation has no stated maturity. Flow Version Comparison is GA.
- **Added value in sfdt:** Flow documentation, diagram and test-plan prompts that run on a model the user chooses, with no Agentforce or Data 360, and a prompt set a team can share.
- **Why this verdict:** Salesforce Flow AI is licence-gated and aimed at building flows, not at documenting existing ones with a chosen model. The library is model-agnostic text with no API coupling, so nothing is stale.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** Flow metadata goes to whichever model the user configured; data handling is a user decision.
- **Per surface:** The Chrome extension feature that consumes the library is judged in browser-platform.
- **sfdt evidence:** `packages/flow-core/src/default-prompts.ts:29` (Frozen list of five default templates for the flow-canvas context.); `packages/flow-core/src/default-prompts.ts:237` (test-scenarios prompt produces a prose test plan.); `packages/flow-core/src/prompts.ts:213` (PromptLibrary class: storage, defaults, custom prompts.); `packages/flow-core/src/prompts.ts:68` (Import conflict modes: skip, overwrite, copy.); `extension/features/ai-assistant.ts:75` (Chrome extension Flow assistant instantiates PromptLibrary on chrome storage.)
- **Salesforce evidence:** setup-admin-18 [GA] Agentforce for Flow reported GA; needs Data 360; search-snippet evidence only.; setup-admin-06 [GA] Flow Version Comparison and edit history in Flow Builder.; oss-peers-04 [CommunityOSS] sfdx-hardis flow2markdown with diagrams and AI summaries.; browser-ext-05 [CommunityOSS] Inspector Reloaded flow description depends on the org having Agentforce.

<a id="skills-export-and-sfdt-skill"></a>

## Skills export command and the sfdt-cli skill: Upgrade

- **Family id:** `skills-export-and-sfdt-skill`
- **Covers (3: cli 2, skill 1):** `cli:skills`, `cli:skills export`, `skill:sfdt-cli`
- **What it does:** Exports the bundled skills as an npx-skills pack (manifest plus folders), as .claude/skills folders, or flattened into Cursor, Windsurf and Codex rules files. The sfdt-cli skill teaches agents the sfdt commands, config and environment variables.
- **Salesforce today:** Salesforce ships sf-skills: @salesforce/afv-skills 1.75.0 with 275 skills, and the salesforce-development Claude Code plugin 2.11.0 (no beta label; Codex support Beta), installed through npx skills or a plugin marketplace. The README warns skills may be renamed or removed.
- **Added value in sfdt:** The sfdt-cli skill documents sfdt itself, which Salesforce will never cover. The pack target writes the manifest schema sf-skills uses and feeds the sfdt-skills mirror.
- **Why this verdict:** Keep the sfdt-cli skill and the pack and Claude folder targets. The single-file rules targets flatten skills and write legacy files; distribution should follow the plugin and skills-folder route Salesforce now uses.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** agents, solo
- **Risk:** Current rules-file conventions for Cursor, Windsurf and Codex were not covered by the research; confirm before rewriting targets.
- **Per surface:** The other nine bundled skills (sf-deploy, sf-test and so on) are judged in their own groups, including mechanical findings M3 to M5.
- **sfdt evidence:** `src/commands/skills.js:63` (Pack target emits the skills manifest schema used by sf-skills.); `src/commands/skills.js:231` (Cursor target writes one flattened .cursorrules file.); `src/commands/skills.js:239` (Codex target writes .codexrules.); `src/commands/skills.js:256` (Claude target also writes legacy .clauderules and .claudecode.json.); `skills/sfdt-cli/SKILL.md:76` (Lists sfdt data delete (broken per M1) and the shorthand sf data tree.)
- **Salesforce evidence:** dx-mcp-skills-05 [GA] afv-skills 1.75.0, 275 skills; README warns of renames and removals.; dx-mcp-skills-08 [GA] salesforce-development Claude Code plugin 2.11.0; Codex support beta.; dx-mcp-skills-07 [GA] Marketplace manifest installable with /plugin marketplace add.; oss-peers-03 [CommunityOSS] sfdx-hardis reaches agents through an --agent flag and AGENTS.md.
- **Upgrade items:**
  - `U168` [stale, effort M] Replace the flattened .cursorrules, .windsurfrules and .codexrules targets with per-skill folders or AGENTS.md, and drop .clauderules and .claudecode.json. (`src/commands/skills.js:231`). Basis: dx-mcp-skills-08; oss-peers-03
  - `U169` [stale, effort S] In the sfdt-cli skill name sf data export tree and sf data import tree, and stop advertising data delete until M1 is fixed. (`skills/sfdt-cli/SKILL.md:76`). Basis: M1; sf-cli-057

## Build ideas raised by this group's judge

The consolidated, ranked list is in [../build-ideas.md](../build-ideas.md).

- **Publish sfdt as a Claude Code and Codex plugin: a marketplace manifest bundling the skills, the MCP server entry and a production-deploy confirmation hook.** Salesforce now distributes its own agent tooling this way and gates production deploys with a hook; sfdt users currently wire skills and MCP by hand. (serves: agents, solo; depends on: GA; effort M; impact high; evidence: dx-mcp-skills-07, dx-mcp-skills-08, dx-mcp-skills-13)
- **Add MCP tools for Agentforce agent work: programmatic preview sessions (start, send, end) and agent test runs that fail when assertions fail.** sf agent preview start, send and end are GA and scriptable, while sf agent test run exits 0 on failed assertions. sfdt has an agent-test command but no MCP tool for it. (serves: agents, teams; depends on: GA; effort M; impact high; evidence: agentforce-dev-016, agentforce-dev-004, agentforce-dev-054)
- **Generate one skill per toolset from the MCP tool catalog, each driving sfdt --json commands through the shell, so skills-only agents get the same capabilities.** Salesforce ended its local MCP server in favour of skills, and sfdx-hardis reaches agents through CLI flags and AGENTS.md. A skills route hedges against clients or policies that drop local MCP. (serves: agents; depends on: GA; effort M; impact high; evidence: dx-mcp-skills-03, dx-mcp-skills-15, oss-peers-03)
- **Add an Apex log analysis tool that returns a structured summary of one debug log: governor limits, slowest SOQL and DML, exceptions and call-tree hot spots.** sfdt_apex_logs returns raw log bodies that swamp agent context. Certinia ships a log-analysis MCP package and Apex Log Analyzer shows the demand; Salesforce only says analysis is coming to Web Console. (serves: agents, solo; depends on: CommunityOSS; effort M; impact medium; evidence: testing-debug-13, oss-peers-21, @certinia/apex-log-mcp)
- **Turn the Flow test-scenarios prompt into a generator of Flow test metadata that sf flow run test can execute, with results fed back to the agent.** sf flow run test is GA, so generated tests are runnable today. Salesforce Flow test generation (Agentforce for Flow Headless) has no stated maturity and probably needs Agentforce licensing. (serves: solo, teams; depends on: GA; effort L; impact medium; evidence: testing-debug-02, sf-cli-034, setup-admin-05)
- **Offer an optional remote transport (Streamable HTTP with OAuth) so the sfdt server can be registered in an org API Catalog and called by Agentforce agents.** sf agent mcp registers external MCP servers for agents but is Developer Preview and needs a server URL; sfdt is stdio-only. Watch now, build only when the commands reach GA. (serves: agents, teams; depends on: DeveloperPreview; effort L; impact medium; evidence: agentforce-dev-024, sf-cli-023)

## Not settled by the evidence

- Verbatim wording and stated reason of the DX MCP end-of-life notice (dx-mcp-skills-02 and -03 rest on a summarised fetch) and whether Salesforce docs will mark the DX server deprecated (dx-mcp-skills-04).
- Whether an sf mcp start command ever shipped in any Salesforce CLI release; the installed 2.161.16 has none, so the sfdt client default is dead today regardless.
- Agentforce Vibes licensing and pricing for production orgs (vscode-ide-12 and -14 leave it unverified); it decides how much bring-your-own-model AI still matters for solo developers.
- Official maturity, edition and licence requirements of Agentforce for Flow and its headless test generation (setup-admin-18 is search-snippet only; setup-admin-05 has no maturity).
- Current rules or skills file conventions for Cursor, Windsurf and Codex; not covered by any digest and needed before rewriting the skills export targets.
- Whether hosted SObject and Salesforce MCP servers are usable from CI or coding agents in sandboxes and Developer Edition without billing, and the exact edition floor (dx-mcp-skills-18 versus platform-api-26).
- Whether sfdt monitor --backup, reachable ungated through sfdt_monitor, writes or commits repo files (not inspected within the lookup budget).
- Support for tool annotations and client-side confirmation (elicitation) in the pinned @modelcontextprotocol/sdk ~1.32.1 and in the MCP clients sfdt users run; this is MCP-spec, not Salesforce, evidence.
- Whether Salesforce ships any skill for org-health snapshots, Apex coverage history or Flow quality beyond the Code Analyzer skill (listed as not confirmed in the dx-mcp-skills digest).
