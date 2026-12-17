# Research: Platform releases, API versions and auth changes

As of 2026-12-16. 24 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### platform-api-01: Winter '27 release and API version

- **Claim:** Winter '27 ships API version 68.0; rollout to most instances done, final rollout set for October 9, 2026.
- **Maturity:** GA (Winter '27 (Oct 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Official Salesforce developer blog; per-instance dates vary.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "Winter ’27 ships API version 68.0."

### platform-api-02: Summer '26 release and API version

- **Claim:** Summer '26 ships API version 67.0; sandbox preview May 8, 2026; production rollouts May 15, June 5, June 12 and June 13, 2026 depending on instance.
- **Maturity:** GA (Summer '26 (Jun 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** none found
- **Source:** https://developer.salesforce.com/blogs/2026/06/the-salesforce-developers-guide-to-the-summer-26-release (vendor-blog) — "Summer ’26 ships API version 67.0"

### platform-api-03: SOAP login() retirement

- **Claim:** SOAP API login() in API versions 31.0 through 64.0 retires in Summer '27; username/password SOAP integrations stop working. Salesforce says to move to OAuth with external client apps.
- **Maturity:** Retired (Summer '27 (retirement scheduled)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Applies to all orgs; any tool using sf-style SOAP login or username+password+token must migrate.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "SOAP login() in API versions 31.0 through 64.0 retires in Summer ’27 ."

### platform-api-04: Use Any API Auth permission

- **Claim:** From December 1, 2026 every user authenticating with SOAP login() needs the Use Any API Auth permission, in all orgs; users without it get an error. Already enforced by default in newly created orgs since Summer '26.
- **Maturity:** GA (2026-12-01 (all orgs)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Release update available in Setup to test in advance.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "Beginning December 1, 2026, every user who authenticates with SOAP API login() needs the Use Any API Auth user permission."

### platform-api-05: API versions 31.0-40.0 retirement

- **Claim:** SOAP, REST and Bulk API versions 31.0 through 40.0: deprecated (no security/bug fixes) in Summer '27, calls fail from Summer '28.
- **Maturity:** Deprecated (Summer '27 deprecation; Summer '28 retirement) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Any hard-coded apiVersion in this range in tools or sfdx-project.json templates is affected.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "Summer ’28 (retirement): Calls to these versions fail."

### platform-api-06: REST API 'latest' version alias

- **Claim:** REST API URIs can use 'latest' instead of a version number; it routes to the newest version the org supports (v68.0 in a Winter '27 org).
- **Maturity:** GA (Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Salesforce advises pinning versions for production integrations.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "Replace the version segment in a REST API URI with latest ."

### platform-api-07: CompositeApi event log types

- **Claim:** New EventLogFile event types CompositeApi and CompositeApiSubrequest expose per-request and per-subrequest detail for Composite and composite graph calls.
- **Maturity:** GA (Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** EventLogFile access normally needs Event Monitoring licence; not verified here.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "Query the EventLogFile object for the new CompositeApi and CompositeApiSubrequest event types."

### platform-api-08: GraphQL API mutations chaining

- **Claim:** GraphQL mutations can reference any field returned by an earlier operation in the same request (@{ref.Record.FieldName.value}), enabling linked record creation in one round trip.
- **Maturity:** GA (Summer '26 (API 67.0)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Article does not label beta; the CLI GraphQL command was Beta in Summer '26.
- **Source:** https://developer.salesforce.com/blogs/2026/06/the-salesforce-developers-guide-to-the-summer-26-release (vendor-blog) — "GraphQL mutations can now reference any field returned by an earlier operation in the same request"

### platform-api-09: SOAP API accepts JWT access tokens

- **Claim:** SOAP API accepts JWT-based access tokens from Salesforce OAuth flows in the sessionId header element, matching REST.
- **Maturity:** GA (Summer '26 (API 67.0)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** none found
- **Source:** https://developer.salesforce.com/blogs/2026/06/the-salesforce-developers-guide-to-the-summer-26-release (vendor-blog) — "SOAP API now accepts JWT-based access tokens from Salesforce OAuth flows in the sessionId header element"

### platform-api-10: sf api request rest/graphql GA

- **Claim:** sf CLI 'api request rest' and 'api request graphql' commands are generally available; CLI requires Node.js 22 or later.
- **Maturity:** GA (Winter '27 timeframe (CLI)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Overlaps toolkit raw API / SOQL / GraphQL passthrough commands.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "the api request rest and api request graphql commands are generally available, and Salesforce CLI now requires Node.js 22 or later."

### platform-api-11: CLI no longer prints secrets

- **Claim:** sf org display and org list --json no longer print access tokens, SFDX auth URLs or passwords (shown [REDACTED]); the SF_TEMP_SHOW_SECRETS=true workaround is removed October 28, 2026.
- **Maturity:** GA (Oct 28, 2026 workaround removal) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Tools parsing accessToken from 'sf org display --json' get 401s; need explicit secret request.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "The SF_TEMP_SHOW_SECRETS=true workaround that restores the old output goes away on October 28, 2026 ."

### platform-api-12: Salesforce Development plugin for Claude Code and hosted MCP

- **Claim:** Salesforce ships an official Claude Code plugin with skills for Apex, Flows, permission sets, tests, debug logs, SOQL, Code Analyzer and deploy, wired to Salesforce-hosted MCP servers plus an Apex/SOQL language server; specialized plugins incl. dx-org-lifecycle, dx-devops, integration.
- **Maturity:** GA (Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Post does not state GA/Beta label for the plugin itself; maturity of 'GA' is inferred from no label; confidence on label medium.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "They also write and run Apex tests, analyze debug logs, run SOQL queries, configure sharing, scan code with Code Analyzer, and validate and deploy metadata."

### platform-api-14: Metadata API Context MCP server

- **Claim:** Salesforce's Metadata API Context MCP Server is Beta and ships five granular tools; Data 360 MCP Server is Developer Preview (open-source).
- **Maturity:** Beta (Summer '26) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Beta.
- **Source:** https://developer.salesforce.com/blogs/2026/06/the-salesforce-developers-guide-to-the-summer-26-release (vendor-blog) — "Metadata API Context MCP Server (Beta) : This server now ships five granular tools instead of one."

### platform-api-15: UIBundle metadata type (Multi-Framework apps)

- **Claim:** Winter '27 Multi-Framework apps (React, Angular) are a UIBundle metadata type deployed with standard sf deploy commands; microfrontend embedding is Beta.
- **Maturity:** GA (Winter '27) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Deploy tools must understand UIBundle; GA label of UIBundle itself not explicit in post.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "Your app is a UIBundle metadata type."

### platform-api-16: aiAgentScorerDefinitions metadata

- **Claim:** Agentforce custom scorers can be deployed via Metadata API using aiAgentScorerDefinitions; requires Agentforce Scorer Beta permission set.
- **Maturity:** Beta (Summer '26) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Custom Scorers require the Agentforce Scorer Beta permission set.
- **Source:** https://developer.salesforce.com/blogs/2026/06/the-salesforce-developers-guide-to-the-summer-26-release (vendor-blog) — "deploy them via the Metadata API (using aiAgentScorerDefinitions )"

### platform-api-17: Connected App usage restriction (uninstalled apps blocked)

- **Claim:** Since early September 2025 uninstalled connected apps are inaccessible to most users; users with Approve Uninstalled Connected Apps or Use Any API Client bypass; previously authorized apps continue unless they rely on OAuth 2.0 device flow.
- **Maturity:** GA (Summer '25 / Sept 2025) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Device flow apps lose access after restriction; affects third-party CLI/extension OAuth clients.
- **Source:** https://admin.salesforce.com/blog/2025/get-ready-for-changes-to-connected-app-usage-restrictions (vendor-blog) — "uninstalled connected apps will no longer be accessible to most users. If an app isn’t installed in your org, it’s blocked."

### platform-api-18: Session ID restrictions for managed packages

- **Claim:** Secure coding guide disallows exporting session IDs to third parties and using session IDs to edit sensitive org-wide settings or create/modify connected apps, ECAs or named credentials via Metadata/Tooling API; ECAs with Local distribution required for new implementations. Allowed: CometD, REST/SOAP data calls, Metadata read.
- **Maturity:** GA (current doc (2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Applies to managed package / AppExchange policy; a browser-extension reusing sid cookie is outside package scope but same direction.
- **Source:** https://developer.salesforce.com/docs/platform/secure-coding/guide/secure-coding-considerations-sessionid.html (official-docs) — "Creating or modifying named credentials, connected apps, or external client apps via the Metadata API or Tooling API."

### platform-api-20: Connected App creation disabled by default

- **Claim:** Creating new connected apps is disabled by default in every org (Spring '26 for UI/Metadata API per snippet; Winter '27 training states every org); re-enabling requires Salesforce Support. Existing connected apps keep working; External Client Apps are the replacement.
- **Maturity:** GA (Spring '26 / Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Existing connected apps unaffected; tools that create connected apps via Metadata API (or sf org login helper apps) must use ECAs.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-identity-and-access-management-for-winter-27 (official-docs) — "Creating new connected apps is now disabled by default in every org, and reenabling requires contacting Salesforce Customer Support."

### platform-api-21: Username-password OAuth flow retirement

- **Claim:** The OAuth username-password flow for connected apps stops working February 20, 2027 and is already blocked in orgs created from Summer '26; external client apps do not support it. Replacements: web-server flow with PKCE (users), client credentials (server-to-server).
- **Maturity:** Retired (2027-02-20 (blocked in new orgs since Summer '26)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Applies to connected apps; ECA lacks flow entirely.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-identity-and-access-management-for-winter-27 (official-docs) — "The username-password flow for connected apps stops working on February 20, 2027, and is already blocked in orgs created from Summer ’26."

### platform-api-22: User-agent/hybrid flows retired; device flow restricted

- **Claim:** User-agent and hybrid user-agent OAuth flows retire February 20, 2027 (blocked in new Winter '27 orgs). Device flow is restricted from November 30, 2026 to local external client apps with a localhost callback URL.
- **Maturity:** Deprecated (2026-11-30 (device); 2027-02-20 (user-agent)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Device-flow CLI/extension logins must be local ECAs; sf CLI web-flow with PKCE is the safe path.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-identity-and-access-management-for-winter-27 (official-docs) — "The device flow is restricted from November 30, 2026, to local external client apps with a localhost callback URL."

### platform-api-23: OAuth security controls enforced

- **Claim:** PKCE required for authorization-code apps; refresh-token apps must use refresh token rotation and a 30-day idle TTL; refresh tokens can be restricted to known IP ranges. Enforced for new ECAs and connected apps.
- **Maturity:** GA (Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Applies to new apps; existing apps get access tokens revoked on lock-down per table.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-identity-and-access-management-for-winter-27 (official-docs) — "The Proof Key for Code Exchange (PKCE) extension is required for apps that use the authorization code grant type."

### platform-api-24: Spring '27 release dates

- **Claim:** Spring '27: pre-release orgs Dec 17, 2026; sandbox preview begins Jan 8, 2027 (refresh before Jan 7 6pm PT); production Jan 15, Feb 5 and Feb 20, 2027. API version not stated (69.0 unconfirmed).
- **Maturity:** Announced (Spring '27 (Jan-Feb 2027)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Published Dec 14, 2026; API version number not verified.
- **Source:** https://admin.salesforce.com/blog/2026/admin-release-countdown-get-ready-for-spring-27 (vendor-blog) — "January 15, February 5, February 20: Spring ’27 arrives!"

### platform-api-25: Agentforce metadata types AiAgentDefinition

- **Claim:** API 68.0 adds AiAgentDefinition and AiAgentDefinitionVersion, replacing the Bot/GenAiPlannerBundle/AiAuthoringBundle spread for new agents; one definition and one folder per version. Deploy/retrieve tools must handle the new structure.
- **Maturity:** GA (Winter '27 (API 68.0)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Post does not state a maturity label.
- **Source:** https://developer.salesforce.com/blogs/2026/11/agentforce-metadata-types-in-winter-27-dive-into-aiagentdefinition (vendor-blog) — "API version 68.0 introduces two new metadata types for agents: AiAgentDefinition and AiAgentDefinitionVersion ."

### platform-api-26: Salesforce hosted MCP servers GA

- **Claim:** Salesforce-hosted MCP servers reached GA (blog Apr 29 2026) for Enterprise Edition orgs and above; standard servers plus custom servers exposing flows, Apex actions and Named Query APIs; OAuth with PKCE, runs as authenticated user.
- **Maturity:** GA (April 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Enterprise Edition and above only.
- **Source:** https://developer.salesforce.com/blogs/2026/04/salesforce-hosted-mcp-servers-are-now-generally-available (vendor-blog) — "Today, Salesforce hosted MCP servers are generally available"

## Looked for and not confirmed

- Official Spring '27 API version number (69.0 assumed, not confirmed)
- Bulk API 2.0 specific 2026 changes (only a Beta query-job platform events item seen in snippet)
- Pub/Sub vs CometD: no 2026 retirement announcement found; docs still recommend Pub/Sub for new work
- API Access Control 2026-specific changes; no sid-cookie browser-session API restriction found beyond managed-package secure coding rules
- Official reference page for API versions 21.0-30.0 retirement (help/developer EOL pages returned 403 to fetch)
- Tooling API 2026 changes

## Open questions

- Search snippets and Salesforce Time blog claim login() unavailable in API 65.0+; official blog says retirement covers 31.0-64.0 only; unresolved.
- Exact GA/Beta label of the Salesforce Development plugin for Claude Code and UIBundle.
