# Verdicts: Deploy, retrieve, compare, rollback

Part of the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md), December 2026. Salesforce evidence refs such as `devops-06` are claim ids in [../research/](../research/); `M1`-`M6` and letters `B`-`H` are in [../evidence/mechanical-findings.md](../evidence/mechanical-findings.md); "installed:" means the command or rule was read from the installed tool ([../evidence/](../evidence/)). Upgrade ids (`U001`) are listed in [../upgrade-backlog.md](../upgrade-backlog.md); defect ids (`D01`) in [../defect-checks.md](../defect-checks.md).

<a id="deploy-command"></a>

## sfdt deploy: smart delta deploy and guided manifest deploy: Upgrade

- **Family id:** `deploy-command`
- **Covers (2: cli 1, script 1):** `cli:deploy`, `script:core/deployment-assistant.sh`
- **What it does:** Two paths. --smart turns a git-ref diff into package.xml plus destructiveChanges, applies a no-overwrite list, picks a test level and runs one sf deploy or validate. The bash assistant walks manifest validate, coverage gate, quick deploy, then tag, archive, PR and notify.
- **Salesforce today:** GA: sf project deploy start, validate, quick, report and cancel, with destructive-change flags, JUnit and coverage formatters. sf project generate manifest takes no git refs. Beta: the RunRelevantTests test level and the sf project deploy pipeline commands. Lifecycle Center promotion is GA but needs its org and GitHub or Bitbucket.
- **Added value in sfdt:** Git merge-base delta with destructive split and no plugin, overwrite-protection list, a test-level table that never downgrades production, bounded AI fix loop and PR comment (src/lib/smart-deploy.js, src/commands/deploy.js). Coverage threshold before quick deploy. One env contract shared by CLI, MCP and GUI.
- **Why this verdict:** No GA Salesforce delta deploy exists and the CLI itself lists community plugins for it, so the smart path earns its place. It must change: smart validate can pass NoTestRun, which sf deploy validate rejects; the MCP validate tool validates nothing; --org is dropped on the standard path; RunRelevantTests is treated as GA at API 68.
- **Judge confidence:** high · **Impact:** high · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** Mutating path. Fixes change what CI validates and where it deploys; none of it has live-org test evidence.
- **Per surface:** Smart path (JS) is the differentiator. The 1,776-line bash assistant duplicates test-level and production detection; shrink it to validate, quick deploy and bookkeeping. MCP and GUI inherit its env-contract defects.
- **sfdt evidence:** `src/commands/deploy.js:99` (One argv, including --test-level from the selector, is reused for both start and validate.); `src/lib/smart-deploy.js:309` (Non-production delta with no impacting type returns NoTestRun.); `src/lib/smart-deploy.js:32` (RELEVANT_TESTS_GA_API = 68 switches RunRelevantTests to GA handling, production included.); `src/lib/mcp-server.js:1830` (MCP sfdt_validate runs the CLI as deploy --dry-run.); `src/lib/script-runner.js:121` (dryRun prints script path and env, then returns exitCode 0 without running the script.); `src/commands/deploy.js:279` (extraEnv starts empty; --org reaches only the run-log metadata (lines 251, 312), never SFDT_TARGET_ORG.); `scripts/core/deployment-assistant.sh:1149` (Quick-deploy confirmation prompt has no non-interactive guard.); `src/commands/deploy.js:311` (Run log written from deployResult.stdout, which is empty when stdio is inherited.)
- **Salesforce evidence:** devops-19 [GA] deploy start and validate carry destructive-change flags, coverage formatters and JUnit output.; installed: sf project deploy validate [GA] --test-level accepts RunAllTestsInOrg, RunLocalTests, RunSpecifiedTests, RunRelevantTests; NoTestRun is not accepted.; sf-cli-067 [GA] sf project generate manifest has no git-ref or diff input.; sf-cli-066 [CommunityOSS] sf plugins discover points users to sfdx-git-delta for delta deploys.; sf-cli-032 [Beta] RunRelevantTests still Beta in CLI 2.161.16 and the Winter '27 Metadata API guide.; sf-cli-068 [GA] validate then quick --job-id is the native check-then-promote path.; devops-04 [GA] sf devops promote needs a Lifecycle Center org and licence; no RunRelevantTests.
- **Upgrade items:**
  - `U001` / `D01` [broken, effort S] Smart validate: never pass NoTestRun to sf project deploy validate; map it to RunSpecifiedTests or RunLocalTests, or use deploy start --dry-run for no-test sandbox checks. (`src/commands/deploy.js:99`). Basis: installed: sf project deploy validate. Check: Confirmed (checked by hand)
  - `U002` / `D02` [broken, effort S] MCP sfdt_validate must run a real validation and return the job id; today --dry-run only prints the plan and exits 0. (`src/lib/mcp-server.js:1830`). Basis: sf-cli-068. Check: Confirmed
  - `U003` / `D03` [broken, effort S] Forward --org as SFDT_TARGET_ORG on the standard and --source-dir paths; today the script deploys to config.defaultOrg. (`src/commands/deploy.js:279`). Basis: sfdt source check. Check: Confirmed
  - `U004` [stale, effort S] Drop the version-projected GA switch for RunRelevantTests; keep it opt-in and non-production until Salesforce announces GA. (`src/lib/smart-deploy.js:32`). Basis: sf-cli-032; devops-06
  - `U005` / `D04` [broken, effort S] Guard the quick-deploy prompt with SFDT_NON_INTERACTIVE and archive or notify only after a confirmed successful promotion. (`scripts/core/deployment-assistant.sh:1149`). Basis: sfdt source check (packet lead, prompt confirmed). Check: Confirmed
  - `U006` [gap, effort M] Run validate with --json, keep the job id, and offer sf project deploy quick on the smart path; stop scraping 0Af ids from human output. (`src/commands/deploy.js:114`). Basis: sf-cli-068
  - `U007` [gap, effort S] Fail, not warn, when changed files cannot be mapped to a metadata type, until the mapper uses the Salesforce registry. (`src/commands/deploy.js:82`). Basis: mechanical G
  - `U008` [stale, effort S] Replace API version fallbacks 63.0 (smart path) and 62.0 (assistant) with the api-version registry value, 68.0 today. (`src/lib/smart-deploy.js:343`). Basis: mechanical F; platform-api-01

<a id="deploy-manager-legacy"></a>

## Environment-menu deployment manager (sfdt deploy --managed): Remove

