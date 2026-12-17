# Verdicts: Testing, coverage, code and Flow quality, metadata scan, dependencies, docs generation

Part of the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md), December 2026. Salesforce evidence refs such as `devops-06` are claim ids in [../research/](../research/); `M1`-`M6` and letters `B`-`H` are in [../evidence/mechanical-findings.md](../evidence/mechanical-findings.md); "installed:" means the command or rule was read from the installed tool ([../evidence/](../evidence/)). Upgrade ids (`U001`) are listed in [../upgrade-backlog.md](../upgrade-backlog.md); defect ids (`D01`) in [../defect-checks.md](../defect-checks.md).

<a id="apex-test-run"></a>

## Apex test run (sfdt test, enhanced runner, GUI Test Runs): Thin-wrap

- **Family id:** `apex-test-run` (check id V07)
- **Covers (3: cli 1, gui 1, script 1):** `cli:test`, `script:core/enhanced-test-runner.sh`, `gui:tests`
- **What it does:** Runs the configured Apex test classes through a shell runner: one sf apex run test call for whole-org levels, otherwise three concurrent calls whose JSON it merges. Also fronts sf logic run test, local LWC Jest runs and an AI failure hand-off.
- **Salesforce today:** sf apex run test is GA with test levels, class, suite and method selection, coverage, JSON, JUnit and TAP output and a poll interval. sf flow run test is GA. sf logic run test (Apex and Flow in one run) is still Beta. The official platform-apex-test-run skill gives agents run-and-fix guidance without history.
- **Added value in sfdt:** Project-configured defaults, stored results and run history that the GUI, VS Code and MCP read, a zero-test guard on logic runs, one entry point for Apex, Flow and Jest, and a redacted AI hand-off. The three-way batching has no evidenced benefit.
- **Why this verdict:** The core is a GA command sfdt already shells to. Keep the config, history and guard layer; replace the batching and jq merge with one call that passes class, suite and method flags. Class targeting is broken under the default config, so CodeLens and MCP runs execute every local test.
- **Judge confidence:** medium · **Impact:** high · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** Dropping batching could slow very large suites if the fan-out did help; time one call against three before removing it.
- **Per surface:** VS Code CodeLens and MCP sfdt_test pass --class-names, and the GUI run endpoint sets classes the same way, so all three need the class-targeting fix. sfdt test --lwc stays as is: sfdx-lwc-jest is current.
- **sfdt evidence:** `scripts/core/enhanced-test-runner.sh:34` (Whole-org test level shortcut exits before the class list is read.); `src/commands/test.js:172` (--class-names only sets SFDT_TEST_CLASSES; the configured level stays.); `src/commands/init.js:71` (sfdt init writes testLevel RunLocalTests by default.); `vscode/src/extension.ts:709` (CodeLens runs sfdt test --class-names <name>.); `src/lib/mcp-server.js:1678` (MCP sfdt_test forwards classNames as --class-names.); `src/lib/gui-server/index.js:1050` (GUI run sets SFDT_TEST_CLASSES; a level is sent only if supplied.); `scripts/core/enhanced-test-runner.sh:27` (PARALLEL_JOBS=3 hard-coded client-side fan-out.); `src/commands/test.js:46` (AI tool grant is 'sf apex test:*', which matches no real command.); `src/commands/test.js:141` (--org applies to --logic only; the default run has no org flag.); `src/lib/logic-test.js:67` (Zero-test guard is a regex over human output of a Beta command.)
- **Salesforce evidence:** installed: sf apex run test [GA] Flags: --test-level --class-names --suite-names --tests --code-coverage --result-format --output-dir --poll-interval.; sf-cli-035 [GA] Poll interval added December 2025; three test levels only.; sf-cli-034 [GA] sf flow run test and get test carry no beta marker.; testing-debug-01 [Beta] sf logic run test is still a Beta service.; testing-debug-07 [GA] sfdx-lwc-jest 8.0.2 is maintained with release tags.; dx-mcp-skills-12 [GA] Official Apex test skill is guidance only, no history.
- **Upgrade items:**
  - `U076` / `D20` [broken, effort S] Make --class-names force RunSpecifiedTests for that run so the whole-org shortcut is skipped. (`scripts/core/enhanced-test-runner.sh:34`). Basis: sfdt source check; installed: sf apex run test --class-names. Check: Confirmed
  - `U077` [stale, effort M] Replace the three-way batching and jq merge with one sf apex run test call using --class-names, --suite-names or --tests, JSON result format and --output-dir. (`scripts/core/enhanced-test-runner.sh:27`). Basis: installed: sf apex run test; sf-cli-035
  - `U078` [gap, effort S] Add --org, --tests (Class.method), --suite-names and --test-level to the default mode; configured suites are exported but never used. (`src/commands/test.js:141`). Basis: installed: sf apex run test
  - `U079` / `D21` [broken, effort S] Change the AI Bash grant to sf apex run test and sf apex get test, and skip the confirm prompt in non-interactive runs. (`src/commands/test.js:46`). Basis: M3 (same wrong command spelling). Check: Confirmed
  - `U080` [stale, effort M] For --logic, request JSON results and parse them instead of matching human text; keep the Beta label and offer sf flow run test as the GA path for Flow tests. (`src/lib/logic-test.js:67`). Basis: testing-debug-01; sf-cli-034
  - `U081` [gap, effort S] Compare run coverage with the configured threshold, or remove the threshold variable the runner reads but never uses. (`scripts/core/enhanced-test-runner.sh:29`). Basis: sfdt source check
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. Deciding capability is GA: sf apex run test installed with class, suite, test and poll-interval flags. The Beta command (sf logic run test) is correctly kept out of the replacement. sf flow run test has no beta marker.
  - Claim about sfdt code accurate? **holds**. All ten refs accurate; class targeting really is skipped by the RunLocalTests shortcut under default config. One thing the replacement must keep: the test-results JSON contract that GUI parsers, ai-context, log-writer and run history read.
  - Added-value argument holds? **holds**. Thin-wrap stands. The core is one GA command; config defaults, stored results and history feed the GUI, VS Code and MCP. Do the --class-names fix first: the smoke alias (V04), the MCP test tool and the CodeLens (V20) all depend on it.

<a id="legacy-test-scripts"></a>

## Legacy runner, grep test analyzer and placeholder test stubs: Remove

