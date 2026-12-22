# Research: Browser extension platform and session security

As of 2026-12-16. 20 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### browser-ext-01: Salesforce Inspector Reloaded current version

- **Claim:** Salesforce Inspector Reloaded master manifest is version 2.0.3 (version_name 2.0), Manifest V3 (action key), permissions cookies and storage, host permissions on Salesforce domains.
- **Maturity:** CommunityOSS (2.0 / 2.0.3) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** MIT-style community OSS; release dates not shown in file
- **Source:** https://raw.githubusercontent.com/tprouvot/Salesforce-Inspector-reloaded/master/addon/manifest.json (source-code) — ""version": "2.0.3", "version_name": "2.0""

### browser-ext-02: Inspector Reloaded authentication

- **Claim:** Inspector Reloaded reuses the browser Salesforce session access token (read via cookies permission); for orgs with API Access Control enabled it uses a generated OAuth token, requiring a user-created Connected/External Client App.
- **Maturity:** CommunityOSS (2.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Session reuse fails in orgs with API Access Control; none other found
- **Source:** https://raw.githubusercontent.com/tprouvot/Salesforce-Inspector-reloaded/master/README.md (source-code) — "you must complete these steps to use the extension in orgs where "API Access Control" is enabled"

### browser-ext-03: Inspector OAuth PKCE and External Client App

- **Claim:** Version 2.0 changelog adds OAuth 2.0 Web Server Flow with PKCE for orgs with API Access Control, and revised docs for External Client Apps citing Connected App deprecation.
- **Maturity:** CommunityOSS (2.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/tprouvot/Salesforce-Inspector-reloaded/master/CHANGES.md (changelog) — "Implement OAuth 2.0 Web Server Flow with Proof Key for Code Exchange (PKCE) for orgs with API Access Control enabled"

### browser-ext-04: Inspector Reloaded feature set

- **Claim:** Inspector Reloaded 2.0 includes REST Explorer, Dependencies Explorer, Field Creator, Flow Scanner (Lightning Flow Scanner rules), Debug Logs Viewer, Event Monitor, Metadata retrieve/deploy, API Statistics, multi-tab SOQL/SOSL export, data import.
- **Maturity:** CommunityOSS (2.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Runs in browser only; no CI/headless use
- **Source:** https://raw.githubusercontent.com/tprouvot/Salesforce-Inspector-reloaded/master/README.md (source-code) — "Flow Scanner: Analyze Salesforce Flows for best practices, errors, and potential issues with comprehensive rule checking"

### browser-ext-05: Inspector Agentforce AI features

- **Claim:** Inspector Reloaded integrates Agentforce for SOQL generation from natural language, flow description, formula-field helper and debug log explanation, so AI assist depends on the org's Agentforce.
- **Maturity:** CommunityOSS (1.27-2.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Requires Agentforce-enabled org
- **Source:** https://raw.githubusercontent.com/tprouvot/Salesforce-Inspector-reloaded/master/CHANGES.md (changelog) — "Add Agentforce integration to generate SOQL queries in Data Export"

### browser-ext-06: Inspector Winter '27 compatibility

- **Claim:** Inspector 2.0 changelog lists a fix for missing record details in the Winter '27 release, indicating Salesforce UI changes in Winter '27 break DOM-dependent extension features.
- **Maturity:** CommunityOSS (2.0 (Winter '27)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/tprouvot/Salesforce-Inspector-reloaded/master/CHANGES.md (changelog) — "Fix missing record details in the Winter '27 release"

### browser-ext-07: Inspector Firefox and Edge support

- **Claim:** Inspector Reloaded is published on Chrome Web Store, Firefox Add-ons and Edge Add-ons, with a separate manifest-firefox.json.
- **Maturity:** CommunityOSS (n/a) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/tprouvot/Salesforce-Inspector-reloaded/master/README.md (source-code) — "Chrome and Firefox extension to add a metadata layout on top of the standard Salesforce UI"

### browser-ext-08: Chrome MV2 removal

- **Claim:** Chrome MV2 is gone: disabled on all channels 24 Jul 2025, removed in Chrome 139, and all remaining MV2 extensions removed from the Chrome Web Store on 31 Aug 2026. MV3 is mandatory for any Chrome extension.
- **Maturity:** Retired (2025-07-24 / 2026-08-31) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Summary via page fetch tool; Chrome only
- **Source:** https://developer.chrome.com/docs/extensions/develop/migrate/mv2-deprecation-timeline (official-docs) — "All remaining Manifest V2 extensions have been removed from the Chrome Web Store"

### browser-ext-09: sidePanel API

- **Claim:** chrome.sidePanel is MV3-only, Chrome 114+; open() needs user gesture (116+), close() 141+, getLayout() 140+, onOpened 141+, onClosed 142+; browser.* namespace since Chrome 148.
- **Maturity:** GA (Chrome 114) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Chrome/Chromium; Firefox uses sidebar_action instead (not verified here)
- **Source:** https://developer.chrome.com/docs/extensions/reference/api/sidePanel (official-docs) — "Chrome 114+"

### browser-ext-10: userScripts API

- **Claim:** chrome.userScripts requires Chrome 120+, the userScripts permission and host permissions; since Chrome 138 users must enable a per-extension Allow User Scripts toggle (earlier: Developer mode).
- **Maturity:** GA (Chrome 120; toggle Chrome 138) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** User-facing toggle needed; unusable for silent user-script injection
- **Source:** https://developer.chrome.com/docs/extensions/reference/api/userScripts (official-docs) — "Allow User Scripts"

### browser-ext-11: Partitioned cookies in chrome.cookies

- **Claim:** chrome.cookies methods act on unpartitioned cookies by default; partitioned cookies need partitionKey (Chrome 119+, hasCrossSiteAncestor 130+, getPartitionKey 132+). Reading the Salesforce sid first-party cookie is unaffected; host permissions plus cookies permission still required.
- **Maturity:** GA (Chrome 119) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Inference that sid is first-party/unpartitioned is mine, not stated on page
- **Source:** https://developer.chrome.com/docs/extensions/reference/api/cookies (official-docs) — "By default, all API methods operate on unpartitioned cookies."

### browser-ext-12: Chrome Web Store remote hosted code policy

- **Claim:** MV3 extensions must be self-contained: no remote scripts, eval of fetched strings, or interpreters for remote commands; remote data/config allowed if logic is in the package. Debugger and userScripts APIs are exempt.
- **Maturity:** GA (MV3 policy) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Page has no AI/LLM-specific guidance; LLM-generated code fetched at runtime cannot be executed
- **Source:** https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements (official-docs) — "any external resources they load may contain data but no logic"

### browser-ext-13: Chrome Web Store policy update 2026

- **Claim:** Policy update published 1 Jul 2026, enforced from 1 Aug 2026: collected user data must be strictly necessary to the single purpose, all data collection prominently disclosed, and extensions circumventing AI-service guardrails are prohibited.
- **Maturity:** GA (2026-08-01) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Applies to store distribution; sideloaded extensions unaffected
- **Source:** https://developer.chrome.com/blog/cws-policy-updates-2026 (vendor-blog) — "Any user data collected by an extension must now be strictly necessary to the extensions disclosed single purpose"

### browser-ext-14: Connected App creation disabled by default

- **Claim:** Winter 27 Trailhead unit states new connected app creation is disabled by default in all orgs (re-enable via Support); existing connected apps keep working; external client apps are the recommended replacement.
- **Maturity:** GA (Winter 27 (Spring 26 restriction per search)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Fetched through summarising tool, quote reconstructed from summary; Trailhead not release notes
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-identity-and-access-management-for-winter-27 (vendor-blog) — "external client apps"

### browser-ext-15: Device flow restriction

- **Claim:** OAuth device flow is restricted from 30 Nov 2026 to local external client apps with a localhost callback URL (Winter 27); affects CLI-style device login patterns.
- **Maturity:** GA (2026-11-30) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Summary-tool extraction; third-party blog claimed full removal, conflicting
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-identity-and-access-management-for-winter-27 (vendor-blog) — "The device flow is restricted from November 30, 2026"

### browser-ext-16: Uninstalled connected apps blocked

- **Claim:** Since Sept 2025 uninstalled connected apps are blocked for most users; permissions Approve Uninstalled Connected Apps (Summer 25) and Use Any API Client bypass; error OAUTH_APP_ACCESS_BLOCKED. Affects OAuth tools using shared connected apps.
- **Maturity:** GA (2025-09) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** breaking-change
- **Limits:** Page returned 403; claim from search summary only
- **Source:** https://admin.salesforce.com/blog/2025/get-ready-for-changes-to-connected-app-usage-restrictions (vendor-blog) — "uninstalled connected apps will no longer be accessible"

### browser-ext-17: API Access Control and session reuse

- **Claim:** With API Access Control enabled, session-cookie-based tools are blocked unless an approved connected app pre-authorizes the user; Inspector Reloaded works around it via its own OAuth flow.
- **Maturity:** GA (n/a) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Salesforce official page on sid blocking not retrieved (docs 403)
- **Source:** https://github.com/tprouvot/Salesforce-Inspector-reloaded/wiki/How-to (third-party) — "when API Access Control is enabled, it uses a token generated through the connected app flow"

### browser-ext-18: Salesforce secure coding guidance on session IDs

- **Claim:** Salesforce secure coding guide has a page on session ID security considerations; direct fetch returned 403 so its specifics (sid in APIs) were not read.
- **Maturity:** Unknown (n/a) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** none
- **Limits:** Not fetched
- **Source:** https://developer.salesforce.com/docs/platform/secure-coding/guide/secure-coding-considerations-sessionid.html (official-docs)

### browser-ext-19: Other OSS Salesforce extensions

- **Claim:** Other Inspector forks exist: Salesforce Inspector Advanced (adds Apex runner) and original sorenkrabbe repo; AskVijAI Force Inspector is a rebrand of Reloaded under MIT.
- **Maturity:** CommunityOSS (n/a) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** overlap
- **Limits:** Activity levels unverified
- **Source:** https://dufoli.github.io/Salesforce-Inspector-Advanced (third-party) — "Salesforce inspector advanced"

### browser-ext-20: Official Salesforce browser extension

- **Claim:** Salesforce publishes a Sales Cloud Everywhere Chrome extension (sales to-dos, alerts, record updates); no official admin/developer extension found. Agentforce-named Chrome extensions found are third-party.
- **Maturity:** GA (n/a) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** none
- **Limits:** Sales-user tool, not admin/dev; release date unknown
- **Source:** https://trailhead.salesforce.com/es/content/learn/modules/sales-cloud-everywhere-for-sales-teams/learn-about-sales-cloud-everywhere (vendor-blog) — "Sales Cloud Everywhere Chrome browser extension"

## Looked for and not confirmed

- Official Salesforce page stating sid cookie restrictions for API Access Control (docs 403)
- Firefox MV3 differences from MDN (404 on both URLs)
- Date of Inspector Reloaded 2.0 release
- Chrome Web Store listing details for Inspector (not fetched)

## Open questions

- Does API Access Control block raw sid bearer calls from extensions in Winter 27 as per official docs?
- Does Salesforce plan HttpOnly or binding for sid cookies?
