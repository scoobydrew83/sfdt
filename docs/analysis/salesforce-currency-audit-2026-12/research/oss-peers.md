# Research: Open-source peer tools

As of 2026-12-16. 23 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### oss-peers-01: sfdx-hardis current version and licence

- **Claim:** npm sfdx-hardis latest is 8.29.0, published 2026-12-13, licensed AGPL-3.0; a 8.29.1 beta build was published 2026-12-15. Requires Node.js 22.21.1 or later.
- **Maturity:** CommunityOSS (8.29.0 (2026-12-13)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** AGPL-3.0 copyleft limits embedding or redistribution in closed tools; invoking as a separate CLI is the safer pattern.
- **Source:** https://registry.npmjs.org/sfdx-hardis (package-registry) — ""latest":"8.29.0""

### oss-peers-02: sfdx-hardis 8.0 release and v8 line

- **Claim:** sfdx-hardis 8.0.0 (2026-08-21) made Deployment Actions generally available, redesigned Pull Request comments, added usage and cost monitoring (entitlements, utilization alerts, Agentforce credits) with a Grafana dashboard, and supports deleting Flows in destructive changes.
- **Maturity:** CommunityOSS (8.0.0 (2026-08-21)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Maturity wording is the project own; promotion branches and backpromote left Beta in 8.28.0 (2026-11-29).
- **Source:** https://raw.githubusercontent.com/hardisgroupcom/sfdx-hardis/main/CHANGELOG.md (changelog) — "Deployment Actions are now generally available"

### oss-peers-03: sfdx-hardis agent mode and coding-agent support

- **Claim:** sfdx-hardis added an --agent non-interactive flag to 100+ commands (130+ by later docs), plus agent-oriented commands (hardis:project:action:types, project:connection:check, project:pipeline:describe, org:list:metadata) and a generated AGENTS.md in monitoring repositories.
- **Maturity:** CommunityOSS (7.x to 8.x (2026-04 to 2026-12)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Agent integration is via CLI flags, AGENTS.md and a llms.txt docs file; no MCP server was found in the changelog.
- **Source:** https://raw.githubusercontent.com/hardisgroupcom/sfdx-hardis/main/CHANGELOG.md (changelog) — "Added `--agent` flag for non-interactive headless execution to **100+ commands**"

### oss-peers-04: sfdx-hardis Flow visual git diff and Flow documentation

- **Claim:** sfdx-hardis ships hardis:project:generate:flow-git-diff (compare a Flow between two branches or commits, with visual diagram diff) and hardis:doc:flow2markdown / project2markdown for Flow documentation with diagrams and AI summaries.
- **Maturity:** CommunityOSS (8.25.0 added branch compare (2026-11-16)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Diagram rendering and AI summaries depend on tooling (Docker image, configured AI provider) per project docs/changelog.
- **Source:** https://raw.githubusercontent.com/hardisgroupcom/sfdx-hardis/main/CHANGELOG.md (changelog) — "compare a Flow between 2 branches"

### oss-peers-05: sfdx-hardis org monitoring, backup and AI summaries

- **Claim:** sfdx-hardis hardis:org:monitor:backup and monitor:all provide scheduled metadata backup to git, a daily heartbeat notification, weekly org health score, optional AI executive summary of monitoring results, plus Agentforce agent tests via hardis:org:test:agents.
- **Maturity:** CommunityOSS (7.x to 8.x) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Requires a CI scheduler or Docker image and notification channels; AI summaries need a configured provider (OpenAI, Anthropic, Gemini, Ollama, Codex).
- **Source:** https://raw.githubusercontent.com/hardisgroupcom/sfdx-hardis/main/CHANGELOG.md (changelog) — "Always sends a summary notification (daily heartbeat"

### oss-peers-06: sfdx-hardis AI provider integration

- **Claim:** sfdx-hardis v8 calls OpenAI, Anthropic, Gemini and Ollama directly instead of via LangChain, and removed the bundled Codex; coding-agent auto-fix of deployment errors uses a with-agents Docker image.
- **Maturity:** CommunityOSS (8.x (2026-10/11)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Exact release of the LangChain removal not pinned; see changelog line near 8.2x.
- **Source:** https://raw.githubusercontent.com/hardisgroupcom/sfdx-hardis/main/CHANGELOG.md (changelog) — "OpenAI, Anthropic, Gemini and Ollama are called directly instead of through LangChain"

### oss-peers-07: sfdx-hardis Agentforce agents in CI/CD

- **Claim:** sfdx-hardis 8.24.0 added Agentforce agents in CI/CD: retrieve an agent as Agent Script, deploy it with the PR, then publish and activate per org (hardis:org:retrieve:agent plus publish/activate deployment actions).
- **Maturity:** CommunityOSS (8.24.0 (2026-11-08)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Applies to orgs with Agentforce; section placement under 8.24.0 inferred from changelog ordering.
- **Source:** https://raw.githubusercontent.com/hardisgroupcom/sfdx-hardis/main/CHANGELOG.md (changelog) — "retrieve an agent as Agent Script, deploy it with your Pull Request, then publish and activate it"

### oss-peers-08: sfdx-git-delta v6 and v7 status

- **Claim:** sfdx-git-delta npm latest tag is 6.45.1 (2026-06-26) while 7.x is published under the latest-rc tag (7.9.1 on 2026-12-16); 7.0.0 shipped 2026-07-13. License MIT.
- **Maturity:** CommunityOSS (7.0.0 (2026-07-13)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** The 7.x line is not on the latest dist-tag, so default installs still get 6.45.1.
- **Source:** https://registry.npmjs.org/sfdx-git-delta (package-registry) — ""latest":"6.45.1""

### oss-peers-09: sfdx-git-delta v7 breaking change

- **Claim:** sfdx-git-delta 7.0.0 breaking change is the Node support baseline: Node 22, 24 and 26 supported; current package requires node >=22.22.1 and npm >=12. New metadata support included IdpConfiguration and UiWidgetBundle.
- **Maturity:** CommunityOSS (7.0.0 (2026-07-13)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Consumers on a Node.js release older than 22 cannot move to v7.
- **Source:** https://raw.githubusercontent.com/scolladon/sfdx-git-delta/main/CHANGELOG.md (changelog) — "support node 22/24/26, lint dependency engines, upgrade deps"

### oss-peers-10: sfdx-git-delta recent 7.x features

- **Claim:** sfdx-git-delta 7.9.0 (2026-12-15) added detection of component moves across package directories and fixes to custom-labels comparison; 7.9.1 (2026-12-16) packages a profile when only login flows change. Programmatic Config.mergeBase is now required.
- **Maturity:** CommunityOSS (7.9.0 / 7.9.1) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Delta-deploy logic in a toolkit overlaps; SGD is MIT and embeddable as a node module.
- **Source:** https://raw.githubusercontent.com/scolladon/sfdx-git-delta/main/CHANGELOG.md (changelog) — "recognise moves across package directories"

### oss-peers-11: Lightning Flow Scanner CLI/core version and rules

- **Claim:** lightning-flow-scanner (sf plugin) latest 6.20.0 (2026-11-04), MIT, depends on @flow-scanner/lightning-flow-scanner-core 6.20.0. README lists 28 rule IDs including dml-in-loop, soql-in-loop, hardcoded-id, missing-fault-path, unsafe-running-context and cognitive-complexity.
- **Maturity:** CommunityOSS (6.20.0 (2026-11-04)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Rule count (28) derived by counting Rule ID lines in README; also ships as VS Code extension, GitHub Action and AppExchange app.
- **Source:** https://raw.githubusercontent.com/Flow-Scanner/lightning-flow-scanner/main/README.md (source-code) — "Rule ID:** `dml-in-loop`"

### oss-peers-12: Lightning Flow Scanner distribution and configuration

- **Claim:** Lightning Flow Scanner ships as an AppExchange package, Salesforce CLI plugin, VS Code extension and GitHub Action, with config via .flow-scanner.yml/.json or package.json, severity thresholds and rule exceptions; also built into Org Check and Inspector Reloaded.
- **Maturity:** CommunityOSS (6.x) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Third-party; AppExchange package install needed for in-org scanning.
- **Source:** https://raw.githubusercontent.com/Flow-Scanner/lightning-flow-scanner/main/README.md (source-code) — "Salesforce CLI Plugin"

### oss-peers-13: Code Analyzer flow engine is separate from Lightning Flow Scanner

- **Claim:** Salesforce Code Analyzer ships its own Python-based Flow Scanner engine (@salesforce/code-analyzer-flow-engine 0.42.0, BSD-3-Clause, 2026-11-30) with 15 hardcoded rules (e.g. DbInLoop, HardcodedId, MissingFaultHandler, CyclicSubflow, TriggerCallout); it does not depend on lightning-flow-scanner.
- **Maturity:** GA (0.42.0 (2026-11-30)) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** overlap
- **Limits:** Inferred from downloaded package source and absence of lightning-flow-scanner in dependencies; version 0.x is the package version, GA status of engine not independently confirmed. Needs Python.
- **Source:** https://registry.npmjs.org/@salesforce/code-analyzer-flow-engine (installed-binary) — "Plugin package that adds 'Flow Scanner' as an engine into Salesforce Code Analyzer"

### oss-peers-14: Code Analyzer plugin version

- **Claim:** @salesforce/plugin-code-analyzer latest is 5.17.0 (2026-12-01) and depends on @salesforce/code-analyzer-flow-engine; core is 0.54.0.
- **Maturity:** GA (5.17.0 (2026-12-01)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Official Salesforce tooling, BSD-3-Clause.
- **Source:** https://registry.npmjs.org/@salesforce/plugin-code-analyzer (package-registry) — ""5.17.0""

### oss-peers-15: Salesforce DX MCP server tool coverage

- **Claim:** Official @salesforce/mcp (Apache-2.0, 0.30.15) offers toolsets: orgs, metadata (deploy/retrieve), data (run_soql_query), testing, users, code-analysis (run_code_analyzer GA), devops (DevOps Center work items), lwc-experts, aura-experts, mobile, scale-products, enrichment. Non-GA tools need --allow-non-ga-tools.
- **Maturity:** GA (0.30.15) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Per-tool GA/NON-GA labels from README; official, not community. Over 60 tools; dynamic tool loading is experimental.
- **Source:** https://raw.githubusercontent.com/salesforcecli/mcp/main/README.md (source-code) — "By default, the DX MCP server uses only the tools marked GA."

### oss-peers-16: Official Salesforce agent skills pack

- **Claim:** @salesforce/afv-skills 1.75.0 (2026-12-11, Apache-2.0) from forcedotcom/sf-skills provides skills for Apex, Flow, SOQL, LWC, permission sets and Agentforce, installable via npx skills add or a Claude Code and Codex Salesforce Development plugin. README warns skills may be renamed or removed.
- **Maturity:** GA (1.75.0 (2026-12-11)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Official Salesforce project, not community; instability warning in README.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/README.md (source-code) — "Skills may be renamed, restructured, or removed between releases"

### oss-peers-17: Community Salesforce MCP servers on npm

- **Claim:** Community MCP servers exist, e.g. salesforce-metadata-mcp 3.2.1 (MIT, 2026-11-20, claims 228 tools including Agentforce, OmniStudio, DevOps Center) and @advanced-communities/salesforce-mcp-server 1.9.0 (MIT, 2026-10-14, wraps the Salesforce CLI).
- **Maturity:** CommunityOSS (2026-10/11) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Vendor tool count is self-reported and unverified; small single-maintainer projects, quality unaudited.
- **Source:** https://registry.npmjs.org/salesforce-metadata-mcp (package-registry) — "228 tools total"

### oss-peers-18: flxbl sfp community edition sunset

- **Claim:** sfp community edition (@flxbl-io/sfp, MIT) announced end of life: issue and PR intake closed January 2026, repository archived early May 2026; last npm release 39.8.0 (2025). Development moved to proprietary sfp pro.
- **Maturity:** Retired (Sunset May 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Archive state itself not verified (github.com HTML blocked); the README states the plan. npm latest tag 39.8.0.
- **Source:** https://raw.githubusercontent.com/flxbl-io/sfp/main/README.md (source-code) — "sfp Community Edition will be sunset in May 2026."

### oss-peers-19: SFDMU status

- **Claim:** SFDMU (npm sfdmu) latest is 5.8.0 (2026-07-03, adaptive target query threshold), BSD-3-Clause; no later release found through December 2026.
- **Maturity:** CommunityOSS (5.8.0 (2026-07-03)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Latest npm modified date not checked beyond version time; sfdx-hardis wraps SFDMU for data deployment actions.
- **Source:** https://raw.githubusercontent.com/forcedotcom/SFDX-Data-Move-Utility/master/CHANGELOG.md (changelog) — "add adaptive target query threshold"

### oss-peers-20: CumulusCI status

- **Claim:** CumulusCI is actively maintained: v4.11.0 released 2026-10-30 (PKCE and refresh token rotation for connected app logins), v4.10.1 on 2026-09-07; BSD 3-Clause on PyPI.
- **Maturity:** CommunityOSS (4.11.0 (2026-10-30)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Python tool, orthogonal to npm-based toolkits; PyPI licence field read from pypi.org JSON.
- **Source:** https://raw.githubusercontent.com/SFDO-Tooling/CumulusCI/main/docs/history.md (release-notes) — "Support PKCE and refresh token rotation for connected app logins"

### oss-peers-21: Apex Log Analyzer status

- **Claim:** Apex Log Analyzer (certinia debug-log-analyzer, VS Code extension) is active: 1.24.1 on 2026-11-19 and 1.24.0 on 2026-11-02, which added searching text inside org logs from the Retrieve Apex Log list.
- **Maturity:** CommunityOSS (1.24.0 (2026-11-02)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Licence not confirmed (LICENSE fetch returned 404 at tried path).
- **Source:** https://raw.githubusercontent.com/certinia/debug-log-analyzer/main/CHANGELOG.md (changelog) — "search for text inside org logs from the log list"

### oss-peers-22: apexdocs status

- **Claim:** @cparra/apexdocs latest is 3.24.3 (2026-12-13), MIT, a CLI that generates documentation for Apex classes.
- **Maturity:** CommunityOSS (3.24.3 (2026-12-13)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Feature list (markdown, OpenAPI) not verified this session beyond description.
- **Source:** https://registry.npmjs.org/@cparra/apexdocs (package-registry) — ""latest":"3.24.3""

### oss-peers-23: jsforce v3 status

- **Claim:** jsforce latest is 3.13.4 (2026-11-22), MIT; 3.13.3 fixed keeping the rotated refresh token after session refresh. v2 pre-releases still in alpha/beta tags.
- **Maturity:** CommunityOSS (3.13.4 (2026-11-22)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/jsforce/jsforce/main/CHANGELOG.md (changelog) — "keep the rotated refresh token after session refresh"

## Looked for and not confirmed

- Native MCP server in sfdx-hardis (none in changelog; only agent flag and AGENTS.md)
- Official lightning-flow-scanner relationship statement to Code Analyzer flow engine (inferred from package source only)
- apexdocs 2026 feature list and Apex Log Analyzer licence
- A community skill pack with verified adoption beyond official sf-skills
- sfdx-git-delta v7 migration guide (docs file not fetched)

## Open questions

- Is Code Analyzer flow engine GA or still pilot-labelled in the official engine-flow docs?
- Will sfdx-git-delta 7.x become the latest tag?
- Does sfp pro have an OSS successor?
