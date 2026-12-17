# Research: Code Analyzer v5, ApexGuru and quality tooling

As of 2026-12-16. 23 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### code-quality-01: Code Analyzer v4 retirement and v5 as current

- **Claim:** Code Analyzer v4 (sfdx-scanner, `sf scanner` topic) is retired and unsupported as of August 2025; v5 uses the `sf code-analyzer` topic (run, rules, config). No exact day is given on the page.
- **Maturity:** Retired (August 2025 (v4 retired)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Any tooling shelling out to `sf scanner run` is broken or unsupported; exact retirement day not stated. Whether v5 GA was announced July 2025 per blog snippet only.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/migrate.html (official-docs) — "As of August 2025, Code Analyzer v4 is retired and we no longer support it."

### code-quality-02: Code Analyzer v5 release cadence and current version

- **Claim:** Code Analyzer publishes monthly; npm shows @salesforce/plugin-code-analyzer latest 5.17.0 published 2026-12-01 (5.14.0 2026-06-29, 5.15.0 2026-07-29, 5.16.0 2026-08-26).
- **Maturity:** GA (5.17.0 on 2026-12-01) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** none found
- **Source:** https://registry.npmjs.org/@salesforce/plugin-code-analyzer (package-registry) — ""latest": "5.17.0""

### code-quality-03: v5 GA status

- **Claim:** Salesforce developer blog and docs present v5 as generally available across CLI, IDE, GitHub Actions and DevOps Testing; an older cached docs page 'version-5' still carried Developer Preview/pilot wording (stale).
- **Maturity:** GA (July 2025 (blog)) · **Confidence:** medium · **Evidence:** search-snippet-only
- **Bearing on sfdt:** none
- **Limits:** Blog page not fetched directly; GA wording from search result summary plus docs current wording; some individual engines/rules remain Developer Preview (see sfge, uibundle).
- **Source:** https://developer.salesforce.com/blogs/2025/07/elevate-your-teams-code-quality-with-salesforce-code-analyzer-v5 (vendor-blog) — "Salesforce Code Analyzer v5 is now generally available"

### code-quality-04: Bundled engine list

- **Claim:** Code Analyzer v5 bundles nine engines: cpd, eslint, flow, pmd, retire-js, regex, sfge, apexguru, uibundle, all enabled by default (flow and regex are new in v5).
- **Maturity:** GA (v5 (5.17.0)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** uibundle and sfge are Developer Preview; apexguru needs an authenticated org; flow needs Python, sfge needs Java.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/engines.html (official-docs) — "Flow Scanner Audits Salesforce Flows and reports detailed information about security issues. New for v5! flow"

### code-quality-05: Installed rule counts per engine (5.17.0)

- **Claim:** On a fresh 5.17.0 install the rules listing returned: pmd 135, eslint 543, flow 15, cpd 6, sfge 7, regex 6, retire-js 4 rules; apexguru (23 rules) and uibundle (8) register only with an org/bundle context.
- **Maturity:** GA (5.17.0 (2026-12-01)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** Counts depend on Java 21 and Python 3.13 being present; digest captured 2026-12-16.
- **Source:** ../evidence/installed-code-analyzer-rules.md (installed-binary) — "flow (15 rules)"

### code-quality-06: Salesforce Graph Engine (sfge) maturity

- **Claim:** The sfge engine (data-flow analysis for Apex CRUD/FLS, null deref, DB-in-loop) is still labeled Developer Preview in docs; all 7 installed sfge rules carry the DevPreview tag.
- **Maturity:** DeveloperPreview (5.17.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Requires Java; default per-entry-point timeout cut from 15 min to 30 s so violations in complex paths can be missed.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/engine-sfge.html (official-docs) — "Salesforce Graph Engine (Developer Preview)"

### code-quality-07: Flow Scanner engine in Code Analyzer

- **Claim:** The flow engine ('Flow Scanner', renamed from flowtest) ships 15 rules (CyclicSubflow, DbInLoop, HardcodedId, MissingFaultHandler, UnusedResource, TriggerEntryCriteria, SameRecordUpdate, etc.); docs describe it as auditing flows for 'security issues'; 13 rules were added in one release.
- **Maturity:** GA (v5 (rules expanded through 5.x)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Python required (python_command setting); rule set smaller than community Lightning Flow Scanner's 20+; MissingDescription/MissingFaultHandler/UnreachableElement are not in Recommended.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/rules-flow.html (official-docs) — "Flow Scanner Rules Reference"

### code-quality-08: Community Lightning Flow Scanner

- **Claim:** Community lightning-flow-scanner npm package (MIT) is at 6.20.0 (2026-11-04), advertising 20+ Flow issue checks with auto-fixes and rule configuration as an sf CLI plugin; actively maintained.
- **Maturity:** CommunityOSS (6.20.0 (2026-11-04)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Not Salesforce-supported; MIT licensed. Code Analyzer's flow engine is based on Flow Scanner lineage (Flowtest rename) - not verified here.
- **Source:** https://registry.npmjs.org/lightning-flow-scanner (package-registry) — "Scans metadata for 20+ issues such as hardcoded IDs, unsafe contexts, inefficient SOQL/DML operations"

### code-quality-09: ApexGuru engine in Code Analyzer

- **Claim:** Code Analyzer natively integrates ApexGuru: `sf code-analyzer run --rule-selector apexguru` scans .cls/.trigger via a connected org, returning line-level findings, severity and recommendations; Advanced mode if org/parent has enabled ApexGuru in Setup, else Basic static mode.
- **Maturity:** GA (2026 (engine added; version not stated)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Requires authenticated org (JWT or SFDX auth URL); does not scan flows/metadata XML; rate limits: 3 scans/60s per user, 5/60s per org, 100/day per org, 200/day per resolved org.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/engine-apexguru.html (official-docs) — "ApexGuru executes real-time scans on connected Salesforce orgs directly through the Salesforce CLI"

### code-quality-10: ApexGuru licensing and org eligibility

- **Claim:** Winter '27 dev guide: ApexGuru runs in production and Full Copy sandbox orgs and is included at no extra cost for Unlimited Edition, Signature Success Plan and Scale Test customers; Setup > Scale Center > Scale Insights > ApexGuru Insights.
- **Maturity:** GA (Winter '27 (Oct 2026)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Edition list inconsistent across Salesforce pages (a help snippet also lists Enterprise/Professional; not available in Developer Edition, EU Operating Zone or Gov Cloud Plus per search snippets). Not a universal replacement.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "included at no extra cost for Unlimited Edition, Signature Success Plan, and Scale Test customers"

### code-quality-11: ApexGuru in DX MCP server

- **Claim:** Winter '27 states the Salesforce DX MCP Server exposes `scan_apex_class_for_antipatterns` from ApexGuru, enabled via the scale-products toolset, usable from Agentforce Vibes, Claude Code and Cursor; ApexGuru also reports exact and near-duplicate Apex ('Code Duplicates', June 2026).
- **Maturity:** GA (Winter '27 (Oct 2026)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Same ApexGuru edition/org limits; maturity label of the MCP tool not stated on page.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "scan_apex_class_for_antipatterns tool from ApexGuru in the Salesforce DX MCP Server"

### code-quality-12: Code Analyzer MCP tools status

- **Claim:** The Code Analyzer MCP tools page says MCP is no longer supported as of June 2026 and tells users to upgrade to skills; earlier release notes marked the MCP tools Developer Preview.
- **Maturity:** Deprecated (June 2026) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Ambiguous whether this covers only the Code Analyzer MCP toolset or the whole DX MCP server (Winter '27 still documents an ApexGuru MCP tool).
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/mcp.html (official-docs) — "MCP is no longer supported as of June 2026. Upgrade to skills now to maintain your workflows."

### code-quality-13: Code Analyzer agent skills

- **Claim:** Code Analyzer ships agent skills (dx-code-analyzer-run, -configure, -create-custom-rules) installable for Claude Code, Cursor, Windsurf via the Salesforce Skills Library @forcedotcom/sf-skills; preinstalled in Agentforce Vibes 2.0.
- **Maturity:** GA (2026 (release-notes entries after 5.14)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Maturity label not stated on page; npm lookup of @forcedotcom/sf-skills returned not found, so package name/registry unverified.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/skills.html (official-docs) — "install and manage portable skills via the core Salesforce Skills Library (@forcedotcom/sf-skills)"

### code-quality-14: Output formats and fixes/suggestions

- **Claim:** `code-analyzer run` picks output format from the --output-file extension (json, html, xml, csv seen; AppExchange reports use HTML); --include-fixes and --include-suggestions add ESLint fixes/suggestions to results and in VS Code.
- **Maturity:** GA (5.x) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** SARIF support not confirmed in docs fetched; fixes/suggestions only for ESLint violations.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "Use the --include-fixes and --include-suggestions CLI flags to view fixes and suggestions for ESLint violations."

### code-quality-15: Config file, custom rules, suppressions

- **Claim:** code-analyzer.yml supports rule severity/tag overrides, disabled rules, `ignores` globs, file/folder `suppressions` with reasons, custom PMD rules by XPath, and `ast-dump` command to inspect ASTs; JS ESLint configs are no longer auto-executed and need explicit eslint_config_file opt-in.
- **Maturity:** GA (5.x (2026 releases)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Opt-in change affects pipelines relying on auto-discovered JS ESLint config.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "opt in by defining the eslint_config_file option in your configuration setup"

### code-quality-16: UIBundle engine

- **Claim:** New uibundle engine validates compiled JS in dist/ against source via sourcemaps (AST mapping), run alongside ESLint, PMD, RetireJS; relates to submitted-source integrity checks.
- **Maturity:** DeveloperPreview (2026 (5.1x)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Developer Preview; requires sourcemaps and both src/ and dist/ in workspace.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/engine-uibundle.html (official-docs) — "UIBundle Engine (Dev Preview)"

### code-quality-17: Official GitHub Action

- **Claim:** forcedotcom/run-code-analyzer v2 runs Code Analyzer v5, uploads results artifact, writes a job summary, exposes severity-count outputs, and with a github-token creates a PR review with changed-file counts; v1 uses retired v4.
- **Maturity:** GA (v2) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Marketplace page not fetched; action inputs verified from action.yml on main branch.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/ci-cd.html (official-docs) — "Be sure you use v2 of the run-code-analyzer GitHub Action, which in turn uses Code Analyzer v5."

### code-quality-18: CI/CD guidance and third-party integrations

- **Claim:** Docs recommend calling `code-analyzer run` with --output-file and --severity-threshold in any CI; Azure DevOps task and Code Analyzer for Copado are community/partner integrations; Lifecycle Center and DevOps Testing can use Code Analyzer as a test provider.
- **Maturity:** GA (2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Azure task is community-built (not Salesforce-supported).
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/ci-cd.html (official-docs) — "To cause a non-zero exit code when any violations meet or exceed the provided value, use the -t/–-severity-threshold flag."

### code-quality-19: Code Analyzer VS Code extension

- **Claim:** Salesforce Code Analyzer VS Code extension is at 1.23.0 (2026-12-01) on the Marketplace, tracking CLI releases; supports apexguru selector, fixes/suggestions and scan on save.
- **Maturity:** GA (1.23.0 (2026-12-01)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Marketplace query API used; the docs page 'code-analyzer-vs-code-extension' is the retired v4 page.
- **Source:** https://marketplace.visualstudio.com/items?itemName=salesforce.sfdx-code-analyzer-vscode (package-registry) — "Salesforce Code Analyzer is a unified tool for source code analysis."

### code-quality-20: AppExchange security review scan requirement

- **Claim:** AppExchange managed-package security review requires running Code Analyzer v5 with `--rule-selector AppExchange --rule-selector Recommended:Security` and HTML output, attached in the Security Review Wizard; scans need not be 100% passing.
- **Maturity:** GA (v5) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Applies to managed-package listings only; VS Code extension alone is insufficient per page.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/appexchange.html (official-docs) — "you must run Code Analyzer using the CLI commands"

### code-quality-21: Scale Center Security Center Essentials

- **Claim:** Security Center Essentials is a no-cost dashboard (Health Check score vs baseline, connected apps, packages, IP ranges, 30-day retention) announced Aug 2026; full Security Center is an upgrade with more metrics and alerting.
- **Maturity:** GA (August 2026) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Full Security Center is a paid add-on; Essentials edition list from a snippet (Enterprise, Unlimited, Performance) not confirmed on fetched page.
- **Source:** https://admin.salesforce.com/blog/2026/security-center-essentials (vendor-blog) — "Security Center Essentials is a centralized, no-cost dashboard that provides immediate visibility into your org’s security posture."

### code-quality-22: PMD engine and AppExchange rules

- **Claim:** PMD engine upgraded to 7.29.0 in a recent release and bundles PMD AppExchange rules selectable via the AppExchange tag; 135 PMD rules on 5.17.0.
- **Maturity:** GA (5.17.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** none found
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "we upgraded PMD to version 7.29.0"

### code-quality-23: ESLint engine coverage

- **Claim:** ESLint engine ships 543 rules incl. 70 LWC, 14 SLDS (SLDS 2 rules labelled Beta), 132 React and 31 A11y, with React/jsx-a11y added to the base config.
- **Maturity:** GA (5.17.0) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** SLDS 2 rules flagged Beta in release notes.
- **Source:** ../evidence/installed-code-analyzer-rules.md (installed-binary) — "eslint (543 rules)"

## Looked for and not confirmed

- SARIF output format not confirmed in fetched docs (output-schemas page lists run/rules schemas only in collapsed form)
- Exact v4 retirement day and v5 GA day beyond blog month
- Official ApexGuru FAQ page with definitive edition list
- Security Center / Scale Center help pages (help.salesforce.com JS-rendered, not fetched)
- Whether flow engine is documented as GA vs pilot (no maturity label on page)
- @forcedotcom/sf-skills npm registry entry

## Open questions

- Does 'MCP is no longer supported as of June 2026' cover the whole Salesforce DX MCP server or only Code Analyzer MCP tools?
- Is apexguru engine GA with a stated date (community post says GA, release notes undated)?
- Is Code Analyzer flow engine derived from lightning-flow-scanner rules?
