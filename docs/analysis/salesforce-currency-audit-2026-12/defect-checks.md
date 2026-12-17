# Checks on the 38 items reported as broken today

Each item a judge marked "broken" was re-checked against the sfdt source and the installed Salesforce CLI 2.161.16 (command and flag lists, plugin source, and small sample runs of pure parsing logic). Nothing was run against a live org. "Confirmed" means the code does what the judge says and the installed tools show it fails or gives a wrong result.

| Id | Family | Status | Effect | What was found | Where |
|---|---|---|---|---|---|
| D01 (U001) | [deploy-command](verdicts/deploy-core.md#deploy-command) | Confirmed (checked by hand) | hard-fail | Smart delta picks NoTestRun when no impacting types changed (non-prod) and passes it to sf project deploy validate under --dry-run. Installed validate accepts only RunAllTestsInOrg, RunLocalTests, RunSpecifiedTests, RunRelevantTests, so that run errors. | `src/commands/deploy.js:99` |
| D02 (U002) | [deploy-command](verdicts/deploy-core.md#deploy-command) | Confirmed | wrong-result | sfdt_validate calls "deploy --dry-run" (no --smart). Standard path runs runScript with dryRun true, which only prints SFDT_ vars and returns exit 0; no sf validate runs, no job id. MCP reports success. | `src/lib/mcp-server.js:1830` |
| D03 (U003) | [deploy-command](verdicts/deploy-core.md#deploy-command) | Confirmed | wrong-target | Standard and --source-dir paths never set SFDT_TARGET_ORG; --org only feeds the log label. Non-interactive/agent mode falls to SFDT_DEFAULT_ORG (config.defaultOrg). Interactive mode prompts for an org and ignores --org. | `src/commands/deploy.js:279` |
| D04 (U005) | [deploy-command](verdicts/deploy-core.md#deploy-command) | Confirmed | wrong-result | run_quick_deploy has read -p y/n with no SFDT_NON_INTERACTIVE guard. With stdin not a tty the reply is empty, so it prints cancelled and returns 0; caller then archives the manifest and sends deploy-success notification. | `scripts/core/deployment-assistant.sh:1149` |
| D05 (U015) | [pull](verdicts/deploy-core.md#pull) | Confirmed (checked by hand) | wrong-target | parallelRetrieve runs sf project retrieve start --metadata ... with no --target-org and no org parameter. Inventory comes from the named alias, but the retrieve uses the sf default org of the project. | `src/lib/parallel-retrieve.js:31` |
| D06 (U016) | [pull](verdicts/deploy-core.md#pull) | Confirmed | degraded | pull/GUI call updateCache with an inventory filtered to just the retrieved delta. updateCache deletes every cached row of those types not in that list, so a delta pull wipes the rest of the cache; next pull re-retrieves everything. | `src/lib/pull-cache.js:64` |
| D07 (U017) | [pull](verdicts/deploy-core.md#pull) | Confirmed | hard-fail | sf project retrieve preview defines only --ignore-conflicts, --target-org, --concise. The menu "preview" action passes --source-dir pairs, so sf rejects the unknown flag. | `src/commands/pull.js:101` |
| D08 (U018) | [pull](verdicts/deploy-core.md#pull) | Confirmed | hard-fail | sf project retrieve start has no --verbose flag. The "Pull with verbose output" menu action passes it and fails with an unknown-flag error. | `src/commands/pull.js:104` |
| D09 (U021) | [drift](verdicts/deploy-core.md#drift) | Confirmed (checked by hand) | wrong-result | Installed preview --json result is an object {ignored,toDeploy,toRetrieve,toDelete,conflicts}. drift.sh filters .result.files/.result[] then .fullName, which errors on arrays; jq error is swallowed by \|\| true, so drift is always clean. Proven with sample. | `scripts/ops/drift.sh:61` |
| D10 (U029) | [rollback](verdicts/deploy-core.md#rollback) | Confirmed | wrong-result | rollback.sh picks an archived manifest and runs sf project deploy start --manifest on it. The manifest lists component names only; content deployed is the current working tree, not the earlier release. No destructive changes for newer components. | `scripts/ops/rollback.sh:155` |
| D11 (U030) | [rollback](verdicts/deploy-core.md#rollback) | Confirmed | wrong-result | Candidate list is every *.xml under deployed/, including companion *-destructiveChanges.xml that archiving moves there, ordered by sort -V of paths. Non-interactive picks MANIFESTS[-2], which can be a destructiveChanges file of the latest release. | `scripts/ops/rollback.sh:51` |
| D12 (U032) | [rollback](verdicts/deploy-core.md#rollback) | Confirmed | wrong-result | Tool description says it rolls back using org backup snapshots; the script redeploys a manifest and the snapshot is only a pre-rollback backup. Schema has only confirmExecution; no org or manifest argument, so target is config.defaultOrg. | `src/lib/mcp-server.js:174` |
| D13 (U033) | [rollback](verdicts/deploy-core.md#rollback) | Confirmed | wrong-result | Same defect as D10: command and docs call it rollback but it redeploys current source for the previous manifest component list. Labelling it "redeploy previous manifest" is accurate as an interim fix. | `scripts/ops/rollback.sh:125` |
| D14 (U034) | [preflight](verdicts/deploy-core.md#preflight) | Confirmed (checked by hand) | wrong-result | preflight runs sf apex run test without --code-coverage, then reads .result.summary.orgWideCoverage // "0%". Installed apex-node only sets orgWideCoverage when codeCoverage is requested, so coverage reads 0% and the gate fails below any positive threshold. | `scripts/ops/preflight.sh:111` |
| D15 (U037) | [smoke](verdicts/deploy-core.md#smoke) | Confirmed (checked by hand) | wrong-result | smoke.sh reads lowercase .fullName/.outcome/.message. Installed json reporter emits Outcome, FullName, Message (capitalised). Every test gets outcome Unknown and is recorded FAIL, even when the run passed. | `scripts/ops/smoke.sh:122` |
| D16 (U038) | [smoke](verdicts/deploy-core.md#smoke) | Confirmed (checked by hand) | wrong-result | sf apex list does not exist (only apex list log); the \|\| fallback gives an empty list so every key class is reported missing (FAIL). Replacement sf org list metadata returns objects with fullName, so the jq/grep match also has to change. | `scripts/ops/smoke.sh:147` |
| D17 (U041) | [retrofit](verdicts/deploy-core.md#retrofit) | Confirmed | wrong-target | retrofit builds the inventory from the --source alias, but parallelRetrieve gets no org, so retrieve runs against the sf default org and the retrofit commit holds content from the wrong org. | `src/commands/retrofit.js:72` |
| D18 (U048) | [skill-sf-deploy](verdicts/deploy-core.md#skill-sf-deploy) | Confirmed (checked by hand) | hard-fail | sf-deploy skill troubleshooting tells agents to run sf apex test run; installed command is sf apex run test (apex test run only exists as deprecated force alias). | `skills/sf-deploy/SKILL.md:180` |
| D19 (U049) | [skill-sf-deploy](verdicts/deploy-core.md#skill-sf-deploy) | Confirmed | wrong-result | Skill line 24 and line 61 present sfdt rollback as rolling back a deployment; per D10 it redeploys current source for the previous manifest components, so an agent would believe earlier content is restored. | `skills/sf-deploy/SKILL.md:24` |
| D20 (U076) | [apex-test-run](verdicts/test-quality.md#apex-test-run) | Confirmed | wrong-result | test --class-names only sets SFDT_TEST_CLASSES. script-runner sets SFDT_TEST_LEVEL from config.testConfig.testLevel; when that is RunLocalTests or RunAllTestsInOrg the shortcut at the top of the runner runs the whole org and ignores the class list. Only when configured. | `scripts/core/enhanced-test-runner.sh:34` |
| D21 (U079) | [apex-test-run](verdicts/test-quality.md#apex-test-run) | Confirmed | degraded | AI failure analysis grants Bash(sf apex test:*), a command spelling that does not exist, so the agent cannot run sf apex run test or get test. The inquirer confirm has no non-interactive guard (not gated by SFDT_NON_INTERACTIVE or tty). | `src/commands/test.js:46` |
| D22 (U082) | [agent-test-gate](verdicts/test-quality.md#agent-test-gate) | Confirmed (checked by hand) | wrong-result | Without --threshold the gate is the sf exit code. Installed agent test run --wait exits 1 only for ERROR-status test cases; assertion failures leave exit 0, so sfdt prints "Agent tests passed" while tests fail. | `src/commands/agent-test.js:74` |
| D23 (U083) | [agent-test-gate](verdicts/test-quality.md#agent-test-gate) | Confirmed | wrong-result | When --wait elapses installed sf returns {status:IN_PROGRESS,runId} with exit 0. Without --threshold sfdt reports passed. With --threshold it fails closed but with the misleading "no parseable results" message and no resume hint. | `src/commands/agent-test.js:46` |
| D24 (U087) | [static-analysis-code-analyzer](verdicts/test-quality.md#static-analysis-code-analyzer) | Confirmed | wrong-result | code-analyzer.sh cats the v5 output file; code-analyzer-core writes JSON.stringify(...,2) (multi-line). parseQualityLines tests each line separately, finds no JSON line and returns PASS with zero violations. Sample run: indented JSON gives PASS; one-line gives FAIL. | `src/lib/gui-server/parsers.js:69` |
| D25 (U104) | [skills-with-sfdt-routing](verdicts/test-quality.md#skills-with-sfdt-routing) | Confirmed (checked by hand) | hard-fail | sf-test skill lists sf apex test run on lines 33, 42, 52 and 61; installed command is sf apex run test. | `skills/sf-test/SKILL.md:33` |
| D26 (U113) | [org-monitor-checks](verdicts/org-health.md#org-monitor-checks) | Confirmed | wrong-result | checkDeprecatedApi queries EventLogFile for ApiTotalUsage rows and warns if any exist; it never downloads the log or reads API version. Any org with normal API traffic gets a warn that says legacy usage, a false positive. | `src/lib/monitor-runner.js:250` |
| D27 (U115) | [monitor-backup](verdicts/org-health.md#monitor-backup) | Confirmed (checked by hand) | wrong-target | runBackup fetches inventory from the named org, then parallelRetrieve runs sf project retrieve start without --target-org, so the backup reads the sf default org, labelled with the requested alias. | `src/lib/parallel-retrieve.js:31` |
| D28 (U116) | [monitor-backup](verdicts/org-health.md#monitor-backup) | Confirmed | wrong-target | Retrieve runs with cwd set to the backup folder and no --output-dir. sf resolves the enclosing sfdx project and writes into its package directories (the working source tree); the timestamped folder stays empty. If backupDir is outside the project, sf fails for no project. | `src/lib/monitor-runner.js:334` |
| D29 (U125) | [data-set-seeding](verdicts/data-dev.md#data-set-seeding) | Confirmed (checked by hand) | hard-fail | Ref M1: sf data delete bulk has no --query (only --file, --sobject, --wait, --line-ending, --hard-delete). Every sfdt data delete object is recorded as error. Fails closed; nothing deleted. | `src/lib/data-runner.js:173` |
| D30 (U126) | [data-set-seeding](verdicts/data-dev.md#data-set-seeding) | Confirmed (checked by hand) | hard-fail | Installed data import bulk and upsert bulk have no --async flag (only --wait). With sfdt data --async the command is rejected. Omitting --wait is the supported async form, resumed via sf data import resume. | `src/lib/data-runner.js:434` |
| D31 (U140) | [events-streaming](verdicts/data-dev.md#events-streaming) | Confirmed (checked by hand) | hard-fail | Ref M6: org-session reads accessToken from sf org display --json. Installed plugin-org returns a fixed redaction string there, which is truthy, so the CometD client sends it as bearer token and cannot authenticate. Source verified. | `src/lib/org-session.js:144` |
| D32 (U150) | [record-triggered-flow-conflicts](verdicts/browser-platform.md#record-triggered-flow-conflicts) | Confirmed | wrong-target | Extension Activate/Deactivate sends {kind:rollback, flowApiName, toVersion} with no org; bridge uses options.targetOrg ?? config.defaultOrg. A flow open in another org is changed in the bridge default org. Deactivate (toVersion 0) has no confirm. | `extension/features/trigger-conflicts.ts:292` |
| D33 (U151) | [bridge-flow-deploy-activate](verdicts/browser-platform.md#bridge-flow-deploy-activate) | Confirmed | wrong-target | DeployRequest and RollbackRequest carry only an optional targetOrg; extension sends none. Runners default to config.defaultOrg, so browser deploys land in the bridge default org with no org identity check. | `packages/flow-core/src/bridge-contract.ts:66` |
| D34 (U153) | [mcp-server-core](verdicts/agent-surface.md#mcp-server-core) | Confirmed with correction (checked by hand) | degraded | Default "sf mcp start" does not exist in installed CLI (confirmed). But the work-item patterns do match installed @salesforce/mcp tool names (list_devops_center_work_items etc.); calls use targetOrg instead of usernameOrAlias, so they fail and are swallowed. Only the pipeline patterns match nothing. Correction: Fix: default command and args are dead; patterns match DevOps Center work-item tools but with wrong arg name, and could invoke mutating tools. Rebuild on sf devops JSON, not only remove. | `src/lib/mcp-client.js:26` |
| D35 (U162) | [mcp-events-tools](verdicts/agent-surface.md#mcp-events-tools) | Confirmed (checked by hand) | hard-fail | Same defect as D31 (M6) reached through MCP events tools: getOrgSession takes the redaction text as access token, so CometD handshake fails. Needs sf org auth show-access-token --json. | `src/lib/org-session.js:144` |
| D36 (U164) | [mcp-record-data-tools](verdicts/agent-surface.md#mcp-record-data-tools) | Confirmed (checked by hand) | hard-fail | sfdt_data_delete runs sfdt data delete --yes --json, which reaches the same data-runner call with unsupported --query (M1). Every object ends in error; nothing deleted. | `src/lib/data-runner.js:173` |
| D37 (U174) | [vscode-command-center](verdicts/ide-platform.md#vscode-command-center) | Confirmed | wrong-result | applyOrgColor runs on every view refresh and calls workbench.update(colorCustomizations, next\|undefined, Workspace). That replaces the whole workspace value, and with tint off or unmatched it sets undefined, deleting the user's own workspace colour customisations. | `vscode/src/extension.ts:482` |
| D38 (U180) | [project-init](verdicts/ide-platform.md#project-init) | Confirmed (checked by hand) | degraded | init asks "Enable DevOps Center MCP (requires sf mcp)" and template defaults to command sf, args [mcp,start]. The installed CLI has no sf mcp. Disabled by default, so impact is only when a user opts in. | `src/commands/init.js:189` |

## Evidence per item

### D01: Smart validate: never pass NoTestRun to sf project deploy validate; map it to RunSpecifiedTests or RunLocalTests, or use deploy start --dry-run for no-test sandbox checks.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** Read src/lib/smart-deploy.js:309 (returns NoTestRun) and the installed validate command's flag list: its test-level choices are RunAllTestsInOrg, RunLocalTests, RunSpecifiedTests and RunRelevantTests.
- `src/lib/smart-deploy.js:309`: returns NoTestRun
- `src/commands/deploy.js:99-105`: buildCmd passes testLevel to validate
- `evidence/installed-sf-commands.md:677`: validate test-level enum has no NoTestRun

### D02: MCP sfdt_validate must run a real validation and return the job id; today --dry-run only prints the plan and exits 0.

- **Status:** Confirmed · **Method:** source-read
- `src/lib/mcp-server.js:1830`: runs deploy --dry-run
- `src/commands/deploy.js:305`: dryRun passed to runScript
- `src/lib/script-runner.js:121-142`: dryRun prints plan, returns exitCode 0

### D03: Forward --org as SFDT_TARGET_ORG on the standard and --source-dir paths; today the script deploys to config.defaultOrg.

- **Status:** Confirmed · **Method:** source-read
- `src/commands/deploy.js:262-300`: extraEnv lacks SFDT_TARGET_ORG
- `scripts/core/deployment-assistant.sh:1434`: TARGET_ORG falls back to SFDT_DEFAULT_ORG

### D04: Guard the quick-deploy prompt with SFDT_NON_INTERACTIVE and archive or notify only after a confirmed successful promotion.

- **Status:** Confirmed · **Method:** source-read
- `scripts/core/deployment-assistant.sh:1149-1161`: unguarded read, cancel returns 0
- `scripts/core/deployment-assistant.sh:1535-1537`: archive and notify success after run_quick_deploy

### D05: Pass --target-org to every batched retrieve; today the inventory comes from the chosen alias but the retrieve hits the sf default org.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** Read src/lib/parallel-retrieve.js:31: the sf project retrieve start call has no --target-org argument.
- `src/lib/parallel-retrieve.js:31`: execa without --target-org
- `src/commands/pull.js:154`: caller passes no org
- `evidence/installed-sf-commands.md:692`: target-org is optional only via default

### D06: After a delta pull, upsert retrieved rows without pruning; prune only when the full fresh inventory is passed.

- **Status:** Confirmed · **Method:** source-read
- `src/commands/pull.js:166-177`: successInventory = delta only
- `src/lib/pull-cache.js:64-73`: deleteStale prunes per type

### D07: Remove --source-dir from the retrieve preview call.

- **Status:** Confirmed · **Method:** source-read, installed-digest
- `src/commands/pull.js:101`: --source-dir on preview
- `evidence/installed-sf-commands.md:689`: preview flags list

### D08: Remove --verbose from the retrieve start call, or rename the menu entry to what it does.

- **Status:** Confirmed · **Method:** source-read, installed-digest
- `src/commands/pull.js:104`: --verbose on retrieve start
- `evidence/installed-sf-commands.md:692`: retrieve start flags, no verbose

### D09: Parse result.toRetrieve, toDelete, conflicts and ignored (fullName, type, operation); today the filter fails and drift is always reported clean.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-plugin-source, sample-run
- **Hand check:** Read the installed plugin-deploy-retrieve lib/utils/previewOutput.js:138-141 (result is an object with ignored, conflicts, toDeploy, toRetrieve, toDelete). Ran both jq filters from scripts/ops/drift.sh:61-72 on a sample of that shape: both error, and the script's `|| true` leaves the list empty.
- `scripts/ops/drift.sh:60-70`: filters assume list of entries
- `plugin-deploy-retrieve/lib/utils/previewOutput.js:152-157`: return shape of compileResults
- `work/defects/preview.json`: jq: Cannot index array with string fullName

### D10: Deploy the earlier release's content: check out the prior release tag into a git worktree, or use a pre-deploy snapshot, and add destructiveChanges for components created since.

- **Status:** Confirmed · **Method:** source-read
- `scripts/ops/rollback.sh:155-158`: deploy start --manifest SELECTED
- `scripts/ops/rollback.sh:130`: prints "will deploy manifest"

### D11: Exclude *-destructiveChanges.xml from candidates and order by deploy time, not version sort of file names.

- **Status:** Confirmed · **Method:** source-read
- `scripts/ops/rollback.sh:51-52`: find *.xml | sort -V | tail -5
- `scripts/core/deployment-assistant.sh:1326-1332`: destructiveChanges archived into deployed/
- `scripts/ops/rollback.sh:74-76`: non-interactive takes [-2]

### D12: Correct the MCP sfdt_rollback description and add org and manifest arguments.

- **Status:** Confirmed · **Method:** source-read
- `src/lib/mcp-server.js:174-175`: description and schema
- `src/lib/mcp-server.js:1887`: runs rollback --json with no org

### D13: Until rebuilt, relabel the command 'redeploy previous manifest' in help, docs and the sf-deploy skill.

- **Status:** Confirmed · **Method:** source-read
- `scripts/ops/rollback.sh:155`: deploy start --manifest
- `docs/USAGE.md:304`: documented as rollback

### D14: Add --code-coverage to the test run, or read coverage from the validation job; today the gate reads 0% and fails.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-plugin-source, installed-digest
- **Hand check:** Read the installed apex-node lib/src/tests/utils.js:148-177: orgWideCoverage is set only inside `if (codeCoverage)`. scripts/ops/preflight.sh:109-114 runs the tests without --code-coverage.
- `scripts/ops/preflight.sh:108-111`: run without --code-coverage
- `scripts/ops/preflight.sh:147`: default "0%"
- `apex-node/lib/src/tests/utils.js:150,175`: coverage computed only if codeCoverage

### D15: Until merged, read .Outcome, .FullName and .Message from the JSON result.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-plugin-source
- **Hand check:** Read the installed plugin-apex lib/reporters/jsonReporter.js:24-38 (keys are Outcome, FullName, Message) and scripts/ops/smoke.sh:119-122 (reads outcome, fullName, message).
- `scripts/ops/smoke.sh:119-122`: lowercase keys
- `plugin-apex/lib/reporters/jsonReporter.js:30-36`: Outcome, FullName, Message keys

### D16: Replace sf apex list with sf org list metadata --metadata-type ApexClass for the key-class check.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** The installed CLI's command list has no `sf apex list`; the only match is `sf apex list log`.
- `scripts/ops/smoke.sh:147`: sf apex list
- `evidence/installed-sf-commands.md:460-462`: org list metadata flags

### D17: Pass the --source alias as --target-org to the retrieve; today content is pulled from the sf default org.

- **Status:** Confirmed · **Method:** source-read
- `src/commands/retrofit.js:70-72`: inventory from source, retrieve without org
- `src/lib/parallel-retrieve.js:31`: no --target-org

### D18: Replace sf apex test run with sf apex run test.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** The installed CLI's command list has `sf apex run test`; `apex test run` is not a command.
- `skills/sf-deploy/SKILL.md:180`: sf apex test run
- `evidence/installed-sf-commands.md:132-133`: apex run test, alias force apex test run

### D19: Remove or reword the sfdt rollback line until rollback restores earlier content.

- **Status:** Confirmed · **Method:** source-read
- `skills/sf-deploy/SKILL.md:24`: sfdt rollback # roll back a deployment
- `scripts/ops/rollback.sh:155`: deploy start --manifest

### D20: Make --class-names force RunSpecifiedTests for that run so the whole-org shortcut is skipped.

- **Status:** Confirmed · **Method:** source-read
- `scripts/core/enhanced-test-runner.sh:34-52`: shortcut exits before class handling
- `src/lib/script-runner.js:66-68`: SFDT_TEST_LEVEL from config
- `src/commands/test.js:172`: class-names sets only SFDT_TEST_CLASSES

### D21: Change the AI Bash grant to sf apex run test and sf apex get test, and skip the confirm prompt in non-interactive runs.

- **Status:** Confirmed · **Method:** source-read, installed-digest
- `src/commands/test.js:46`: Bash(sf apex test:*)
- `src/commands/test.js:25`: unguarded inquirer prompt
- `evidence/installed-sf-commands.md:132`: real command is apex run test

### D22: Always grade from parsed results (default threshold 100) and never treat a zero sf exit code alone as a pass.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-plugin-source
- **Hand check:** Read the installed plugin-agent lib/commands/agent/test/run.js:142-148: the comment and code set exit code 1 only for test cases with status ERROR. src/commands/agent-test.js sets passed from the exit code when no threshold is given.
- `src/commands/agent-test.js:73-77`: exit code authoritative when no threshold
- `plugin-agent/lib/commands/agent/test/run.js:140-148`: assertion failures do not set exit code

### D23: Treat status IN_PROGRESS or missing test cases as unfinished: fail, print the run id and offer sf agent test resume.

- **Status:** Confirmed · **Method:** source-read, installed-plugin-source
- `plugin-agent/lib/commands/agent/test/run.js:117-131`: poll timeout returns IN_PROGRESS, exit 0
- `src/commands/agent-test.js:44-48`: exit 0 sets passed true

### D24: Emit the Code Analyzer JSON on one line or parse the whole stdout buffer, and never return PASS when no result JSON is found.

- **Status:** Confirmed · **Method:** source-read, installed-plugin-source, sample-run
- `src/lib/gui-server/parsers.js:69-75`: per-line JSON.parse; no line returns PASS
- `code-analyzer-core/dist/output-formats/results/json-run-results-format.js:15`: indent 2
- `scripts/quality/code-analyzer.sh:183`: cat of the file

### D25: Replace sf apex test run with sf apex run test on all four lines.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** Same check as D18 against the installed CLI's command list.
- `skills/sf-test/SKILL.md:33`: sf apex test run (also 42,52,61)
- `evidence/installed-sf-commands.md:132`: sf apex run test

### D26: Make deprecated-api download each ApiTotalUsage log and count calls by API version; warn only for retired or deprecated versions (30 and below, then 31-40).

- **Status:** Confirmed · **Method:** source-read
- `src/lib/monitor-runner.js:250-262`: warn if rows exist; no version check

### D27: Pass --target-org <alias> to the batched retrieve so the backup reads the org named on the command line.

- **Status:** Confirmed (checked by hand) · **Method:** source-read
- **Hand check:** Same call as D05: src/lib/monitor-runner.js:326-346 passes the alias to the inventory step only.
- `src/lib/monitor-runner.js:331-337`: inventory by alias, retrieve w/o org
- `src/lib/parallel-retrieve.js:31`: no --target-org

### D28: Pass --output-dir (inside the project, outside package directories) so files land in the timestamped backup folder, not the working source tree.

- **Status:** Confirmed · **Method:** source-read, installed-digest
- `src/lib/monitor-runner.js:334-336`: cwd outDir, no --output-dir
- `evidence/installed-sf-commands.md:692`: retrieve start has --output-dir

### D29: Replace the --query delete with sf data export bulk --query to a CSV of Ids followed by sf data delete bulk --file. Today every sfdt data delete fails.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** The installed `sf data delete bulk` flag list has no --query.
- `src/lib/data-runner.js:173`: --query on delete bulk
- `evidence/installed-sf-commands.md:227`: delete bulk flags

### D30: Stop passing --async to sf data import bulk and upsert bulk. Omit --wait instead and return the job id for sf data import resume.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** The installed `sf data import bulk` and `sf data upsert bulk` flag lists have no --async; src/lib/data-runner.js:434 and :450 pass it.
- `src/lib/data-runner.js:434,449`: --async pushed
- `evidence/installed-sf-commands.md:244,265`: import and upsert bulk flags
- `evidence/installed-sf-commands.md:246`: import resume exists

### D31: Read the token from sf org auth show-access-token --json --no-prompt instead of sf org display. Until then sfdt events tail cannot authenticate.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-plugin-source, installed-digest
- **Hand check:** Read the installed plugin-org lib/commands/org/display.js:51,72: accessToken is always a fixed redaction string.
- `src/lib/org-session.js:144-153`: uses result.accessToken
- `plugin-org/lib/commands/org/display.js:51,72`: accessToken: redacted message
- `evidence/installed-sf-commands.md:402`: org auth show-access-token exists

### D32: Send the browser org's id with Activate/Deactivate, refuse when it differs from the bridge target org, and ask for confirmation before deactivating.

- **Status:** Confirmed · **Method:** source-read
- `extension/features/trigger-conflicts.ts:292`: call without targetOrg
- `src/lib/flow-rollback-runner.js:113`: falls back to config.defaultOrg
- `src/lib/bridge/routes.js:297`: targetOrg only if present

### D33: Add a required org id (or instance host) to deploy and rollback requests; the bridge resolves the target org's id and rejects a mismatch before running sf.

- **Status:** Confirmed · **Method:** source-read
- `packages/flow-core/src/bridge-contract.ts:66,86`: optional targetOrg only
- `src/lib/flow-deploy-runner.js:83`: targetOrg ?? config.defaultOrg

### D34: Remove SalesforceMcpClient and the mcp.salesforce.* config, or rebuild DevOps context on sf devops JSON. Default 'sf mcp start' does not exist and its tool-name patterns match no current Salesforce server.

- **Status:** Confirmed with correction (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** The installed CLI's command list has no `sf mcp` topic; src/lib/mcp-client.js:26 defaults to it. The checker's correction on tool-name patterns stands.
- `src/lib/mcp-client.js:26`: default sf mcp start
- `src/lib/mcp-client.js:8-9`: patterns
- `dx-mcp-tools-digest.md:69`: list_devops_center_work_items takes usernameOrAlias

### D35: Obtain the session token from sf org auth show-access-token --json; sf org display now returns redaction text, so the CometD handshake cannot authenticate.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-plugin-source
- **Hand check:** Same source as D31.
- `src/lib/org-session.js:144`: accessToken from sf org display
- `src/lib/events-runner.js:208-212`: session.accessToken used as bearer

### D36: Make data delete export matching Ids with sf data export bulk --query to CSV, then call sf data delete bulk --file.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** Same source as D29.
- `src/lib/mcp-server.js:1616`: runs data delete
- `src/lib/data-runner.js:173`: --query on delete bulk

### D37: Merge the org-tint colour keys into existing workbench.colorCustomizations; the current code replaces or deletes the whole workspace value on every refresh, even with the tint off.

- **Status:** Confirmed · **Method:** source-read
- `vscode/src/extension.ts:482-486`: update with whole object or undefined
- `vscode/src/extension.ts:339`: called from refreshViews

### D38: Remove the 'DevOps Center MCP (requires sf mcp)' prompt and the `sf mcp start` template default, or repoint them at a supported server.

- **Status:** Confirmed (checked by hand) · **Method:** source-read, installed-digest
- **Hand check:** Read src/commands/init.js:189 and src/templates/sfdt.config.json:69-70; no `sf mcp` in the installed CLI.
- `src/commands/init.js:189`: prompt text
- `src/templates/sfdt.config.json:68-71`: default sf mcp start
