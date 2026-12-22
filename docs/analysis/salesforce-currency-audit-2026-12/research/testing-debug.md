# Research: Apex, Flow and UI testing, debugging

As of 2026-12-16. 14 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### testing-debug-01: sf logic run test

- **Claim:** sf logic run test is a single command running Apex and Flow tests; docs mark it a Beta Service. Flow tests are named FlowTesting.<name>; --test-category Apex|Flow selects a category. Async by default, results via sf logic get test.
- **Maturity:** Beta (Salesforce CLI 2.85.7 (per Trailhead; not confirmed in release notes); still Beta in CLI docs checked Dec 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Beta Services Terms; flags per installed CLI 2.161.16 include --test-level, --tests, --synchronous, --detailed-coverage, --concise, --result-format human|tap|junit|json
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-cli-reference/guide/cli_reference_logic_run_test.html (official-docs) — "This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion."

### testing-debug-02: sf flow run test

- **Claim:** sf flow run test and sf flow get test exist (JIT plugin-flow) for running flow tests with coverage and junit/tap/json output; docs point to sf logic run test for combined Apex+Flow runs. Docs page shows no Beta label.
- **Maturity:** GA (present in CLI 2.161.16) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** GA inferred from absence of Beta label on the page; not stated explicitly
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-cli-reference/guide/cli_reference_flow_run_test.html (official-docs) — "To run both Flow and Apex tests together, run the “sf logic run test” CLI command"

### testing-debug-03: Flow Test Mode

- **Claim:** Flow Builder Test Mode (Beta) replaces the Debug button, merges debugging and automated testing, lets debug runs be saved as manual tests and converted to regression tests with assertions. Enabled via Process Automation Settings checkbox. Published 29 Sep 2026.
- **Maturity:** Beta (2026-09-29 (blog date)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Beta; admin UI feature, no CLI or API for manual tests stated
- **Source:** https://admin.salesforce.com/blog/2026/flow-test-mode-beta-the-future-of-flow-testing (vendor-blog) — "enable the ‘Enable Flow Test Mode (Beta)’ checkbox"

### testing-debug-04: RunRelevantTests test level

- **Claim:** RunRelevantTests deploy test level selects Apex tests by analysing payload and dependencies; docs (API 264.0) still label it Beta/pilot. 75% per-class/trigger coverage still required. Usable via Metadata API, REST and sf project deploy --test-level (CLI 2.161.16 lists it on deploy start and validate).
- **Maturity:** Beta (Spring '26 (introduced); still Beta in API 264.0 docs) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Beta Services Terms; third-party report of dependent test skipped; coverage still enforced
- **Source:** https://developer.salesforce.com/docs/get_document_content/api_meta/meta_deploy_run_relevant_tests.htm/en-us/264.0 (official-docs) — "The RunRelevantTests test level and the associated @IsTest () annotations are pilot or beta services"

### testing-debug-05: @IsTest(critical) and @IsTest(testFor) annotations

- **Claim:** @IsTest(critical=true) forces a test class to always run under RunRelevantTests; @IsTest(testFor='...') runs it when named classes or triggers change. Both are beta alongside RunRelevantTests.
- **Maturity:** Beta (Spring '26) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Beta
- **Source:** https://developer.salesforce.com/docs/get_document_content/api_meta/meta_deploy_run_relevant_tests.htm/en-us/264.0 (official-docs) — "Add the @IsTest(critical=true) annotation to a test class so that it always runs during deployments"

### testing-debug-06: Apex integration tests

- **Claim:** Apex Integration Tests (@IntegrationTest) allow real HTTP callouts, Agentforce and Data 360 calls and mid-transaction commits, only in scratch orgs, not production or metadata deployments. Developer preview since Summer '26 (API 67.0); still preview in API 264.0 docs.
- **Maturity:** DeveloperPreview (Summer '26 (API 67.0)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Scratch orgs only, needs ApexIntegrationTests scratch feature (per search summary); async only, one concurrent run per org (search snippet)
- **Source:** https://developer.salesforce.com/docs/get_document_content/apexcode/apex_testing_integration_testing.htm/en-us/264.0 (official-docs) — "integration tests are available only in scratch orgs. You can’t run them in production orgs or during metadata deployments."

### testing-debug-07: LWC Jest (sfdx-lwc-jest)

- **Claim:** @salesforce/sfdx-lwc-jest is actively maintained on npm: latest and winter27 tags are 8.0.2 (published 2026-12-04); prerelease 8.1.1 published 2026-12-15; summer26 tag 7.9.0. MIT licensed. Release-named dist-tags track Salesforce releases.
- **Maturity:** GA (8.0.2 on 2026-12-04) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** MIT; Jest-based unit tests only, no real-org UI
- **Source:** https://registry.npmjs.org/@salesforce/sfdx-lwc-jest (package-registry) — ""latest":"8.0.2" ... "winter27":"8.0.2" ... "prerelease":"8.1.1""

### testing-debug-08: UTAM

- **Claim:** UTAM (UI Test Automation Model) is Salesforce's JSON page-object framework compiling to Java/JS; npm package utam latest 4.0.8 published 2026-11-30, MIT. Salesforce docs say page objects are delivered each release. Still maintained; no deprecation found.
- **Maturity:** GA (utam 4.0.8, 2026-11-30) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** MIT; maturity label GA inferred, docs do not state GA; separate from Selenium/WebDriver runtime; one 2026 blog calls it proprietary for OmniStudio LWC, conflicting
- **Source:** https://registry.npmjs.org/utam (package-registry) — ""latest":"4.0.8""

### testing-debug-09: sf apex trace create/list/delete

- **Claim:** sf apex trace create, list and delete exist in the CLI (plugin-apex): trace flag for a user, Apex class or trigger, requires an existing debug level, default expiry 30 minutes, --log-type DEVELOPER_LOG or USER_DEBUG. No Beta label on the doc page.
- **Maturity:** GA (present in CLI 2.161.16 (plugin-apex 4.4.12 latest on npm 2026-12-16); added version not found) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** none found; GA inferred from no Beta label
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-cli-reference/guide/cli_reference_apex_trace_create.html (official-docs) — "Use trace flags to set up debug logging for a specified entity (user, Apex class, or Apex trigger)."

### testing-debug-10: sf apex tail/get/list log

- **Claim:** sf apex tail log (with --debug-level and --skip-trace-flag), sf apex get log (--log-id, --number, --output-dir), sf apex list log and sf apex get compile-status are all present in the installed CLI 2.161.16 command catalog.
- **Maturity:** GA (CLI 2.161.16) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** none found
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf apex tail log ... flags: --target-org* --api-version --color --debug-level --skip-trace-flag"

### testing-debug-11: Web Console GA replaces Developer Console default

- **Claim:** Web Console (VS Code for the Web with Salesforce extensions) went GA in Sept 2026 as the modern alternative to Developer Console; enabled by default for admins, Apex read-only in production, Developer Console re-enableable in Setup. Includes Apex tests, trace flags, logs, SOQL Builder, anonymous Apex.
- **Maturity:** GA (2026-09 (Winter '27 timeframe)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Log analysis listed as Coming soon via Certinia Apex Log Analyzer; no Developer Console checkpoint equivalent per third-party report; single-org
- **Source:** https://developer.salesforce.com/blogs/2026/09/announcing-general-availability-web-console-your-modern-in-browser-ide (vendor-blog) — "Web Console is now Generally Available (GA)"

### testing-debug-12: Apex Interactive Debugger

- **Claim:** Apex Interactive Debugger remains documented for sandboxes and scratch orgs with VS Code as client; needs Apex Debugger licence/permission set and DebugApex scratch feature; Replay Debugger is the no-extra-licence alternative. No retirement found.
- **Maturity:** GA (n/a (long-standing)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Requires Apex Debugger licence (paid add-on); not in production
- **Source:** https://developer.salesforce.com/docs/platform/code-builder/guide/interactive-debugger.html (official-docs) — "debug their Apex code in sandboxes and scratch orgs, in real time, using VS Code as the client"

### testing-debug-13: Apex Log Analyzer (Certinia)

- **Claim:** Certinia's open-source Apex Log Analyzer (VS Code extension) provides flame chart and call tree log analysis; a companion @certinia/apex-log-mcp npm package exposes log analysis to AI assistants. Salesforce's Web Console post says log analysis is coming via it.
- **Maturity:** CommunityOSS (@certinia/apex-log-mcp on npm; Web Console post Sept 2026) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Licence not verified (listing said 'other'); MCP package details from search snippet only
- **Source:** https://certinia.github.io/debug-log-analyzer (third-party) — "Apex Log Analyzer"

### testing-debug-14: Flow test CLI coverage

- **Claim:** Flow tests (FlowTesting.<name>) run from CLI via sf flow run test, sf flow get test, and sf logic run test; Apex namespace FlowTesting exists in API 264.0 docs.
- **Maturity:** Unknown (n/a) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** overlap
- **Limits:** page not fetched; only title seen in search
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.264.0.apexref.meta/apexref/apex_namespace_flowtesting.htm (official-docs) — "FlowTesting"

## Looked for and not confirmed

- Official Winter '27 release-notes statement that RunRelevantTests is GA (none found; docs still Beta at 264.0)
- Official release-notes statement of GA for sf logic run test
- Version in which sf apex trace commands were added
- FlowTest metadata size/count limits (not fetched)
- Apex test discovery or Tooling API testing changes 2025-2026 (not found)
- Code coverage tooling changes 2026 (not found)

## Open questions

- When was sf logic run test first added and has it reached GA?
- Is Flow Test Mode exposed through any API/CLI?
- Do @certinia/apex-log-mcp licence terms permit bundling?
