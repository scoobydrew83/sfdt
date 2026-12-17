# Open questions

## Answered from the evidence after the judges ran

- **[release-ci] Whether Code Analyzer v5 writes SARIF natively.** Yes. The installed plugin-code-analyzer 5.17.0 picks the format from the --output-file extension and accepts .sarif and .sarif.json, besides csv, html, json and xml. sfdt needs no SARIF writer of its own. (installed plugin-code-analyzer 5.17.0 messages/results-writer.md:3, messages/run-command.md:150, lib/lib/writers/ResultsWriter.js:30-32)
- **[org-health] Mechanical finding B lists src/lib/monitor-runner.js:55 as using the old 'sf limits api display' spelling. Re-check the finding.** The finding is wrong for that file: line 55 calls `sf org list limits`. The old spelling survives only in skills/sf-scratch-org/SKILL.md:185. (sfdt: src/lib/monitor-runner.js:55, sfdt: skills/sf-scratch-org/SKILL.md:185)
- **[data-dev] Exact semantics of sf apex trace create: whether --debug-level takes a name or an id, and the unit of --duration.** --debug-level takes the developer name of an existing debug level. --duration is in minutes, maximum 1440. --traced-entity-id is the id of a user, Apex class or Apex trigger. (installed plugin-apex messages/createtrace.md:33-47, testing-debug-09)
- **[ide-platform] The `sf doctor --plugin` hook contract for third-party plugins.** The plugin declares an oclif hook named sf-doctor-<plugin name>. sf doctor calls runHook with the doctor object: for that plugin under --plugin, otherwise for every installed plugin that has such a hook. (installed plugin-info lib/commands/doctor.js:73-100,126)
- **[deploy-core] Default test level Salesforce applies when sf project deploy start to production omits --test-level.** Installed help text: RunLocalTests is the default for production deployments that include Apex classes or triggers. A rollback that passes no test level therefore runs all local tests when Apex is in the payload. (installed plugin-deploy-retrieve 4.4.7 messages/deploy.metadata.md:107)
- **[deploy-core] Which org types have source tracking today, and was the announced tracked-org requirement for flag-less deploy and retrieve ever enforced?** Scratch orgs and sandboxes track by default; production never does. In plugin-deploy-retrieve 4.4.7 a flag-less deploy to a non-tracking org still only warns; a flag-less retrieve errors only when the org cannot support tracking. (installed plugin-deploy-retrieve 4.4.7 messages/deploy.metadata.md:11,271-274, lib/commands/project/deploy/start.js:196-198, lib/commands/project/retrieve/start.js:153-155,371-374, sf-cli-039)
- **[deploy-core, test-quality] Has RunRelevantTests reached GA, and do sf apex run test or sf logic run test accept it?** Not GA as of 2026-12-17: CLI help reads 'RunRelevantTests (Beta)' and the official doc pages keep the Beta title. apex run test, logic run test and flow run test list only RunLocalTests, RunAllTestsInOrg and RunSpecifiedTests. (sf-cli-032, sf-cli-035, devops-06, installed sf-commands-digest.md lines 132-133, 349-350, 393-394, web search 2026-12-17: developer.salesforce.com 'Run Relevant Apex Tests in a Deployment (Beta)')
- **[test-quality, browser-platform] Whether Flow metadata exposes the trigger order value, and the exact field that holds it.** Yes. The CLI's bundled type definitions show triggerOrder (number) on Flow metadata and a TriggerOrder field on the Tooling Flow record. The order applied when it is unset, and any FlowDefinitionView field, remain unconfirmed. (installed @salesforce/types 1.9.0 lib/metadata.d.ts:8418, lib/tooling.d.ts:5598,5650,5681)
- **[test-quality] Whether per-test coverage data and Flow test coverage are exposed by supported Tooling objects.** The bundled Tooling types list ApexCodeCoverage (test class, TestMethodName, covered class, lines covered) and, for flows, FlowTestResult and FlowElementTestCoverage. This is from type definitions; no live query was run. (installed @salesforce/types 1.9.0 lib/tooling.d.ts:17087-17103,19366,19406)
- **[agent-surface] Verbatim wording and stated reason of the DX MCP end-of-life notice, and whether Salesforce docs will mark the DX server deprecated.** Issue 46 is titled 'End of Life: November 2nd, 2026', opened 2026-10-05. It states no reason, says 'Salesforce tooling is now delivered as skills', and leaves the npm package installable. The docs table carried no deprecation label on 2026-12-16. (github.com/forcedotcom/mcp/issues/46 (fetched 2026-12-17; the fetch tool limits quotes, so the full body is not verbatim), dx-mcp-skills-01, dx-mcp-skills-04)
- **[agent-surface] Support for tool annotations and client-side confirmation (elicitation) in the pinned @modelcontextprotocol/sdk.** The SDK installed in the repository (1.32.2, range ~1.32.1) defines readOnlyHint tool annotations and elicitation types. Salesforce's DX server set such annotations on its tools. Support in each MCP client that sfdt users run is still unchecked. (sfdt: node_modules/@modelcontextprotocol/sdk 1.32.2 dist/esm/types.d.ts, installed dx-mcp-tools-digest.md annotations column)
- **[ide-platform] Does the Agentforce DX VS Code extension run agent tests from the editor?** Yes. Its Agent Tests panel in the Test view runs a test or a single test case and shows results, for AiEvaluationDefinition tests present in the project. Whether it also lists AiTestingDefinition tests is not stated. (agentforce-dev-055)
- **[data-dev] Licence terms of Certinia's Apex Log Analyzer and @certinia/apex-log-mcp.** @certinia/apex-log-mcp is BSD-3-Clause on npm (2.1.0, 2026-11-02; repository certinia/debug-log-analyzer-mcp), so reuse and bundling are allowed with attribution. The VS Code analyzer's own licence file was not read. (registry.npmjs.org/@certinia/apex-log-mcp (fetched 2026-12-17), oss-peers-21)
- **[release-ci] Whether an official Salesforce setup or deploy GitHub Action, or customer pipeline templates, exist.** None found. The salesforcecli/github-workflows repository serves CLI plugin maintainers, not customers. The only official customer-facing action in the research is forcedotcom/run-code-analyzer v2, which covers the quality step only. (devops-16, code-quality-17, agentforce-dev-054)
- **[agent-surface] Whether hosted SObject and Salesforce MCP servers are usable in sandboxes and Developer Edition without billing, and the exact edition floor.** Docs say production needs usage-based billing and a registered agent, while sandboxes and Developer Edition work without. GA covers Enterprise Edition and above, and an admin must enable each server. Headless use from CI is not documented. (dx-mcp-skills-18, dx-mcp-skills-20, dx-mcp-skills-22, dx-mcp-skills-23, platform-api-26, vscode-ide-14)

