# Verdicts: Org audit, monitoring, permissions, automation switches, packages, field impact

Part of the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md), December 2026. Salesforce evidence refs such as `devops-06` are claim ids in [../research/](../research/); `M1`-`M6` and letters `B`-`H` are in [../evidence/mechanical-findings.md](../evidence/mechanical-findings.md); "installed:" means the command or rule was read from the installed tool ([../evidence/](../evidence/)). Upgrade ids (`U001`) are listed in [../upgrade-backlog.md](../upgrade-backlog.md); defect ids (`D01`) in [../defect-checks.md](../defect-checks.md).

<a id="org-audit-checks"></a>

## Org audit: security, licence and hygiene checks: Upgrade

- **Family id:** `org-audit-checks`
- **Covers (22: cli 19, gui 1, flow-core 2):** `cli:audit`, `cli:audit all`, `cli:audit audittrail`, `cli:audit licenses`, `cli:audit mfa`, `cli:audit mfa-readiness`, `cli:audit soap-logins`, `cli:audit unused-apex`, `cli:audit inactive-users`, `cli:audit api-versions`, `cli:audit inactive-flows`, `cli:audit unused-permsets`, `cli:audit connected-apps`, `cli:audit field-descriptions`, `cli:audit apex-unreferenced`, `cli:audit lint-access`, `cli:audit inactive-validations`, `cli:audit inactive-workflows`, `cli:audit lint-access-fields`, `gui:audit`, `flow-core:readiness-index`, `flow-core:health-findings`
- **What it does:** Runs 17 read-only org checks over SOQL and Tooling queries (setup audit trail anomalies, licences, MFA, SOAP login() retirement, dead Apex, inactive users, flows and rules, old API versions, connected apps, access lint), writes a snapshot, notifies, and groups evidence for an AI-readiness index.
- **Salesforce today:** No first-party CLI or API audit. Optimizer is Retired; Salesforce points to the community Org Check package. Security Center Essentials (GA, free, Setup only) shows Health Check score, connected apps, packages and IP ranges with 30-day retention. Setup Audit Trail (GA) keeps 180 days with CSV download. Security Health Review maturity and eligibility are unconfirmed.
- **Added value in sfdt:** Scriptable JSON checks for CI and agents, severity-ranked audit-trail classification with per-admin velocity anomalies, retirement-aware checks (SOAP login() on API 31-64, old component API versions), snapshot history, notifications, and one threshold rulebook shared by CLI, GUI and Chrome.
- **Why this verdict:** Salesforce retired its own hygiene scanner and what remains is Setup-only, so this stays. Two checks lag the 2026 identity changes: the connected-apps check predates creation being disabled by default and ignores External Client Apps, and SOAP login users are not checked for the Use Any API Auth permission enforced since 1 December 2026.
- **Judge confidence:** high · **Impact:** high · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** LoginHistory, Tooling and ConnectedApplication access vary by edition and permission; new checks must degrade to a warning, as existing ones do.
- **Per surface:** GUI page and Chrome panel read the snapshot the CLI writes. unused-apex is a zero-coverage heuristic, labelled review-only. The MFA checks could not be compared with current Salesforce MFA rules (see needsResearch).
- **sfdt evidence:** `src/lib/audit-runner.js:61` (SOAP login() retirement window is API 31-64, matching the Summer '27 retirement notice.); `src/lib/audit-runner.js:455` (soap-logins reads LoginHistory ApiType and ApiVersion, capped at 2000 rows; no permission check.); `src/lib/audit-runner.js:66` (Connected-app note still says creation 'is moving' to default-off.); `src/lib/audit-runner.js:757` (connected-apps queries ConnectedApplication only; External Client Apps are not inventoried.); `src/lib/audit-runner.js:148` (detectVelocityAnomalies compares each admin's recent change rate with their own baseline.); `packages/flow-core/src/readiness-index.ts:8` (Index groups check evidence by dimension and deliberately computes no score.)
- **Salesforce evidence:** setup-admin-16 [Retired] Optimizer retired; suggested replacement is community Org Check, not Salesforce-supported.; setup-admin-14 [GA] Security Center Essentials is a free Setup dashboard with 30-day retention; edition list unconfirmed.; setup-admin-22 [GA] Setup Audit Trail covers 180 days with CSV download; snippet-level evidence.; platform-api-03 [Retired] SOAP login() on API 31.0-64.0 retires in Summer '27.; platform-api-04 [GA] From 2026-12-01 SOAP login() users need the Use Any API Auth permission in all orgs.; platform-api-20 [GA] Creating connected apps is disabled by default in every org; External Client Apps replace them.; platform-api-17 [GA] Uninstalled connected apps have been blocked for most users since September 2025.; platform-api-21 [Retired] OAuth username-password flow stops working on 2027-02-20.
- **Upgrade items:**
  - `U109` [gap, effort M] In soap-logins, flag SOAP login() users who lack the Use Any API Auth permission, and state the Summer '27 retirement date in the summary. (`src/lib/audit-runner.js:442`). Basis: platform-api-04; platform-api-03
  - `U110` [stale, effort M] Rewrite the connected-apps note (creation is already disabled by default, uninstalled apps are blocked) and add an External Client App inventory beside ConnectedApplication. (`src/lib/audit-runner.js:66`). Basis: platform-api-20; platform-api-17
  - `U111` [gap, effort M] Add a check for logins that still use the OAuth username-password or user-agent flows, which stop working on 20 February 2027. (`src/lib/audit-runner.js:455`). Basis: platform-api-21; platform-api-22

