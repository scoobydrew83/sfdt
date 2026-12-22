# Independent checks on the 22 take-away verdicts

Every verdict that removes a feature, hands it to Salesforce (defer), folds it into another feature (merge) or reduces it to a thin layer over a Salesforce command (thin-wrap) was checked by three independent reviewers, each with one question. A verdict that failed a check was changed or labeled.

## V01 Environment-menu deployment manager (sfdt deploy --managed)

- **Family:** [deploy-core/deploy-manager-legacy](verdicts/deploy-core.md#deploy-manager-legacy) · **Judge verdict:** Remove · **Final verdict:** Remove (corrected: Checks confirmed the removal and widened its footprint: the flag is also advertised in shell completion and the sfdt-cli skill.)
- **Salesforce capability real and GA?** holds. sf project deploy start, validate and quick are GA with test-level and destructive flags, so the remove stands. Secondary 'Lifecycle Center' stage claim is real (renamed from DevOps Center, Oct 2026) but its GA label is unconfirmed; the removal does not need it.
  - Maturity found: GA
  - Limit: Lifecycle Center GA label not found on any primary page I could fetch.
  - Limit: sf devops commands come from a just-in-time plugin and need a Lifecycle Center org.
  - Limit: sf project deploy pipeline commands are still Beta in the installed CLI.
  - Checked installed: sf project deploy start/validate/quick: All three exist, no beta marker; flags include --test-level, --pre/post-destructive-changes. (evidence/installed-sf-commands.md)
  - Checked devops-19: Installed-binary quote supports test levels and destructive flags; high confidence. (research/devops.md)
  - Checked devops-04: Says 26 sf devops commands, 'GA' inferred from no beta marker; never names Lifecycle Center. (research/devops.md)
  - Checked web: Lifecycle Center naming: Official help says DevOps Center becomes Lifecycle Center from Oct 2026; no explicit GA statement found. (WebSearch results (help.salesforce.com, trailhead Winter '27 unit))
  - Checked installed: sf project deploy pipeline *: Five pipeline commands marked BETA (devops-center plugin). (evidence/installed-sf-commands.md)
- **Claim about sfdt code accurate?** holds. Cited lines accurate: component_specific_deployment and validation_only_deployment have only call sites; org check reads .result[] flat and environments.<env>.org_alias. Only live consumers are the --managed flag, its test, completion, generated catalog and USAGE.md.
  - `scripts/core/deploy-manager.sh:280` accurate: calls component_specific_deployment, never defined (also validation_only_deployment at 283)
  - `scripts/core/deploy-manager.sh:71` accurate: local org_alias=$(get_environment_config ... org_alias)
  - `scripts/core/deploy-manager.sh:72` accurate: jq .result[] select(.alias) treats sf org list result as flat array
  - `src/commands/deploy.js:275` accurate: options.managed ? core/deploy-manager.sh
  - Live consumer: src/commands/deploy.js:229 - --managed option definition and warning at 294-295
  - Live consumer: src/commands/completion.js:9 - shell completion lists --managed
  - Live consumer: test/commands/deploy.test.js:75 - two tests assert deploy-manager.sh and --managed warning
  - Live consumer: generated/commands.json:40 - catalog entry, regenerate after removal
  - Live consumer: docs/USAGE.md:204 - documents sfdt deploy --managed and flag-note rows 217-224
- **Added-value argument holds?** holds. Remove stands. The menu cannot deploy: it reads org_alias while the template writes orgAlias, five options call undefined functions, and it is prompt-only with no MCP, GUI or CI caller. Carry its one sound idea (retrieve a backup before deploy, restore on failure) into sfdt rollback.
  - Reviewer's recommended verdict: Remove
  - Strongest counter-case: It is the only sfdt path that retrieves a backup before deploying, gates production on coverage and offers a restore on failure, for users with no Lifecycle Center org. Repaired, it would give solo consultants named-environment promotion without a licence.
  - Loss by audience: teams none; solo none today; only the unrealised backup-then-restore idea; agents none; never exposed through MCP, prompts block headless use
  - Deprecation path needs a fix: Also drop --managed from completion.js and the sfdt-cli skill (SKILL.md:34,148; references/commands.md:50-67), and regenerate generated/commands.json, or agents keep being told to use it.
- **Deprecation path:** Next minor: --managed prints a removal notice pointing to sfdt deploy and sfdt deploy --smart. Following minor: delete the flag, the script, the USAGE.md section, the shell-completion entry and the sfdt-cli skill references, and regenerate the command catalog. Carry its backup-before-deploy idea into the rollback rebuild. No data to migrate.

## V02 Bash twins of the JS mapper and git helpers

- **Family:** [deploy-core/shell-twin-libs](verdicts/deploy-core.md#shell-twin-libs) · **Judge verdict:** Merge · **Final verdict:** Merge (corrected: Checks found only the bash release writer uses these libraries. Four ops scripts source git-utils.sh without calling it, and customPatterns is never applied.)
- **Salesforce capability real and GA?** not-applicable. Internal de-duplication of two bash twins. The only Salesforce fact (544-type registry in source-deploy-retrieve) is a supporting aside and does not decide the merge.
  - Maturity found: n/a
  - Checked _mechanical-findings.md G: Installed SDR 13.14.5 registers 544 metadata types; verified by script. (evidence/mechanical-findings.md)
- **Claim about sfdt code accurate?** partly. Judge says ops scripts inline the git helpers they use; preflight, smoke, rollback and drift source git-utils.sh but call none of its functions. Only generate-release-manifest.sh uses them. customPatterns is dead: load_custom_mappings is never called.
  - `src/lib/metadata-mapper.js:5` accurate: header says it mirrors scripts/lib/metadata-parser.sh
  - `scripts/lib/metadata-parser.sh:27` line-drifted: get_metadata_type is at line 27-ish; zero ValidationRule/RecordType/FlexiPage/StaticResource confirmed, JS has 4 matches
  - `scripts/core/generate-release-manifest.sh:27` accurate: sources metadata-parser.sh and git-utils.sh (line 28)
  - `scripts/lib/git-utils.sh:27` accurate: git diff --name-status from to, no ref validation
  - Live consumer: scripts/core/generate-release-manifest.sh:27-28 - sources both libs and calls their functions
  - Live consumer: scripts/ops/preflight.sh:9 - sources git-utils.sh, uses no helper (dead source line)
  - Live consumer: scripts/ops/smoke.sh:9 - same dead source
  - Live consumer: scripts/ops/rollback.sh:9 - same dead source
  - Live consumer: scripts/ops/drift.sh:9 - same dead source
  - Behaviour the verdict overlooks: scripts/lib/metadata-parser.sh:9 - load_custom_mappings is never called, so the customPatterns extra is already dead code
  - Behaviour the verdict overlooks: scripts/lib/git-utils.sh:38 - get_branch_divergence_point used by release script for branch-based previous tag; JS helper has no equivalent
- **Added-value argument holds?** holds. Merge stands and is stronger than stated: customPatterns is loaded but never applied, and preflight, smoke, rollback and drift source git-utils.sh without calling any of it. Only generate-release-manifest.sh uses either lib, so both go with V06.
  - Reviewer's recommended verdict: Merge
  - Strongest counter-case: The JS mapper is hand-kept too and ignores the installed 544-type registry, so one table still drifts from Salesforce. Merging into it is too timid if it stops there; the durable target is type resolution through the deploy library.
  - Loss by audience: teams none; solo none; agents none
  - Deprecation path needs a fix: Skip the node bridge; delete both libs together with V06. First remove the unused source lines from the four ops scripts or they abort at startup. customPatterns needs no port.
- **Deprecation path:** Internal, no user-facing change. Remove the unused source lines from preflight.sh, smoke.sh, rollback.sh and drift.sh first, or those scripts abort at startup. Then delete both libraries together with the bash release writer. customPatterns needs no port. The lasting fix is type resolution through the Salesforce registry, not another hand-kept table.

## V03 Org drift detection (CLI, script, GUI page, Chrome tool)

- **Family:** [deploy-core/drift](verdicts/deploy-core.md#drift) · **Judge verdict:** Thin-wrap · **Final verdict:** Upgrade (changed: Changed from thin-wrap by the added-value check. The Salesforce command sfdt wraps works only on source-tracked orgs. Release managers ask about drift on production and untracked sandboxes, where it cannot run and sfdt compare only matches names. Wrap the command thinly on tracked orgs, fix the parser, and build a retrieve-and-diff for untracked orgs.)
- **Salesforce capability real and GA?** holds. retrieve preview and deploy preview are GA and installed; the plugin text says source tracking is never available on production, so conflicts and a useful diff exist only for tracked orgs. The two-org drift skill is agent guidance only.
  - Maturity found: GA
  - Limit: Source tracking never allowed on production; conflicts only on tracked orgs.
  - Limit: dx-org-analyze skill carries the library's no-stability warning.
  - Limit: Needs an authenticated org; no CI-specific gate flag in the command.
  - Checked installed: sf project retrieve preview / deploy preview: Both exist, no beta marker, plugin-deploy-retrieve. (evidence/installed-sf-commands.md)
  - Checked plugin message retrieve/deploy preview: 'Some orgs, such as production org, never allow source tracking'; conflicts shown only if tracking allowed. (tools/pkg/nightly-plugin-deploy-retrieve/package/messages/retrieve.metadata.preview.md)
  - Checked sf-cli-068: Describes preview commands, GA, high confidence. (research/sf-cli.md)
  - Checked dx-mcp-skills-10: Skill compares two orgs with drift score; skills library has no stability guarantee. (tools/pkg/afv-skills/package/skills/dx-org-analyze/SKILL.md)
- **Claim about sfdt code accurate?** holds. Jq at line 61 expects .result.files or .result[] with .state; object shape breaks it silently (|| true), reporting clean. All five refs accurate; surfaces include MCP sfdt_drift and the VS Code-less GUI Drift page.
  - `scripts/ops/drift.sh:40` accurate: sf project retrieve preview --target-org --json
  - `scripts/ops/drift.sh:61` accurate: FILE_ENTRIES jq with .result.files // .result, .state; errors swallowed
  - `scripts/ops/drift.sh:113` accurate: type: "Unknown" for every component
  - `src/commands/drift.js:25` accurate: runScript drift.sh then re-read drift-latest.json for --json
  - `extension/features/bridge-tools.ts:11` accurate: comment says drift kind returns or refreshes drift snapshot via bridge
  - Live consumer: src/lib/mcp-server.js:1294 - sfdt_drift tool runs drift --json and reads drift-latest.json at 1774
  - Live consumer: gui/src/pages/Drift.jsx - GUI drift page reads snapshot
  - Live consumer: src/lib/bridge/routes.js - bridge drift kind serves snapshot to Chrome tool
  - Behaviour the verdict overlooks: scripts/ops/drift.sh:169 - interactive offer to run sf project retrieve start to resolve drift, non-interactive skip
- **Added-value argument holds?** partly. Thin-wrap is right for source-tracked orgs only. The wrapped command fails on production and untracked sandboxes (no source tracking), and the proposed hand-off, sfdt compare, diffs names, not content. No GA Salesforce drift report exists there; sfdt retrofit's retrieve step plus a git diff would cover it.
  - Reviewer's recommended verdict: Upgrade
  - Strongest counter-case: Release managers ask about drift on production, exactly where retrieve preview cannot run. Wrapping it thinly leaves four surfaces (CLI, GUI, Chrome, MCP) reporting on scratch orgs and dev sandboxes only. A retrieve-and-diff for untracked orgs is demonstrable added value Salesforce lacks at GA.
  - Loss by audience: teams No content drift for production or untracked sandboxes; compare is presence-only; solo Consultants auditing a client production org get no result; agents sfdt_drift errors on untracked orgs; --json reports in_sync when no snapshot exists

## V04 Post-deployment smoke tests

- **Family:** [deploy-core/smoke](verdicts/deploy-core.md#smoke) · **Judge verdict:** Merge · **Final verdict:** Merge (corrected: Checks confirmed the merge and added ordering and callers the judge missed.)
- **Salesforce capability real and GA?** holds. Installed sf apex run test has --class-names, --suite-names, --tests, JSON/JUnit; the JSON reporter emits capitalised Outcome, MethodName, FullName. No sf apex list exists (only apex list log); sf org list metadata exists as the replacement.
  - Maturity found: GA
  - Limit: Needs an authenticated target org.
  - Limit: --test-level lacks RunRelevantTests.
  - Checked installed: sf apex run test: Flags confirmed incl. --class-names --suite-names --result-format json. (evidence/installed-sf-commands.md)
  - Checked plugin-apex jsonReporter.js: Keys are MethodName, Outcome, FullName (capitalised). (tools/sf-prefix/node_modules/@salesforce/cli/node_modules/@salesforce/plugin-apex/lib/reporters/jsonReporter.js)
  - Checked installed: sf apex list: Only sf apex list log exists; sf org list metadata exists. (evidence/installed-sf-commands.md)
- **Claim about sfdt code accurate?** partly. Code refs accurate, but the deprecation path names only the CLI. sfdt smoke is also a VS Code Commands-tree entry and has a command-policy entry. smoke.sh also has an interactive RunLocalTests fallback the merge must decide about.
  - `scripts/ops/smoke.sh:122` accurate: reads .result.tests[].outcome == Pass else FAIL
  - `scripts/ops/smoke.sh:147` accurate: sf apex list --target-org with empty fallback
  - `scripts/ops/smoke.sh:80` accurate: non-interactive no classes exits 0
  - `src/commands/test.js:138` accurate: --class-names option
  - `src/commands/test.js:141` accurate: --org described as for --logic only
  - Live consumer: vscode/src/lib/commands.ts:84 - Smoke Test entry in Commands tree runs sfdt smoke
  - Live consumer: src/lib/command-policy.js:144 - smoke policy entry
  - Live consumer: src/commands/smoke.js:26 - maps config.smokeTests.testClasses to SFDT_SMOKE_TESTS
  - Live consumer: src/commands/completion.js - completion lists smoke
  - Behaviour the verdict overlooks: scripts/ops/smoke.sh:86 - interactive fallback offers RunLocalTests when no smoke classes configured
  - Behaviour the verdict overlooks: scripts/ops/smoke.sh:139 - reads deployment.keyClasses from config.json, config key outside smokeTests
- **Added-value argument holds?** holds. Merge stands: smoke is a preset class list run by a second runner that misreads the CLI's capitalised result keys; the test engine adds history. Two conditions: the --class-names fix lands first, or the alias runs every local test on the target org, and the key-class check is ported.
  - Reviewer's recommended verdict: Merge
  - Strongest counter-case: Smoke is a post-deploy gate for any org, production included, with one non-test check. sfdt test has no org flag outside --logic and ignores --class-names under the default RunLocalTests level, so an alias today would widen the run instead of narrowing it.
  - Loss by audience: teams Key-class existence check unless ported; otherwise none; solo none; agents none; smoke has no MCP tool today
  - Deprecation path needs a fix: Sequence after the --class-names fix and --org on sfdt test. Port or explicitly deprecate deployment.keyClasses. An empty list in CI must fail or report skipped, not print passed.
- **Deprecation path:** Do this after sfdt test honours --class-names and accepts --org; otherwise the alias would run every local test. Keep sfdt smoke as an alias of the test engine with smokeTests.testClasses, so the VS Code Smoke Test entry and the command policy keep working. Port or explicitly retire the deployment.keyClasses check and the interactive RunLocalTests fallback. An empty list in CI must fail or report skipped. Notice for two minor releases, then delete smoke.sh.

## V05 sf-deploy agent skill

- **Family:** [deploy-core/skill-sf-deploy](verdicts/deploy-core.md#skill-sf-deploy) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap
- **Salesforce capability real and GA?** holds. Salesforce's salesforce-development plugin ships deploy skills and a typed-confirmation production hook; no delta-deploy skill exists in afv-skills 1.75.0. The library itself disclaims GA stability, so the thin-wrap should keep a fallback.
  - Maturity found: GA
  - Limit: Library README: skills may be renamed or removed; no GA stability guarantee.
  - Limit: Codex support is labelled beta; Codex never blocks on skills-first.
  - Limit: Plugin needs Claude Code 2.1.222+, Python 3.8+ and the sf CLI.
  - Checked dx-mcp-skills-09/13: Plugin bundles deploy skills; prod hook needs 'confirm production deploy to <alias>'. (research/dx-mcp-skills.md)
  - Checked sf-skills README (local copy): 'Skills and plugins may be renamed, restructured, or removed between releases'. (audit workspace: tools/pkg/sf-skills-raw/README.md)
  - Checked afv-skills platform-metadata-deploy: grep for delta, git diff, changed files returns nothing. (tools/pkg/afv-skills/package/skills/platform-metadata-deploy/SKILL.md)
  - Checked plugin README: Codex support in beta; production confirmation hook present. (tools/pkg/sf-skills-raw/plugins_builder_salesforce-development_README.md)
- **Claim about sfdt code accurate?** holds. Lines 18, 24 and 180 accurate. rollback.sh redeploys an archived manifest from current source, not earlier content, so the rollback claim is right. Skill also has eval fixtures and cross-links to sf-test and sf-apex-review.
  - `skills/sf-deploy/SKILL.md:18` accurate: prefer sfdt flow when .sfdt present
  - `skills/sf-deploy/SKILL.md:24` accurate: sfdt rollback  # roll back a deployment
  - `skills/sf-deploy/SKILL.md:180` accurate: Run sf apex test run --target-org
  - Live consumer: skills/sf-deploy/evals/evals.json - eval cases reference the skill
  - Live consumer: test/commands/skills.test.js - tests skill listing
  - Live consumer: skills/sfdt-cli/SKILL.md - cross-references sf-deploy
- **Added-value argument holds?** holds. Thin-wrap stands; routing the word deploy to sfdt preflight and delta deploy is the value. Keep the production confirmation checklist in full: Salesforce's gate hook inspects sf deploy commands in Claude Code and Codex only, so sfdt deploy and other agents have no other gate.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: The official skills carry no stability guarantee, the gate hook needs Claude Code or Codex on a POSIX host, and neither sees sfdt deploy, which has no confirmation of its own outside MCP. Cutting the body to a stub leaves Cursor, Gemini and Windows users with less safety guidance than today.
  - Loss by audience: teams none; solo none; agents Non-Claude agents lose destructive-change and test-level detail unless the fallback keeps it

## V06 Bash release manifest generator

- **Family:** [release-ci/release-manifest-shell-writer](verdicts/release-ci.md#release-manifest-shell-writer) · **Judge verdict:** Merge · **Final verdict:** Merge (corrected: Checks confirmed the merge but found the script is the release orchestrator, not only a manifest writer, so more has to be ported than the judge listed.)
- **Salesforce capability real and GA?** holds. sf project generate manifest has --metadata, --source-dir, --from-org and no git-ref flag, so a git-diff writer is still needed; sf plugins discover points to community sfdx-git-delta. Merge rests mainly on sfdt internals.
  - Maturity found: GA
  - Limit: sfdx-git-delta is community open source, not first-party.
  - Checked installed: sf project generate manifest: Flags: metadata, source-dir, name, type, include-packages, excluded-metadata, from-org; no git input. (evidence/installed-sf-commands.md)
  - Checked sf-cli-066: plugins discover lists sfdx-git-delta; maturity CommunityOSS. (research/sf-cli.md)
- **Claim about sfdt code accurate?** partly. Refs accurate. Missed live consumers: MCP sfdt_release tool and release tests depend on the script; it also owns changelog update and SFDT_MANIFEST_LAYOUT/package-dir handling. Merge into JS engine must carry these, not just version and README.
  - `scripts/core/generate-release-manifest.sh:27` accurate: sources metadata-parser.sh
  - `scripts/core/generate-release-manifest.sh:409` accurate: read -p Continue? on unknown file types
  - `scripts/core/generate-release-manifest.sh:484` accurate: api_version default 63.0
  - `gui/src/pages/ReleaseHub/ManifestStep.jsx:34` accurate: buildFromGit uses api.buildManifestFromGit, the JS writer
  - Live consumer: src/commands/release.js:54 - sfdt release runs the script via runScript
  - Live consumer: src/lib/mcp-server.js:606 - sfdt_release MCP tool shells to sfdt release
  - Live consumer: test/commands/release.test.js:102 - three tests assert the script path
  - Live consumer: skills/sfdt-cli/references/commands.md:137 - documents the script
  - Live consumer: docs/USAGE.md:711 - documents the script
  - Behaviour the verdict overlooks: scripts/core/generate-release-manifest.sh:55 - updates changelog file via changelog-utils.sh, an extra beyond manifest writing
  - Behaviour the verdict overlooks: scripts/core/generate-release-manifest.sh:54 - SFDT_MANIFEST_LAYOUT and per-package output paths
- **Added-value argument holds?** holds. Merge stands: two git-diff manifest writers with different type tables, and this one blocks on a y/n prompt the MCP release tool cannot answer. But the script is the release orchestrator, not only a writer, so the judge's port list is too short.
  - Reviewer's recommended verdict: Merge
  - Strongest counter-case: sfdt manifest is a diff-to-package.xml preview. The script also guards on a clean tree and an unused tag, resolves the previous tag or branch divergence point, moves Unreleased changelog entries to the version and writes the README. Calling it a duplicate understates what must be ported.
  - Loss by audience: teams none if the changelog move and git guards are ported; solo none; agents none; the unknown-type prompt stops blocking sfdt_release
  - Deprecation path needs a fix: Add to the port list: clean-tree and tag-exists guards, previous-tag resolution, the Unreleased-to-version changelog move and destructiveChanges output. Cover each in the parity test.
- **Deprecation path:** No user-facing removal: sfdt release and the sfdt_release MCP tool keep their flags and rl-<version> file names. Port to the JS engine: version detection, README output, the clean-tree and tag-exists guards, previous-tag and branch-divergence resolution, the move of Unreleased changelog entries, destructiveChanges output and the manifest layout options. Ship one minor release with a parity test covering each, update the release tests, USAGE.md and the skill's command reference, then delete the script with the bash mapper.

## V07 Apex test run (sfdt test, enhanced runner, GUI Test Runs)

- **Family:** [test-quality/apex-test-run](verdicts/test-quality.md#apex-test-run) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap
- **Salesforce capability real and GA?** holds. Deciding capability is GA: sf apex run test installed with class, suite, test and poll-interval flags. The Beta command (sf logic run test) is correctly kept out of the replacement. sf flow run test has no beta marker.
  - Maturity found: mixed
  - Limit: sf logic run test and logic get test are Beta.
  - Limit: sf flow run test comes from a just-in-time plugin.
  - Limit: apex run test has no RunRelevantTests level.
  - Checked installed: sf apex run test: Flags include --test-level --class-names --suite-names --tests --poll-interval --result-format. (evidence/installed-sf-commands.md)
  - Checked installed: sf logic run test: Marked [BETA]. (evidence/installed-sf-commands.md)
  - Checked testing-debug-01: Official docs: 'This feature is a Beta Service'. (research/testing-debug.md)
  - Checked sf-cli-034 / web CLI reference: Flow command page carries no Beta label; only logic run test titled Beta. (WebSearch snippet of cli_reference_flow_run_test)
- **Claim about sfdt code accurate?** holds. All ten refs accurate; class targeting really is skipped by the RunLocalTests shortcut under default config. One thing the replacement must keep: the test-results JSON contract that GUI parsers, ai-context, log-writer and run history read.
  - `scripts/core/enhanced-test-runner.sh:34` accurate: shortcut for RunLocalTests/RunAllTestsInOrg before class list at 65
  - `src/commands/test.js:172` accurate: --class-names only sets SFDT_TEST_CLASSES
  - `src/commands/init.js:71` accurate: testLevel: RunLocalTests in template
  - `vscode/src/extension.ts:709` accurate: runInTerminal test --class-names
  - `src/lib/mcp-server.js:1678` accurate: forwards classNames as --class-names
  - `src/lib/gui-server/index.js:1050` accurate: SFDT_TEST_CLASSES set, level only if supplied
  - `scripts/core/enhanced-test-runner.sh:27` accurate: PARALLEL_JOBS=3
  - `src/commands/test.js:46` accurate: Bash(sf apex test:*) grant
  - `src/commands/test.js:141` accurate: --org for --logic only
  - `src/lib/logic-test.js:67` accurate: regex over human text for zero tests
  - Live consumer: src/lib/gui-server/index.js:84 - GUI test runner script entry reads logs/test-results/latest.json
  - Live consumer: src/lib/gui-server/parsers.js:125 - parses test-results dir for Test Runs page
  - Live consumer: src/lib/ai-context.js:60 - reads recent test-results JSON for AI prompts
  - Live consumer: src/lib/log-writer.js:11 - test-run latest.json path contract
  - Behaviour the verdict overlooks: scripts/core/enhanced-test-runner.sh:29 - MIN_COVERAGE_THRESHOLD set but never used, as judge noted; threshold also exported by script-runner.js:67-73
- **Added-value argument holds?** holds. Thin-wrap stands. The core is one GA command; config defaults, stored results and history feed the GUI, VS Code and MCP. Do the --class-names fix first: the smoke alias (V04), the MCP test tool and the CodeLens (V20) all depend on it.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: Too timid? No: Salesforce's DX MCP server reached end of life in November 2026, so agents need sfdt_test. Too bold? Only the three-way fan-out and a five-option menu with one unimplemented entry go, and neither has an evidenced benefit over one server-side parallel run.
  - Loss by audience: teams none; solo The menu's quick no-coverage run, unless offered as a flag; agents none

## V08 Legacy runner, grep test analyzer and placeholder test stubs

- **Family:** [test-quality/legacy-test-scripts](verdicts/test-quality.md#legacy-test-scripts) · **Judge verdict:** Remove · **Final verdict:** Remove (corrected: Checks confirmed the removal and found two callers the judge missed: the MCP quality tool's generateStubs input and quality --all. One real loss: an offline list of classes with no same-named test.)
- **Salesforce capability real and GA?** holds. Replacements are GA: apex run test JSON/JUnit, PMD rules ApexUnitTestClassShouldHaveAsserts (Recommended), ...RunAs, ...SeeAllData, ...MethodShouldHaveIsTestAnnotation, and apex class templates ApexUnitTest and BasicUnitTest. No first-party class-to-test pairing report.
  - Maturity found: GA
  - Limit: Code Analyzer PMD needs Java 21 and a just-in-time plugin install.
  - Limit: No first-party report of classes lacking a test class.
  - Limit: Official test-generation skill carries no stability guarantee.
  - Checked installed: code-analyzer rules: Four ApexUnit* PMD rules found; Asserts, RunAs, SeeAllData, IsTest tagged Recommended. (tools/out/code-analyzer-rules-all.json)
  - Checked installed: sf template generate apex class: --template includes ApexUnitTest and BasicUnitTest. (evidence/installed-sf-commands.md)
  - Checked code-quality-05: 135 PMD rules on 5.17.0, installed-binary, high. (research/code-quality.md)
- **Claim about sfdt code accurate?** partly. Refs accurate, but the deprecation path misses the MCP sfdt_quality generateStubs parameter and sfdt quality --all, which runs test-analyzer.sh. Removal also touches completion, generated catalog, USAGE.md and the sf-test skill's --analyze line.
  - `scripts/core/run-tests.sh:103` accurate: --result-format human, no --target-org
  - `scripts/core/run-tests.sh:162` accurate: grep -A 10 Test Summary
  - `scripts/quality/test-analyzer.sh:68` accurate: grep -c with echo 0 fallback
  - `scripts/quality/generate-test-stubs.sh:91` accurate: System.assert(true, Placeholder test)
  - `scripts/quality/generate-test-stubs.sh:99` accurate: SFDT_API_VERSION default 65.0
  - `skills/sf-test/SKILL.md:171` accurate: System.assert(true) listed as meaningless
  - Live consumer: src/lib/mcp-server.js:70 - sfdt_quality generateStubs param pushes --generate-stubs at 1756
  - Live consumer: src/commands/quality.js:319 - --all runs test-analyzer.sh after code-analyzer
  - Live consumer: src/commands/test.js:163 - --legacy selects run-tests.sh, --analyze at 192
  - Live consumer: src/commands/completion.js:11 - completion lists --legacy --analyze --tests --generate-stubs
  - Live consumer: skills/sf-test/SKILL.md:25 - skill advertises sfdt test --analyze
  - Live consumer: docs/USAGE.md:350 - documents legacy, analyze, generate-stubs
  - Behaviour the verdict overlooks: src/lib/mcp-server.js:66 - sfdt_quality MCP description still advertises test quality and stub generation
- **Added-value argument holds?** holds. Remove stands. The legacy runner scrapes human output with no target org, the analyzer pairs tests by file name, and the stubs assert true. The GA replacements need no licence. The path misses two callers: the MCP quality tool and quality --all.
  - Reviewer's recommended verdict: Remove
  - Strongest counter-case: The analyzer and stub generator run offline with no org, Java or plugin and list every class lacking a same-named test; sf template generate makes one class at a time and Code Analyzer has no missing-test rule. Stub generation is also an MCP input agents can call today.
  - Loss by audience: teams none; solo Offline list of classes with no same-named test; sfdt coverage needs an org; agents sfdt_quality generateStubs input goes away
  - Deprecation path needs a fix: Also remove generateStubs from the sfdt_quality MCP tool, quality --all, the enhanced runner's menu option 4 (it calls test-analyzer.sh), completion.js and sfdt-cli skill references; regenerate catalogs.
- **Deprecation path:** Next minor: test --legacy, test --analyze, quality --tests, quality --generate-stubs and the sfdt_quality generateStubs input print a notice naming sfdt test, sfdt quality, sfdt coverage and sf template generate apex class; quality --all and the enhanced runner's menu stop calling the analyzer. One minor later remove the scripts, flags and MCP input, then update shell completion, the generated catalogs, USAGE.md, the MCP tool description and the sf-test and sfdt-cli skills.

## V09 Static analysis (sfdt quality, Code Analyzer wrapper, ApexGuru, readiness scans)

- **Family:** [test-quality/static-analysis-code-analyzer](verdicts/test-quality.md#static-analysis-code-analyzer) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap (corrected: Thin-wrap stands for the Code Analyzer core, which is GA. Two limits from the Salesforce-claim check: the ApexGuru engine's GA status rests on community posts, and the Graph Engine and UIBundle engines are Developer Preview. Replace sfdt's own ApexGuru client only after Salesforce documentation confirms that engine is GA, and keep preview engines opt-in.)
- **Salesforce capability real and GA?** partly. Code Analyzer v5 core is GA (severity threshold, rule selectors, config, JSON/HTML/CSV/SARIF verified in installed code). Weak spots: ApexGuru engine GA rests on community posts, Basic mode unconfirmed, sfge and uibundle are Developer Preview, flow engine maturity unlabelled.
  - Maturity found: mixed
  - Limit: ApexGuru needs an authenticated org; Advanced mode needs Setup enablement.
  - Limit: ApexGuru Advanced is edition-limited; not supported in Government Cloud Plus.
  - Limit: sfge and uibundle engines are Developer Preview.
  - Limit: PMD needs Java 21, flow engine needs Python.
  - Checked sf-cli-063 / installed: sf code-analyzer run: GA since April 2025; flags --rule-selector --severity-threshold --config-file --target-org. (evidence/installed-sf-commands.md)
  - Checked installed ResultsWriter.js: Output formats csv, html, sarif, json by extension confirmed. (tools/pkg/jit-plugin-code-analyzer/package/lib/lib/writers/ResultsWriter.js)
  - Checked code-analyzer-core json-run-results-format.js: JSON.stringify(..., undefined, 2): indented, multi-line. (tools/mcp-prefix/node_modules/@salesforce/mcp/node_modules/@salesforce/code-analyzer-core/dist/output-formats/results/json-run-results-format.js)
  - Checked code-quality-09 / WebSearch: Digest open question: apexguru GA stated by community post only; docs page unfetchable (403). (research/code-quality.md)
  - Checked code-quality-06: sfge still Developer Preview. (research/code-quality.md)
- **Claim about sfdt code accurate?** holds. Cited facts hold: sf output goes to /dev/null, PASS on no JSON line, hand-built ApexGuru client pinned 64.0. One thing the thin-wrap must keep: the quality-latest.json and stdout-JSON contract used by GUI, VS Code, MCP and Chrome.
  - `scripts/quality/code-analyzer.sh:177` accurate: sf code-analyzer run --workspace plus include-fixes and extra-out args, &>/dev/null
  - `scripts/quality/code-analyzer.sh:182` accurate: cat of result file to stdout
  - `src/lib/gui-server/parsers.js:69` accurate: no jsonLine returns status PASS with zero violations
  - `src/lib/gui-server/index.js:1115` accurate: quality uses parseQualityLines over stdout lines
  - `src/commands/quality.js:303` line-drifted: catch at 302-310 turns failure into warning; correct within a few lines
  - `src/lib/apexguru-runner.js:36` accurate: APEXGURU_DEFAULTS apiVersion 64.0
  - `src/lib/smart-deploy.js:241` accurate: testFor/critical regex in checkTestForHints
  - `src/lib/api-readiness.js:4` accurate: API v67 makes Apex user-mode by default
  - `extension/features/quality-results.ts:5` accurate: reads logs/quality-latest.json via bridge
  - Live consumer: src/lib/mcp-server.js:65 - sfdt_quality tool, apexGuru and fixPlan params
  - Live consumer: src/commands/quality.js:10 - imports runApexGuruCheck and persistApexGuruSnapshot
  - Live consumer: src/lib/smart-deploy.js:275 - checkTestForHints scan lives in the deploy library
  - Behaviour the verdict overlooks: scripts/quality/code-analyzer.sh:183 - failure emits status skipped JSON so skipped is never clean, as judge says; GUI parser lacks this branch
- **Added-value argument holds?** holds. Thin-wrap stands: Salesforce ships the analysis; storage, skipped-is-not-clean and the fix plan are sfdt's. Hold the ApexGuru client swap until the engine's GA status, doubted by the salesforce-claim lens, is settled; keep a class cap (100 scans a day per org) and keep the offline hint check as fallback.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: The regex hint check is a pure, offline, JSON-emitting function. The PMD rule meant to replace it needs Java, a just-in-time plugin and explicit selection because it sits outside the Recommended set. The swap trades a zero-dependency check for a heavier one that gives the same answer.
  - Loss by audience: teams none; solo --test-hints would start to need Java and the analyzer plugin; agents none if --test-hints and --apexguru keep their JSON output

## V10 Chrome extension Apex Test Runner

- **Family:** [test-quality/chrome-apex-test-runner](verdicts/test-quality.md#chrome-apex-test-runner) · **Judge verdict:** Defer · **Final verdict:** Defer (corrected: Defer stands. Web Console is GA in every edition and can select classes and methods. Two corrections: an admin can turn Web Console off, and the Salesforce-claim check found it also shows per-class coverage, so the Chrome coverage panel kept by the coverage verdict is not unique either and should be re-judged with that family.)
- **Salesforce capability real and GA?** partly. Web Console GA (Sept 2026) runs one method, a class or all tests, in all orgs. But its docs also show per-class coverage in the Apex extension, so 'keep the coverage panel, no first-party equivalent' is wrong. Official GA blog page was unfetchable.
  - Maturity found: GA
  - Limit: Admin can disable Web Console in Setup; enabled by default for admins.
  - Limit: Test runs need View Setup and API Enabled permissions.
  - Limit: Primary GA blog and edition page returned 403; WebSearch snippets used.
  - Checked testing-debug-11 / WebSearch: Blog 'Web Console is now Generally Available (GA)', 8 Sept 2026; vendor blog, high. (research/testing-debug.md)
  - Checked setup-admin-03: Official docs table: Web Console available in all orgs including Free/Starter. (research/setup-admin.md)
  - Checked web: webconsole-apex-tests guide: Run method, class or all tests; coverage per class shown in Apex extension. (WebSearch snippet developer.salesforce.com/docs/platform/webconsole/guide/webconsole-apex-tests.html)
- **Claim about sfdt code accurate?** holds. Refs accurate (levels list is at line 72, one line off). Feature is a standalone Tooling POST with no CLI dependency. Live consumers are registration and manifest files, so removal is a contained extension change.
  - `extension/features/apex-test-runner.ts:73` line-drifted: TEST_LEVELS array is at line 72
  - `extension/features/apex-test-runner.ts:173` accurate: POST tooling/runTestsAsynchronous with { testLevel }
  - Live consumer: extension/ui/workspace-host.ts:773 - registers apex-test-runner in workspace
  - Live consumer: extension/lib/feature-manifests.json:41 - manifest entry
  - Live consumer: generated/chrome-features.json:42 - generated catalog entry
  - Live consumer: extension/lib/feature-icons.ts:50 - icon mapping
- **Added-value argument holds?** holds. Defer stands: Web Console is GA in every edition with no licence and selects classes and methods; this tool offers two whole-org levels. The kept coverage panel loses its in-extension feeder. Conflict: the salesforce-claim lens says Web Console shows per-class coverage too, which puts that panel's keep in doubt.
  - Reviewer's recommended verdict: Defer
  - Strongest counter-case: The runner is one click from any Salesforce tab on the existing session and fills the coverage panel the judge keeps. Web Console is a full IDE load, single-org, and on by default for admins only. A run-local-tests button inside the coverage panel would keep that workflow.
  - Loss by audience: teams none; solo One-click whole-org run beside the coverage panel; Web Console first instead; agents none
  - Deprecation path needs a fix: Before the runner goes, point the coverage panel's empty state at Web Console or give it a run-local-tests button; today it only says to run tests first.
- **Deprecation path:** Next extension release: label the tool as superseded and add a link that opens Web Console. Before removing it one release later, point the coverage panel's empty state at Web Console or give that panel its own run-local-tests button, because today it only says to run tests first.

## V11 sf-test, sf-pmd-scan and sf-flow-review agent skills

- **Family:** [test-quality/skills-with-sfdt-routing](verdicts/test-quality.md#skills-with-sfdt-routing) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap
- **Salesforce capability real and GA?** holds. sf apex run test is the real command and sf scanner is retired (Aug 2025). Official platform-apex-test-run, platform-apex-test-generate and dx-code-analyzer-run (Flow engine included) exist; no official Flow-review skill. Skills have no stability guarantee.
  - Maturity found: GA
  - Limit: Library README disclaims stability; skills may be renamed or removed.
  - Limit: dx-code-analyzer-run needs plugin-code-analyzer 5.3.0 or later.
  - Checked dx-mcp-skills-12: Skill exists, version 1.2, test run and coverage loops. (tools/pkg/afv-skills/package/skills/platform-apex-test-run/SKILL.md)
  - Checked dx-mcp-skills-10: Lists Flow among engines; afv-skills has only automation-flow-generate for flows. (tools/pkg/afv-skills/package/skills/dx-code-analyzer-run/SKILL.md)
  - Checked code-quality-01: v4 retired as of August 2025, official migrate page. (research/code-quality.md)
- **Claim about sfdt code accurate?** holds. All six refs accurate; sf apex test run appears on lines 33, 42, 52, 61. Skills are cross-linked by 'Next steps' lines from sf-deploy, sf-data and sf-org-audit, so shrinking must keep the skill names.
  - `skills/sf-test/SKILL.md:33` accurate: sf apex test run, repeated 42, 52, 61
  - `skills/sf-test/SKILL.md:21` accurate: prefer sfdt test and sfdt coverage
  - `skills/sf-pmd-scan/SKILL.md:12` accurate: sf scanner trigger phrase
  - `skills/sf-pmd-scan/SKILL.md:21` accurate: prefer sfdt quality
  - `skills/sf-flow-review/SKILL.md:116` accurate: sf flow scan fallback
  - `skills/sf-flow-review/SKILL.md:101` accurate: prefer sfdt flow scan and conflicts
  - Live consumer: skills/sf-deploy/SKILL.md:183 - hands off to sf-test and sf-pmd-scan
  - Live consumer: skills/sf-org-audit/SKILL.md:163 - hands off to sf-flow-review
  - Live consumer: skills/sf-flow-review/SKILL.md:155 - hands to sf-apex-review
- **Added-value argument holds?** holds. Thin-wrap stands: the sfdt routing and the Flow checklist have no official counterpart (the 1.75.0 pack has no Flow review skill). Where Salesforce's plugin is installed, its skills-first hook can block the raw sf test lines anyway, so the sfdt-command route is what remains useful.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: The official skills have no stability guarantee and their hooks run in two agents only; sf-test also carries test-writing standards beyond running tests. Shrinking to a stub removes working guidance for Cursor, Gemini and Copilot users while sfdt quality, a routed target, still hides violations.
  - Loss by audience: teams none; solo none; agents Agents without Salesforce's pack lose test-writing standards unless the fallback keeps them

## V12 sf-lwc and sf-apex-review agent skills

- **Family:** [test-quality/skills-generic-guidance](verdicts/test-quality.md#skills-generic-guidance) · **Judge verdict:** Defer · **Final verdict:** Keep (changed: Changed from defer. The added-value check agrees Salesforce's skills cover the same ground in more depth. But the Salesforce skills library states no stability guarantee and says skills may be renamed or removed, so it does not meet the rule that a defer rests only on a GA capability. Keep both skills for now, add a pointer to Salesforce's pack, and treat retirement as an owner decision. Six sibling skills hand off to sf-apex-review by name and would need rewriting first.)
- **Salesforce capability real and GA?** partly. experience-lwc-generate and platform-apex-generate exist in afv-skills 1.75.0 (Apache-2.0). But the deferral rests only on a library that says skills may be renamed or removed with no GA guarantee. If the owner counts that as non-GA, this fails.
  - Maturity found: mixed
  - Limit: Library README: no GA stability guarantee; frequent changes expected.
  - Limit: Skills not compared in full; descriptions only (judge's own low-confidence note).
  - Checked package afv-skills 1.75.0 experience-lwc-generate: Triggers on LWC create/edit, wire, Jest; version 1.1. (tools/pkg/afv-skills/package/skills/experience-lwc-generate/SKILL.md)
  - Checked package afv-skills 1.75.0 platform-apex-generate: 'Primary Apex authoring skill for class generation, refactoring, and review'. (tools/pkg/afv-skills/package/skills/platform-apex-generate/SKILL.md)
  - Checked dx-mcp-skills-06: 'Skills and plugins may be renamed, restructured, or removed between releases'. (audit workspace: tools/pkg/sf-skills-raw/README.md)
- **Claim about sfdt code accurate?** partly. Code facts hold: neither skill mentions sfdt. But five other skills hand off to sf-apex-review by name (sf-deploy, sf-data, sf-org-audit, sf-pmd-scan, sf-flow-review), so dropping it breaks those Next steps lines. sf-lwc has no inbound link.
  - `skills/sf-lwc/SKILL.md:38` accurate: apiVersion 66.0 in example
  - `skills/sf-apex-review/SKILL.md:54` accurate: WITH USER_MODE CRUD/FLS guidance, no sfdt
  - `skills/sf-apex-review/SKILL.md:134` accurate: test-assertion advice, System.assert(true)
  - Live consumer: skills/sf-deploy/SKILL.md:183 - suggests sf-apex-review before prod deploy
  - Live consumer: skills/sf-data/SKILL.md:185 - hands queries to sf-apex-review
  - Live consumer: skills/sf-org-audit/SKILL.md:163 - remediation points to sf-apex-review
  - Live consumer: skills/sf-pmd-scan/SKILL.md:257 - hands judgment findings to sf-apex-review
  - Live consumer: test/commands/skills.test.js:48 - fixture uses sf-apex-review
- **Added-value argument holds?** holds. Defer stands on added value: read against the package, the official skills cover the same ground in more depth, and neither sfdt skill touches an sfdt command. Whether an unlabelled, no-guarantee pack counts as GA is the owner's call (salesforce-claim lens: partly). The path leaves dangling hand-offs.
  - Reviewer's recommended verdict: Defer
  - Strongest counter-case: Salesforce does not itself label the skills library GA and warns that skills may be renamed or removed, so a strict reading of the owner's rule forbids deleting on its strength. sf-apex-review is also the pack's review hub: six sibling skills reference it by name.
  - Loss by audience: teams none; solo none; agents Agents without Salesforce's pack lose Apex review and LWC guidance
  - Deprecation path needs a fix: Rewrite the sf-apex-review hand-offs in the six sibling skills and the skills test fixtures; point to the Salesforce pack as a whole, not to skill names that may be renamed.
- **Deprecation path:** Keep both for two minor releases with a first line pointing to experience-lwc-generate and platform-apex-generate. Then drop them from the pack and the sfdt-skills mirror, noting it in the changelog and docs site.

## V13 Installed packages: inventory, notes and cross-org drift

- **Family:** [org-health/installed-packages](verdicts/org-health.md#installed-packages) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap
- **Salesforce capability real and GA?** holds. sf package installed list is GA and installed; source shows it returns Id, Package ID, Name, Namespace, Version ID, Version Name and Version (the claimed fields). No cross-org compare or latest-version tracking in it.
  - Maturity found: GA
  - Limit: Per-org only; needs an authenticated org for every call.
  - Limit: Security Center Essentials is UI-only; View Security Center Pages permission.
  - Checked installed: sf package installed list: Exists, flags --target-org --api-version, no beta marker. (evidence/installed-sf-commands.md)
  - Checked plugin-packaging installed/list.js: Table keys Id, SubscriberPackageId/Name/Namespace/VersionId/VersionName/VersionNumber. (tools/sf-prefix/node_modules/@salesforce/cli/node_modules/@salesforce/plugin-packaging/lib/commands/package/installed/list.js)
  - Checked setup-admin-14: Security Center Essentials GA, free, lists installed packages in Setup. (research/setup-admin.md)
- **Claim about sfdt code accurate?** holds. Refs accurate (line 193 is two lines off the function). The Tooling query appears at two sites: toolingQueriesFor (flow-core loadInstalledPackages path) and installedRows at packages-runner.js:211, so both must move. Surfaces include three MCP tools.
  - `packages/flow-core/src/packages.ts:56` accurate: installedPackagesQuery with Tooling fields
  - `src/lib/packages-runner.js:193` line-drifted: toolingQueriesFor at 192; direct query at 211
  - `src/lib/packages-runner.js:225` accurate: comparePackages
  - `src/lib/packages-runner.js:145` accurate: writePackageNote
  - `packages/flow-core/src/packages.ts:214` accurate: classifyUpdate
  - Live consumer: src/lib/mcp-server.js:415 - sfdt_packages_list, compare (428), note (443) MCP tools
  - Live consumer: src/lib/gui-server/index.js:32 - GUI Installed Packages page
  - Live consumer: src/commands/packages.js:4 - CLI list/compare/note
  - Behaviour the verdict overlooks: packages/flow-core/src/packages.ts:271 - loadInstalledPackages in published @sfdt/flow-core calls the Tooling query via injected PackageQueries
- **Added-value argument holds?** holds. Thin-wrap stands and the added value is real: notes, update classification and the two-org drift gate have no first-party form. The fetch swap is cosmetic: the GA command runs the same Tooling query and returns a formatted version string, so keep numeric comparison through parseVersion. Lowest priority.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: sfdt already reaches this data through a GA command, sf data query on a documented Tooling object. Swapping to sf package installed list changes nothing a user sees, adds a second row mapper beside flow-core's query port and brings back the formatted version string the code avoids on purpose.
  - Loss by audience: teams none; solo none; agents none
- **Deprecation path:** No user-facing change: packages list keeps its output while the fetch moves to the GA command.

## V14 Apex trace flags, debug logs and Anonymous Apex (CLI)

- **Family:** [data-dev/apex-cli-observability](verdicts/data-dev.md#apex-cli-observability) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap (corrected: Thin-wrap stands with a guard. sf apex trace arrived in CLI 2.153.5 (October 2026) and sfdt declares no minimum sf version. The Salesforce command returns only id and success, so sfdt must keep computing start and expiry itself.)
- **Salesforce capability real and GA?** holds. sf apex trace create/list/delete are installed, unmarked and documented (release note 2.153.5, Oct 2026). trace create takes an existing debug level name and an entity ID, so sfdt bootstrap and user lookup stay useful. tail log has JSON disabled in source.
  - Maturity found: GA
  - Limit: trace create requires a pre-existing DebugLevel record.
  - Limit: apex tail log has no --json and no stop bound.
  - Limit: Delete takes a trace flag ID only.
  - Checked installed: sf apex trace create/list/delete: Flags --traced-entity-id --debug-level* --log-type --duration; delete --trace-flag-id. (evidence/installed-sf-commands.md)
  - Checked plugin-apex tail/log.js: enableJsonFlag = false; flags color, debug-level, skip-trace-flag. (tools/sf-prefix/node_modules/@salesforce/cli/node_modules/@salesforce/plugin-apex/lib/commands/apex/tail/log.js)
  - Checked plugin-apex trace/create.js: Queries DebugLevel by DeveloperName; fails if missing. (tools/sf-prefix/node_modules/@salesforce/cli/node_modules/@salesforce/plugin-apex/lib/commands/apex/trace/create.js)
  - Checked sf-cli-009 / sf-cli-011: Release notes 2.153.5 trace commands; 2.152.14 apex run --debug-level. (research/sf-cli.md)
- **Claim about sfdt code accurate?** holds. All four refs accurate. Surfaces to keep working: CLI, MCP and the VS Code Apex Observability tree entries. Chrome trace-flags feature has its own REST path and is not covered. Overlaps V19 (same apex-runner.js change).
  - `src/lib/apex-runner.js:166` accurate: data create record TraceFlag with --use-tooling-api
  - `src/lib/apex-runner.js:114` accurate: ensureDebugLevel
  - `src/lib/apex-runner.js:308` accurate: watchLogs bounded polling
  - `src/lib/apex-runner.js:374` accurate: execa sf apex run --file --json, no debug flags
  - Live consumer: src/commands/apex.js:13 - CLI imports apex-runner
  - Live consumer: vscode/src/lib/commands.ts:150 - Apex Observability tree entries (trace, logs)
  - Live consumer: src/lib/mcp-server.js:793 - three MCP tools shell to sfdt apex
  - Behaviour the verdict overlooks: src/lib/apex-runner.js:214 - stopTrace deletes all USER_DEBUG flags in org; sf apex trace delete takes one flag
- **Added-value argument holds?** partly. Thin-wrap is right for logs and run, which already shell to sf. The trace swap needs a guard: sf apex trace arrived in CLI 2.153.5 (October 2026) and sfdt declares no minimum sf version. Probe for the command and fall back to the current Tooling write.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: The installed sf apex trace create performs the same Tooling insert sfdt does and returns only id and success; sfdt must still write DebugLevel through sf data create record. The swap removes no dependency, drops start and expiry from the result, and breaks CLIs pinned before October.
  - Loss by audience: teams Trace commands fail on CI images pinned below sf 2.153.5; solo none on a current CLI; agents JSON loses startDate and expirationDate unless sfdt computes them itself
  - Deprecation path needs a fix: Switch transport only behind a command-availability check with the current Tooling write as fallback, or after sfdt declares sf 2.153.5 as its floor; keep the JSON fields.
- **Deprecation path:** No command is removed. Switch trace create, list and delete to sf apex trace only behind a command-availability check, with today's Tooling write as the fallback, or after sfdt declares sf 2.153.5 as its floor. Keep startDate and expirationDate in the JSON output.

## V15 Scratch org create, delete and list

- **Family:** [data-dev/scratch-org-lifecycle](verdicts/data-dev.md#scratch-org-lifecycle) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap (corrected: Thin-wrap stands. Two corrections: the dashboard Scratch page and the VS Code pool entries use the same create path and must keep working, and scratch org snapshots were not confirmed GA, so --snapshot is passed through as optional, not relied on.)
- **Salesforce capability real and GA?** partly. The deciding capability is GA: sf org create scratch with --snapshot, --source-org, --release, --edition. But scratch snapshots are not clearly GA: docs show Open Beta from Spring '24 and a Dev Hub setting; absence of a CLI beta marker proves nothing. Pass-through still stands.
  - Maturity found: mixed
  - Limit: Snapshots need 'Enable Scratch Org Snapshots' in the Dev Hub; GA date unconfirmed.
  - Limit: Snapshots expire after 90 days; edition-based allocation.
  - Limit: External client app Dev Hubs need SF_SCRATCH_SIGNUP_CONNECTED_APP workaround.
  - Checked installed: sf org create scratch: Flags --snapshot --source-org --release --edition --track-source --target-dev-hub* confirmed. (evidence/installed-sf-commands.md)
  - Checked sf-cli-059 (medium): Claim only says no beta marker in CLI; confidence medium. (research/sf-cli.md)
  - Checked plugin-signups messages: 'Scratch Org Snapshots isn't enabled for your Dev Hub' error exists. (tools/pkg/jit-plugin-signups/package/messages/snapshot.md)
  - Checked web: scratch snapshots docs: Open Beta Spring '24, GA goal Summer '24 not confirmed. (WebSearch snippets (sfdx-dev snapshots pages, Trailhead post))
- **Claim about sfdt code accurate?** partly. Refs accurate, but the GUI Scratch page is mostly the scratch pool (status, fill from .sfdt/scratch-pool.json), not just the list. Pool is outside the covers list and the What-it-does line. Thin-wrap must not break pool create path.
  - `src/lib/scratch-pool.js:21` accurate: buildCreateArgs: definition-file, alias, duration-days
  - `src/lib/scratch-pool.js:55` line-drifted: listScratch reads scratchOrgs at about line 56
  - `src/commands/scratch.js:53` accurate: delete needs --yes when non-interactive
  - `gui/src/pages/Scratch.jsx:15` accurate: api.scratch() loader; page also has Fill Pool
  - Live consumer: src/lib/gui-server/index.js:3933 - /api/scratch returns scratch pool status plus list
  - Live consumer: src/lib/gui-server/cli-run.js:105 - scratch-pool-fill action
  - Live consumer: vscode/src/lib/commands.ts:261 - Pool: Status and Pool: Fill entries
  - Live consumer: src/commands/scratch.js:107 - scratch pool subcommands call createScratch via ensurePool
  - Behaviour the verdict overlooks: src/lib/scratch-pool.js - ensurePool/readPool maintain .sfdt/scratch-pool.json, uncovered by this verdict
- **Added-value argument holds?** holds. Thin-wrap stands. It is already three sf calls; the kept layer (config defaults, delete acknowledgement, one JSON shape) is what the pool, GUI and MCP tools build on. Salesforce has no pooling and no live MCP server to hand agents to.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: Too timid: a three-flag pass-through could be dropped for sf org create scratch. But the pool and the MCP scratch tools call this runner, and until flags pass through agents cannot reach snapshots or a named Dev Hub, so today's thinness is a gap, not grounds to delete.
  - Loss by audience: teams none; solo none; agents none
- **Deprecation path:** Nothing is removed. Docs state that sfdt scratch is a convenience over sf org create scratch and that new sf flags are passed through, not reimplemented. The scratch pool, its dashboard page and its VS Code entries keep calling the same create path.

## V16 Agent skills: sf-data and sf-scratch-org

- **Family:** [data-dev/skills-data-scratch](verdicts/data-dev.md#skills-data-scratch) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap (corrected: Thin-wrap stands. Correction: both skills already route to sfdt commands (sfdt scratch create, delete, list and pool; sfdt data export and import), so the layer to keep is larger than the judge described.)
- **Salesforce capability real and GA?** holds. Plugin bundles SOQL, data-manage, anonymous Apex, scratch and snapshot skills; skills-first hook defaults to 'enforce' on Claude Code and blocks raw sf data writes. sf org list limits is the real name; old name is a deprecated alias.
  - Maturity found: GA
  - Limit: Hook is downgradable (advisory/off); Codex never blocks on skills-first.
  - Limit: Library README disclaims stability; Codex support is beta.
  - Checked plugin.json skills_first option: 'enforce (default) blocks the raw call until the owning skill runs'. (tools/pkg/sf-skills-raw/plugins_builder_salesforce-development_.claude-plugin_plugin.json)
  - Checked docs configuration.md: Codex never blocks on skills-first. (tools/pkg/sf-skills-raw/plugins_builder_salesforce-development_docs_configuration.md)
  - Checked sf-cli-060 / installed: sf org list limits: sf org list limits exists with deprecated alias limits api display. (evidence/installed-sf-commands.md)
- **Claim about sfdt code accurate?** partly. Refs accurate, but sf-scratch-org also routes to sfdt (line 18: sfdt scratch create|delete|list plus pool), so it is not only generic recipes as the added-value line says. The sfdt layer to keep is larger than described.
  - `skills/sf-data/SKILL.md:119` accurate: sf data delete bulk --file form
  - `skills/sf-scratch-org/SKILL.md:38` accurate: generic sf org create scratch recipe
  - `skills/sf-scratch-org/SKILL.md:185` accurate: sf limits api display
  - Live consumer: skills/sf-data/SKILL.md:185 - Next steps link to sf-apex-review
  - Live consumer: skills/sf-scratch-org/SKILL.md:18 - sfdt scratch routing incl. pool
  - Behaviour the verdict overlooks: skills/sf-scratch-org/SKILL.md:18 - routes to sfdt scratch create|delete|list and pool, unmentioned in added value
  - Behaviour the verdict overlooks: skills/sf-data/SKILL.md:131 - routes to sfdt data export and import, kept
- **Added-value argument holds?** holds. Thin-wrap stands. Each skill's sfdt layer is one line today, but it routes to data sets and the scratch pool, which Salesforce lacks. Do not route deletes to sfdt data delete until M1 is fixed, and keep the confirm-the-org wording for agents that have no hook.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: With one sfdt line each these are nearly generic, and a stricter judge would defer them like V12. Against that, Salesforce's skills-first hook exists in Claude Code and Codex only, so the raw-sf safety wording is the one guard other agents get before a bulk delete.
  - Loss by audience: teams none; solo none; agents Non-Claude agents lose bulk and tree recipes unless the fallback keeps them
- **Deprecation path:** Keep both skill names. In the next minor release shrink only the generic sf recipes, keep the existing sfdt routing, and point Claude Code users to Salesforce's plugin for raw sf recipes; keep a short raw-sf fallback for other agents.

## V17 Flow Trigger Explorer Enhancer (cross-object triggered-flow list)

- **Family:** [browser-platform/flow-trigger-explorer-enhancer](verdicts/browser-platform.md#flow-trigger-explorer-enhancer) · **Judge verdict:** Merge · **Final verdict:** Merge (corrected: Merge stands. Corrections: the enhancer's list must stay instant and work without the bridge; conflict detection still needs per-flow metadata, so fetch that only for groups of two or more; the merged code carries an MIT third-party notice.)
- **Salesforce capability real and GA?** holds. Merge is internal. The one Salesforce claim, Flow Trigger Explorer is per object and trigger, stays consistent; a search for Summer '26 or Winter '27 changes found no cross-object view. Evidence is low-confidence.
  - Maturity found: GA
  - Limit: Evidence is Trailhead and blogs, not 2026 release notes.
  - Checked setup-admin-21 (low): Trailhead: flows grouped per object trigger; confidence low. (research/setup-admin.md)
  - Checked web: Flow Trigger Explorer 2026: No Winter '27 or Summer '26 cross-object change found. (WebSearch)
- **Claim about sfdt code accurate?** partly. Refs accurate, but Trigger Conflicts needs per-flow Tooling Metadata for detectTriggerConflicts, which the single FlowDefinitionView query cannot supply, so 'reuse its single-query fetch' does not work for conflicts. The enhancer header also carries MIT third-party attribution that must carry over.
  - `extension/features/flow-trigger-explorer-enhancer.ts:146` accurate: FlowDefinitionView SOQL for active record-triggered flows
  - `extension/features/flow-trigger-explorer-enhancer.ts:4` accurate: header: cross-object panel the native page lacks
  - `extension/features/trigger-conflicts.ts:50` accurate: fetchActiveFlows uses Tooling FlowDefinition then per-flow metadata
  - Live consumer: extension/lib/feature-manifests.json - feature id and toggles
  - Live consumer: generated/chrome-features.json - generated catalog entry
  - Live consumer: THIRD_PARTY_NOTICES.md - attribution for derived code (also extension/public and flow-core copies)
  - Live consumer: extension/test/flow-trigger-explorer-enhancer.test.ts - dedicated test
  - Behaviour the verdict overlooks: extension/features/trigger-conflicts.ts:284 - conflicts feature needs sfdt bridge only for activation; enhancer works standalone
  - Behaviour the verdict overlooks: extension/features/flow-trigger-explorer-enhancer.ts:1 - Mark Jones MIT notice header must move with merged code
- **Added-value argument holds?** holds. Merge stands: on the Flow Trigger Explorer page both buttons list the same active record-triggered flows by object and timing. Keep the list on the single FlowDefinitionView query; conflict detection still needs per-flow metadata for entry criteria, so fetch that only for groups of two or more.
  - Reviewer's recommended verdict: Merge
  - Strongest counter-case: They are not the same tool: the enhancer is a read-only, one-query list that needs no bridge; Trigger Conflicts fetches each flow's metadata and activates or deactivates through the sfdt bridge. Folding the fast list into the slow, mutating panel could make the common case slower and riskier.
  - Loss by audience: teams none; solo none if the list stays instant and bridge-free; agents none
  - Deprecation path needs a fix: Carry the MIT header and THIRD_PARTY_NOTICES entry into the merged file; render the list before any per-flow fetch and without requiring the bridge.
- **Deprecation path:** Ship the cross-object list as the 'All triggered flows' view inside Trigger Conflicts, rendered from the single query before any per-flow fetch and without requiring the bridge. Carry the MIT header and the THIRD_PARTY_NOTICES entry into the merged file. Keep the old feature id as an alias for one minor release so toggles and kill-switch entries carry over, then delete it, regenerate the feature catalog and update the store listing.

## V18 Native messaging host installer and fallback transport

- **Family:** [browser-platform/native-messaging-host](verdicts/browser-platform.md#native-messaging-host) · **Judge verdict:** Merge · **Final verdict:** Merge (corrected: Merge stands; in substance it is a removal, because the shipped extension has no nativeMessaging permission and cannot open the host. The judge's path would have broken the CLI: doctor.js and extension.js import the host's installers.)
- **Salesforce capability real and GA?** not-applicable. No Salesforce capability involved. The cited fact is a Chrome Web Store policy (browser-ext-13), not Salesforce, and it is only background; the merge rests on sfdt's missing nativeMessaging permission.
  - Maturity found: n/a
  - Checked browser-ext-13: Chrome store policy, vendor blog; not a Salesforce source and not decisive. (research/browser-ext.md)
- **Claim about sfdt code accurate?** partly. Refs accurate: no nativeMessaging permission anywhere. But the deprecation path misses postinstall.js advertising install-host, doctor.js import and hint, the VS Code Install/Uninstall Host entries, and eight extension features passing connectNativeImpl.
  - `extension/wxt.config.ts:25` accurate: permissions list lacks nativeMessaging; none repo-wide
  - `extension/features/flow-deploy.ts:20` accurate: connectNativeImpl: chrome.runtime?.connectNative?.bind
  - `extension/entrypoints/content.ts:243` accurate: createBridgeClient without native implementation
  - `host/src/index.js:527` accurate: deploy, rollback, ai stay bridge-only
  - `extension/entrypoints/options/main.ts:320` accurate: Native messaging host only option
  - `host/installers/install-host.js:35` accurate: comment at 34-35: Firefox unsupported, Chromium browsers only
  - `src/commands/extension.js:67` accurate: install-host subcommand
  - Live consumer: scripts/postinstall.js:31 - install banner tells users to run sfdt extension install-host
  - Live consumer: src/commands/doctor.js:26 - imports nativeHostStatus; doctor.js:83 prints install-host hint
  - Live consumer: vscode/src/lib/commands.ts:319 - Install Host and Uninstall Host tree entries
  - Live consumer: generated/commands.json:3714 - catalog entries for install-host, uninstall-host, status
  - Live consumer: extension/lib/sfdt-bridge.ts:166 - native transport and com.sfdt.host name, with tests
  - Behaviour the verdict overlooks: src/commands/extension.js:279 - extension status subcommand is covered but doctor relies on the same status function
- **Added-value argument holds?** holds. Stands, though it is a removal in substance: with no nativeMessaging permission the shipped extension cannot open the host, and the host refuses deploy, rollback and AI anyway. The path as written would break the CLI: doctor.js and extension.js import host/installers statically and cli.js loads both.
  - Reviewer's recommended verdict: Merge
  - Strongest counter-case: Native messaging is the only transport that needs no running sfdt ui; Chrome starts the host on demand. Admins, the extension's main audience, are the least likely to keep a terminal server open. Adding the permission would give them the read-only panels with no server at all.
  - Loss by audience: teams none; solo none today; only a future no-server path for read-only panels; agents none
  - Deprecation path needs a fix: Move the uninstaller into src/ before deleting host/. Migrate a stored 'native' transport setting to auto. Update doctor's hint, postinstall.js:31 and the VS Code Install/Uninstall Host entries.
- **Deprecation path:** Announce in the next minor that the localhost bridge (sfdt ui) is the only transport. In that release: move the uninstaller into src/, migrate a stored 'native' transport setting to automatic, and stop advertising install-host in the postinstall banner, the doctor hint and the VS Code tree. Keep uninstall-host for two releases so users can remove manifests and registry keys; then drop install-host, the 'native' option, host/ and the README section.

## V19 MCP Apex logs, trace flags and anonymous Apex tools

- **Family:** [agent-surface/mcp-apex-debug-tools](verdicts/agent-surface.md#mcp-apex-debug-tools) · **Judge verdict:** Thin-wrap · **Final verdict:** Thin-wrap (corrected: Thin-wrap stands with the same guard as the CLI trace commands: sf apex trace is only in CLI 2.153.5 and later, and agents rely on the expiry fields the Salesforce command does not return.)
- **Salesforce capability real and GA?** holds. Same Salesforce facts as V14: sf apex trace create/list/delete GA and needing an existing DebugLevel, sf apex run --debug-level GA. The skills (platform-apex-logs-debug, anonymous Apex) exist but carry the library's no-stability warning.
  - Maturity found: GA
  - Limit: trace create needs an existing DebugLevel.
  - Limit: apex run returns the log; debug-level flags mutually exclusive with category-level.
  - Checked installed: sf apex trace create: Flags --traced-entity-id --debug-level* --log-type --duration. (evidence/installed-sf-commands.md)
  - Checked sf-cli-011: 2.152.14 release note: apex run gains debug-level and category-level. (research/sf-cli.md)
  - Checked afv-skills platform-apex-logs-debug: Skill directory present in 1.75.0. (tools/pkg/afv-skills/package/skills/platform-apex-logs-debug)
- **Claim about sfdt code accurate?** holds. All four refs accurate; MCP tools only shell to sfdt apex, so the fix is the same apex-runner.js change as V14. sfdt_apex_trace start/stop already require confirmExecution; path containment at 1658 is real.
  - `src/lib/apex-runner.js:166` accurate: TraceFlag via data create record
  - `src/lib/apex-runner.js:134` accurate: DebugLevel created via data create record
  - `src/lib/apex-runner.js:258` accurate: listLogs uses sf apex list log
  - `src/lib/mcp-server.js:1658` accurate: resolveForExternalRead before handing file to sf
  - Live consumer: src/lib/mcp-server.js:793 - sfdt_apex_logs, 809 trace, 831 run tool definitions
  - Live consumer: src/commands/apex.js:13 - CLI layer the MCP tools call
  - Behaviour the verdict overlooks: src/lib/mcp-server.js:1659 - inline apexCode written to temp file, inside the contained path flow
- **Added-value argument holds?** partly. Thin-wrap fits; the gates, path containment and DebugLevel bootstrap are the value, and with Salesforce's DX MCP server at end of life these tools have no first-party MCP equivalent. The trace swap shares V14's flaw: sf apex trace is ten weeks old and sfdt sets no sf floor.
  - Reviewer's recommended verdict: Thin-wrap
  - Strongest counter-case: For an agent one sfdt_apex_trace call replaces a four-step recipe: find the user, ensure a debug level, create, list. The transport underneath is invisible to it; swapping it adds failure on older CLIs and can drop the expiry fields the agent uses to know when tracing ends.
  - Loss by audience: teams none; solo none; agents Trace tool fails on sf older than 2.153.5; may lose expiry fields
  - Deprecation path needs a fix: Same guard as V14: command-availability check with the Tooling write as fallback; keep startDate and expirationDate in the tool result.
- **Deprecation path:** No tool is removed. Switch the trace transport only behind a command-availability check with the Tooling write as fallback, and keep startDate and expirationDate in the tool result.

## V20 VS Code 'Run test class' CodeLens

- **Family:** [ide-platform/vscode-apex-test-codelens](verdicts/ide-platform.md#vscode-apex-test-codelens) · **Judge verdict:** Defer · **Final verdict:** Upgrade (changed: Changed from defer by the added-value check. Remove the CodeLens, which duplicates the lens Salesforce's Apex extension puts on the same files, or show it only when that extension is absent. Keep the sfdt.runTestClass palette command once class targeting is fixed: it is the only in-editor single-class run that reaches sfdt's test history, and the only shortcut for users without the Extension Pack.)
- **Salesforce capability real and GA?** holds. Official Apex extension supports a Testing sidebar run plus 'Run Test' and 'Run All Tests' CodeLenses, with clickable failures and coverage setting; Salesforce docs and changelog support it. Ships in the Extension Pack and Open VSX. Strengthens the defer.
  - Maturity found: GA
  - Limit: Needs the Salesforce Extension Pack installed and an authenticated org.
  - Limit: Coverage retrieval is a workspace setting, off by default.
  - Checked vscode-ide-08 (medium): Testing sidebar run and debug; changelog evidence. (research/vscode-ide.md)
  - Checked web: sfvscode-extensions apex-testing guide: Run Test and Run All Tests code lenses; re-run last class or method. (WebSearch snippet developer.salesforce.com/docs/platform/sfvscode-extensions/guide/apex-testing.html)
  - Checked vscode-ide-02 / vscode-ide-23: apex-testing in extension pack; published to Open VSX. (research/vscode-ide.md)
- **Claim about sfdt code accurate?** holds. All three refs accurate. Removal touches vscode/package.json:160, generated/vscode-commands.json:84 and apex-test-detect.ts plus its test; isApexTestClass is used only by this feature. No CLI change needed.
  - `vscode/src/extension.ts:709` accurate: runInTerminal test --class-names name
  - `vscode/src/extension.ts:766` accurate: CodeLens provider on APEX_CLASS_GLOB
  - `vscode/src/lib/apex-test-detect.ts:18` accurate: isApexTestClass regex on isTest or testMethod
  - Live consumer: vscode/package.json:160 - contributes sfdt.runTestClass
  - Live consumer: generated/vscode-commands.json:84 - generated catalog
  - Live consumer: vscode/test/apex-test-detect.test.ts - tests isApexTestClass
  - Behaviour the verdict overlooks: vscode/src/extension.ts:696 - palette command also resolves the active editor file, not only the lens
- **Added-value argument holds?** partly. Defer the CodeLens: Salesforce's Apex extension puts its own Run Test lenses on the same files, and sfdt's lens runs every local test under the default config. Keep the palette command once class targeting is fixed; it is the only in-editor single-class run that lands in sfdt's results store.
  - Reviewer's recommended verdict: Defer
  - Strongest counter-case: The extension's own tree and coverage refresh from logs/test-results, which only sfdt test writes. A run from Salesforce's Testing sidebar never reaches them or the dashboard history. Removing both lens and command leaves no in-editor way to run the open class into sfdt history.
  - Loss by audience: teams Single-class runs from the editor stop reaching sfdt run history; solo Users without the Extension Pack lose the only run-this-class shortcut; agents none
  - Deprecation path needs a fix: Remove the CodeLens but keep sfdt.runTestClass in the palette after the --class-names fix, or hide the lens only when the Salesforce Apex extension is installed.
- **Deprecation path:** Next extension minor: remove the CodeLens, or hide it when the Salesforce Apex extension is installed. Keep sfdt.runTestClass in the command palette after the --class-names fix. Changelog and README point to the Salesforce Testing sidebar for ad-hoc runs.

## V21 Bespoke sfdt plugin system (plugin create and loader)

- **Family:** [ide-platform/sfdt-plugin-system](verdicts/ide-platform.md#sfdt-plugin-system) · **Judge verdict:** Defer · **Final verdict:** Defer
- **Salesforce capability real and GA?** holds. sf plugins install, link, discover, trust verify and sf dev generate plugin are all installed and unmarked. Unsigned plugins prompt; CI can use an allowlist file. Limit: sf plugins add commands under sf, not under the sfdt binary.
  - Maturity found: GA
  - Limit: Plugins extend the sf command tree, not sfdt's own Commander program.
  - Limit: dev generate plugin installs just in time.
  - Limit: Linked dev plugins skip signature checks.
  - Checked installed: sf plugins install/link/trust verify, sf dev generate plugin: All present; dev plugin JIT; no beta markers. (evidence/installed-sf-commands.md)
  - Checked web: sfdx_setup_allowlist docs: Unsigned plugins prompt; unsignedPluginAllowList.json for CI. (WebSearch snippets)
- **Claim about sfdt code accurate?** holds. Refs accurate (bin line is 14, one off). Loader runs before every command; config keys plugins and pluginOptions sit in template, schema and config-trust, so removal needs the three-place lockstep. @sfdt/plugin is separate and does not use the loader.
  - `src/commands/plugin.js:119` accurate: scaffold register(program)
  - `src/lib/plugin-loader.js:82` accurate: autoDiscover opt-in
  - `docs/PLUGINS.md:41` accurate: since 0.22.0 plugins[] requires opt-in
  - `bin/sfdt.js:13` line-drifted: await loadPlugins(program) is at line 14
  - `vscode/src/lib/commands.ts:2` accurate: static catalog comment
  - Live consumer: bin/sfdt.js:14 - loadPlugins runs on every start
  - Live consumer: src/lib/config-trust.js:188 - plugins and autoDiscover flagged as code execution
  - Live consumer: src/lib/config-schema.json:147 - pluginOptions schema; template line 62
  - Live consumer: docs/PLUGINS.md - user docs and docs site mirror
- **Added-value argument holds?** holds. Defer stands: a plugin gets only the Commander program, reaches no MCP, VS Code or catalog surface, and loading already needs two opt-ins. State one real difference in the notice: sf plugins are per user, not per project, so CI must install them and allowlist unsigned ones.
  - Reviewer's recommended verdict: Defer
  - Strongest counter-case: A file in .sfdt/plugins is committed with the repo and adds a command under sfdt for everyone who clones it. sf has no project-local plugins: each developer and runner must run sf plugins link or install, unsigned plugins prompt, and commands land under sf, not sfdt.
  - Loss by audience: teams Repo-committed commands under sfdt; the replacement is per-machine and under sf; solo none; agents none; plugin commands never reached MCP or the catalogs
- **Deprecation path:** Mark `sfdt plugin create`, config.plugins and pluginOptions deprecated in the next minor, pointing to `sf dev generate plugin` and `sf plugins link`. Keep the loader for two minors (it is already opt-in), then remove loader, scaffolder and docs/PLUGINS.md.

## V22 @sfdt/host workspace (native messaging host)

- **Family:** [ide-platform/native-host-package](verdicts/ide-platform.md#native-host-package) · **Judge verdict:** Merge · **Final verdict:** Merge (corrected: Merge stands with the native messaging host. The uninstaller lives in host/installers and two CLI commands import it, so it must move before host/ is deleted or every sfdt command fails to load.)
- **Salesforce capability real and GA?** not-applicable. No Salesforce capability involved; the only cited fact is the Chrome Web Store policy. Merge follows V18 and depends on sfdt's own manifest permissions.
  - Maturity found: n/a
  - Checked browser-ext-13: Chrome store policy, not Salesforce. (research/browser-ext.md)
- **Claim about sfdt code accurate?** partly. Refs accurate, but deleting host/ breaks src/commands/doctor.js and extension.js, which import host/installers by relative path; the deprecation path omits both. Also host is an npm workspace (package.json:35) with test:host script, postinstall banner and generated/packages.json.
  - `package.json:23` accurate: files list includes host/installers, manifests, src, package.json
  - `extension/wxt.config.ts:25` accurate: no nativeMessaging permission
  - `src/commands/doctor.js:26` accurate: imports nativeHostStatus from ../../host/installers/install-host.js
  - Live consumer: src/commands/doctor.js:26 - top-level import, deleting host/ breaks CLI load
  - Live consumer: src/commands/extension.js:38 - imports installers
  - Live consumer: package.json:35 - host listed in workspaces; test:host script at 69
  - Live consumer: test/lib/host-installer-resolves.test.js - guards the relative import
  - Live consumer: generated/packages.json:31 - package catalog entry
- **Added-value argument holds?** holds. Stands with V18: the workspace ships a transport the extension cannot reach. The ordering is right (keep uninstall-host two releases, then delete host/), but the uninstaller lives in host/installers, so it must move into src/ first or every sfdt command fails to load.
  - Reviewer's recommended verdict: Merge
  - Strongest counter-case: Bundling the host costs little and keeps the no-server transport one manifest permission away. Deleting it means rebuilding per-browser installers and Windows registry handling if localhost access from the extension is later restricted by browser or corporate policy.
  - Loss by audience: teams none; solo none today; agents none
  - Deprecation path needs a fix: Relocate install-host.js (status and uninstall) into src/ and repoint doctor.js:26 and extension.js:38 before removing host/ from package.json files and workspaces; drop the postinstall banner line.
- **Deprecation path:** Same timeline as the native messaging host. First relocate the installer's status and uninstall code into src/ and repoint doctor.js and extension.js. Then remove host/ from the npm workspaces, the test:host script, the package files list and the package catalog, drop the postinstall banner line and the import guard test.
