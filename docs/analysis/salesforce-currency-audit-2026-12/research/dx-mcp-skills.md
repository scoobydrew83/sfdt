# Research: Salesforce DX MCP server deprecation, agent skills and hosted MCP

As of 2026-12-16. 25 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### dx-mcp-skills-01: DX MCP npm deprecation

- **Claim:** The npm package @salesforce/mcp is flagged deprecated with the message 'The Salesforce DX MCP Server has been deprecated.' pointing to forcedotcom/mcp issue 46. Latest version is 0.30.15 (2026-07-09); the registry record was last modified 2026-11-02.
- **Maturity:** Deprecated (2026-11-02 (registry modified)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Package remains installable; no further releases.
- **Source:** https://registry.npmjs.org/@salesforce/mcp (package-registry) — "The Salesforce DX MCP Server has been deprecated. https://github.com/forcedotcom/mcp/issues/46"

### dx-mcp-skills-02: DX MCP end-of-life notice

- **Claim:** Issue #46 'End of Life: November 2nd, 2026' (opened 2026-10-05) says the local DX MCP server @salesforce/mcp is no longer maintained or supported after 2026-11-02, no further releases ship, and forcedotcom/mcp and salesforcecli/mcp repos are archived read-only.
- **Maturity:** Deprecated (2026-10-05 notice; EOL 2026-11-02) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Read via WebFetch summarizer, not verbatim; issue is a GitHub page (raw text not retrievable). Pinned 0.30.15 keeps working.
- **Source:** https://github.com/forcedotcom/mcp/issues/46 (vendor-blog) — "End of Life: November 2nd, 2026"

### dx-mcp-skills-03: DX MCP EOL reason and replacement

- **Claim:** The EOL notice gives no detailed reason; it directs users to skills published in forcedotcom/sf-skills instead of MCP servers. Rationale (skills over local MCP) is implied, not stated.
- **Maturity:** Announced (2026-10-05) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Reason is an inference from a summarized fetch; confirm wording in the issue.
- **Source:** https://github.com/forcedotcom/mcp/issues/46 (vendor-blog) — "Skills, published at forcedotcom/sf-skills"

### dx-mcp-skills-04: DX MCP still listed in docs

- **Claim:** Salesforce's 'MCP Solutions for Headless Development' page (checked 2026-12-16) still lists 'Salesforce DX' among hosted/available MCP servers with no deprecation label, so official docs lag the GitHub EOL notice.
- **Maturity:** Unknown (2026-12-16 fetch) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Docs-vs-EOL inconsistency; do not treat docs listing as support.
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/mcp-solutions.md (official-docs) — "Salesforce DX | Exposes functionality that's commonly used in Salesforce development scenarios."

### dx-mcp-skills-05: sf-skills repository and package

- **Claim:** forcedotcom/sf-skills is the Salesforce skills and plugins library; its npm package @salesforce/afv-skills is at 1.75.0 (2026-12-11), created 2026-03-12, Apache-2.0, 275 skills in the tarball, 'optimized for Agentforce Vibes, compatible with all AI tools'.
- **Maturity:** GA (1.75.0 (2026-12-11)) · **Confidence:** high · **Evidence:** package-source
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Repo README warns skills may be renamed, restructured or removed between releases; no GA stability guarantee. Maturity 'GA' is not stated by Salesforce for the package; treat as released, unstable.
- **Source:** https://registry.npmjs.org/@salesforce/afv-skills (package-registry) — "Salesforce's curated collection of agent skills for building applications. Optimized for Agentforce Vibes, compatible with all AI tools."

### dx-mcp-skills-06: sf-skills stability warning

- **Claim:** The sf-skills README says the library evolves rapidly; skills and plugins may be renamed, restructured or removed between releases and do not follow GA platform API stability guarantees.
- **Maturity:** Unknown (2026-12) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Affects dependency risk for any toolkit that wraps these skills.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/README.md (source-code) — "Skills and plugins may be renamed, restructured, or removed between releases"

### dx-mcp-skills-07: Headless 360 marketplace

- **Claim:** The sf-skills marketplace.json is named 'salesforce' with description 'Salesforce Headless 360 — Salesforce agent skills marketplace.' and lists many builder plugins; installable via /plugin marketplace add forcedotcom/sf-skills.
- **Maturity:** GA (2026-12) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Maturity label not stated in file.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/.claude-plugin/marketplace.json (source-code) — "Salesforce Headless 360 — Salesforce agent skills marketplace."

### dx-mcp-skills-08: Claude Code plugin salesforce-development

- **Claim:** Plugin salesforce-development v2.11.0 is published by Salesforce, listed in Anthropic's claude-plugins-official marketplace, requires Claude Code 2.1.222+, Node, Salesforce CLI and Python 3.8+; Codex support is labelled beta (CLI 0.145.0+, POSIX host).
- **Maturity:** GA (2.11.0 (2026-12)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Codex path is beta; hooks need POSIX host with python3 and bash.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/plugins/builder/salesforce-development/README.md (source-code) — "Codex support is in beta."

### dx-mcp-skills-09: Plugin skill coverage: dev lifecycle

- **Claim:** The plugin bundles skills for Apex generate, anonymous Apex run, test generate, test run, log debugging, Flow generation, custom object/field/metadata generation, permission sets, sharing, SOQL authoring, data manage, deploy/retrieve (incl. prod validate -> quick deploy), manifest and destructive deploy, scratch orgs and snapshots.
- **Maturity:** GA (2.11.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Skills are prompt/workflow guidance wrapping sf CLI, not a standalone runner; no delta-deploy skill seen.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/plugins/builder/salesforce-development/README.md (source-code) — "`platform-metadata-deploy` (incl. the production validate → quick-deploy path)"

### dx-mcp-skills-10: afv-skills DX-domain skills

- **Claim:** The afv-skills package includes 30 dx-* skills, e.g. dx-code-analyzer-run (PMD, ESLint, CPD, RetireJS, Flow, SFGE, ApexGuru), dx-code-analyzer-configure, dx-apexguru-scan, dx-org-analyze (two-org drift score and single-org inventory), dx-org-snapshot-manage, dx-org-shape-manage, dx-devops-promote and other DevOps Center skills.
- **Maturity:** GA (1.75.0) · **Confidence:** high · **Evidence:** package-source
- **Bearing on sfdt:** overlap
- **Limits:** Skills drive existing tools (Code Analyzer, sf CLI, DevOps Center); DevOps Center skills need DevOps Center org.
- **Source:** https://registry.npmjs.org/@salesforce/afv-skills/-/afv-skills-1.75.0.tgz (package-registry) — "Compare two Salesforce orgs side-by-side and produce a comparison report with drift score"

### dx-mcp-skills-11: afv-skills breadth

- **Claim:** Of 275 skills in afv-skills 1.75.0, by name prefix: service 73, platform 48, experience 42, dx 30, field 11, agentforce 11, omnistudio 8; most are cloud-specific configuration skills, only about 78 (platform + dx) cover core developer tasks.
- **Maturity:** GA (1.75.0) · **Confidence:** high · **Evidence:** package-source
- **Bearing on sfdt:** none
- **Limits:** Counts are my directory-name tally, not a Salesforce statement.
- **Source:** https://registry.npmjs.org/@salesforce/afv-skills/-/afv-skills-1.75.0.tgz (package-registry) — "skills/ directory, 275 SKILL.md files"

### dx-mcp-skills-12: Apex test skill

- **Claim:** Skill platform-apex-test-run covers Apex test execution, coverage analysis and test-fix loops with 120-point scoring.
- **Maturity:** GA (skill v1.2 in 1.75.0) · **Confidence:** high · **Evidence:** package-source
- **Bearing on sfdt:** overlap
- **Limits:** Agent guidance only; no dashboards or history.
- **Source:** https://registry.npmjs.org/@salesforce/afv-skills/-/afv-skills-1.75.0.tgz (package-registry) — "Apex test execution, coverage analysis, and test-fix loops with 120-point scoring."

### dx-mcp-skills-13: Production deploy gate hook

- **Claim:** The plugin ships a PreToolUse shell hook: a production deploy proceeds only after the user's whole reply is 'confirm production deploy to <alias>'; confirmation covers one deploy to that org, expires in ten minutes, includes --dry-run to prod, and ignores inline override markers.
- **Maturity:** GA (2.11.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Claude Code/Codex shell tools only; needs python3 and bash; script run earlier is not inspected.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/plugins/builder/salesforce-development/README.md (source-code) — "A production deploy proceeds only after your whole reply is `confirm production deploy to <alias>`"

### dx-mcp-skills-14: Deploy gate bypass limits

- **Claim:** Hook denies eval, nested shells, substitution, xargs, loops and variables in command position for deploy/delete; non-production destructive deploys are advised not blocked; a script written earlier then run is not inspected.
- **Maturity:** GA (2.11.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Heuristic command parsing, not a sandbox.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/plugins/builder/salesforce-development/README.md (source-code) — "A script written earlier and then run is not inspected."

### dx-mcp-skills-15: Apex pre-deploy diagnostics and skills-first hooks

- **Claim:** Hooks also include an Apex pre-deploy diagnostics gate on sf project deploy, org-context detection at session start, and skills-first enforcement blocking raw sf data writes, anonymous Apex, Apex test runs, retrieves and manifest generation until the owning skill runs (SF_PLUGIN_SKILLS_FIRST=enforce|advisory|off).
- **Maturity:** GA (2.11.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Default is enforce; configurable.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/plugins/builder/salesforce-development/README.md (source-code) — "a production deploy-safety gate and an Apex pre-deploy diagnostics gate on `sf project deploy`"

### dx-mcp-skills-16: Bundled MCP servers in plugin

- **Claim:** The plugin's .mcp.json defines four stdio servers: salesforce-metadata-experts, salesforce-metadata-grounding, salesforce-headless-360 (default off, opt-in via headless_360_enabled) and salesforce-lsp (language servers); proxies run via a bundled node script that shells to sf.
- **Maturity:** GA (2.11.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Metadata grounding needs Data 360 and Salesforce Catalog; H360 needs org activation.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/plugins/builder/salesforce-development/.mcp.json (source-code) — ""salesforce-lsp": { "type": "stdio""

### dx-mcp-skills-17: Plugin telemetry

- **Claim:** The plugin collects local telemetry events by default; disable with SF_DISABLE_TELEMETRY=true (also Salesforce CLI) or DO_NOT_TRACK=true (plugin only).
- **Maturity:** GA (2.11.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Privacy consideration for enterprise adopters.
- **Source:** https://raw.githubusercontent.com/forcedotcom/sf-skills/main/plugins/builder/salesforce-development/README.md (source-code) — "`SF_DISABLE_TELEMETRY` | Set to `true` to disable telemetry for both the plugin and Salesforce CLI."

### dx-mcp-skills-18: Hosted Salesforce MCP Server

- **Claim:** The Salesforce MCP Server is described as the generally available evolution of the Headless 360 MCP Server; it exposes a small stable tool set backed by almost 1,700 Salesforce-authored skills, reaching 28,000+ APIs (10,000+ MCP-exclusive).
- **Maturity:** GA (2026 (docs 2026-12-16)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Production needs usage-based billing and a registered agent in the Headless Toolkit App; sandbox/DE usable without it.
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/salesforce-mcp-server.md (official-docs) — "The Salesforce MCP Server is the generally available evolution of the Headless 360 MCP Server (Beta)"

### dx-mcp-skills-19: Headless 360 MCP retirement

- **Claim:** Headless 360 MCP Server (Beta) is being replaced by the Salesforce MCP Server and will be retired on March 8, 2027; its page lists four tools and API v67.0+ with an ECA using mcp_api scope.
- **Maturity:** Beta (retires 2027-03-08) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Migration requires registered agent; existing ECA does not carry over.
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/references/reference/headless-360-mcp.md (official-docs) — "will be retired on March 8, 2027"

### dx-mcp-skills-20: Salesforce MCP Server governance and billing

- **Claim:** Reference lists Discover, Describe, Dispatch and Dispatch (Read-Only) tools; read-only is enforced by Salesforce rolling back any DML; admins can turn Dispatch off or require user approval; Dispatch tools will be metered as Headless Platform Interactions; production needs usage-based billing.
- **Maturity:** GA (2026-12) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Metering not yet charged per doc wording; production requires usage-based billing contract.
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/references/reference/salesforce-mcp.md (official-docs) — "Dispatch (Read-Only): runs read-only actions"

### dx-mcp-skills-21: Hosted MCP server catalogue

- **Claim:** The docs list hosted servers: Archive Connect, Content Read-Only/Write, CRM Analytics (Beta), Data 360, Data 360 Legacy (superseded), Headless 360 (Beta), Heroku, Metadata API Context (Beta), Metadata Grounding, MuleSoft DX, MuleSoft Platform, Salesforce, SObject All/Reads/Mutations/Deletes, Tableau Next, Tableau.
- **Maturity:** GA (2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Per-server maturity: only CRM Analytics, Headless 360 and Metadata API Context carry Beta labels in titles; others unlabelled in this table.
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/mcp-solutions.md (official-docs) — "CRM Analytics (Beta)"

### dx-mcp-skills-22: SObject hosted servers

- **Claim:** The platform/sobject-all hosted server exposes every standard and custom object with create, read, update, delete, query, search and relationship tools, constrained by user FLS, object permissions and sharing; scoped variants exist for reads, mutations and deletes.
- **Maturity:** GA (2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Production needs usage-based billing; admin must enable MCP servers (disabled by default at GA).
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/references/reference/sobject-all.md (official-docs) — "every operation is constrained by the authenticated user's field-level security, object permissions, and sharing rules"

### dx-mcp-skills-23: Hosted MCP GA changes

- **Claim:** At GA, hosted MCP servers are disabled by default and an admin must enable them in Setup > API Catalog > MCP Servers; OAuth scopes changed to mcp_api and refresh_token; beta URLs and tokens stop working once beta access is retired.
- **Maturity:** GA (2026 GA (April 2026 per vendor posts)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** GA date and edition floor not in this page.
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/beta-to-ga-transition.md (official-docs) — "MCP servers are disabled in your org by default and must be explicitly enabled by an administrator"

### dx-mcp-skills-24: Metadata Grounding MCP prerequisites

- **Claim:** Metadata Grounding MCP gives read-only metadata discovery (objects, fields, LWC, permission sets, flows, Apex classes) but requires Data 360 and Salesforce Catalog provisioned, a registered agent and usage-based billing in production.
- **Maturity:** GA (2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Licence-gated: not a general replacement for local metadata tools.
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/references/reference/metadata-grounding.md (official-docs) — "Data 360 provisioned. API Enabled. Salesforce Catalog provisioned."

### dx-mcp-skills-25: Hosted MCP retirement policy

- **Claim:** Salesforce states hosted servers and versions may be retired with advance notice if they deliver limited value; tools, prompts and resources may change release to release. No fixed notice period is given on this page.
- **Maturity:** GA (2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Search snippets mention a one-year notice; not confirmed on fetched page.
- **Source:** https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/end-of-life.md (official-docs) — "servers and server versions may be retired if Salesforce determines that they deliver limited value"

## Looked for and not confirmed

- Verbatim text of forcedotcom/mcp issue 46 (github.com HTML summarized by fetch tool only)
- Stated reason for DX MCP deprecation beyond 'use skills'
- Official GA date and edition floor for hosted MCP (only vendor-blog hints, not fetched)
- Agentforce Vibes pricing and edition limits (not fetched this session)
- Data 360, Heroku, MuleSoft, Slack MCP per-server maturity pages
- Whether Flow-quality or Apex coverage/history skills exist beyond Code Analyzer skill

## Open questions

- Does official help.salesforce.com page for Salesforce MCP Server state GA date and editions?
- Will docs mark Salesforce DX server as deprecated in the MCP solutions table?
- Is Slack MCP a hosted Salesforce server and at what maturity?