- **Family id:** `deploy-manager-legacy` (check id V01)
- **Covers (1: script 1):** `script:core/deploy-manager.sh`
- **What it does:** Interactive ten-option bash menu behind sfdt deploy --managed: deploy manifest/package.xml to named development, staging or production environments, custom manifest deploy, emergency rollback and utility entries.
- **Salesforce today:** GA: sf project deploy start, validate and quick cover every deploy this menu attempts. Lifecycle Center offers named pipeline stages at GA for teams with its org.
- **Added value in sfdt:** none demonstrated
- **Why this verdict:** Five of ten menu options call functions defined nowhere. The org check iterates sf org list --json as a flat array and reads environments.<env>.org_alias, a key no sfdt template writes, so options 1 to 3 cannot find an org. USAGE.md describes it as managed-package deployment, which it is not.
- **Corrected after checks:** Checks confirmed the removal and widened its footprint: the flag is also advertised in shell completion and the sfdt-cli skill.
- **Judge confidence:** high · **Impact:** low · **Effort:** S · **Serves:** teams, solo
- **Risk:** Low. Anyone who got options 1 to 4 working must move to the standard manifest deploy.
- **Deprecation path (corrected after checks):** Next minor: --managed prints a removal notice pointing to sfdt deploy and sfdt deploy --smart. Following minor: delete the flag, the script, the USAGE.md section, the shell-completion entry and the sfdt-cli skill references, and regenerate the command catalog. Carry its backup-before-deploy idea into the rollback rebuild. No data to migrate.
- **sfdt evidence:** `scripts/core/deploy-manager.sh:280` (Calls component_specific_deployment; grep finds only call sites for all five such functions.); `scripts/core/deploy-manager.sh:71` (Reads org_alias; only this script and shared.sh mention that key.); `scripts/core/deploy-manager.sh:72` (Treats .result of sf org list --json as a flat array; the assistant reads .result.nonScratchOrgs.); `src/commands/deploy.js:275` (--managed swaps in core/deploy-manager.sh.)
- **Salesforce evidence:** installed: sf project deploy start [GA] Manifest deploy with test level, destructive flags and wait is native.; devops-19 [GA] Test levels and destructive changes supported on start and validate.; devops-04 [GA] Named stage promotion exists in sf devops for Lifecycle Center orgs.
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. sf project deploy start, validate and quick are GA with test-level and destructive flags, so the remove stands. Secondary 'Lifecycle Center' stage claim is real (renamed from DevOps Center, Oct 2026) but its GA label is unconfirmed; the removal does not need it.
  - Claim about sfdt code accurate? **holds**. Cited lines accurate: component_specific_deployment and validation_only_deployment have only call sites; org check reads .result[] flat and environments.<env>.org_alias. Only live consumers are the --managed flag, its test, completion, generated catalog and USAGE.md.
  - Added-value argument holds? **holds**. Remove stands. The menu cannot deploy: it reads org_alias while the template writes orgAlias, five options call undefined functions, and it is prompt-only with no MCP, GUI or CI caller. Carry its one sound idea (retrieve a backup before deploy, restore on failure) into sfdt rollback.

<a id="manifest-from-git"></a>

## package.xml from a git diff, manifest GUI pages and the shared type mapper: Upgrade

- **Family id:** `manifest-from-git`
- **Covers (3: cli 1, gui 2):** `cli:manifest`, `gui:manifest-builder`, `gui:manifests`
- **What it does:** Diffs two git refs from their merge-base, maps changed files to metadata members and writes package.xml plus destructiveChanges.xml, with package-directory filtering and release-named outputs. GUI pages build and browse manifests. The same mapper feeds smart deploy, retrofit, compare and release.
- **Salesforce today:** GA: sf project generate manifest builds from --metadata, --source-dir or --from-org, with pre, post and destroy types; no git-ref input. The CLI's plugin list points to community sfdx-git-delta. The deploy library registers 544 metadata types. Decomposed source behaviours remain Beta.
- **Added value in sfdt:** Offline git-diff manifest with merge-base scoping, destructive split, package-directory filter and release naming (src/commands/manifest.js); option-injection guard on refs (src/lib/git-utils.js); MCP tool and GUI builder on the same writer.
- **Why this verdict:** Salesforce has no GA git-aware manifest, so keep. The engine is a hand-written table of about 37 suffixes against 544 registered types: anything else is skipped, and API 68 agent types and UIBundle are missing. Move type resolution to the Salesforce registry.
- **Judge confidence:** high · **Impact:** high · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** Registry adoption adds a dependency and changes member naming for edge types; needs golden-file tests.
- **Per surface:** The mapper is shared by smart deploy, retrofit, compare and release, so this one change lifts five features.
- **sfdt evidence:** `src/lib/metadata-mapper.js:11` (getMetadataType maps by folder or filename suffix; everything else is UNKNOWN.); `src/lib/metadata-mapper.js:138` (Rename lines keep only the new path; the old member is never deleted.); `src/commands/manifest.js:36` (Fallback API version 63.0.); `src/commands/manifest.js:169` (AI dependency session defaults on whenever features.ai is set.); `gui/src/pages/ManifestBuilder.jsx:11` (GUI keeps its own hard-coded metadata type list.)
- **Salesforce evidence:** sf-cli-067 [GA] generate manifest: metadata, source-dir or from-org inputs only.; installed: @salesforce/source-deploy-retrieve 13.14.5 [GA] 544 registered types, 70 added since June 2025 (mechanical G).; platform-api-25 [GA] API 68 adds AiAgentDefinition and AiAgentDefinitionVersion.; platform-api-15 [GA] UIBundle deploys with standard sf deploy commands.; sf-cli-066 [CommunityOSS] Official CLI surfaces sfdx-git-delta for git-delta manifests.; oss-peers-10 [CommunityOSS] sfdx-git-delta 7.x is MIT and usable as a node module.; sf-cli-061 [Beta] Decomposed source behaviours change the file-to-member mapping; watch.
- **Upgrade items:**
  - `U009` [stale, effort M] Resolve types and members through @salesforce/source-deploy-retrieve (or embed sfdx-git-delta) instead of the suffix table; treat unmapped changed files as an error. (`src/lib/metadata-mapper.js:11`). Basis: mechanical G; sf-cli-066
  - `U010` [stale, effort S] Cover AiAgentDefinition, AiAgentDefinitionVersion and UIBundle, which arrive with registry adoption. (`src/lib/metadata-mapper.js:26`). Basis: platform-api-25; platform-api-15
  - `U011` [gap, effort S] On a git rename, add the old member to destructiveChanges. (`src/lib/metadata-mapper.js:138`). Basis: sfdt source check; destructive flags GA per devops-19
  - `U012` [stale, effort S] Replace the 63.0 fallbacks with the api-version registry value, 68.0 today. (`src/commands/manifest.js:36`). Basis: mechanical F; platform-api-01
  - `U013` [gap, effort S] Make the AI dependency session opt-in when stdin is not a TTY, so MCP and CI runs never start an interactive session. (`src/commands/manifest.js:169`). Basis: sfdt source check
  - `U014` [stale, effort S] Feed the GUI Manifest Builder and Manifests type pickers from the same registry. (`gui/src/pages/ManifestBuilder.jsx:11`). Basis: mechanical G

<a id="shell-twin-libs"></a>

## Bash twins of the JS mapper and git helpers: Merge

