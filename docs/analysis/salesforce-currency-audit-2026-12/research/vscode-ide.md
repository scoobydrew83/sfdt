# Research: Salesforce VS Code extensions, Agentforce Vibes, VS Code platform

As of 2026-12-16. 23 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### vscode-ide-01: Extension Pack current version and VS Code minimum

- **Claim:** The Salesforce Extension Pack (salesforce.salesforcedx-vscode) shows 68.21.7 as latest, published 16 Dec 2026, with Microsoft.VisualStudio.Code.Engine ^1.129.0. About 2.0M installs. VS Code stable was 1.151 (15 Dec 2026), so the minimum is about 22 releases behind.
- **Maturity:** GA (68.21.7, 2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Engine value from marketplace metadata; 2,015,106 installs shown.
- **Source:** https://marketplace.visualstudio.com/items?itemName=salesforce.salesforcedx-vscode (third-party) — ""version":"68.21.7","lastUpdated":"Wed, 16 Dec 2026 08:15:42 GMT" ... "Microsoft.VisualStudio.Code.Engine":"^1.129.0""

### vscode-ide-02: Pack composition

- **Claim:** The Extension Pack extensionPack list includes agents (Agentforce DX), apex, apex-testing, apex-oas, apex-log, replay-debugger, Agentforce Vibes Autocomplete, einstein-gpt, org-browser, soql, metadata, services, SLDS, Code Analyzer (sfdx-code-analyzer-vscode), Apex language server and Metadata Visualizer.
- **Maturity:** GA (develop branch, 68.23.0) · **Confidence:** high · **Evidence:** package-source
- **Bearing on sfdt:** overlap
- **Limits:** develop branch is ahead of the published 68.21.7 (package.json says 68.23.0).
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/packages/salesforcedx-vscode/package.json (source-code) — ""salesforce.sfdx-code-analyzer-vscode", "salesforce.apex-language-server-extension", "salesforce.salesforcedx-metadata-visualizer-vscode""

### vscode-ide-03: Code Analyzer in pack

- **Claim:** Salesforce Code Analyzer extension is part of the standard pack. Changelog says ESLint and Apex PMD extensions were removed from the Expanded pack in favour of Code Analyzer v5 ESLint and PMD engines; Code Analyzer v4 was described as nearing end of life.
- **Maturity:** GA (2025 changelog entry) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "we recommend that you use the ESLint and PMD engines included in the Salesforce Code Analyzer extension, which we also added to the Salesforce Standard Pack"

### vscode-ide-04: Code Analyzer CLI plugin version

- **Claim:** @salesforce/plugin-code-analyzer npm latest is 5.17.0, published 2026-12-01; a 5.0.0 beta/alpha tag also exists.
- **Maturity:** GA (5.17.0, 2026-12-01) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Plugin is Salesforce-maintained; CLI is free, no add-on licence seen.
- **Source:** https://registry.npmjs.org/@salesforce%2fplugin-code-analyzer (package-registry) — "latest: 5.17.0"

### vscode-ide-05: Apex Debug Logs panel

- **Claim:** 68.20.0 (16 Dec 2026) added an Apex Debug Logs panel listing saved and org logs for filter/open, start or extend tracing for the connected user, and change debug level. 68.18.1 added Edit Levels CodeLens for DebugLevel in trace-flags JSON.
- **Maturity:** GA (68.20.0, 2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** VS Code desktop; not a CLI/CI replacement. Changelog wording does not give a maturity label.
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "We added the Apex Debug Logs panel in VS Code, which lists saved and org logs together for filtering and opening"

### vscode-ide-06: Anonymous Apex and SOQL scratch files

- **Claim:** 68.20.0 made SFDX: Open Anonymous Apex Script open scripts/apex/anonymous.apex directly and SOQL Builder open scripts/soql/query.soql directly. 67.18.2 added an Execute CodeLens for .apex scripts, including in VS Code for the Web.
- **Maturity:** GA (67.18.2 (2026-09-18), 68.20.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Editor-bound.
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "You can now run anonymous Apex (.apex) scripts directly from the editor with an Execute CodeLens, including in web"

### vscode-ide-07: Org Browser

- **Claim:** Org Browser got faster remote tracking for large orgs (68.14.1, 25 Nov 2026), plain-text partial-name search (68.6.1) and a state that marks components as presence-unknown rather than absent (68.8.0).
- **Maturity:** GA (68.14.1, 2026-11-25) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Editor-bound.
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "We improved Org Browser remote tracking so large orgs compare and refresh much faster."

### vscode-ide-08: Apex Testing sidebar

- **Claim:** Apex tests run and debug from the VS Code Testing sidebar (salesforcedx-vscode-apex-testing). Oct-Dec 2026 fixes covered failure counts, multi-class debug, suite selection; a 68.21.7 fix covers Flow test elapsed times and JUnit report parsing, so Flow tests appear in the same runner.
- **Maturity:** GA (67.17.2 to 68.21.7) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Changelog dates 68.21.7 as 23 Dec 2026, a week after the marketplace publish date (16 Dec); see openQuestions.
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "We fixed a bug where Flow test elapsed times were not reported correctly for numeric or ISO timestamps."

### vscode-ide-09: Web (browser) IDE support in extension

- **Claim:** Extensions run in VS Code for the Web / Web Console: SOQL Builder, Org Browser, anonymous Apex, Apex testing nav, with a salesforce-web-console.sessionContext host-provided session; Aura TypeScript assistance on desktop and browser (68.21.7).
- **Maturity:** GA (67.x to 68.21.7) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Web debug of Apex tests is unsupported per 68.6.1 fix.
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "The Web Console now uses host-provided session identity and org metadata from salesforce-web-console.sessionContext for authentication."

### vscode-ide-10: Create Project templates / Vue

- **Claim:** SFDX: Create Project loads templates from @salesforce/templates (Vue Internal App 68.14.1, Vue External App 68.18.1) and custom templates are supported for Apex, Aura, LWC and Visualforce create commands (Aug to Oct 2026).
- **Maturity:** GA (68.14.1 to 68.18.1) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "The command now loads project templates from @salesforce/templates, so new templates appear without a hard-coded list update."

### vscode-ide-11: Security hardening of CLI invocation

- **Claim:** 67.20.0 (23 Sep 2026) fixed shell injection via scratch-org definition folder name or ISV debug project name: sf CLI commands now run without a shell. 68.21.7 fixed Apex Log tooltips turning org-controlled names into clickable links.
- **Maturity:** GA (67.20.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Relevant as a benchmark for any extension that shells out to sf.
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "Salesforce CLI commands now run without a shell, so input is always treated as literal arguments."

### vscode-ide-12: Agentforce Vibes 2.0 GA

- **Claim:** Agentforce Vibes 2.0 graduated to general availability on 12 Jun 2026: Plan Mode, tool approvals, MCP incl. platform-hosted servers with per-tool permissions, built-in Skills and Rules, LWC live preview, Claude and GPT models via a model picker.
- **Maturity:** GA (2026-06-12 (extension 4.x)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Release page does not state licensing; React UI bundle previews need Live Preview extension and Multi-Framework enabled in the org.
- **Source:** https://developer.salesforce.com/developer-centers/agentforce-vibes/announcements/agentforce-vibes-4-1-0 (vendor-blog) — "Agentforce Vibes 2.0 graduates to general availability"

### vscode-ide-13: Vibes extension distribution

- **Claim:** Agentforce Vibes installs as a VS Code extension from the VS Code and Open VSX marketplaces as part of the Salesforce Extension Pack (and Expanded pack), or runs in the cloud-hosted Agentforce Vibes IDE. Built on Salesforce Coding Agent Platform with Claude and Mastra; sub-agents use separate Git worktrees.
- **Maturity:** GA (guide, 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Source text is a 'Familiarity with VS Code and the Salesforce CLI is assumed' dev guide; no pricing in the page text I read.
- **Source:** https://developer.salesforce.com/docs/platform/agentforcevibes/guide (official-docs) — "grab it right now in the VS Code and Open VSX marketplaces as a part of the Salesforce Extension Pack"

### vscode-ide-14: Agentforce Vibes IDE replaces Code Builder; Developer Edition access

- **Claim:** Agentforce Vibes IDE (formerly Code Builder) is the browser-based VS Code launched from Setup. On 15 Apr 2026 (TDX) every Developer Edition org got IDE access, Vibes with Claude Sonnet 4.5, and Hosted MCP at no cost, with 110 requests and 1.5M tokens per month, monthly refresh only through 31 May 2026 then a one-time allocation.
- **Maturity:** GA (2026-04) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Developer Edition free tier is capped and stated not to refresh after 31 May 2026; production use is a paid product per a Trailhead search snippet (unverified).
- **Source:** https://developer.salesforce.com/blogs/2026/04/new-developer-edition-agentforce-vibes-claude-mcp (vendor-blog) — "110 requests per month with Claude Sonnet 4.5 1.5 million tokens per month"

### vscode-ide-15: Code Builder retirement date

- **Claim:** A community post reports a dashboard warning that legacy Code Builder support ends 14 Apr 2026, directing users to Agentforce Vibes IDE.
- **Maturity:** Retired (2026-04-14 (reported)) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** breaking-change
- **Limits:** Single community report paraphrased by a search tool; not seen on an official page.
- **Source:** https://trailhead.salesforce.com/trailblazer-community/groups/0F94S000000kJcFSAU (third-party) — "legacy Code Builder support ends April 14, 2026"

### vscode-ide-16: Salesforce DX MCP Server status

- **Claim:** @salesforce/mcp npm latest is 0.30.15 (published 2026-07-09). Docs still call it Salesforce DX MCP Server (Beta); by default only GA tools load, and --allow-non-ga-tools enables the rest. Release notes: devops toolset GA in 0.30.6 (23 Apr 2026).
- **Maturity:** Beta (0.30.15, 2026-07-09) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Runs locally with CLI credentials; Vibes ships it pre-configured. No release after 9 Jul 2026 found on npm.
- **Source:** https://raw.githubusercontent.com/forcedotcom/mcp/main/releasenotes/README.md (release-notes) — "All tools in the devops toolset are now GA."

### vscode-ide-17: DX MCP vs Hosted MCP

- **Claim:** Salesforce Hosted MCP Servers (Salesforce infrastructure, OAuth 2.0 per user, sObject API, invocable actions, flows) came to Developer Edition in Apr 2026; the DX MCP server is local with CLI credentials and 60+ dev tools. Hosted needs no local CLI.
- **Maturity:** Unknown (2026-04) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Blog does not state GA or beta for Hosted MCP in production editions; edition limits not checked.
- **Source:** https://developer.salesforce.com/blogs/2026/04/new-developer-edition-agentforce-vibes-claude-mcp (vendor-blog) — "Hosted MCP Server | Runs on Salesforce infrastructure | Authentication OAuth 2.0 (per user)"

### vscode-ide-18: Code Analyzer MCP wording

- **Claim:** The Code Analyzer MCP page says MCP tools sit in the DX MCP Server and recommends CLI or the VS Code extension unless an LLM is needed; the same page carries the line 'MCP is no longer supported as of June 2026. Upgrade to skills now'. Scope of that banner (Code Analyzer tools vs whole DX MCP) is unclear.
- **Maturity:** Unknown (June 2026 (banner)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Contradicts the DX MCP release notes and npm activity; treat as ambiguous.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/mcp.html (official-docs) — "MCP is no longer supported as of June 2026. Upgrade to skills now to maintain your workflows."

### vscode-ide-19: VS Code MCP provider API

- **Claim:** Extensions register MCP servers via contributes.mcpServerDefinitionProviders plus vscode.lm.registerMcpServerDefinitionProvider, returning McpStdioServerDefinition or McpHttpServerDefinition; page advises noninteractive discovery.
- **Maturity:** GA (docs as of Dec 2026 (VS Code 1.151)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Needs a connected editor and extension host; not available in a standalone runtime. First-introduced version not stated on the page.
- **Source:** https://code.visualstudio.com/api/extension-guides/ai/mcp (official-docs) — "Extensions that want to register MCP servers must contribute the contributes.mcpServerDefinitionProviders extension point"

### vscode-ide-20: VS Code language model tools API

- **Claim:** Tools are declared under contributes.languageModelTools and registered via vscode.lm.registerTool; a generic confirmation dialog is always shown for extension tools unless prepareInvocation supplies a custom message; users can choose Always Allow.
- **Maturity:** GA (docs as of Dec 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Version of introduction not stated on the page.
- **Source:** https://code.visualstudio.com/api/extension-guides/ai/tools (official-docs) — "A generic confirmation dialog will always be shown for tools from extensions."

### vscode-ide-21: Chat participants deprecated

- **Claim:** VS Code docs state chat participants are deprecated and unsupported in the Copilot harness, not for new Copilot integrations; replacement is an agent plugin bundling skills and an MCP server, MCP Apps for interactive UI. No automatic conversion.
- **Maturity:** Deprecated (docs as of Dec 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** API still works for the Local harness per the page.
- **Source:** https://code.visualstudio.com/api/extension-guides/ai/chat (official-docs) — "Chat participants are deprecated and are not supported in the Copilot harness."

### vscode-ide-22: VS Code stable release

- **Claim:** VS Code 1.151 released 15 Dec 2026. Highlights: GitHub environments GA, Automations (Preview), Apple container (Experimental), custom agent handoffs (Experimental), Markdown editor gutter inserts.
- **Maturity:** GA (1.151, 2026-12-15) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Only highlights read; extension API section of 1.151 not read.
- **Source:** https://code.visualstudio.com/updates/v1_151 (release-notes) — "GitHub environments are generally available"

### vscode-ide-23: Open VSX publication

- **Claim:** Salesforce publishes its extensions to Open VSX (first in the changelog's early entries; a services-package publish failure was fixed in 2026), so Cursor, Windsurf and other forks can install them.
- **Maturity:** GA (2026) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Forks may lag VS Code engine ^1.129.0; not tested.
- **Source:** https://raw.githubusercontent.com/forcedotcom/salesforcedx-vscode/develop/CHANGELOG.md (changelog) — "We fixed the Salesforce Extensions services package failing to publish on Open VSX Registry, which had left it stuck at an older version."

## Looked for and not confirmed

- Official Agentforce Vibes licensing/price per seat (docs page text had none)
- Official source for Code Builder retirement date
- Per-extension GA/Beta labels for Live Preview and Agent Script tooling
- VS Code API changelog entries per release (1.130-1.151) for webview/tree view changes
- Cursor/Windsurf engine-version lag

## Open questions

- Changelog lists 68.21.7 as 'December 23, 2026' though marketplace shows publish on 16 Dec 2026; develop package.json says 68.23.0. Dates in the changelog may be forward-dated.
- Does 'MCP is no longer supported as of June 2026' on the Code Analyzer page apply to the whole DX MCP server?
- Is Hosted MCP GA outside Developer Edition?