<a id="audit-callermap"></a>

## Caller inventory probe (audit callermap): Upgrade

- **Family id:** `audit-callermap`
- **Covers (1: cli 1):** `cli:audit callermap`
- **What it does:** Probes, read-only, which login and API-usage sources an org exposes (LoginHistory fields, ApiTotalUsage event logs and their caller columns) and reports counts only. The caller inventory it prepares for is not built; only --probe exists.
- **Salesforce today:** Event Log Browser exposes API Total Usage CSVs covering every API call (GA), but orgs without the Event Monitoring add-on keep log files for 24 hours. Security Center Essentials lists connected apps (GA, free). No first-party command inventories which clients sign in or on which API version.
- **Added value in sfdt:** One command tells a user whether their org can support a caller inventory, naming the unreadable fields, without printing user, app or IP values.
- **Why this verdict:** The inventory this probe prepares for is what admins need before SOAP login() retires in Summer '27 and the OAuth username-password flow stops in February 2027. As shipped it is a diagnostic stub with a deadline attached. Build the inventory, or fold the probe into audit soap-logins.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** L · **Serves:** teams, solo
- **Risk:** EventLogFile access and columns vary by licence, so the inventory may be thin on orgs without Event Monitoring.
- **sfdt evidence:** `src/lib/callermap-runner.js:5` (Header states only the probe exists; the inventory is to be built on top.); `src/lib/callermap-runner.js:166` (Probes ApiTotalUsage EventLogFile rows and notes the free tier keeps one day.); `src/lib/callermap-runner.js:267` (assessAppNaming is a labelled heuristic over probe counts, not an inventory.)
- **Salesforce evidence:** setup-admin-13 [GA] API Total Usage logs every API call; 24-hour retention without Shield or Event Monitoring.; setup-admin-23 [Retired] Salesforce points to API Total Usage to find old-version callers; snippet-level evidence.; platform-api-03 [Retired] SOAP login() on API 31.0-64.0 retires in Summer '27.; platform-api-21 [Retired] OAuth username-password flow stops working on 2027-02-20.
- **Upgrade items:**
  - `U112` [gap, effort L] Build the inventory: aggregate LoginHistory and ApiTotalUsage rows per client, API type and version, and mark callers affected by announced retirements. (`src/lib/callermap-runner.js:319`). Basis: platform-api-03; platform-api-21

<a id="org-monitor-checks"></a>

## Org monitor: limits, failures, security score, deployments: Upgrade