- **Family id:** `shell-twin-libs` (check id V02)
- **Covers (2: script 2):** `script:lib/metadata-parser.sh`, `script:lib/git-utils.sh`
- **What it does:** Bash copies of two JS libraries. metadata-parser.sh maps file paths to metadata types for the release-manifest script; git-utils.sh gives the ops scripts tag, diff, clean-tree and merge-base helpers.
- **Salesforce today:** GA: the Salesforce deploy library's metadata registry (544 types) is the authoritative path-to-type source, and sf project generate manifest uses it.
- **Added value in sfdt:** none demonstrated beyond the JS versions; the shell mapper's one extra is a customPatterns override file.
- **Why this verdict:** metadata-parser.sh is a second hand-kept mapper that has drifted from src/lib/metadata-mapper.js (no ValidationRule, RecordType, FlexiPage or StaticResource), so release manifests and smart deploys can disagree on the same diff. One writer should serve both.
- **Corrected after checks:** Checks found only the bash release writer uses these libraries. Four ops scripts source git-utils.sh without calling it, and customPatterns is never applied.
- **Judge confidence:** high · **Impact:** medium · **Effort:** M · **Serves:** teams, solo
- **Risk:** Release manifests may list more components once the fuller JS mapping applies; diff outputs before switching.
- **Per surface:** Priority is metadata-parser.sh. git-utils.sh is 47 lines with no Salesforce surface and can go when the bash scripts are next touched.
- **Deprecation path (corrected after checks):** Internal, no user-facing change. Remove the unused source lines from preflight.sh, smoke.sh, rollback.sh and drift.sh first, or those scripts abort at startup. Then delete both libraries together with the bash release writer. customPatterns needs no port. The lasting fix is type resolution through the Salesforce registry, not another hand-kept table.
- **sfdt evidence:** `src/lib/metadata-mapper.js:5` (Header says the JS mapper mirrors scripts/lib/metadata-parser.sh.); `scripts/lib/metadata-parser.sh:27` (Hard-coded get_metadata_type; grep count for ValidationRule, RecordType, FlexiPage, StaticResource is zero.); `scripts/core/generate-release-manifest.sh:27` (Only consumer of the shell mapper.); `scripts/lib/git-utils.sh:27` (Two-dot diff with no ref validation, unlike the JS helper.)
- **Salesforce evidence:** installed: @salesforce/source-deploy-retrieve 13.14.5 [GA] Registry of 544 metadata types (mechanical G).
- **Independent checks:**
  - Salesforce capability real and GA? **not-applicable**. Internal de-duplication of two bash twins. The only Salesforce fact (544-type registry in source-deploy-retrieve) is a supporting aside and does not decide the merge.
  - Claim about sfdt code accurate? **partly**. Judge says ops scripts inline the git helpers they use; preflight, smoke, rollback and drift source git-utils.sh but call none of its functions. Only generate-release-manifest.sh uses them. customPatterns is dead: load_custom_mappings is never called.
  - Added-value argument holds? **holds**. Merge stands and is stronger than stated: customPatterns is loaded but never applied, and preflight, smoke, rollback and drift source git-utils.sh without calling any of it. Only generate-release-manifest.sh uses either lib, so both go with V06.

<a id="pull"></a>

## sfdt pull: cache-based delta retrieve and pull menu: Upgrade

- **Family id:** `pull`
- **Covers (2: cli 1, gui 1):** `cli:pull`, `gui:pull`
- **What it does:** Lists org metadata with last-modified dates, compares it with a per-org SQLite cache and retrieves only new or changed components in parallel batches. The interactive menu adds preview, full pull, tracking reset, profiles and named pull groups. The GUI page drives the same command.
- **Salesforce today:** GA: sf project retrieve start and retrieve preview. On source-tracked orgs a flag-less retrieve pulls only remote changes; production and untracked sandboxes have no tracking. Announced, still only a warning in CLI 2.161.16: flag-less retrieve will require a tracked org.
- **Added value in sfdt:** Delta retrieve for orgs without source tracking, from listMetadata dates against a local cache (src/lib/pull-cache.js); batched, bounded-parallel retrieves with per-batch error isolation (src/lib/parallel-retrieve.js); named pull groups.
- **Why this verdict:** The cache fills a real gap for production and untracked sandboxes, so keep it there. It is wrong today: retrieves ignore the selected org, each delta pull drops the other cached members of every type it touched, and two menu actions pass flags the CLI does not have. On tracked orgs, call native tracking instead.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** teams, solo
- **Risk:** Retrieves write into the working tree; a wrong-org retrieve can overwrite local source with another org's metadata.
- **Per surface:** Preview, verbose pull, reset tracking and the cache-off path are plain pass-throughs to sf; only the cache engine and pull groups are sfdt's own.
- **sfdt evidence:** `src/lib/parallel-retrieve.js:31` (sf project retrieve start is run with --metadata only; no --target-org.); `src/commands/pull.js:177` (updateCache receives only the successfully retrieved subset.); `src/lib/pull-cache.js:64` (DELETE ... name NOT IN the passed names prunes every other cached member of that type.); `src/commands/pull.js:101` (retrieve preview is called with --source-dir arguments.); `src/commands/pull.js:104` (retrieve start is called with --verbose.); `src/lib/org-inventory.js:137` (sf org list metadata is called per type with no --folder.)
- **Salesforce evidence:** installed: sf project retrieve preview [GA] Flags are --ignore-conflicts, --target-org and --concise only.; installed: sf project retrieve start [GA] No --verbose flag in CLI 2.161.16.; sf-cli-068 [GA] Preview and conflict detection work only where the org allows source tracking.; sf-cli-039 [Announced] Flag-less retrieve to require a tracked org; still a warning.; installed: sf org list metadata [GA] Takes --folder for folder-based types.
- **Upgrade items:**
  - `U015` / `D05` [broken, effort S] Pass --target-org to every batched retrieve; today the inventory comes from the chosen alias but the retrieve hits the sf default org. (`src/lib/parallel-retrieve.js:31`). Basis: installed: sf project retrieve start. Check: Confirmed (checked by hand)
  - `U016` / `D06` [broken, effort S] After a delta pull, upsert retrieved rows without pruning; prune only when the full fresh inventory is passed. (`src/lib/pull-cache.js:64`). Basis: sfdt source check. Check: Confirmed
  - `U017` / `D07` [broken, effort S] Remove --source-dir from the retrieve preview call. (`src/commands/pull.js:101`). Basis: installed: sf project retrieve preview. Check: Confirmed
  - `U018` / `D08` [broken, effort S] Remove --verbose from the retrieve start call, or rename the menu entry to what it does. (`src/commands/pull.js:104`). Basis: installed: sf project retrieve start. Check: Confirmed
  - `U019` [gap, effort M] Detect a source-tracked target and use native tracking (preview, flag-less retrieve) there; reserve the cache for untracked orgs. (`src/commands/pull.js:119`). Basis: sf-cli-068; sf-cli-039
  - `U020` [gap, effort M] List folder-based types (Report, Dashboard, Document, EmailTemplate) with --folder, or exclude them explicitly. (`src/lib/org-inventory.js:137`). Basis: installed: sf org list metadata

<a id="drift"></a>

## Org drift detection (CLI, script, GUI page, Chrome tool): Upgrade (judge said Thin-wrap)