- **Family id:** `legacy-test-scripts` (check id V08)
- **Covers (3: script 3):** `script:core/run-tests.sh`, `script:quality/test-analyzer.sh`, `script:quality/generate-test-stubs.sh`
- **What it does:** Three older shell scripts: a second Apex runner that scrapes human-readable sf output (sfdt test --legacy), a grep-based test hygiene report (--analyze, quality --tests), and a generator of placeholder @IsTest classes (quality --generate-stubs).
- **Salesforce today:** sf apex run test (GA) returns JSON and JUnit. Code Analyzer 5.17.0 (GA) ships PMD rules for tests without asserts, missing runAs, seeAllData and the testMethod keyword. sf template generate apex class (GA) has ApexUnitTest and BasicUnitTest templates. The official plugin bundles an Apex test generation skill.
- **Added value in sfdt:** none demonstrated. The hygiene report pairs tests to classes by file name rather than coverage; the stubs assert true and cover no production code.
- **Why this verdict:** Each duplicates a GA Salesforce capability or sfdt's own JSON runner and coverage command, and each is fragile: output scraping with no target org, name-based pairing, and placeholder tests that sfdt's own sf-test skill calls meaningless.
- **Corrected after checks:** Checks confirmed the removal and found two callers the judge missed: the MCP quality tool's generateStubs input and quality --all. One real loss: an offline list of classes with no same-named test.
- **Judge confidence:** high · **Impact:** low · **Effort:** S · **Serves:** teams, solo
- **Risk:** quality --all and the MCP sfdt_quality test-analysis option call the analyzer; re-point them before deleting.
- **Deprecation path (corrected after checks):** Next minor: test --legacy, test --analyze, quality --tests, quality --generate-stubs and the sfdt_quality generateStubs input print a notice naming sfdt test, sfdt quality, sfdt coverage and sf template generate apex class; quality --all and the enhanced runner's menu stop calling the analyzer. One minor later remove the scripts, flags and MCP input, then update shell completion, the generated catalogs, USAGE.md, the MCP tool description and the sf-test and sfdt-cli skills.
- **sfdt evidence:** `scripts/core/run-tests.sh:103` (Human result format and no --target-org on the sf call.); `scripts/core/run-tests.sh:162` (Report is built by grepping for the 'Test Summary' heading.); `scripts/quality/test-analyzer.sh:68` (Counts annotations with grep -c and an echo 0 fallback.); `scripts/quality/generate-test-stubs.sh:91` (Generated test body is System.assert(true).); `scripts/quality/generate-test-stubs.sh:99` (Fallback apiVersion 65.0 in generated metadata.); `skills/sf-test/SKILL.md:171` (sfdt's own skill lists System.assert(true) as a meaningless assertion.)
- **Salesforce evidence:** installed: sf apex run test [GA] JSON, JUnit and TAP result formats with --output-dir.; installed: code-analyzer rule ApexUnitTestClassShouldHaveAsserts [GA] Recommended PMD rule; siblings cover runAs, seeAllData and testMethod.; code-quality-05 [GA] 135 PMD rules on Code Analyzer 5.17.0.; installed: sf template generate apex class [GA] Templates include ApexUnitTest and BasicUnitTest.; dx-mcp-skills-09 [GA] Official plugin bundles Apex test generate and test run skills.
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. Replacements are GA: apex run test JSON/JUnit, PMD rules ApexUnitTestClassShouldHaveAsserts (Recommended), ...RunAs, ...SeeAllData, ...MethodShouldHaveIsTestAnnotation, and apex class templates ApexUnitTest and BasicUnitTest. No first-party class-to-test pairing report.
  - Claim about sfdt code accurate? **partly**. Refs accurate, but the deprecation path misses the MCP sfdt_quality generateStubs parameter and sfdt quality --all, which runs test-analyzer.sh. Removal also touches completion, generated catalog, USAGE.md and the sf-test skill's --analyze line.
  - Added-value argument holds? **holds**. Remove stands. The legacy runner scrapes human output with no target org, the analyzer pairs tests by file name, and the stubs assert true. The GA replacements need no licence. The path misses two callers: the MCP quality tool and quality --all.

<a id="agent-test-gate"></a>

## Agentforce agent test CI gate (sfdt agent-test): Upgrade

- **Family id:** `agent-test-gate`
- **Covers (2: cli 1, gui 1):** `cli:agent-test`, `gui:agent-test`
- **What it does:** Runs one Agentforce agent test by API name through sf agent test run with a forced wait, sets the exit code, optionally grades by pass-rate threshold, records the run in history, and can notify channels or comment on the pull request.
- **Salesforce today:** sf agent test run, results and resume are GA with JSON, JUnit and TAP output and two runners (Testing Center, Agentforce Studio). The exit code stays 0 when assertions fail or the wait expires. There is no native pass-rate gate or official CI action. run-eval is Beta. Testing needs an Agentforce org; docs say sandboxes only.
- **Added value in sfdt:** A result-aware gate is exactly what Salesforce leaves to the caller: threshold grading that fails closed when results cannot be parsed, run history for trends, and notification plus PR comment in one command.
- **Why this verdict:** Keep, but the default mode is a false-green gate today. Without --threshold it trusts the sf exit code, which Salesforce documents as not reflecting assertion failures, and a timed-out run counts as passed. It also describes only the legacy test type.
- **Judge confidence:** high · **Impact:** high · **Effort:** M · **Serves:** teams, agents
- **Risk:** Agent test results vary between runs, so a single-run hard gate can flake; the Studio test UI is Beta and shapes may still move.
- **Per surface:** The GUI page and VS Code CodeLens call the same command, so fixing the library fixes them. No MCP tool exists for agent tests yet.
- **sfdt evidence:** `src/commands/agent-test.js:46` (A zero exit from sf sets passed = true.); `src/commands/agent-test.js:74` (Without --threshold the exit code alone decides the result.); `src/lib/agent-test.js:41` (Arguments are --api-name, --target-org, --wait and --json only.); `src/lib/agent-test.js:77` (Scorer status is compared strictly to 'PASS'.); `src/commands/agent-test.js:21` (Help text names AiEvaluationDefinition only.); `vscode/package.json:36` (Activation glob covers aiEvaluationDefinition files only.)
- **Salesforce evidence:** agentforce-dev-004 [GA] Exit code is 0 even when test cases fail assertions.; agentforce-dev-005 [GA] Wait timeout returns status IN_PROGRESS with exit 0.; agentforce-dev-054 [GA] Official CI guidance: check result output; no official action found.; agentforce-dev-008 [GA] Two runners; Agentforce Studio uses AiTestingDefinition.; agentforce-dev-009 [GA] Result shapes differ; the CLI compares scorer status case-insensitively.; agentforce-dev-007 [GA] JUnit and TAP output through --result-format and --output-dir.; agentforce-dev-010 [Beta] run-eval runs local specs without a saved test.; agentforce-dev-053 [GA] Docs state agent testing is available only in sandboxes.
- **Upgrade items:**
  - `U082` / `D22` [broken, effort S] Always grade from parsed results (default threshold 100) and never treat a zero sf exit code alone as a pass. (`src/commands/agent-test.js:74`). Basis: agentforce-dev-004; agentforce-dev-054. Check: Confirmed (checked by hand)
  - `U083` / `D23` [broken, effort S] Treat status IN_PROGRESS or missing test cases as unfinished: fail, print the run id and offer sf agent test resume. (`src/commands/agent-test.js:46`). Basis: agentforce-dev-005. Check: Confirmed
  - `U084` [stale, effort S] Compare statuses case-insensitively and identify scorers by evaluationType inside scorerResponse. (`src/lib/agent-test.js:77`). Basis: agentforce-dev-009; agentforce-dev-046
  - `U085` [stale, effort S] Pass through --test-runner and accept AiTestingDefinition names; update help, GUI text and the VS Code activation glob. (`src/commands/agent-test.js:21`). Basis: agentforce-dev-008; agentforce-dev-039
  - `U086` [gap, effort S] Add a JUnit output option mapped to --result-format junit and --output-dir, and put pass rate and failing cases in the PR comment and notification. (`src/lib/agent-test.js:41`). Basis: agentforce-dev-007

<a id="static-analysis-code-analyzer"></a>

## Static analysis (sfdt quality, Code Analyzer wrapper, ApexGuru, readiness scans): Thin-wrap

- **Family id:** `static-analysis-code-analyzer` (check id V09)
- **Covers (4: cli 1, chrome 1, gui 1, script 1):** `cli:quality`, `script:quality/code-analyzer.sh`, `gui:quality`, `chrome:quality-results`
- **What it does:** sfdt quality prints file counts, runs sf code-analyzer run on the default source path, then sends the ten largest classes to ApexGuru through sfdt's own REST client. Extra modes: AI fix plan, API v67 readiness scan, RunRelevantTests hint check. GUI and Chrome show stored results.
- **Salesforce today:** Code Analyzer v5 is GA (5.17.0): nine engines including Flow and a native ApexGuru engine, a severity-threshold exit code, rule selectors, a config file, JSON, HTML, CSV and SARIF output, an official GitHub Action and agent skills. Its sfge and uibundle engines are Developer Preview. ApexGuru Advanced mode is edition-limited; Basic mode needs only an authenticated org.
- **Added value in sfdt:** A skipped scan is never reported as clean; results are stored for the GUI, VS Code and Chrome; analyzer output, recent test runs and preflight state go into one redacted AI fix-plan prompt.
- **Why this verdict:** Salesforce ships the analysis; sfdt should pass its flags through and keep storage, the skipped-is-not-clean rule and the fix plan. Today the CLI neither shows nor gates on violations, the GUI parser cannot read v5's multi-line JSON, and the ApexGuru client and hint check re-implement shipped features.
- **Corrected after checks:** Thin-wrap stands for the Code Analyzer core, which is GA. Two limits from the Salesforce-claim check: the ApexGuru engine's GA status rests on community posts, and the Graph Engine and UIBundle engines are Developer Preview. Replace sfdt's own ApexGuru client only after Salesforce documentation confirms that engine is GA, and keep preview engines opt-in.
- **Judge confidence:** medium · **Impact:** high · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** The false-PASS finding comes from reading the script, parser and installed formatter, not an end-to-end run; confirm with one GUI scan.
- **Per surface:** GUI Quality and Chrome Quality Results inherit the parser fault and show a clean result. The Chrome panel is read-only over the bridge; keep it once results are trustworthy.
- **sfdt evidence:** `scripts/quality/code-analyzer.sh:177` (Run passes only --workspace and --output-file; sf output is discarded.); `scripts/quality/code-analyzer.sh:182` (The result file is sent to stdout with plain cat.); `src/lib/gui-server/parsers.js:69` (No single-line JSON found returns status PASS with zero violations.); `src/lib/gui-server/index.js:1115` (GUI run parses script stdout line by line.); `src/commands/quality.js:303` (Analyzer failure becomes a warning; exit code is unchanged.); `src/lib/apexguru-runner.js:36` (Hand-built ApexGuru REST calls pinned to API 64.0.); `src/lib/smart-deploy.js:241` (Hint check matches testFor and critical annotation arguments by regex.); `src/lib/api-readiness.js:4` (States that API v67 makes Apex user-mode by default.); `extension/features/quality-results.ts:5` (Chrome panel reads logs/quality-latest.json through the bridge.)
- **Salesforce evidence:** sf-cli-063 [GA] Code Analyzer v5 GA since April 2025; the only supported static-analysis CLI.; installed: sf code-analyzer run [GA] Flags: --rule-selector --severity-threshold --config-file --target --target-org; output by extension including .sarif.; installed: code-analyzer-core 0.54.0 json-run-results-format.js:15 [GA] JSON results are written indented, so they span many lines.; sf-cli-064 [GA] Code Analyzer 5.16.0 natively integrates ApexGuru through --target-org.; code-quality-09 [GA] ApexGuru engine: Basic or Advanced mode; 100 scans a day per org.; code-quality-10 [GA] ApexGuru Advanced: production and Full Copy sandboxes on Unlimited or Signature plans.; installed: code-analyzer rule ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation [GA] PMD rule flags tests lacking testFor or critical; outside the Recommended set.; code-quality-17 [GA] Official run-code-analyzer v2 GitHub Action with severity outputs.; code-quality-06 [DeveloperPreview] Graph Engine rules are still Developer Preview.; code-quality-01 [Retired] Code Analyzer v4 (sf scanner) retired August 2025.
- **Upgrade items:**
  - `U087` / `D24` [broken, effort S] Emit the Code Analyzer JSON on one line or parse the whole stdout buffer, and never return PASS when no result JSON is found. (`src/lib/gui-server/parsers.js:69`). Basis: installed: code-analyzer-core 0.54.0 writes indented JSON. Check: Confirmed
  - `U088` [gap, effort M] Print a severity summary in the CLI, pass --severity-threshold from config so sfdt quality can fail a build, and store results from the CLI path too. (`src/commands/quality.js:303`). Basis: code-quality-18
  - `U089` [stale, effort M] Replace the hand-built ApexGuru REST client with sf code-analyzer run --rule-selector apexguru --target-org; keep the skipped-is-not-clean reporting. (`src/lib/apexguru-runner.js:36`). Basis: sf-cli-064; code-quality-09; F
  - `U090` [stale, effort S] Implement --test-hints by selecting the PMD rule ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation and drop the regex scanner. (`src/lib/smart-deploy.js:241`). Basis: installed: Code Analyzer 5.17.0 PMD rule
  - `U091` [gap, effort S] Pass through --rule-selector, --config-file and --target, and scan every package directory instead of only the default source path. (`scripts/quality/code-analyzer.sh:177`). Basis: code-quality-15
  - `U092` [stale, effort S] Remove the Code Analyzer v4 result shape from the GUI and VS Code parsers and the stale sf scanner comment. (`src/lib/gui-server/parsers.js:60`). Basis: C; code-quality-01
  - `U093` [stale, effort M] Confirm the three API v67 claims against official release notes before --api67 fails builds; read each class's own apiVersion and make the scan version-generic. (`src/lib/api-readiness.js:4`). Basis: not covered by the research (see needsResearch)
  - `U094` [stale, effort S] Drop or relabel the preamble's 'Test Coverage Ratio'; it is a file-count ratio, not Apex coverage. (`scripts/quality/code-analyzer.sh:54`). Basis: sfdt source check
- **Independent checks:**
  - Salesforce capability real and GA? **partly**. Code Analyzer v5 core is GA (severity threshold, rule selectors, config, JSON/HTML/CSV/SARIF verified in installed code). Weak spots: ApexGuru engine GA rests on community posts, Basic mode unconfirmed, sfge and uibundle are Developer Preview, flow engine maturity unlabelled.
  - Claim about sfdt code accurate? **holds**. Cited facts hold: sf output goes to /dev/null, PASS on no JSON line, hand-built ApexGuru client pinned 64.0. One thing the thin-wrap must keep: the quality-latest.json and stdout-JSON contract used by GUI, VS Code, MCP and Chrome.
  - Added-value argument holds? **holds**. Thin-wrap stands: Salesforce ships the analysis; storage, skipped-is-not-clean and the fix plan are sfdt's. Hold the ApexGuru client swap until the engine's GA status, doubted by the salesforce-claim lens, is settled; keep a class cap (100 scans a day per org) and keep the offline hint check as fallback.

<a id="apex-coverage"></a>

## Apex coverage report and threshold gate: Keep

- **Family id:** `apex-coverage`
- **Covers (4: cli 1, chrome 1, gui 1, flow-core 1):** `cli:coverage`, `gui:coverage`, `chrome:apex-coverage`, `flow-core:coverage`
- **What it does:** Reads the org-wide and per-class Apex coverage already stored in the org through two Tooling API queries, without running tests, bands classes green, amber or red worst-first, and exits non-zero when org-wide coverage is below a threshold.
- **Salesforce today:** sf apex run test and sf apex get test (GA) report coverage for one test run, with --code-coverage and --detailed-coverage. No installed sf command reads stored org-wide coverage. The official platform-apex-test-run skill covers coverage analysis as agent guidance, without history or a gate.
- **Added value in sfdt:** A coverage read that needs no test run, with a CI exit code and JSON envelope, and one shared banding function so the CLI, GUI and Chrome panel show the same numbers.
- **Why this verdict:** No first-party command gives a stored-coverage gate, the implementation is a thin pair of queries, and nothing stale was found. The research found no 2026 change to coverage tooling.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** The figure is whatever the org last computed; a stale number can pass the gate.
- **Per surface:** The Chrome panel works without the CLI. A per-class threshold and a last-computed hint would strengthen the gate; neither is a currency issue.
- **sfdt evidence:** `src/commands/coverage.js:38` (Queries ApexOrgWideCoverage and ApexCodeCoverageAggregate through the Tooling API.); `src/commands/coverage.js:62` (Exit code 1 when the org-wide figure is below the threshold.); `extension/features/code-coverage.ts:66` (Chrome runs the same two queries in the browser session.); `extension/features/code-coverage.ts:10` (Chrome imports the shared shaping and banding from flow-core.)
- **Salesforce evidence:** installed: sf apex get test [GA] Coverage only for a given test run id.; installed: sf apex run test [GA] Coverage flags apply to the run being started.; dx-mcp-skills-12 [GA] Skill gives coverage guidance; no dashboards or history.

<a id="chrome-apex-test-runner"></a>

## Chrome extension Apex Test Runner: Defer

- **Family id:** `chrome-apex-test-runner` (check id V10)
- **Covers (1: chrome 1):** `chrome:apex-test-runner`
- **What it does:** Chrome extension tool that starts a RunLocalTests or RunAllTestsInOrg run through the Tooling runTestsAsynchronous endpoint, polls ApexTestRunResult and lists pass and fail counts with failing methods.
- **Salesforce today:** Web Console went GA in September 2026: VS Code for the Web with the Salesforce extensions, enabled by default for admins and available in all orgs including Free and Starter. It includes Apex tests, trace flags, logs and anonymous Apex. sf apex run test is GA for terminals.
- **Added value in sfdt:** none demonstrated. It offers two whole-org test levels only, with no class or method selection and no coverage.
- **Why this verdict:** An in-browser Apex test runner now ships with every org at GA and does more. The extension version cannot pick classes, so it is the weaker tool. Point users to Web Console and keep the coverage panel, which has no first-party equivalent.
- **Corrected after checks:** Defer stands. Web Console is GA in every edition and can select classes and methods. Two corrections: an admin can turn Web Console off, and the Salesforce-claim check found it also shows per-class coverage, so the Chrome coverage panel kept by the coverage verdict is not unique either and should be re-judged with that family.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** Admins can turn Web Console off, and whether it runs tests in production orgs was not verified.
- **Deprecation path (corrected after checks):** Next extension release: label the tool as superseded and add a link that opens Web Console. Before removing it one release later, point the coverage panel's empty state at Web Console or give that panel its own run-local-tests button, because today it only says to run tests first.
- **sfdt evidence:** `extension/features/apex-test-runner.ts:73` (Only RunLocalTests and RunAllTestsInOrg are offered.); `extension/features/apex-test-runner.ts:173` (Posts testLevel alone to tooling/runTestsAsynchronous.)
- **Salesforce evidence:** testing-debug-11 [GA] Web Console GA September 2026; includes Apex tests, trace flags and logs.; setup-admin-03 [GA] Web Console is available in all orgs including Free and Starter.; vscode-ide-09 [GA] Apex testing navigation runs in VS Code for the Web.
- **Independent checks:**
  - Salesforce capability real and GA? **partly**. Web Console GA (Sept 2026) runs one method, a class or all tests, in all orgs. But its docs also show per-class coverage in the Apex extension, so 'keep the coverage panel, no first-party equivalent' is wrong. Official GA blog page was unfetchable.
  - Claim about sfdt code accurate? **holds**. Refs accurate (levels list is at line 72, one line off). Feature is a standalone Tooling POST with no CLI dependency. Live consumers are registration and manifest files, so removal is a contained extension change.
  - Added-value argument holds? **holds**. Defer stands: Web Console is GA in every edition with no licence and selects classes and methods; this tool offers two whole-org levels. The kept coverage panel loses its in-extension feeder. Conflict: the salesforce-claim lens says Web Console shows per-class coverage too, which puts that panel's keep in doubt.

<a id="flow-quality"></a>

## Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks: Upgrade

- **Family id:** `flow-quality`
- **Covers (13: cli 3, chrome 3, gui 1, flow-core 6):** `cli:flow`, `cli:flow scan`, `cli:flow conflicts`, `chrome:flow-quality`, `chrome:flow-health-check`, `chrome:missing-descriptions`, `gui:flows`, `flow-core:flow-quality`, `flow-core:normalize`, `flow-core:rules`, `flow-core:scorer`, `flow-core:types`, `flow-core:metadata-cleaner`
- **What it does:** A TypeScript rule engine (16 rules, score and rating) run on active Flow versions fetched from the org: an org-wide scan and same-trigger conflict groups in the CLI and GUI, and a per-flow scan, Flow Builder health check and missing-description flags in Chrome.
- **Salesforce today:** Code Analyzer's Flow engine (listed GA) has 15 rules covering loops, fault handlers, hard-coded ids, unused resources and data-flow security, but it scans local source files and needs Python. Flow Trigger Explorer lists and orders record-triggered flows per object in Setup. Flow Test Mode is Beta. The community Lightning Flow Scanner has 28 rules.
- **Added value in sfdt:** Scans what is live in the org with no retrieve, Python or Java, in the browser and inside Flow Builder. It adds a score, naming and description rules, and cross-flow conflict groups that the Salesforce engine does not have.
- **Why this verdict:** Do not thin-wrap: the Salesforce engine reads project files while sfdt reads the org and runs in a browser, so they serve different moments. Keep the engine, close rule gaps against Salesforce's 15, fix the stale version fallback, and make conflicts aware of trigger order.
- **Judge confidence:** medium · **Impact:** high · **Effort:** M · **Serves:** solo, teams, agents
- **Risk:** The home-grown normalizer must follow new Flow element types every release; whether Tooling Flow metadata exposes trigger order was not verified.
- **Per surface:** The CLI scan is org-only by design; for repo files use sf code-analyzer run with the flow selector, which sfdt quality already runs. Chrome checks derive from the credited MIT SF Flow Utility Toolkit.
- **sfdt evidence:** `packages/flow-core/src/rules.ts:225` (FAULT_PATH_MISSING, one of 16 rule ids in the engine.); `packages/flow-core/src/flow-quality.ts:14` (FALLBACK_API_VERSION is 65 for the outdated-version rule.); `packages/flow-core/src/rules.ts:386` (currentApiVersion defaults to 65 when no config is passed.); `extension/features/flow-quality.ts:2` (Runs flow-core in the browser on Tooling Flow metadata; no bridge.); `packages/flow-core/src/trigger-conflicts.ts:48` (Says execution order is not guaranteed; trigger order is never read.); `src/commands/flow.js:16` (scan takes --org, --output and --json; no failure threshold.)
- **Salesforce evidence:** code-quality-07 [GA] Flow engine: 15 rules, Python required, no maturity label on the page.; installed: code-analyzer flow rules (15) [GA] Includes UnusedResource, UnreachableElement, MissingNextValueConnector, TriggerCallout, TriggerWaitEvent.; oss-peers-13 [GA] Flow engine is its own Python package, separate from Lightning Flow Scanner.; setup-admin-21 [GA] Flow Trigger Explorer lists and reorders record-triggered flows; snippet-level evidence.; testing-debug-03 [Beta] Flow Test Mode replaces Debug in Flow Builder.; oss-peers-11 [CommunityOSS] Lightning Flow Scanner 6.20.0, MIT, 28 rule ids.
- **Upgrade items:**
  - `U095` [stale, effort S] Take the current API version from the org or sfdx-project.json in every caller and raise or remove the fallback of 65. (`packages/flow-core/src/flow-quality.ts:14`). Basis: F (current GA is API 68)
  - `U096` [stale, effort M] Read each flow's trigger order, show the sequence inside conflict groups, flag only groups with unordered flows, and correct the 'order not guaranteed' wording. (`packages/flow-core/src/trigger-conflicts.ts:48`). Basis: setup-admin-21
  - `U097` [gap, effort M] Add checks Salesforce's engine has and sfdt lacks (unused resource, unreachable element, loop without next-value connector, callout or wait on a trigger path) and map rule ids to its names. (`packages/flow-core/src/rules.ts:225`). Basis: code-quality-07; installed: code-analyzer flow rules
  - `U098` [gap, effort S] Add a fail-on severity or score option to sfdt flow scan so it can gate CI. (`src/commands/flow.js:16`). Basis: code-quality-18 (severity threshold pattern)

<a id="metadata-scan"></a>

## Org metadata inventory (sfdt scan): Upgrade

- **Family id:** `metadata-scan`
- **Covers (3: cli 1, chrome 1, gui 1):** `cli:scan`, `gui:scan`, `chrome:metadata-scan`
- **What it does:** Lists every metadata type the org exposes with sf org list metadata-types, then calls sf org list metadata per type in batches of five and writes a JSON or table inventory. The GUI and Chrome (through the local bridge) trigger the same scan.
- **Salesforce today:** sf org list metadata-types and sf org list metadata are GA, one type per call, with a --folder flag for foldered types. sf project generate manifest --from-org (GA) writes a package.xml of the org. The official dx-org-analyze skill gives agents a single-org inventory as guidance. VS Code Org Browser is editor-bound.
- **Added value in sfdt:** One command for a whole-org inventory as JSON with last-modified dates and an explicit list of types that failed to list. sfdt drift and compare reuse the same inventory code.
- **Why this verdict:** Already a thin layer over GA commands and worth keeping as the shared inventory primitive. It is not complete as described: only parent type names are used and no folder is passed, so custom fields, reports, dashboards and email templates are missing.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** Folder walking multiplies sf process spawns on large orgs; drift and compare share this code and change with it.
- **Per surface:** The Chrome scan is only a launcher for the local bridge; its future follows the bridge decision in the browser-platform group.
- **sfdt evidence:** `src/lib/org-inventory.js:123` (Keeps only xmlName from each type; child types and inFolder are ignored.); `src/lib/org-inventory.js:137` (sf org list metadata is called without --folder.); `src/lib/org-inventory.js:6` (Five concurrent sf processes per batch.); `src/commands/scan.js:16` (Output is json or table, default file logs/scan-latest.json.); `extension/features/bridge-tools.ts:265` (Chrome Metadata Scan runs through the local CLI bridge.)
- **Salesforce evidence:** installed: sf org list metadata [GA] Flags include --metadata-type and --folder.; installed: plugin-org lib/commands/org/list/metadata-types.js:78 [GA] Type listing returns childXmlNames and inFolder for each type.; installed: sf project generate manifest [GA] --from-org builds a manifest of org metadata in one call.; dx-mcp-skills-10 [GA] dx-org-analyze skill: two-org drift score and single-org inventory.; vscode-ide-07 [GA] Org Browser lists org components inside the editor only.
- **Upgrade items:**
  - `U099` [gap, effort M] List foldered types by walking their folders and passing --folder, and include child types from childXmlNames. (`src/lib/org-inventory.js:137`). Basis: installed: sf org list metadata --folder; plugin-org metadata-types output
  - `U100` [gap, effort S] Report foldered and unlistable types separately from failures so the inventory states what it did not cover. (`src/lib/org-inventory.js:123`). Basis: sfdt source check

<a id="metadata-dependencies"></a>

## Metadata dependency lookup and graph: Keep

- **Family id:** `metadata-dependencies`
- **Covers (4: cli 1, gui 1, flow-core 2):** `cli:dependencies`, `gui:dependency`, `flow-core:dependencies`, `flow-core:dependency-parsers`
- **What it does:** Shows what a component references and what references it, from the Tooling API MetadataComponentDependency object, for eight component types, as text, JSON or a GUI graph. --gaps parses local Apex, LWC, formula and Flow source for references the API may miss.
- **Salesforce today:** Setup offers 'Where is this used?' one field at a time with no bulk export. The CLI expands dependencies on retrieve only for agent root types. No installed sf command reports dependencies in general. The community Inspector Reloaded extension has a Dependencies Explorer.
- **Added value in sfdt:** Both directions for eight types from one command, JSON for agents, a graph view, and an offline source-parsed gap report naming references the Tooling API does not return.
- **Why this verdict:** No GA first-party command covers this, and the code is a thin, shared query builder with nothing stale found. The underlying API has known gaps, which the --gaps mode exists to expose.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** Maturity and row limits of MetadataComponentDependency were not covered by the research; large orgs may hit query caps.
- **sfdt evidence:** `src/commands/dependencies.js:24` (Eight supported types, from ApexClass to CustomField.); `src/commands/dependencies.js:27` (--gaps reports source-parsed references the Tooling API may miss.); `packages/flow-core/src/dependencies.ts:81` (Builds the MetadataComponentDependency query shared by CLI and browser.); `src/lib/source-dependencies.js:5` (Uses flow-core parsers for Apex, LWC, formula and Flow references.)
- **Salesforce evidence:** setup-admin-19 [GA] Where is this used: one field at a time, no export; snippet-level evidence.; sf-cli-016 [GA] Dependency expansion on retrieve only for Bot and AiAgentDefinitionVersion.; browser-ext-04 [CommunityOSS] Inspector Reloaded 2.0 includes a Dependencies Explorer.

<a id="docs-generation"></a>

## Project documentation generator and ER diagram: Keep

- **Family id:** `docs-generation`
- **Covers (4: cli 3, gui 1):** `cli:docs`, `cli:docs generate`, `cli:docs diagram`, `gui:docs`
- **What it does:** Generates a MkDocs site from local source: pages for objects and fields, Apex classes, Flows and LWC, a Mermaid ER diagram of lookups, an optional AI project overview and per-role guides. docs diagram prints the ER diagram alone.
- **Salesforce today:** No first-party documentation generator appears in the installed CLI or the research. Code Analyzer's PMD ApexDoc rule only checks that comments exist. Community tools cover parts: apexdocs for Apex reference pages, sfdx-hardis for Flow and project markdown with diagrams.
- **Added value in sfdt:** One offline command that produces a browsable project site across objects, Apex, Flows and LWC with a data-model diagram. The AI text is optional.
- **Why this verdict:** No Salesforce equivalent was found at any maturity, and it reads only local files, so nothing can go stale against the platform. Value is modest; if it grows, adopt a maintained Apex doc parser rather than extending the regex extractor.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** teams, solo
- **Risk:** Metadata Visualizer in the Salesforce Extension Pack was not examined and may overlap the diagram.
- **sfdt evidence:** `src/lib/doc-generator.js:337` (generateDocs writes the site; AI, role guides and diagrams are options.); `src/lib/doc-generator.js:272` (Builds the Mermaid ER diagram from lookup and master-detail fields.); `src/lib/doc-generator.js:193` (Apex methods are extracted from class bodies by pattern matching.); `src/commands/docs.js:137` (--roles adds AI-written Developer, Admin, User and DevOps guides.)
- **Salesforce evidence:** installed: code-analyzer rule ApexDoc [GA] Validates that ApexDoc comments exist; generates nothing.; oss-peers-22 [CommunityOSS] apexdocs 3.24.3, MIT, generates Apex class documentation.; oss-peers-04 [CommunityOSS] sfdx-hardis has Flow and project markdown docs with diagrams and AI summaries.

<a id="api-version-audit"></a>

## API version audit, upgrade advisor and version registry: Upgrade

- **Family id:** `api-version-audit`
- **Covers (2: cli 1, chrome 1):** `cli:versions`, `chrome:api-version-audit`
- **What it does:** Inventories API versions of Apex classes, triggers, Flows, LWC and Aura in local source and in the org, compares them with the org maximum and flags outliers. --advise asks an AI for upgrade steps grounded in a hand-curated per-version registry. Chrome shows org histograms.
- **Salesforce today:** Code Analyzer (GA) has one regex rule, AvoidOldSalesforceApiVersions, that flags local metadata on API versions three or more years old. Nothing first-party was found that reports org-side version spread or per-version upgrade advice. Current GA API is 68.0 (Winter '27).
- **Added value in sfdt:** Org-side histograms per type with component names, local versus org comparison, preview-release detection, and upgrade advice restricted to cited registry facts rather than model memory.
- **Why this verdict:** Keep: Salesforce covers only an age check on local files. The registry matches API 68 today but is hand-fed and expires each release, the default floor of 45 flags almost nothing, and its API 67 user-mode entry is not confirmed by the research.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo, agents
- **Risk:** Advice is only as good as the hand-curated registry; a wrong entry is repeated with apparent authority.
- **Per surface:** The Chrome audit needs no change here; its v62.0 API fallback is listed under mechanical finding F for the browser group.
- **sfdt evidence:** `src/lib/api-versions.js:146` (Default floor is API 45 with the relative check off.); `src/lib/audit-runner.js:52` (apiVersionWarnBehind defaults to 0, which disables it.); `src/lib/api-versions.js:26` (Five local patterns: Apex class, trigger, Flow, LWC, Aura.); `src/lib/data/api-version-registry.json:4` (maxVersion 68, updated 2026-10.); `src/lib/data/api-version-registry.json:232` (States user-mode database operations by default at API 67 and above.); `src/commands/versions.js:100` (--advise is grounded by the curated registry.); `extension/features/api-version-audit.ts:7` (On-demand org audit with per-type histograms.)
- **Salesforce evidence:** installed: code-analyzer rule AvoidOldSalesforceApiVersions [GA] Regex rule, Recommended: versions three or more years old, local files only.; F (mechanical findings) [GA] Current GA is API 68.0, Winter '27; registry is at 68.; testing-debug-04 [Beta] RunRelevantTests still Beta, matching the registry label.; sf-cli-033 [Beta] sf logic run test still Beta, matching the registry label.
- **Upgrade items:**
  - `U101` [stale, effort S] Add the API 69 entry and fill the empty v68 Flow and LWC lists before sfdt's own freshness test starts failing in February 2027. (`src/lib/data/api-version-registry.json:4`). Basis: F
  - `U102` [stale, effort S] Default the outlier floor to the org maximum minus nine versions (about three years), in line with Salesforce's own rule, instead of a fixed 45. (`src/lib/api-versions.js:146`). Basis: installed: code-analyzer rule AvoidOldSalesforceApiVersions
  - `U103` [stale, effort S] Confirm the API 67 user-mode entry against official release notes, and re-check every Beta and preview label in the registry each release. (`src/lib/data/api-version-registry.json:232`). Basis: not covered by the research (see needsResearch); testing-debug-04

<a id="skills-with-sfdt-routing"></a>

## sf-test, sf-pmd-scan and sf-flow-review agent skills: Thin-wrap

- **Family id:** `skills-with-sfdt-routing` (check id V11)
- **Covers (3: skill 3):** `skill:sf-test`, `skill:sf-pmd-scan`, `skill:sf-flow-review`
- **What it does:** Three agent skills: run and write Apex tests, run Code Analyzer v5 and set CI gates, and review Flow metadata. Each prefers the matching sfdt command when a .sfdt directory exists, then falls back to generic sf instructions.
- **Salesforce today:** Salesforce's skills pack (afv-skills 1.75.0, Apache-2.0) and Claude Code plugin ship platform-apex-test-run, platform-apex-test-generate and dx-code-analyzer-run, which also drives the Flow engine. No official Flow review skill was found. The pack warns that skills may be renamed or removed.
- **Added value in sfdt:** The routing to sfdt test, sfdt coverage, sfdt quality, sfdt flow scan and sfdt flow conflicts, which official skills will never contain, plus a Flow review checklist with no official counterpart.
- **Why this verdict:** Generic test and Code Analyzer guidance now duplicates official skills and has gone stale: sf-test tells agents to run a command that does not exist, and sf-flow-review falls back to a community plugin. Keep the sfdt routing and the Flow checklist; shrink the rest to a short, correct fallback.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** agents
- **Risk:** Official skills may be renamed or removed between releases, so the fallback section must stay usable alone.
- **Per surface:** Same treatment as the sf-deploy skill in deploy-core. Fixes reach the sfdt-skills mirror at the next release export.
- **sfdt evidence:** `skills/sf-test/SKILL.md:33` (sf apex test run, not a real command; repeated on lines 42, 52 and 61.); `skills/sf-test/SKILL.md:21` (Prefers sfdt test and sfdt coverage when .sfdt exists.); `skills/sf-pmd-scan/SKILL.md:12` (Lists the retired sf scanner as a trigger phrase.); `skills/sf-pmd-scan/SKILL.md:21` (Routes agents to sfdt quality, which does not show violations today.); `skills/sf-flow-review/SKILL.md:116` (Fallback is sf flow scan from a community plugin.); `skills/sf-flow-review/SKILL.md:101` (Prefers sfdt flow scan and sfdt flow conflicts.)
- **Salesforce evidence:** dx-mcp-skills-12 [GA] platform-apex-test-run: execution, coverage analysis and test-fix loops.; dx-mcp-skills-10 [GA] dx-code-analyzer-run covers PMD, ESLint, Flow, SFGE and ApexGuru.; code-quality-13 [GA] Code Analyzer skills ship in the Salesforce Skills Library.; installed: sf apex run test [GA] The real command; sf apex test run does not exist (M3).; dx-mcp-skills-06 [Unknown] Official skills carry no stability guarantee.
- **Upgrade items:**
  - `U104` / `D25` [broken, effort S] Replace sf apex test run with sf apex run test on all four lines. (`skills/sf-test/SKILL.md:33`). Basis: M3. Check: Confirmed (checked by hand)
  - `U105` [stale, effort S] Replace the community sf flow scan fallback with sf code-analyzer run --rule-selector flow. (`skills/sf-flow-review/SKILL.md:116`). Basis: M4
  - `U106` [stale, effort S] Remove the sf scanner trigger phrase. (`skills/sf-pmd-scan/SKILL.md:12`). Basis: M5
  - `U107` [stale, effort S] Until sfdt quality prints and gates on violations, tell agents to call sf code-analyzer run directly for findings. (`skills/sf-pmd-scan/SKILL.md:21`). Basis: sfdt source check (src/commands/quality.js:303)
  - `U108` [stale, effort S] Drop the sfdt test --analyze line when the grep analyzer goes, and cut generic sections to a short fallback naming the official skills. (`skills/sf-test/SKILL.md:25`). Basis: dx-mcp-skills-12; dx-mcp-skills-10
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. sf apex run test is the real command and sf scanner is retired (Aug 2025). Official platform-apex-test-run, platform-apex-test-generate and dx-code-analyzer-run (Flow engine included) exist; no official Flow-review skill. Skills have no stability guarantee.
  - Claim about sfdt code accurate? **holds**. All six refs accurate; sf apex test run appears on lines 33, 42, 52, 61. Skills are cross-linked by 'Next steps' lines from sf-deploy, sf-data and sf-org-audit, so shrinking must keep the skill names.
  - Added-value argument holds? **holds**. Thin-wrap stands: the sfdt routing and the Flow checklist have no official counterpart (the 1.75.0 pack has no Flow review skill). Where Salesforce's plugin is installed, its skills-first hook can block the raw sf test lines anyway, so the sfdt-command route is what remains useful.

<a id="skills-generic-guidance"></a>

## sf-lwc and sf-apex-review agent skills: Keep (judge said Defer)

- **Family id:** `skills-generic-guidance` (check id V12)
- **Covers (2: skill 2):** `skill:sf-lwc`, `skill:sf-apex-review`
- **What it does:** Two agent skills with no sfdt-specific content: LWC development guidance (bundle layout, wire adapters, events, SLDS, accessibility) and an Apex review checklist that returns severity-tiered findings and a deploy-safe verdict.
- **Salesforce today:** Salesforce's pack ships experience-lwc-generate (LWC create and edit, wire, SLDS, Jest) and platform-apex-generate (Apex generation, refactoring and review), free under Apache-2.0 and installable in Claude Code, Cursor and other agents. The pack warns that skills may be renamed or removed between releases.
- **Added value in sfdt:** none demonstrated. Neither skill routes to an sfdt command or reads project config.
- **Why this verdict:** This is generic Salesforce guidance that Salesforce now maintains itself and updates more often. Parallel copies must be re-checked every release; the three defects in sibling skills show that cost. Confidence is low because only the official skill descriptions were compared, not their full content.
- **Changed after checks:** Changed from defer. The added-value check agrees Salesforce's skills cover the same ground in more depth. But the Salesforce skills library states no stability guarantee and says skills may be renamed or removed, so it does not meet the rule that a defer rests only on a GA capability. Keep both skills for now, add a pointer to Salesforce's pack, and treat retirement as an owner decision. Six sibling skills hand off to sf-apex-review by name and would need rewriting first.
- **Judge confidence:** low · **Impact:** low · **Effort:** S · **Serves:** agents
- **Risk:** Official skills have no stability guarantee; if one is withdrawn, agents using sfdt lose that guidance.
- **Deprecation path:** Keep both for two minor releases with a first line pointing to experience-lwc-generate and platform-apex-generate. Then drop them from the pack and the sfdt-skills mirror, noting it in the changelog and docs site.
- **sfdt evidence:** `skills/sf-lwc/SKILL.md:38` (Hard-coded apiVersion 66.0 example; no sfdt routing in the file.); `skills/sf-apex-review/SKILL.md:54` (Generic CRUD and FLS guidance; no sfdt command referenced.); `skills/sf-apex-review/SKILL.md:134` (Test-assertion advice that the official Apex test skills also cover.)
- **Salesforce evidence:** dx-mcp-skills-05 [GA] afv-skills 1.75.0, 275 skills, Apache-2.0, works with all AI tools.; dx-mcp-skills-09 [GA] Official plugin bundles Apex generate and other lifecycle skills.; package: @salesforce/afv-skills 1.75.0 skills/experience-lwc-generate/SKILL.md [GA] Triggers on LWC create and edit, wire service, SLDS and Jest tests.; package: @salesforce/afv-skills 1.75.0 skills/platform-apex-generate/SKILL.md [GA] Described as the primary skill for Apex generation, refactoring and review.; dx-mcp-skills-06 [Unknown] README: skills may be renamed, restructured or removed.
- **Independent checks:**
  - Salesforce capability real and GA? **partly**. experience-lwc-generate and platform-apex-generate exist in afv-skills 1.75.0 (Apache-2.0). But the deferral rests only on a library that says skills may be renamed or removed with no GA guarantee. If the owner counts that as non-GA, this fails.
  - Claim about sfdt code accurate? **partly**. Code facts hold: neither skill mentions sfdt. But five other skills hand off to sf-apex-review by name (sf-deploy, sf-data, sf-org-audit, sf-pmd-scan, sf-flow-review), so dropping it breaks those Next steps lines. sf-lwc has no inbound link.
  - Added-value argument holds? **holds**. Defer stands on added value: read against the package, the official skills cover the same ground in more depth, and neither sfdt skill touches an sfdt command. Whether an unlabelled, no-guarantee pack counts as GA is the owner's call (salesforce-claim lens: partly). The path leaves dangling hand-offs.

<a id="integration-smoke-script"></a>

## Scratch-org integration smoke script (maintainer tooling): Keep

- **Family id:** `integration-smoke-script`
- **Covers (1: script 1):** `script:integration/run-integration-tests.sh`
- **What it does:** Maintainer and CI script, not a user command: creates a one-day scratch org from a fixture project, points .sfdt config at it, runs pull, preflight, deploy, test, versions and rollback from the packed CLI, and always deletes the org.
- **Salesforce today:** sf org create scratch, sf org delete scratch and sf org login jwt are GA, and every flag the script passes exists in the installed CLI. Salesforce publishes official CLI Docker images for CI. Nothing first-party tests a third-party toolkit.
- **Added value in sfdt:** The only end-to-end run of sfdt against a real org; mocked unit tests cannot catch changes in Salesforce output shapes.
- **Why this verdict:** Internal tooling with no user surface and nothing stale. Its reach is limited: it checks exit codes only and skips the commands most exposed to Salesforce shape changes (quality, coverage, flow scan, agent-test), which is how the quality parser fault went unnoticed.
- **Judge confidence:** high · **Impact:** low · **Effort:** S · **Serves:** teams
- **Risk:** Runs only nightly and only with secrets configured, so the live path can go unexercised for long periods.
- **Per surface:** Adding quality, coverage and flow scan runs with checks on parsed output would raise its value, but test coverage is outside this audit.
- **sfdt evidence:** `scripts/integration/run-integration-tests.sh:58` (sf org create scratch with definition file, alias, Dev Hub, one-day duration.); `scripts/integration/run-integration-tests.sh:175` (Runs sfdt test with no assertion beyond the exit code.); `scripts/integration/run-integration-tests.sh:44` (Exit trap deletes the scratch org with --no-prompt.); `.github/workflows/ci.yml:123` (Job is skipped with a notice when Dev Hub secrets are absent.)
- **Salesforce evidence:** installed: sf org create scratch [GA] All flags used are present: --definition-file --duration-days --wait --set-default --target-dev-hub.; installed: sf org delete scratch [GA] Flags: --target-org and --no-prompt.; devops-15 [GA] Official Salesforce CLI Docker images for CI.

## Build ideas raised by this group's judge

The consolidated, ranked list is in [../build-ideas.md](../build-ideas.md).

- **Agent test flake control: rerun failed cases a set number of times, gate on the majority result, and allow per-scorer thresholds such as latency or coherence.** Salesforce documents that agent test results can change between runs and that exit codes carry no assertion signal. Built-in scorers have fixed pass marks, so teams need their own tolerance layer. (serves: teams, agents; depends on: GA; effort M; impact high; evidence: agentforce-dev-051, agentforce-dev-045, agentforce-dev-004)
- **One stored quality run that merges Code Analyzer results (including its Flow and ApexGuru engines), the org Flow scan and coverage, with SARIF and JUnit export and a pull-request summary.** Each piece exists but lands in separate files and pages. Salesforce's GitHub Action covers only Code Analyzer and only GitHub; sfdt already has PR comment and notification plumbing for other hosts. (serves: teams; depends on: GA; effort M; impact high; evidence: code-quality-17, code-quality-14, installed: sf code-analyzer run --output-file .sarif)
- **Changed-files quality gate: run Code Analyzer with --target on the git delta and fail only on violations that are new against a stored baseline.** Older orgs cannot reach zero violations, so an all-or-nothing gate is never turned on. sfdt already computes git deltas for deploys, and Code Analyzer accepts targets and recorded suppressions. (serves: teams, solo; depends on: GA; effort M; impact high; evidence: installed: sf code-analyzer run --target, code-quality-15, dx-mcp-skills-10)
- **Spec-driven agent evaluations from the repository: run YAML test specs with sf agent test run-eval and conversation-level ephemeral tests, graded by the same threshold gate.** Pull requests could test an agent without first saving a test in the org. The spec-driven commands exist but are Beta or only in the newest plugin, so ship it as experimental. (serves: teams, agents; depends on: Beta; effort M; impact medium; evidence: agentforce-dev-010, agentforce-dev-011, agentforce-dev-013)
- **Visual Flow diff for pull requests: render a Flow before and after as Mermaid from the flow-core normalizer and attach it to the PR comment.** sfdx-hardis ships a visual Flow git diff and Flow markdown, which shows demand. sfdt already has the normalizer, Mermaid rendering and PR comment code, so the pieces only need joining. (serves: teams; depends on: CommunityOSS; effort M; impact medium; evidence: oss-peers-04, sfdx-hardis)
- **Suggest @IsTest(testFor=...) annotations for test classes from name pairing and dependency data, as a reviewable patch.** Code Analyzer flags tests that lack the annotation but nothing writes it. Projects preparing for RunRelevantTests need the mapping; keep it opt-in while the test level is Beta. (serves: teams, solo, agents; depends on: Beta; effort M; impact medium; evidence: testing-debug-05, testing-debug-04, installed: code-analyzer rule ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation)

## Not settled by the evidence

- Whether API 67 really runs Apex database operations in user mode by default, stops WITH SECURITY_ENFORCED compiling and changes the sharing default of undeclared classes. No digest covers it; sfdt quality --api67 and the registry v67 entry depend on it.
- Official maturity label of Code Analyzer's Flow engine (the rules page carries none) and whether an org-side or Python-free mode is planned; this decides how long sfdt's own Flow engine is needed.
- Whether Tooling Flow metadata exposes the trigger order value and which order Salesforce applies when it is unset; needed for the flow conflicts upgrade (setup-admin-21 is snippet-level only).
- Current maturity, row limits and supported types of the Tooling MetadataComponentDependency object behind sfdt dependencies.
- Whether Web Console can run Apex tests in production orgs and how admins disable it; this is the basis for deferring the Chrome Apex Test Runner.
- Whether three concurrent sf apex run test calls finish faster than one asynchronous run, and how the org parallel-testing setting interacts; decides if any batching should survive.
- What the Metadata Visualizer extension in the Salesforce Extension Pack does (vscode-ide-02 names it only); possible overlap with sfdt docs diagram.
- End-to-end confirmation of the GUI and Chrome quality false-PASS with Code Analyzer 5.17.0, and behaviour of mktemp -t with a .json suffix on macOS (if a suffix is appended, Code Analyzer cannot infer the format and the scan reports as skipped).
- Whether RunRelevantTests reaches GA in Spring '27 and whether sf apex run test or sf logic run test will accept it; today only the deploy commands list it, as Beta.
- Whether per-test coverage data and Flow test coverage are exposed by supported Tooling objects, for a coverage report that maps tests to the classes and Flows they cover.