- **Family id:** `org-monitor-checks`
- **Covers (11: cli 10, gui 1):** `cli:monitor`, `cli:monitor all`, `cli:monitor limits`, `cli:monitor errors`, `cli:monitor health`, `cli:monitor org-info`, `cli:monitor deploy-history`, `cli:monitor deprecated-api`, `cli:monitor flow-errors`, `cli:monitor schedule`, `gui:monitor`
- **What it does:** Runs seven read-only checks (limits with thresholds, failed async Apex jobs, Security Health Check score, org and release info, recent deployments, legacy API usage, paused flow interviews), writes a snapshot, notifies channels, and can generate a scheduled CI workflow.
- **Salesforce today:** sf org list limits (GA) returns raw limits with no thresholds. Security Center Essentials (GA, free) shows the Health Check score in Setup with 30-day retention. Scale Center (GA) covers production and full-copy sandboxes only, three on-demand insights a week. Nothing first-party runs these checks on a schedule from CI.
- **Added value in sfdt:** One JSON snapshot across limits, jobs, security score, deployments and paused flows, with warn thresholds, history, notifications and a generated cron workflow. The limits check already wraps sf org list limits and adds only the banding.
- **Why this verdict:** Keep: no first-party scheduled monitor exists outside Setup dashboards. One check is wrong today. deprecated-api warns whenever any ApiTotalUsage log file exists, but that event type records every API call, so an org with Event Monitoring gets a legacy-API warning regardless of the versions actually called.
- **Judge confidence:** high · **Impact:** high · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** Reading log contents needs EventLogFile download rights; orgs without them must still get a clear 'unavailable' warning.
- **Per surface:** monitor schedule is a deliberate alias of ci init --type monitor; keep it as a pointer. flow-errors reports paused interviews only; rename it or add failed-flow detection once a data source is confirmed.
- **sfdt evidence:** `src/lib/monitor-runner.js:55` (Limits come from sf org list limits; sfdt adds threshold banding.); `src/lib/monitor-runner.js:258` (deprecated-api counts ApiTotalUsage log files; it never reads the API versions inside them.); `src/lib/monitor-runner.js:143` (Health score is read from SecurityHealthCheck through the Tooling API.); `src/lib/monitor-runner.js:69` (Elastic async Apex handling is labelled Beta as of Summer '26.); `src/lib/monitor-runner.js:284` (flow-errors lists paused interviews only, not failed flows.); `src/commands/monitor.js:219` (monitor schedule delegates to runCiInit with type monitor.)
- **Salesforce evidence:** installed: sf org list limits [GA] Current command; limits api display is a deprecated alias.; setup-admin-13 [GA] API Total Usage CSVs show every API call; 24-hour retention without the add-on.; setup-admin-23 [Retired] API versions 21-30 retired Summer '25; old-version calls are found inside API Total Usage.; platform-api-05 [Deprecated] API 31.0-40.0 deprecated in Summer '27; calls fail from Summer '28.; setup-admin-14 [GA] Security Center Essentials shows Health Check score in Setup; no CLI surface cited.; setup-admin-12 [GA] Scale Center: production and full-copy sandboxes only, three on-demand insights weekly.
- **Upgrade items:**
  - `U113` / `D26` [broken, effort M] Make deprecated-api download each ApiTotalUsage log and count calls by API version; warn only for retired or deprecated versions (30 and below, then 31-40). (`src/lib/monitor-runner.js:250`). Basis: setup-admin-13; setup-admin-23; platform-api-05. Check: Confirmed
  - `U114` [stale, effort S] Report how much log history was actually available; the 7-day default lookback exceeds the 24 hours kept without Event Monitoring. (`src/lib/monitor-runner.js:45`). Basis: setup-admin-13

<a id="monitor-backup"></a>

## Full metadata backup (monitor backup): Upgrade

- **Family id:** `monitor-backup`
- **Covers (1: cli 1):** `cli:monitor backup`
- **What it does:** Lists every metadata type and member the org exposes, then retrieves them in parallel batches, intended to land in a timestamped directory under the configured backup root. Also runs as monitor all --backup.
- **Salesforce today:** sf project retrieve start (GA) retrieves what a manifest or flag names. It has no whole-org mode, and its dependency expansion accepts only Bot and AiAgentDefinitionVersion. The digests record no first-party metadata backup command.
- **Added value in sfdt:** Whole-org snapshot with no manifest to maintain: the type list comes from the org itself, batches run in parallel, and failed batches are reported instead of aborting the run.
- **Why this verdict:** Worth keeping, because no GA command takes a full metadata backup. But the retrieve call passes neither --target-org nor --output-dir, so by the installed CLI's rules it reads the default org and writes into the project's package directories, not the backup folder. Read from source, not executed.
- **Judge confidence:** medium · **Impact:** high · **Effort:** S · **Serves:** teams, solo
- **Risk:** Until fixed, a backup run may overwrite local source with org content and leave the backup folder empty.
- **Per surface:** The same retrieve engine serves sfdt pull; the deploy-core pull verdict already lists the missing --target-org. Fix once in parallel-retrieve.js.
- **sfdt evidence:** `src/lib/monitor-runner.js:334` (runBackup hands the inventory to parallelRetrieve with only cwd set to the backup directory.); `src/lib/parallel-retrieve.js:31` (Runs sf project retrieve start with --metadata only; no --target-org, no --output-dir.); `src/lib/org-inventory.js:31` (fetchOrgInventory builds the member list from the org's own metadata type list.); `src/lib/monitor-runner.js:344` (Summary reports 'Backed up N components to outDir' whatever the retrieve wrote.)
- **Salesforce evidence:** installed: sf project retrieve start [GA] --target-org falls back to the default org; --output-dir is the only flag that redirects output.; sf-cli-016 [GA] --root-type-with-dependencies accepts only Bot and AiAgentDefinitionVersion; no general whole-org retrieve.; installed: sf org list metadata-types [GA] Source of the org's own type list used for the inventory.; oss-peers-05 [CommunityOSS] sfdx-hardis backs metadata up to git on a schedule with notifications.
- **Upgrade items:**
  - `U115` / `D27` [broken, effort S] Pass --target-org <alias> to the batched retrieve so the backup reads the org named on the command line. (`src/lib/parallel-retrieve.js:31`). Basis: installed: sf project retrieve start. Check: Confirmed (checked by hand)
  - `U116` / `D28` [broken, effort S] Pass --output-dir (inside the project, outside package directories) so files land in the timestamped backup folder, not the working source tree. (`src/lib/monitor-runner.js:334`). Basis: installed: sf project retrieve start. Check: Confirmed
  - `U117` [gap, effort S] Count files actually written to the backup folder before reporting success. (`src/lib/monitor-runner.js:344`). Basis: sfdt source check

<a id="field-impact-usage"></a>

## Field impact and field usage analysis: Keep

- **Family id:** `field-impact-usage`
- **Covers (8: cli 3, chrome 1, flow-core 4):** `cli:field`, `cli:field impact`, `cli:field usage`, `chrome:field-impact`, `flow-core:field-impact`, `flow-core:field-usage-offline`, `flow-core:field-usage`, `flow-core:field-writes`
- **What it does:** field impact shows what writes one field (flows, workflow field updates, Apex). field usage sweeps every custom field on an object for references, optionally counts populated records, can scan source offline, and can fail CI on unreferenced fields. Chrome shows impact in-page.
- **Salesforce today:** Object Manager's 'Where is this used?' button (GA) lists references for one field at a time with no bulk export. Org-wide analysis still needs the Tooling API MetadataComponentDependency object, which has known gaps and misses dynamic Apex.
- **Added value in sfdt:** Whole-object sweep in chunked dependency queries, write-path analysis (who sets the field, not only who references it), population counts, an offline source scan, stated caveats about dependency gaps, and a CI gate.
- **Why this verdict:** Salesforce's own tool is single-field and UI-only, so the bulk sweep, write analysis and CI gate are real added value for cleanup work. Nothing in the evidence is stale for this family. Confidence is medium because the Salesforce side rests on snippet-level evidence.
- **Judge confidence:** medium · **Impact:** high · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** Results depend on MetadataComponentDependency completeness; the tool says so, but an 'unreferenced' result can still be over-trusted.
- **sfdt evidence:** `packages/flow-core/src/field-usage.ts:141` (Batched MetadataComponentDependency query by field id, with a 2000-row cap that is reported.); `src/lib/field-impact-runner.js:149` (runFieldUsage sweeps an object and optionally measures population.); `src/lib/field-impact-runner.js:110` (Population is a COUNT() of non-null values per field, run with bounded concurrency.); `packages/flow-core/src/field-usage.ts:306` (Output notes that the dependency API does not record every reference.); `src/lib/field-impact-runner.js:77` (runFieldImpact reports the writers of a single field.)
- **Salesforce evidence:** setup-admin-19 [GA] Where is this used? is one field at a time, no bulk export; snippet-level evidence.

<a id="installed-packages"></a>

## Installed packages: inventory, notes and cross-org drift: Thin-wrap

- **Family id:** `installed-packages` (check id V13)
- **Covers (6: cli 4, gui 1, flow-core 1):** `cli:packages`, `cli:packages list`, `cli:packages compare`, `cli:packages note`, `gui:installed-packages`, `flow-core:packages`
- **What it does:** Lists installed packages with versions, annotates each with vendor URL, owner and latest known version from a committed notes file, classifies available updates, and compares package versions between two orgs with an optional CI failure on drift.
- **Salesforce today:** sf package installed list (GA) returns package id, name, namespace, version id, version name and four-part version number for one org. Security Center Essentials (GA, free) lists installed packages in Setup. Neither compares orgs or records which version is the latest available.
- **Added value in sfdt:** Cross-org version drift gate (--fail-on-drift), update classification against a team-maintained 'latest known' version, and committed annotations keyed by namespace so they carry across orgs.
- **Why this verdict:** The listing duplicates a GA command field for field: sfdt hand-writes the same Tooling query and sends it through sf data query. Fetch through sf package installed list and keep the layer Salesforce lacks: notes, update classification and the two-org comparison.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** The GA command returns one formatted version string; sfdt's version parser must keep accepting four-part numbers.
- **Deprecation path:** No user-facing change: packages list keeps its output while the fetch moves to the GA command.
- **sfdt evidence:** `packages/flow-core/src/packages.ts:56` (Hand-written InstalledSubscriberPackage Tooling query for name, namespace and version parts.); `src/lib/packages-runner.js:193` (Query runs through sf data query with the Tooling API, not sf package installed list.); `src/lib/packages-runner.js:225` (comparePackages diffs installed versions between a source and a target org.); `src/lib/packages-runner.js:145` (writePackageNote stores URL, owner and latest known version in committed .sfdt/packages.json.); `packages/flow-core/src/packages.ts:214` (classifyUpdate judges the installed version against the recorded latest.)
- **Salesforce evidence:** installed: sf package installed list [GA] Returns id, name, namespace, version id, version name and Major.Minor.Patch.Build per package.; setup-admin-14 [GA] Security Center Essentials lists installed packages in Setup; no comparison.; sf-cli-049 [GA] Recent packaging commands serve package authors, not subscriber-side drift.
- **Upgrade items:**
  - `U118` [stale, effort S] Fetch installed packages with sf package installed list --json and map its fields onto the existing row model; drop the hand-written Tooling SOQL from the CLI path. (`src/lib/packages-runner.js:193`). Basis: installed: sf package installed list
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. sf package installed list is GA and installed; source shows it returns Id, Package ID, Name, Namespace, Version ID, Version Name and Version (the claimed fields). No cross-org compare or latest-version tracking in it.
  - Claim about sfdt code accurate? **holds**. Refs accurate (line 193 is two lines off the function). The Tooling query appears at two sites: toolingQueriesFor (flow-core loadInstalledPackages path) and installedRows at packages-runner.js:211, so both must move. Surfaces include three MCP tools.
  - Added-value argument holds? **holds**. Thin-wrap stands and the added value is real: notes, update classification and the two-org drift gate have no first-party form. The fetch swap is cosmetic: the GA command runs the same Tooling query and returns a formatted version string, so keep numeric comparison through parseVersion. Lowest priority.

<a id="permissions-access"></a>

## Permissions: access matrix, repo drift and field grants: Keep

- **Family id:** `permissions-access`
- **Covers (7: cli 6, flow-core 1):** `cli:permissions`, `cli:permissions matrix`, `cli:permissions drift`, `cli:permissions grant`, `cli:permissions revoke`, `cli:permissions fix`, `flow-core:permissions`
- **What it does:** Shows which profiles and permission sets grant object and field access (org-wide, per user through groups, or offline from source), reports drift between org grants and the repository, and grants, revokes or bulk-fixes field access with dry-run, production guard and undo ledger.
- **Salesforce today:** Field Access Summary and Object Access Summary (GA, Setup) show access across profiles, permission sets and groups for one field or object. User Access Summary (GA) shows one user's access. sf org assign permset (GA) only assigns sets. Setup with Agentforce (GA) troubleshoots access but needs Agentforce and Data 360.
- **Added value in sfdt:** JSON matrix for CI and agents, an offline matrix parsed from source, org-versus-repo drift with a failing exit code, and narrow field-permission writes that record their before-state for undo. The installed sf CLI has none of these.
- **Why this verdict:** Salesforce's access summaries are Setup screens with no export, CLI or repository comparison, so the drift gate and scripted matrix add clear value. Writes go straight to the org by REST on purpose: fix applies only grants the reviewed source already declares and never auto-revokes.
- **Judge confidence:** medium · **Impact:** high · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** Direct org writes can diverge from source if used outside fix; muting permission sets make per-user results an upper bound.
- **Per surface:** Profiles are refused for writes. The org-wide matrix lists profiles and permission sets; groups appear only with --user, where Setup's summaries already include them.
- **sfdt evidence:** `src/lib/permissions-runner.js:329` (runPermissionDrift compares org grants with what the repository declares.); `src/lib/permissions-runner.js:178` (runOfflinePermissionMatrix builds the matrix from source XML with no org.); `src/lib/permissions-runner.js:45` (Per-user resolution follows permission set groups and warns that muting sets cannot be queried.); `src/lib/permissions-write-runner.js:102` (Grants are POST, PATCH or DELETE on the FieldPermissions sObject over REST.); `src/lib/permissions-write-runner.js:216` (applyDriftFix applies only missing-in-org rows, one ledger entry per parent.)
- **Salesforce evidence:** setup-admin-10 [GA] Field Access Summary in Object Manager since Summer '26; maturity inferred from release inclusion.; setup-admin-20 [GA] Object Access Summary and User Access Summary; snippet-level evidence.; installed: sf org assign permset [GA] The CLI assigns permission sets; it has no matrix, drift or grant command.; setup-admin-01 [GA] Setup with Agentforce troubleshoots user access; needs Agentforce and Data 360 enabled.

<a id="automation-switches"></a>

## Automation state and on/off switches: Keep

- **Family id:** `automation-switches`
- **Covers (5: cli 4, flow-core 1):** `cli:automation`, `cli:automation list`, `cli:automation enable`, `cli:automation disable`, `flow-core:automation`
- **What it does:** Lists flows, validation rules, duplicate rules, workflow rules and Apex triggers with their on/off state, and turns one component on or off, by Tooling update or a staged metadata deploy, with dry-run, production confirmation and a recorded before-state for undo.
- **Salesforce today:** The installed CLI has no command to activate or deactivate flows, validation rules, workflow rules or triggers; its only activate and deactivate commands are for agents. Flow Trigger Explorer (GA, Setup) lists and reorders record-triggered flows per object. Other components are toggled by hand in Setup or by a metadata deploy.
- **Added value in sfdt:** One cross-type inventory of which automation is on, and a guarded single-component switch for data loads and incident response, with preview, production confirmation and undo, usable from CLI, MCP and VS Code.
- **Why this verdict:** No first-party equivalent at any maturity in the installed CLI. The switch fills a real gap for bulk data work, where teams otherwise hand-edit and redeploy metadata. Nothing stale found in the commands it calls.
- **Judge confidence:** high · **Impact:** high · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** Switches change live business logic; the production confirmation and the undo ledger are the only safety net.
- **sfdt evidence:** `packages/flow-core/src/automation.ts:63` (Type registry: flow, validation rule, duplicate rule, workflow rule, Apex trigger, each with a write mode.); `src/lib/automation-runner.js:132` (Tooling-backed types are switched with sf data update record using the Tooling API.); `src/lib/automation-runner.js:179` (Deploy-backed types are retrieved once, flag flipped in source, then deployed.); `src/lib/automation-runner.js:302` (setAutomationState supports dry-run and records before and after state for undo.)
- **Salesforce evidence:** installed: sf agent activate [GA] Only activate and deactivate commands in CLI 2.161.16 are for agents.; installed: sf data update record [GA] Single-record update of a Salesforce or Tooling API object, the primitive sfdt uses.; setup-admin-21 [GA] Flow Trigger Explorer lists and reorders record-triggered flows; Setup only, snippet-level evidence.

<a id="chrome-org-health-panel"></a>

## Chrome Org Health panel: Keep

- **Family id:** `chrome-org-health-panel`
- **Covers (2: chrome 1, flow-core 1):** `chrome:org-health`, `flow-core:org-health-checks`
- **What it does:** Chrome panel that shows the latest sfdt audit and monitor snapshots fetched through the local CLI bridge, plus five live in-browser checks (Apex coverage, inactive users, licences, Apex API versions, limits near cap), and copies readiness-index evidence.
- **Salesforce today:** Security Center Essentials (GA, free) is an in-Setup dashboard for Health Check score, connected apps, packages and IP ranges. Scale Center (GA) covers performance on production and full-copy sandboxes. Neither shows coverage, licence headroom, inactive users and old API versions together.
- **Added value in sfdt:** In-context view of the same checks and thresholds the CLI uses, partly usable without the CLI, and it refuses to mix in snapshots written for a different org.
- **Why this verdict:** A thin surface over the audit and monitor families that shares their rulebook, so it follows their verdict: keep while they stay. The live checks are plain SOQL and Tooling queries with nothing stale found.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo
- **Risk:** Live checks ride the browser session; orgs with API Access Control may block them, as the Inspector Reloaded peer documents.
- **sfdt evidence:** `extension/features/org-health.ts:394` (Fetches audit and monitor snapshots through the bridge with kind org-health.); `extension/features/org-health-checks.ts:87` (Live check reads ApexOrgWideCoverage through the browser session.); `packages/flow-core/src/org-health-checks.ts:21` (Shared thresholds (75% amber, 90% red, 90 inactive days) used by CLI, GUI and Chrome.)
- **Salesforce evidence:** setup-admin-14 [GA] Security Center Essentials: free Setup dashboard, security metrics only, 30-day retention.; setup-admin-12 [GA] Scale Center: production and full-copy sandboxes, performance insights.; browser-ext-02 [CommunityOSS] Peer extension reports session reuse fails in orgs with API Access Control.

<a id="chrome-org-limits"></a>

## Chrome Org Limits panel: Keep

- **Family id:** `chrome-org-limits`
- **Covers (1: chrome 1):** `chrome:org-limits`
- **What it does:** Chrome panel that reads the org's REST limits and shows each as a meter sorted by usage, with colour bands and copy-to-clipboard.
- **Salesforce today:** sf org list limits (GA) prints the same limits in a terminal. The digests record no first-party in-browser limits view; Scale Center (GA) is about performance insights on production and full-copy sandboxes, not limit headroom.
- **Added value in sfdt:** Limit headroom at a glance without leaving Setup or opening a terminal, banded like the CLI monitor.
- **Why this verdict:** Small, read-only, and not duplicated by a first-party browser view in the evidence. It complements the limits check in the monitor family. Keep; low upkeep.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** Whether Setup already offers an equivalent limits page was not covered by the research.
- **sfdt evidence:** `extension/features/org-limits.ts:22` (shapeLimits turns the REST limits payload into rows sorted by percentage used.)
- **Salesforce evidence:** installed: sf org list limits [GA] Terminal equivalent; no thresholds or visual banding.; setup-admin-12 [GA] Scale Center gives performance insights, limited to production and full-copy sandboxes.; browser-ext-04 [CommunityOSS] Inspector Reloaded's feature list includes API Statistics.

<a id="org-release-badge"></a>

## Org release and preview detection (badge and org-info): Upgrade

- **Family id:** `org-release-badge`
- **Covers (2: chrome 1, flow-core 1):** `chrome:org-release-badge`, `flow-core:org-release`
- **What it does:** Shows a pill in the Setup tab strip with the org's Salesforce release and whether it is a preview instance. Release comes from the org's REST version list; 'preview' means ahead of a calendar-derived GA version. The CLI's org-info check shares the logic.
- **Salesforce today:** Winter '27 is API 68.0 (GA). Spring '27 pre-release orgs start 17 December 2026, sandbox preview 8 January 2027, production waves 15 January, 5 and 20 February 2027 (Announced). No first-party badge shows release or preview status in Setup.
- **Added value in sfdt:** Release and preview status at a glance in the browser and in monitor org-info, computed by one shared function.
- **Why this verdict:** The calendar maths is right today (68 for December 2026). But cut-overs are fixed at February, June and October, while production waves start earlier (15 May 2026, 15 January 2027), so first-wave production orgs are labelled preview for about two weeks each release.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** Release dates shift per instance; any calendar rule stays a heuristic and should be labelled as one.
- **sfdt evidence:** `packages/flow-core/src/org-release.ts:28` (expectedGaApiVersion derives the GA version from the month: February, June, October cut-overs.); `packages/flow-core/src/org-release.ts:59` (preview is true whenever the org's API version exceeds the calendar value.); `extension/features/org-release-badge.ts:8` (Badge shows release and preview state in the Setup tab strip.)
- **Salesforce evidence:** platform-api-01 [GA] Winter '27 is API 68.0; final rollout 9 October 2026.; platform-api-02 [GA] Summer '26 is API 67.0; production rollouts began 15 May 2026.; platform-api-24 [Announced] Spring '27: sandbox preview 8 January, production from 15 January 2027.
- **Upgrade items:**
  - `U119` [stale, effort S] Call an org 'preview' only when it is a sandbox or pre-release org; label a production org ahead of the calendar as on the new release. (`packages/flow-core/src/org-release.ts:59`). Basis: platform-api-02; platform-api-24

<a id="chrome-dependency-explorer"></a>

## Chrome Dependency Explorer: Keep

- **Family id:** `chrome-dependency-explorer`
- **Covers (1: chrome 1):** `chrome:dependency-explorer`
- **What it does:** Chrome panel that resolves a metadata component and lists what it references and what references it, grouped by type, using the same flow-core logic as sfdt dependencies and the GUI Dependency page.
- **Salesforce today:** 'Where is this used?' in Object Manager (GA) covers one field at a time. Org-wide dependency analysis still relies on the Tooling API MetadataComponentDependency object, which has known gaps. The digests record no first-party general dependency browser.
- **Added value in sfdt:** In-page dependency lookup for any supported component type from Setup and Flow Builder, consistent with CLI and GUI results.
- **Why this verdict:** A browser surface of the dependencies capability that the test-quality group keeps. Salesforce's own lookup is field-only. Keep, and follow that family's verdict if it changes.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** solo, teams
- **Risk:** Inherits MetadataComponentDependency gaps; a community peer offers a similar explorer.
- **sfdt evidence:** `extension/features/dependency-explorer.ts:20` (Resolution, grouping and queries live in flow-core, shared with GUI and sfdt dependencies.)
- **Salesforce evidence:** setup-admin-19 [GA] Where is this used? is field-only, one at a time; snippet-level evidence.; browser-ext-04 [CommunityOSS] Inspector Reloaded also ships a Dependencies Explorer.

<a id="skill-sf-org-audit"></a>

## Agent skill: project and org health audit: Upgrade

- **Family id:** `skill-sf-org-audit`
- **Covers (1: skill 1):** `skill:sf-org-audit`
- **What it does:** Agent skill for a whole-project health audit. Fast path runs sfdt audit, monitor, backup and docs; fallback phases grep the source tree for Apex anti-patterns, flow issues, sharing and CRUD/FLS gaps, review CI workflows, and produce a prioritised report.
- **Salesforce today:** Official skills (GA) cover Apex, Flow, SOQL, LWC, permission sets, deploy and Code Analyzer runs; none does a whole-project or org audit. Code Analyzer v5 (GA) detects the same anti-patterns with real rules: 135 PMD rules and a 15-rule flow engine including DbInLoop, HardcodedId and MissingFaultHandler. It needs Java and Python.
- **Added value in sfdt:** Orchestration: one prioritised report combining live-org checks, source inventory and CI assessment, routing deep dives to the review skills.
- **Why this verdict:** Keep the orchestration; no official audit skill exists. Phases 2, 3 and 5 approximate with grep what Code Analyzer does with real rules, so they should call it (or sfdt quality) and keep grep only as the fallback when Java or Python is missing.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** agents
- **Risk:** Official skills may add an audit skill later; the pack's README warns skills can be renamed or removed.
- **Per surface:** Phase 5 calls a class with no sharing keyword 'implicit = no sharing', while sfdt's own API v67 readiness scanner says the default changed; not settled by the digests.
- **sfdt evidence:** `skills/sf-org-audit/SKILL.md:25` (Fast path delegates to sfdt audit all and monitor all with --json; comment lists six checks.); `skills/sf-org-audit/SKILL.md:62` (SOQL-in-loop detection is a grep for a loop followed by SELECT within five lines.); `skills/sf-org-audit/SKILL.md:95` (Missing fault paths are found by grepping flow XML for faultConnector.); `skills/sf-org-audit/SKILL.md:27` (Recommends sfdt monitor backup, which has the retrieve defect noted in monitor-backup.)
- **Salesforce evidence:** oss-peers-16 [GA] Official skills pack covers Apex, Flow, SOQL, LWC, permission sets, Agentforce; no audit skill.; dx-mcp-skills-09 [GA] Official plugin skills cover the development lifecycle, not org or project audits.; code-quality-05 [GA] Code Analyzer 5.17.0: 135 PMD rules, 15 flow rules installed.; code-quality-07 [GA] Flow engine rules include DbInLoop, HardcodedId, MissingFaultHandler; Python required.; code-quality-13 [GA] Code Analyzer ships its own run and configure agent skills.
- **Upgrade items:**
  - `U120` [stale, effort S] Replace the grep heuristics in Phases 2, 3 and 5 with sf code-analyzer run (or sfdt quality); keep grep as the fallback without Java or Python. (`skills/sf-org-audit/SKILL.md:62`). Basis: code-quality-05; code-quality-07
  - `U121` [stale, effort S] Refresh the fast path: name the current 17 audit checks and hold back monitor backup until its retrieve is fixed. (`skills/sf-org-audit/SKILL.md:25`). Basis: monitor-backup verdict in this file

## Build ideas raised by this group's judge

The consolidated, ranked list is in [../build-ideas.md](../build-ideas.md).

- **Retirement radar: a dated registry of Salesforce retirements plus one audit report showing each org's exposure and days left for every entry.** Five identity and API retirements land between December 2026 and Summer '28. Checks are added one by one today; a data-driven registry makes the next retirement a data change, not a code change. (serves: teams, solo, agents; depends on: GA; effort M; impact high; evidence: platform-api-03, platform-api-04, platform-api-05, platform-api-21, platform-api-22)
- **Event log archiver: a scheduled job that downloads ApiTotalUsage and the new CompositeApi event logs daily into CI artifacts or a local store.** Salesforce itself tells admins to automate downloads because standard orgs keep event logs 24 hours. An archive gives callermap and deprecated-api real history without the paid add-on. (serves: teams, solo; depends on: GA; effort M; impact high; evidence: setup-admin-13, platform-api-07, setup-admin-23)
- **Git-backed metadata backup: commit each backup to a branch, diff it against the previous run, and notify with the change list plus a daily heartbeat.** A timestamped folder answers 'do we have a copy'; a git history answers 'what changed in the org last night and who should look'. The sfdx-hardis peer shows demand for this. (serves: teams, solo; depends on: CommunityOSS; effort M; impact high; evidence: oss-peers-05, sfdx-hardis hardis:org:monitor:backup)
- **Usage and cost monitor: entitlement utilisation alerts and Agentforce credit consumption as monitor checks with thresholds and trend.** The sfdx-hardis 8.0 peer added entitlement, utilisation and Agentforce credit monitoring. sfdt monitor covers limits only, so cost overruns are invisible to it. (serves: teams; depends on: CommunityOSS; effort M; impact medium; evidence: oss-peers-02, sfdx-hardis 8.0 usage and cost monitoring)
- **Long-retention evidence archive: store Setup Audit Trail rows and Health Check scores on every scheduled run, with trend and regression alerts against a committed baseline.** Setup Audit Trail keeps 180 days and Security Center Essentials keeps 30. Teams that need a year of evidence for audits must export it themselves; sfdt already reads both sources. (serves: teams, solo; depends on: GA; effort S; impact medium; evidence: setup-admin-22, setup-admin-14)
- **Two new monitor checks on GA commands sfdt never calls: invalid or warning Apex from sf apex get compile-status, and per-object record-count growth from sf org list sobject record-counts.** Both are cheap, read-only signals of org decay (broken Apex after a release, runaway data growth) that no current check covers, and Salesforce maintains the commands. (serves: teams, solo, agents; depends on: GA; effort S; impact medium; evidence: sf-cli-010, installed: sf org list sobject record-counts)

## Not settled by the evidence

- monitor backup: the missing --target-org and --output-dir were read from source and the installed CLI's flag rules, not reproduced against an org. Confirm with one run before scheduling the fix.
- Mechanical finding B lists src/lib/monitor-runner.js:55 as using the old 'sf limits api display' spelling; the line read during this review already calls 'sf org list limits'. Re-check the finding.
- Current Salesforce MFA enforcement rules: the digests hold no MFA claim, so audit mfa and mfa-readiness could not be checked for currency.
- Elastic async Apex: monitor limits labels it Beta (Summer '26); its maturity and limit names as of December 2026 are not in the digests.
- Which LoginHistory values identify OAuth username-password and user-agent flow logins, and whether the Use Any API Auth permission and External Client Apps can be queried, for the proposed audit checks.
- MetadataComponentDependency maturity and any 2026 changes (digests list Tooling API 2026 changes as not confirmed); field usage, apex-unreferenced and the dependency explorer all rest on it.
- Security Health Review (setup-admin-15): maturity and eligibility are unconfirmed; if it reaches GA without a premium-support limit it would overlap monitor health and parts of audit.
- Security Center Essentials edition list (a snippet says Enterprise, Unlimited, Performance): decides whether solo developers on Developer Edition have any first-party dashboard.
- Whether Salesforce exposes failed flow interviews or flow error rates through a queryable source (digests: flow error monitoring not confirmed), needed before monitor flow-errors can report failures.
- Whether API v67 changes the default sharing behaviour of Apex classes, as sfdt's api-readiness module states; the sf-org-audit skill says the opposite and the digests are silent.
- Whether Setup already offers a first-party limits page equivalent to the Chrome Org Limits panel; not covered by the research.