- **Family id:** `drift` (check id V03)
- **Covers (4: cli 1, chrome 1, gui 1, script 1):** `cli:drift`, `script:ops/drift.sh`, `gui:drift`, `chrome:drift-check`
- **What it does:** Runs sf project retrieve preview --json against the target org, buckets entries into Added, Modified and Deleted, prints a report and writes logs/drift-latest.json for the GUI page, the Chrome bridge tool and MCP. Interactively offers a retrieve to resolve.
- **Salesforce today:** GA: sf project retrieve preview and deploy preview report what would be retrieved or deployed, conflicts and ignored files, as JSON, for orgs with source tracking only. No GA first-party drift report for production or untracked sandboxes. Salesforce's skills pack has a two-org drift skill, as agent guidance with no stability guarantee.
- **Added value in sfdt:** A persisted drift snapshot (drift-latest.json) and summary that GUI, Chrome, MCP and CI can read (scripts/ops/drift.sh:116). The detection itself is the native command.
- **Why this verdict:** The core is one GA command, so wrap it thinly. The parser expects a list with a state field; the installed CLI returns an object of toRetrieve, toDelete, conflicts and ignored arrays, so the jq filter errors and every run reports clean. Keep the snapshot layer; send untracked orgs to compare.
- **Changed after checks:** Changed from thin-wrap by the added-value check. The Salesforce command sfdt wraps works only on source-tracked orgs. Release managers ask about drift on production and untracked sandboxes, where it cannot run and sfdt compare only matches names. Wrap the command thinly on tracked orgs, fix the parser, and build a retrieve-and-diff for untracked orgs.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** A drift check that always says clean is worse than none; fix or disable before the next release.
- **Per surface:** GUI page, Chrome drift tool and MCP sfdt_drift all read the same snapshot, so they are wrong together and fixed together.
- **sfdt evidence:** `scripts/ops/drift.sh:40` (Detection is sf project retrieve preview --target-org --json.); `scripts/ops/drift.sh:61` (jq expects .result.files[] or .result[] with .state; run on the real shape it exits 5 with no output.); `scripts/ops/drift.sh:113` (Every component type is written as Unknown.); `src/commands/drift.js:25` (Command is a runScript call plus a re-read of the snapshot for --json.); `extension/features/bridge-tools.ts:11` (Chrome drift tool returns or refreshes the same snapshot through the bridge.)
- **Salesforce evidence:** sf-cli-068 [GA] retrieve preview and deploy preview are GA; conflict detection only on source-tracked orgs.; installed: sf project retrieve preview [GA] plugin-deploy-retrieve 4.4.15 returns {ignored, conflicts, toDeploy, toDelete, toRetrieve}; creates SourceTracking first.; dx-mcp-skills-10 [GA] afv-skills dx-org-analyze gives a two-org drift score; agent guidance only.
- **Upgrade items:**
  - `U021` / `D09` [broken, effort S] Parse result.toRetrieve, toDelete, conflicts and ignored (fullName, type, operation); today the filter fails and drift is always reported clean. (`scripts/ops/drift.sh:61`). Basis: installed: sf project retrieve preview. Check: Confirmed (checked by hand)
  - `U022` [gap, effort S] Write the real metadata type into the snapshot instead of Unknown. (`scripts/ops/drift.sh:113`). Basis: installed: sf project retrieve preview
  - `U023` [gap, effort S] Add sf project deploy preview for the local-to-org direction and an opt-in non-zero exit on drift so CI can gate on it. (`scripts/ops/drift.sh:40`). Basis: sf-cli-068
  - `U024` [gap, effort M] On orgs without source tracking, say so and hand off to the compare inventory diff instead of failing. (`src/commands/drift.js:25`). Basis: sf-cli-068
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. retrieve preview and deploy preview are GA and installed; the plugin text says source tracking is never available on production, so conflicts and a useful diff exist only for tracked orgs. The two-org drift skill is agent guidance only.
  - Claim about sfdt code accurate? **holds**. Jq at line 61 expects .result.files or .result[] with .state; object shape breaks it silently (|| true), reporting clean. All five refs accurate; surfaces include MCP sfdt_drift and the VS Code-less GUI Drift page.
  - Added-value argument holds? **partly**. Thin-wrap is right for source-tracked orgs only. The wrapped command fails on production and untracked sandboxes (no source tracking), and the proposed hand-off, sfdt compare, diffs names, not content. No GA Salesforce drift report exists there; sfdt retrofit's retrieve step plus a git diff would cover it.

<a id="compare"></a>

## Org-to-org and local-to-org metadata compare: Upgrade

- **Family id:** `compare`
- **Covers (3: cli 1, chrome 1, gui 1):** `cli:compare`, `gui:compare`, `chrome:org-compare`
- **What it does:** Lists every metadata member in two orgs, or in local source and an org, and reports each as source-only, target-only or in both. Warns when the orgs run different releases, writes compare-latest.json and can emit a package.xml of source-only members.
- **Salesforce today:** No org-to-org compare command among the 287 commands of CLI 2.161.16. GA: deploy preview and retrieve preview compare local source with one source-tracked org. Salesforce's skills pack includes dx-org-analyze, a two-org drift score delivered as agent guidance.
- **Added value in sfdt:** Org-to-org and local-to-org inventory diff across all listable types with no source tracking needed (src/lib/org-diff.js), release-mismatch warning, package.xml of the gap, JSON for GUI, Chrome and MCP.
- **Why this verdict:** No first-party GA equivalent, and it works on production, where preview does not. Two limits make results misleading: it compares names only, so a member whose content differs shows as in both, and the local side sees only the hand-mapped types.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** One sf subprocess per metadata type per org; content comparison raises API use further on large orgs.
- **Per surface:** GUI Compare and Chrome Org Compare are thin views over the same inventory diff; no separate verdict.
- **sfdt evidence:** `src/lib/org-diff.js:20` (Status is both or source-only by name membership; content is never compared.); `src/lib/org-inventory.js:96` (Local inventory drops every file the hand mapper returns as UNKNOWN.); `src/commands/compare.js:66` (Emitted package.xml falls back to API 63.0.); `extension/features/bridge-tools.ts:10` (Chrome compare is a thin view over the bridge compare kind.)
- **Salesforce evidence:** sf-cli-068 [GA] Preview compares local source with one tracked org only.; installed: @salesforce/cli 2.161.16 command list [GA] No command name or summary matches compare, diff or drift.; dx-mcp-skills-10 [GA] dx-org-analyze skill: two-org drift score, agent guidance only.; installed: sf org list metadata [GA] Returns lastModifiedDate per member; has --folder.
- **Upgrade items:**
  - `U025` [gap, effort M] Detect modified members: compare lastModifiedDate, or retrieve both sides to temp and hash, and add a 'different' status. (`src/lib/org-diff.js:20`). Basis: installed: sf org list metadata
  - `U026` [stale, effort M] Build the local inventory from the Salesforce registry so unmapped local types stop appearing as target-only. (`src/lib/org-inventory.js:96`). Basis: mechanical G
  - `U027` [stale, effort S] Replace the 63.0 fallback in the emitted package.xml. (`src/commands/compare.js:66`). Basis: mechanical F
  - `U028` [gap, effort M] Pass --folder for folder-based types so reports, dashboards, documents and email templates are compared. (`src/lib/org-inventory.js:137`). Basis: installed: sf org list metadata