## Most important questions still open

- **Lifecycle Center: official licence and editions, supported git hosts, and whether rollback or back-promotion exists (devops-09 and devops-10 rest on a competitor's page; a web search on 2026-12-17 found no official page).** How to settle: Read the Lifecycle Center Help pages in a browser, then confirm in an org with Lifecycle Center enabled.
- **Does Refresh Token Rotation invalidate SFDX auth URLs stored as CI secrets in practice? Decides how hard G02 should warn and the JWT default in CI templates.** How to settle: Needs a sandbox with an external client app using rotation; log in twice from the same stored auth URL.
- **Will RunRelevantTests be GA in Spring '27 and allowed on production deploys? Moves G25 from later to next.** How to settle: Read the Spring '27 release notes and CLI help once the sandbox preview opens on 2027-01-08.
- **Do the three API 67 claims hold: user-mode database default, WITH SECURITY_ENFORCED failing to compile, changed sharing default? sfdt quality --api67 and the version registry assert them.** How to settle: Needs a scratch org: compile and run small Apex classes saved at API 66 and 67.
- **Does API Access Control block session-id bearer calls from browser extensions, and is binding or hiding of the sid cookie planned?** How to settle: Needs a Developer Edition org with API Access Control enabled; test the extension's REST calls.
- **Which LoginHistory values identify OAuth username-password and user-agent flow logins? Required for the G01 exposure report before 2027-02-20.** How to settle: Needs a scratch org: log in once with each flow, then query LoginHistory.
- **Do agent tests run in scratch and Developer Edition orgs, or only in sandboxes as the developer guide says (agentforce-dev-053)? Decides which org the G11 template targets.** How to settle: Needs Agentforce enabled in a scratch org, a Developer Edition org and a sandbox; run one test in each.
- **Is there a queryable source for hosted MCP server enablement and API Catalog registrations (McpServerDefinition)? G29 depends on it.** How to settle: Needs an Enterprise sandbox with MCP servers enabled; list the metadata type and query Tooling.
- **Is there a queryable source for failed flow interviews or flow error rates, so monitor flow-errors can report failures?** How to settle: Needs a sandbox with a failing flow; inspect flow interview log objects and event types.
- **Output shape of `sf flow run test --code-coverage`: per-flow coverage or an aggregate only? Decides whether G19 uses the command or Tooling queries.** How to settle: Needs a scratch org with one Flow test; run the command with --json.
- **Web Console depth: SOSL, export, saved queries, guarded bulk delete, anonymous Apex and Apex tests in production, tracing other users. Decides later defers of Chrome SOQL and Apex features.** How to settle: Hands-on session in a production-type org, compared against the Web Console guide.
- **Do Winter '27 and Spring '27 Flow Builder and the Setup Flows list ship native search, and is the flow versions table DOM unchanged? Three Chrome keep verdicts and G05 depend on it.** How to settle: Inspect a Spring '27 pre-release org (sign-up opened 2026-12-17) with the extension loaded.
- **MetadataComponentDependency: current maturity, row limits and supported types. Field usage, apex-unreferenced and the dependency explorer all rest on it.** How to settle: Read the Tooling API object reference for API 68; run a count query in a large org.
- **Data Mask & Seed licence and edition requirements. Decides whether it replaces sfdt data sets for teams and how much G23 matters.** How to settle: Read the Data Mask & Seed Help page; confirm with a licensed sandbox or the account team.
- **Is there an API or object for Agentforce credit and entitlement consumption? G30 cannot be scoped without it.** How to settle: Needs a licensed Agentforce org; check consumption objects, reports and REST resources.

## Everything the judges could not settle (73)

### Deploy, retrieve, compare, rollback

- Has RunRelevantTests reached GA after the Winter '27 (264) docs, and is it then allowed on production deploys? The digests show Beta only.
- Official help.salesforce.com statement on Lifecycle Center rollback, back-promotion, licensing and supported git hosts; devops-09 and devops-10 rest on a competitor's page.
- Which org types have source tracking today, and was the announced tracked-org requirement for flag-less deploy and retrieve ever enforced (sf-cli-039 still shows a warning)?
- What Setup's Deployment Status page and Flow Builder's Compare Versions page offer natively (history depth, failure detail, export); not covered by any digest, and it decides the chrome-readonly-helpers verdict.
- End-to-end behaviour of the non-interactive quick-deploy branch (unguarded read prompt, archive after a declined prompt): confirmed in source, reproduced only with a bash replica, never against an org.
- Whether several concurrent sf project retrieve start processes in one project directory are supported (pull runs five at a time).
- Default test level Salesforce applies when sf project deploy start to production omits --test-level (rollback passes none).
- Maturity label of the official sf-skills deploy skills: the digest records GA by inference while the README denies stability guarantees; this is the only GA basis for the skill-sf-deploy thin-wrap.

### Release, changelog, PR and AI review helpers, notifications, CI templates and distribution

- Official Lifecycle Center documentation on supported git hosts, licence and rollback (devops-09 and devops-10 rest on a third-party page). This decides how much of sfdt release and ci init Lifecycle Center replaces for GitHub and Bitbucket teams.
- Whether an official Salesforce setup or deploy GitHub Action, or customer pipeline templates, exist (devops-16 could not read the README). A GA one would turn the github-action and GitHub template verdicts into thin-wrap.
- Whether Refresh Token Rotation invalidates SFDX auth URLs stored as CI secrets in practice (open question under sf-cli-019); this sets the urgency of moving the template default to JWT.
- Whether the salesforce/cli full image ships Node 22.15 or later, a Java version Code Analyzer v5 accepts, and arm64 manifests (sf-cli-006 sampled amd64 only); needed before rebasing the sfdt image on it.
- Whether WITH SECURITY_ENFORCED really fails to compile at API 67. sfdt's api-readiness scanner says so; the official skill pack only states that USER_MODE is the default from 67.0. No digest covers it.
- Maturity, licence and scope of Agentforce help with deployment failures in Lifecycle Center (devops-03) and whether Agentforce Vibes ships a diff or pull-request review feature; a GA, unlicensed one would change the review and explain verdicts.
- Whether Microsoft Teams incoming webhooks still accept the legacy MessageCard payload that renderTeams sends, or require Adaptive Cards through Workflows. Not a Salesforce fact and no digest covers it.
- Whether Code Analyzer v5 writes SARIF natively (code-quality-14 could not confirm); affects whether the GitHub quality step needs sfdt's own SARIF output at all.

### Testing, coverage, code and Flow quality, metadata scan, dependencies, docs generation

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

### Org audit, monitoring, permissions, automation switches, packages, field impact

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

### SOQL, records, data loading, Apex logs and anonymous Apex, events, scratch orgs

- Web Console feature depth: does its SOQL Builder offer SOSL, export, saved queries and a guarded bulk delete, can it run anonymous Apex in production, and can it trace other users? This decides whether any Chrome SOQL or Apex feature can later be deferred.
- When Web Console log analysis (via Certinia Apex Log Analyzer) ships and at what maturity; it is the trigger to re-judge the Chrome log analyzer.
- Exact semantics of sf apex trace create: whether --debug-level takes a name or an id, and the unit of --duration, before the wrapper switches to it.
- Salesforce's own Data Import Wizard and Data Loader were not assessed; needed before chrome:data-import can be judged for defer.
- Whether API Access Control blocks session-id bearer calls from browser extensions as official policy in Winter '27 (the official page was not retrievable), and whether Salesforce plans to bind or hide the sid cookie.
- Pub/Sub API versus CometD: no retirement announcement was found; confirm before investing in a second transport for sfdt events tail.
- Data Mask & Seed licence and edition requirements (not stated in the source), to say plainly whether it replaces sfdt data sets for teams.
- Licence terms of Certinia's Apex Log Analyzer and @certinia/apex-log-mcp, in case adopting them beats maintaining sfdt's own parser.
- First GA release and edition availability of scratch org snapshots, before the pool or scratch up is built on them.

### Chrome extension platform, session auth, native bridge, Flow Builder and Setup enhancements

- Does Flow Builder (Winter '27 or the Spring '27 preview) ship native canvas search, and does the Setup Flows list have native search and filters good enough to make canvas-search and flow-list-search duplicates?
- Is the flow detail page still served with the Classic-style versions table (id view:lists:versions) in Winter '27 and Spring '27 preview orgs? flow-version-manager depends on it.
- Exact field that holds record-triggered flow run order in Flow metadata and in FlowDefinitionView, and whether Flow Trigger Explorer changed in 2026 (setup-admin-21 is snippet-only).
- Official Salesforce statement on whether API Access Control blocks raw sid bearer calls from extensions, and whether HttpOnly or binding for sid cookies is planned (both open in the browser-ext digest).
- Confirm in a loaded build that chrome.runtime.connectNative is undefined without the nativeMessaging permission and in content scripts. This Chrome platform fact is not in the digests; the native-host verdict rests on it.
- Firefox MV3 differences (the digest could not fetch MDN) before deciding whether to publish or drop the Firefox manifest branch.
- Whether Setup (Scheduled Jobs or the Automation app) already shows next-run times for schedule-triggered flows.
- Maturity, edition and credit limits of Agentforce for Flow (setup-admin-18 is snippet-only) and whether Setup with Agentforce exposes any API or MCP surface.
- Output shape of `sf flow run test --code-coverage` (per-flow coverage or aggregate only) before building the flow test column.

### MCP server (59 tools), agent skills pack, AI command and prompt library

- Verbatim wording and stated reason of the DX MCP end-of-life notice (dx-mcp-skills-02 and -03 rest on a summarised fetch) and whether Salesforce docs will mark the DX server deprecated (dx-mcp-skills-04).
- Whether an sf mcp start command ever shipped in any Salesforce CLI release; the installed 2.161.16 has none, so the sfdt client default is dead today regardless.
- Agentforce Vibes licensing and pricing for production orgs (vscode-ide-12 and -14 leave it unverified); it decides how much bring-your-own-model AI still matters for solo developers.
- Official maturity, edition and licence requirements of Agentforce for Flow and its headless test generation (setup-admin-18 is search-snippet only; setup-admin-05 has no maturity).
- Current rules or skills file conventions for Cursor, Windsurf and Codex; not covered by any digest and needed before rewriting the skills export targets.
- Whether hosted SObject and Salesforce MCP servers are usable from CI or coding agents in sandboxes and Developer Edition without billing, and the exact edition floor (dx-mcp-skills-18 versus platform-api-26).
- Whether sfdt monitor --backup, reachable ungated through sfdt_monitor, writes or commits repo files (not inspected within the lookup budget).
- Support for tool annotations and client-side confirmation (elicitation) in the pinned @modelcontextprotocol/sdk ~1.32.1 and in the MCP clients sfdt users run; this is MCP-spec, not Salesforce, evidence.
- Whether Salesforce ships any skill for org-health snapshots, Apex coverage history or Flow quality beyond the Code Analyzer skill (listed as not confirmed in the dx-mcp-skills digest).

### VS Code extension, local dashboard shell, plugin system, CLI plumbing and packaging

- Does the Salesforce Apex or Apex Testing extension offer coverage highlighting that would make vscode:sfdt.toggleCoverage a duplicate? No vscode-ide claim covers it.
- Does the Agentforce DX VS Code extension run agent tests (AiEvaluationDefinition and AiTestingDefinition) from the editor? vscode-ide-02 only lists the extension in the pack.
- Which VS Code version first shipped mcpServerDefinitionProviders as stable, and which engine versions Cursor and Windsurf track, to choose the new engines.vscode floor.
- Are any sfdt-plugin-* packages published on npm or used in customer repositories? Needed before retiring the bespoke plugin system.
- How a third-party plugin gets listed in `sf plugins discover` or onto Salesforce's plugin allowlist, and whether @sfdt/plugin is listed or signed.
- The `sf doctor --plugin` hook contract for third-party plugins.
- Is the Trailhead profile GraphQL endpoint a supported public API whose terms allow a leaderboard?
- Agentforce Vibes and Vibes IDE licensing outside Developer Edition (open in the vscode-ide digest), to judge it as a host for solo developers.
- Whether the Extension Pack is licence-free in all editions; the digest records no limit but does not state it.