<a id="rollback"></a>

## sfdt rollback (redeploy an archived manifest): Upgrade

- **Family id:** `rollback`
- **Covers (2: cli 1, script 1):** `cli:rollback`, `script:ops/rollback.sh`
- **What it does:** Lists the last five XML files under the deployed-manifest archive, picks one (second-to-last when non-interactive), optionally retrieves a backup of its members, then runs sf project deploy start with that manifest from the current working tree.
- **Salesforce today:** No first-party deployment rollback at GA: the installed sf devops command set has no rollback command, and a third-party source reports Lifecycle Center has no rollback or back-promotion. sf project deploy start with destructive-change flags and retrieve start are the GA building blocks.
- **Added value in sfdt:** Finds the previous release manifest in the deployed/ archive and takes a pre-rollback retrieve backup. As built it restores nothing: it redeploys today's source for an older manifest's member list.
- **Why this verdict:** Rollback is a real Salesforce gap worth owning, but this command does not roll back. It deploys current working-tree content, never checks out the earlier release, does not read its own backup and never deletes components added since. The MCP tool says it uses org backup snapshots. Rebuild it or stop calling it rollback.
- **Judge confidence:** medium · **Impact:** high · **Effort:** L · **Serves:** teams, solo, agents
- **Risk:** Users and agents may trust a rollback that redeploys the faulty code; the highest-consequence mislabel in this group.
- **Per surface:** If the rebuild is not funded, remove is the honest fallback; there is no Salesforce feature to defer to.
- **sfdt evidence:** `scripts/ops/rollback.sh:155` (Deploys the selected manifest from the working tree; no checkout of an earlier ref.); `scripts/ops/rollback.sh:141` (Backup retrieve goes to a side folder; the deploy below does not read it.); `scripts/ops/rollback.sh:51` (Candidates are every *.xml under deployed/, ordered by version sort of file names.); `scripts/ops/rollback.sh:127` (Non-interactive mode auto-confirms the deploy.); `src/lib/mcp-server.js:174` (MCP description: roll back using org backup snapshots; only confirmExecution as input.)
- **Salesforce evidence:** devops-04 [GA] 26 sf devops commands; none is a rollback.; devops-10 [Unknown] Third-party report: Lifecycle Center has no rollback or back-promotion. Low confidence.; devops-19 [GA] deploy start supports pre and post destructive changes, needed for a true rollback.
- **Upgrade items:**
  - `U029` / `D10` [broken, effort L] Deploy the earlier release's content: check out the prior release tag into a git worktree, or use a pre-deploy snapshot, and add destructiveChanges for components created since. (`scripts/ops/rollback.sh:155`). Basis: devops-10; devops-19. Check: Confirmed
  - `U030` / `D11` [broken, effort S] Exclude *-destructiveChanges.xml from candidates and order by deploy time, not version sort of file names. (`scripts/ops/rollback.sh:51`). Basis: sfdt source check (packet lead). Check: Confirmed
  - `U031` [gap, effort S] Require explicit confirmation for production in non-interactive mode and pass an explicit --test-level. (`scripts/ops/rollback.sh:127`). Basis: dx-mcp-skills-13
  - `U032` / `D12` [broken, effort S] Correct the MCP sfdt_rollback description and add org and manifest arguments. (`src/lib/mcp-server.js:174`). Basis: sfdt source check. Check: Confirmed
  - `U033` / `D13` [broken, effort S] Until rebuilt, relabel the command 'redeploy previous manifest' in help, docs and the sf-deploy skill. (`scripts/ops/rollback.sh:125`). Basis: sfdt source check. Check: Confirmed

<a id="change-ledger-and-history"></a>

## Change ledger (list, show, verify, undo) and run history: Keep

- **Family id:** `change-ledger-and-history`
- **Covers (6: cli 6):** `cli:ledger`, `cli:ledger list`, `cli:ledger show`, `cli:ledger verify`, `cli:ledger undo`, `cli:history`
- **What it does:** ledger: append-only, hash-chained local record of org changes sfdt makes, storing the prior state, with list, show, verify and undo. history: lists recent sfdt runs (audit, test, deploy and others) from the local run index.
- **Salesforce today:** GA: Setup Audit Trail records setup changes for about 180 days with CSV export (weakly sourced); it stores no prior state and offers no undo. No first-party record of local tool runs. sf devops has no undo command.
- **Added value in sfdt:** Before-state captured before the org write, intent and outcome entries, tamper check, and undo with a --production acknowledgement (src/lib/ledger.js, src/commands/ledger.js). Run history gives agents and the GUI a queryable log.
- **Why this verdict:** Nothing first-party does this and nothing here is stale. Its reach is the limit: only field-permission writes and automation toggles register reversers, so deploys, rollback, retrofit and extension deploys leave no ledger entry. Extending it is a build item, not a fix.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** The ledger is local to one machine; it is not a team audit trail unless logs are shared.
- **sfdt evidence:** `src/lib/ledger.js:7` (Append-only, hash-chained record of each org change with the preceding state.); `src/lib/ledger.js:30` (If the before-state cannot be recorded, the org write must not happen.); `src/lib/ledger-reversers.js:21` (Only automation-runner and permissions-write-runner register reversers.); `src/commands/ledger.js:163` (undo takes --production to acknowledge a production target.); `src/commands/history.js:19` (Lists runs by type from the local run index.); `src/lib/ledger.js:15` (Run history keeps the newest 200 rows per type and stores counts only.)
- **Salesforce evidence:** setup-admin-22 [GA] Setup Audit Trail: about 180 days, CSV download; low-confidence source.; devops-04 [GA] No undo or rollback among the sf devops commands.

<a id="preflight"></a>

## Pre-deployment preflight checks: Upgrade

- **Family id:** `preflight`
- **Covers (3: cli 1, gui 1, script 1):** `cli:preflight`, `script:ops/preflight.sh`, `gui:preflight`
- **What it does:** Bash checklist run on its own or automatically before deploy: clean git tree, branch policy, CHANGELOG entry, sfdx-project.json present, untracked source files, optional Apex test run with a coverage threshold. Prints PASS, WARN or FAIL per check and a GO or NO-GO verdict.
- **Salesforce today:** GA: deploy preview, deploy start --dry-run and deploy validate are single checks, not a suite, with no git, changelog, branch or coverage-threshold gates. Salesforce's Claude Code plugin adds an Apex pre-deploy diagnostics hook, for Claude Code sessions only.
- **Added value in sfdt:** Release-hygiene gate Salesforce does not ship: git clean, branch policy, changelog, untracked source, with per-check warn or fail policy and strict mode (scripts/ops/preflight.sh), wired in front of every deploy.
- **Why this verdict:** Keep: the hygiene gates have no first-party equivalent. One gate is broken against the installed CLI: the coverage check reads orgWideCoverage from a test run started without --code-coverage, a field the CLI fills only when coverage is requested, so it reads 0% and fails whenever enforceTests is on.
- **Judge confidence:** high · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** The test gate is off by default, so the coverage bug is latent; turning enforceTests on blocks every deploy.
- **sfdt evidence:** `scripts/ops/preflight.sh:111` (Runs sf apex run test RunLocalTests on the default org without --code-coverage.); `scripts/ops/preflight.sh:153` (Coverage read from .result.summary.orgWideCoverage with a 0% default.); `scripts/ops/preflight.sh:141` (Org-unreachable detection greps English error text.)
- **Salesforce evidence:** sf-cli-068 [GA] Native pre-deploy checks are single commands; no bundled gates.; installed: sf apex run test [GA] apex-node sets summary.orgWideCoverage only inside the code-coverage calculation.; dx-mcp-skills-15 [GA] Official plugin hook runs Apex pre-deploy diagnostics in Claude Code.
- **Upgrade items:**
  - `U034` / `D14` [broken, effort S] Add --code-coverage to the test run, or read coverage from the validation job; today the gate reads 0% and fails. (`scripts/ops/preflight.sh:111`). Basis: installed: sf apex run test. Check: Confirmed (checked by hand)
  - `U035` [gap, effort M] Run the test gate against the deploy target org rather than always config.defaultOrg, or drop it in favour of deploy validate, which already runs tests. (`scripts/ops/preflight.sh:111`). Basis: sf-cli-068
  - `U036` [gap, effort S] Classify org-unreachable from the JSON error name instead of grepping error text. (`scripts/ops/preflight.sh:141`). Basis: sfdt source check

<a id="smoke"></a>

## Post-deployment smoke tests: Merge

- **Family id:** `smoke` (check id V04)
- **Covers (2: cli 1, script 1):** `cli:smoke`, `script:ops/smoke.sh`
- **What it does:** Runs a configured list of Apex test classes against a target org after a deploy and reports each test as PASS or FAIL, then checks that classes named in deployment.keyClasses exist in the org.
- **Salesforce today:** GA: sf apex run test with --class-names or --suite-names runs a named subset against any org with JSON, JUnit and coverage output. No sf apex list command exists (only sf apex list log).
- **Added value in sfdt:** A named smoke list in config, separate from the full test run. The key-class existence check is the only other extra, and it cannot work on the installed CLI.
- **Why this verdict:** It is sfdt test with a preset class list, written a second time in bash, and both of its checks fail on the installed CLI: results are read with lower-case keys the CLI does not emit, so every test is recorded as failed, and class listing calls a command that does not exist (M2).
- **Corrected after checks:** Checks confirmed the merge and added ordering and callers the judge missed.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** A smoke stage that fails every test, or passes with none, erodes trust in post-deploy checks.
- **Deprecation path (corrected after checks):** Do this after sfdt test honours --class-names and accepts --org; otherwise the alias would run every local test. Keep sfdt smoke as an alias of the test engine with smokeTests.testClasses, so the VS Code Smoke Test entry and the command policy keep working. Port or explicitly retire the deployment.keyClasses check and the interactive RunLocalTests fallback. An empty list in CI must fail or report skipped. Notice for two minor releases, then delete smoke.sh.
- **sfdt evidence:** `scripts/ops/smoke.sh:122` (Reads .result.tests[].outcome; anything but Pass is recorded as FAIL.); `scripts/ops/smoke.sh:147` (Calls sf apex list and falls back to an empty list on error.); `scripts/ops/smoke.sh:80` (No classes configured in non-interactive mode exits 0.); `src/commands/test.js:138` (sfdt test already takes --class-names.); `src/commands/test.js:141` (sfdt test --org is documented for --logic runs only.)
- **Salesforce evidence:** installed: sf apex run test [GA] JSON reporter emits capitalised Outcome, MethodName, FullName; flags include --class-names and --suite-names.; installed: sf apex list log [GA] The only sf apex list command; sf apex list does not exist (mechanical M2).
- **Upgrade items:**
  - `U037` / `D15` [broken, effort S] Until merged, read .Outcome, .FullName and .Message from the JSON result. (`scripts/ops/smoke.sh:122`). Basis: installed: sf apex run test. Check: Confirmed (checked by hand)
  - `U038` / `D16` [broken, effort S] Replace sf apex list with sf org list metadata --metadata-type ApexClass for the key-class check. (`scripts/ops/smoke.sh:147`). Basis: M2. Check: Confirmed (checked by hand)
  - `U039` [gap, effort S] Treat an empty smoke list in CI as a failure or an explicit skipped status, not exit 0. (`scripts/ops/smoke.sh:80`). Basis: sfdt source check
  - `U040` [gap, effort S] Let sfdt test --org select the org for every run mode so the smoke alias can target any org. (`src/commands/test.js:141`). Basis: sfdt source check
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. Installed sf apex run test has --class-names, --suite-names, --tests, JSON/JUnit; the JSON reporter emits capitalised Outcome, MethodName, FullName. No sf apex list exists (only apex list log); sf org list metadata exists as the replacement.
  - Claim about sfdt code accurate? **partly**. Code refs accurate, but the deprecation path names only the CLI. sfdt smoke is also a VS Code Commands-tree entry and has a command-policy entry. smoke.sh also has an interactive RunLocalTests fallback the merge must decide about.
  - Added-value argument holds? **holds**. Merge stands: smoke is a preset class list run by a second runner that misreads the CLI's capitalised result keys; the test engine adds history. Two conditions: the --class-names fix lands first, or the alias runs every local test on the target org, and the key-class check is ported.

<a id="retrofit"></a>

## Retrofit: back-promote org changes to source and a target org: Upgrade

- **Family id:** `retrofit`
- **Covers (2: cli 1, gui 1):** `cli:retrofit`, `gui:retrofit`
- **What it does:** Back-promotes admin changes: lists members of chosen metadata types in a source org, retrieves them in parallel, commits only the retrieved paths, then validates (or with --execute deploys) that commit to a target org through the smart delta path.
- **Salesforce today:** No GA first-party back-promotion: sf devops has no back-promote command, and a third-party source reports Lifecycle Center cannot move promoted changes back. GA building blocks are sf project retrieve start and deploy validate. Peer sfdx-hardis ships back-promote as Beta.
- **Added value in sfdt:** One command for retrieve, path-scoped commit and validate-only delta deploy, with dirty-tree refusal and validate-by-default (src/commands/retrofit.js).
- **Why this verdict:** The job is real and unserved by Salesforce, so keep. As written the retrieve never names the source org, so --source controls only the listing while content comes from the sf default org. Default types CompactLayout and CustomLabel also fall outside the delta mapper.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo
- **Risk:** A wrong-org retrieve followed by --execute would deploy the default org's metadata to the target.
- **Per surface:** GUI Retrofit page and MCP sfdt_retrofit run the same command and inherit the wrong-org retrieve.
- **sfdt evidence:** `src/commands/retrofit.js:71` (Inventory is listed from the --source alias.); `src/commands/retrofit.js:72` (parallelRetrieve is then called without any org.); `src/lib/parallel-retrieve.js:31` (Retrieve command carries no --target-org.); `src/commands/retrofit.js:128` (Deploys HEAD~1..HEAD through runSmartDeploy; validate unless --execute.); `src/commands/retrofit.js:14` (Hard-coded default type list; grep finds no CompactLayout or ListView in the mapper.)
- **Salesforce evidence:** devops-04 [GA] No back-promote or rollback among 26 sf devops commands.; devops-10 [Unknown] Third-party report: no back-promotion in Lifecycle Center. Low confidence.; oss-peers-02 [CommunityOSS] sfdx-hardis back-promote still Beta in 8.28.; installed: sf project retrieve start [GA] --target-org names the org to retrieve from.
- **Upgrade items:**
  - `U041` / `D17` [broken, effort S] Pass the --source alias as --target-org to the retrieve; today content is pulled from the sf default org. (`src/commands/retrofit.js:72`). Basis: installed: sf project retrieve start. Check: Confirmed
  - `U042` [gap, effort M] Map CompactLayout, ListView and individual CustomLabel members (registry adoption) so the whole retrofit commit deploys. (`src/commands/retrofit.js:14`). Basis: mechanical G
  - `U043` [gap, effort M] Handle components deleted in the source org; a retrieve never removes local files. (`src/commands/retrofit.js:128`). Basis: sfdt source check (packet lead)

<a id="chrome-deploy-actions"></a>

## Chrome: Flow deploy or rollback, and in-browser metadata retrieve and deploy: Upgrade

- **Family id:** `chrome-deploy-actions`
- **Covers (2: chrome 2):** `chrome:flow-deploy`, `chrome:metadata-retrieve`
- **What it does:** Flow Builder button that deploys a flow from local source, or 'rolls back' by deactivating the active version, through the local CLI bridge. Separate in-browser manifest builder that retrieves and deploys ZIPs over the SOAP Metadata API with the browser session.
- **Salesforce today:** No first-party in-browser retrieve or deploy tool appears in the evidence; GA paths are the sf CLI and Lifecycle Center. Session-ID reuse is restricted for packaged apps and blocked in orgs with API Access Control. Community peer Inspector Reloaded offers metadata retrieve and deploy.
- **Added value in sfdt:** Retrieve and deploy for admins with no terminal; manifest XML from the CLI's single writer when the bridge is connected (extension/features/metadata-retrieve.ts); flow deactivate from the canvas.
- **Why this verdict:** Useful to admins and not offered by Salesforce in the browser, but it is the least guarded deploy path in sfdt: deploy defaults to NoTestRun and not check-only, with no production detection or confirmation, and nothing is ledgered. 'Rollback' only deactivates the flow.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** solo, teams
- **Risk:** Unguarded production deploy from a browser tab; the session-reuse model can be closed off by org policy.
- **Per surface:** Flow deploy needs sfdt ui running for the bridge; metadata retrieve and deploy work without it.
- **sfdt evidence:** `extension/features/metadata-retrieve.ts:182` (Deploy defaults: testLevel NoTestRun; checkOnly false at line 176.); `extension/features/metadata-retrieve.ts:901` (runDeploy starts the SOAP deploy from the file picker; grep finds no sandbox, production or confirm check.); `extension/features/metadata-retrieve.ts:12` (Retrieve and deploy always run over SOAP; the bridge has no retrieve kind.); `extension/features/flow-deploy.ts:108` (Rollback means deactivate the active version (toVersion 0).)
- **Salesforce evidence:** platform-api-18 [GA] Secure-coding guide restricts session-ID use by packaged apps; same direction for extensions.; browser-ext-17 [GA] API Access Control blocks session-cookie tools unless pre-authorised.; dx-mcp-skills-13 [GA] Salesforce's own plugin gates production deploys behind a typed confirmation.; browser-ext-04 [CommunityOSS] Inspector Reloaded 2.0 includes metadata retrieve and deploy.
- **Upgrade items:**
  - `U044` [gap, effort S] Detect production (Organization.IsSandbox), require a typed confirmation, and default production to check-only with a test level other than NoTestRun. (`extension/features/metadata-retrieve.ts:182`). Basis: dx-mcp-skills-13
  - `U045` [gap, effort S] Rename the Flow Builder 'Rollback' action to 'Deactivate', or make it activate the previous version. (`extension/features/flow-deploy.ts:108`). Basis: sfdt source check
  - `U046` [stale, effort S] Replace the v62.0 API fallbacks in the extension client with the org's current version. (`extension/lib/salesforce-api.ts:548`). Basis: mechanical F
  - `U047` [gap, effort L] Offer an OAuth path, or route deploys through the bridge, for orgs with API Access Control where session reuse fails. (`extension/features/metadata-retrieve.ts:12`). Basis: browser-ext-17

<a id="chrome-readonly-helpers"></a>

## Chrome: Deployment Status panel and Flow comparison exporter: Keep

- **Family id:** `chrome-readonly-helpers`
- **Covers (2: chrome 2):** `chrome:deploy-status`, `chrome:comparison-exporter`
- **What it does:** Deployment Status: read-only side panel listing recent Tooling DeployRequest rows, with component errors for failed deploys, refreshing while one is in flight. Comparison Exporter: exports Salesforce's Flow Compare Versions table to a file.
- **Salesforce today:** GA: sf project deploy report shows one job by id or the most recent from that CLI; no CLI command lists an org's deploy history. Setup's Deployment Status page and any native export on Flow Compare Versions are not covered by the evidence.
- **Added value in sfdt:** Deploy history and failure detail in context without opening Setup (extension/features/deploy-status.ts); a file export of the Flow compare table (extension/features/comparison-exporter.ts).
- **Why this verdict:** Small, read-only, no bridge needed, and no GA first-party equivalent is evidenced, so keep. The exporter scrapes Salesforce's table markup and needs a check at each release. Confirm what Setup's Deployment Status page already shows before investing further.
- **Judge confidence:** low · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** DOM selectors can break silently on a Salesforce release.
- **Per surface:** Comparison Exporter is a Flow Builder helper, not part of org compare; it sits here only because of its name.
- **sfdt evidence:** `extension/features/deploy-status.ts:1` (Read-only: lists DeployRequest rows; never starts, cancels or retries a deploy.); `extension/features/deploy-status.ts:78` (Query on DeployRequest ordered by CompletedDate.); `extension/features/comparison-exporter.ts:20` (Scrapes table.slds-table rows of the Compare Versions page.)
- **Salesforce evidence:** installed: sf project deploy report [GA] Reports a single job (--job-id or --use-most-recent); no history listing.; browser-ext-06 [CommunityOSS] Winter '27 UI changes broke a DOM-dependent feature in a peer extension.

<a id="skill-sf-deploy"></a>

## sf-deploy agent skill: Thin-wrap

- **Family id:** `skill-sf-deploy` (check id V05)
- **Covers (1: skill 1):** `skill:sf-deploy`
- **What it does:** Agent skill for deploy, validate, quick deploy, retrieve and cancel with the sf CLI, with a production confirmation checklist. Routes to sfdt preflight, sfdt deploy --smart and sfdt rollback when a .sfdt directory is present.
- **Salesforce today:** Salesforce's Claude Code plugin (v2.11.0) bundles deploy and retrieve skills, including production validate then quick deploy and manifest and destructive deploys, plus a hook that blocks production deploys until a typed confirmation. No delta-deploy skill. Its skills carry a no-stability-guarantee warning; Codex support is Beta.
- **Added value in sfdt:** Routing to sfdt's delta deploy, preflight and manifest-from-git, which the official skills lack (skills/sf-deploy/SKILL.md:18). Usable in agents other than Claude Code.
- **Why this verdict:** Generic sf deploy guidance now duplicates Salesforce's own skill and its enforced production gate. Keep the sfdt-specific layer and a short raw-sf fallback for other agents. Two lines are wrong today: sf apex test run does not exist (M3), and sfdt rollback is advertised as a rollback.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** agents
- **Risk:** Official skills may be renamed or removed between releases, so the fallback section must stay usable alone.
- **sfdt evidence:** `skills/sf-deploy/SKILL.md:18` (Prefers the sfdt flow when a .sfdt directory exists.); `skills/sf-deploy/SKILL.md:24` (Advertises sfdt rollback as rolling back a deployment.); `skills/sf-deploy/SKILL.md:180` (Tells agents to run sf apex test run.)
- **Salesforce evidence:** dx-mcp-skills-09 [GA] Official plugin skills cover deploy, retrieve, prod validate then quick deploy; no delta-deploy skill seen.; dx-mcp-skills-13 [GA] Production deploy gate hook with typed confirmation, Claude Code and Codex shells only.; dx-mcp-skills-06 [Unknown] sf-skills README: skills may be renamed or removed; no GA stability guarantee.; dx-mcp-skills-08 [GA] Plugin is published by Salesforce; Codex support labelled Beta.
- **Upgrade items:**
  - `U048` / `D18` [broken, effort S] Replace sf apex test run with sf apex run test. (`skills/sf-deploy/SKILL.md:180`). Basis: M3. Check: Confirmed (checked by hand)
  - `U049` / `D19` [broken, effort S] Remove or reword the sfdt rollback line until rollback restores earlier content. (`skills/sf-deploy/SKILL.md:24`). Basis: sfdt source check. Check: Confirmed
  - `U050` [stale, effort S] Cut generic sf deploy instructions to a short fallback and point Claude Code users to the official salesforce-development plugin for them. (`skills/sf-deploy/SKILL.md:27`). Basis: dx-mcp-skills-09; dx-mcp-skills-13
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. Salesforce's salesforce-development plugin ships deploy skills and a typed-confirmation production hook; no delta-deploy skill exists in afv-skills 1.75.0. The library itself disclaims GA stability, so the thin-wrap should keep a fallback.
  - Claim about sfdt code accurate? **holds**. Lines 18, 24 and 180 accurate. rollback.sh redeploys an archived manifest from current source, not earlier content, so the rollback claim is right. Skill also has eval fixtures and cross-links to sf-test and sf-apex-review.
  - Added-value argument holds? **holds**. Thin-wrap stands; routing the word deploy to sfdt preflight and delta deploy is the value. Keep the production confirmation checklist in full: Salesforce's gate hook inspects sf deploy commands in Claude Code and Codex only, so sfdt deploy and other agents have no other gate.

## Build ideas raised by this group's judge

The consolidated, ranked list is in [../build-ideas.md](../build-ideas.md).

- **Ledger every deploy from CLI, MCP, GUI and Chrome: retrieve the affected members first as before-state, store the DeployRequest id as outcome, and let ledger undo restore it.** Salesforce ships no rollback or undo; sfdt already has the hash-chained ledger and undo flow but only two change kinds use it. This turns the mislabelled rollback into a real one. (serves: teams, solo, agents; depends on: GA; effort L; impact high; evidence: devops-04, devops-10, devops-19)
- **Agent-aware deploy planner for API 68: when a delta holds AiAgentDefinition, AiAgentDefinitionVersion or AiAuthoringBundle, check the documented rules and ordering, and retrieve with --root-type-with-dependencies.** Agent metadata changed shape in Winter '27 and has deploy-order rules and a publish-versus-deploy split that a generic delta deploy gets wrong. Peer sfdx-hardis already added agents to CI/CD. (serves: teams, agents; depends on: GA; effort M; impact high; evidence: platform-api-25, agentforce-dev-030, agentforce-dev-048, sf-cli-016, oss-peers-07)
- **RunRelevantTests shadow report: on sandbox validates, compare Salesforce's relevant-test selection with sfdt's own table and report tests run, time saved and misses, plus suggested @IsTest(testFor) annotations.** The native selector is Beta, static-only and not advised for production pipelines. Evidence from a team's own org is what lets them switch safely when it reaches GA. (serves: teams; depends on: Beta; effort M; impact medium; evidence: devops-06, devops-07, sf-cli-032)
- **Deploy advisory gate: read DeployNotification advisories such as ApexApiVersionRetirement from deploy and validate JSON, show them in the PR comment, and let preflight fail on chosen ones.** The CLI prints these advisories since 2.151.7 but nothing turns them into a gate or a PR signal. API 31 to 40 retirement makes the Apex version advisory time-critical. (serves: teams, solo, agents; depends on: GA; effort S; impact medium; evidence: sf-cli-018, platform-api-05)
- **Lifecycle Center hand-off: detect a Lifecycle Center project and promote with sf devops commands, while keeping sfdt delta deploy as the pipeline for GitLab, Azure DevOps and self-hosted git.** Lifecycle Center is GA and free in most editions but reportedly supports GitHub and Bitbucket cloud only. sfdt should stand aside where it applies and be the answer where it does not. (serves: teams; depends on: GA; effort M; impact medium; evidence: devops-01, devops-04, devops-09)
- **Scheduled retrofit as a pull request: on a timer, retrieve production changes to a branch and open a PR with the delta summary instead of committing and deploying directly.** Back-promotion is unserved by Salesforce and Beta in sfdx-hardis, whose monitoring backup already commits org state to git on a schedule. A PR fits branch-protected repos. (serves: teams, solo; depends on: GA; effort M; impact medium; evidence: devops-10, oss-peers-02, oss-peers-05)

## Not settled by the evidence

- Has RunRelevantTests reached GA after the Winter '27 (264) docs, and is it then allowed on production deploys? The digests show Beta only.
- Official help.salesforce.com statement on Lifecycle Center rollback, back-promotion, licensing and supported git hosts; devops-09 and devops-10 rest on a competitor's page.
- Which org types have source tracking today, and was the announced tracked-org requirement for flag-less deploy and retrieve ever enforced (sf-cli-039 still shows a warning)?
- What Setup's Deployment Status page and Flow Builder's Compare Versions page offer natively (history depth, failure detail, export); not covered by any digest, and it decides the chrome-readonly-helpers verdict.
- End-to-end behaviour of the non-interactive quick-deploy branch (unguarded read prompt, archive after a declined prompt): confirmed in source, reproduced only with a bash replica, never against an org.
- Whether several concurrent sf project retrieve start processes in one project directory are supported (pull runs five at a time).
- Default test level Salesforce applies when sf project deploy start to production omits --test-level (rollback passes none).
- Maturity label of the official sf-skills deploy skills: the digest records GA by inference while the README denies stability guarantees; this is the only GA basis for the skill-sf-deploy thin-wrap.
