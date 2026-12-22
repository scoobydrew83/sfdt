# Research: In-org Setup and admin tooling

As of 2026-12-16. 24 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### setup-admin-01: Setup with Agentforce

- **Claim:** Setup with Agentforce (AI assistant in Setup that creates objects, troubleshoots user access, answers feature questions) became Generally Available on 2026-05-26. Setup actions are non-billable and consume no Agentforce credits; requires Agentforce and Data 360 enabled (included in Salesforce Foundations).
- **Maturity:** GA (2026-05-26) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Needs Agentforce + Data 360 enabled; search snippet from admin blog cites Enterprise/Performance/Unlimited/Developer with Foundations or Agentforce 1 (not independently fetched); Help and Navigation action consumes minimal Data 360 credits.
- **Source:** https://admin.salesforce.com/blog/2026/setup-with-agentforce-is-generally-available (vendor-blog) — "Today, we’re excited to announce that Setup with Agentforce is now Generally Available (GA)."

### setup-admin-02: Web Console (Developer Console successor)

- **Claim:** Web Console, a VS Code for the Web in-org IDE with SOQL Builder, query plan, anonymous Apex, Apex tests, debug logs/trace flags, LWC editing and Org Browser, is Generally Available (announced Sep 2026) and enabled by default for admins; Developer Console is off by default but re-enableable.
- **Maturity:** GA (2026-09 (Winter '27 timeframe)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Apex read-only in production; single-org; no source control or AI (per comparison page); Developer Console still toggleable at Setup > Development > Web Console.
- **Source:** https://developer.salesforce.com/blogs/2026/09/announcing-general-availability-web-console-your-modern-in-browser-ide (vendor-blog) — "We are thrilled to announce that Web Console is now Generally Available (GA)!"

### setup-admin-03: Web Console vs Agentforce Vibes IDE

- **Claim:** Web Console is available in all orgs including Free/Starter; Agentforce Vibes IDE (VM-backed cloud VS Code with Salesforce CLI, GitHub integration, scratch orgs, AI) is limited to Professional, Enterprise, Unlimited and Developer Editions.
- **Maturity:** GA (2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Vibes IDE is cloud-only and not an in-org quick tool; legacy Code Builder reportedly ended April 14, 2026 per community dashboard warning (snippet only).
- **Source:** https://developer.salesforce.com/docs/platform/webconsole/guide/af-vs-web.html (official-docs) — "Availability | All orgs (including Free/Starter) | Professional Edition, Unlimited Edition, Enterprise Edition, and Developer Editions"

### setup-admin-04: Flow Test Mode and mock outputs

- **Claim:** Flow Test Mode (dedicated test workspace replacing the Debug button; save debug runs as reusable tests; add assertions) is labelled Beta in a first-party post dated 2026-09-29, but a third-party Aug 2026 Winter 27 preview summary calls Test Mode and Mock Outputs GA. Sources conflict.
- **Maturity:** Beta (Winter '27 (release 264)) · **Confidence:** low · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Record-triggered and autolaunched flows only per third-party summary; GA claim from https://salesforcebreak.com/2026/08/20/ultimate-guide-salesforce-flow-winter-27/ unverified against release notes.
- **Source:** https://admin.salesforce.com/blog/2026/flow-test-mode-beta-the-future-of-flow-testing (vendor-blog) — "enable the ‘Enable Flow Test Mode (Beta)’ checkbox."

### setup-admin-05: Agentforce for Flow Headless test generation

- **Claim:** Agentforce for Flow Headless can generate flow tests (success, fault, edge-case paths) and isolated test data from a command-line terminal via the prompt 'create flow tests'.
- **Maturity:** Unknown (Winter '27) · **Confidence:** low · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Maturity not stated in source; Agentforce licensing/credits likely apply (unverified).
- **Source:** https://salesforcebreak.com/2026/08/20/ultimate-guide-salesforce-flow-winter-27/ (third-party) — "you can generate comprehensive test scenarios directly from your command-line terminal without opening Flow Builder."

### setup-admin-06: Flow Version Comparison and Edit History

- **Claim:** Flow Version Comparison now has clickable element labels opening a side panel with full change details, and extends to Data 360 and Agentforce Marketing flows. A new Edit History panel shows a timeline of every save for several flow types, with restore as new version or copy to new flow.
- **Maturity:** GA (Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** Edit History applies to no-trigger autolaunched, record-triggered, scheduled-triggered and platform-event-triggered flows; screen flows not listed.
- **Source:** https://admin.salesforce.com/blog/2026/jens-top-winter-27-release-features-for-admins (vendor-blog) — "you can now open the Edit History panel and see a full timeline of every save."

### setup-admin-07: Flow Builder canvas: unused resources, grouping, API-name display

- **Claim:** Flow Builder Winter '27 adds an Unused filter in the Toolbox for orphaned resources (auto-layout), collapsible element groups, and compact element cards that show element type and API name in a hover tooltip.
- **Maturity:** GA (Winter '27) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Unused filter only in auto-layout flows.
- **Source:** https://admin.salesforce.com/blog/2026/jens-top-winter-27-release-features-for-admins (vendor-blog) — "the new Unused filter in the Flow Builder Toolbox makes it easy to surface all of those"

### setup-admin-08: Flow Builder save-time validation and debugger

- **Claim:** Winter '27 Flow Builder validates fixed-text length against target fields at save and warns on Create Records missing required fields; debugger accepts static 15/18-char record IDs and primitive collection inputs.
- **Maturity:** GA (Winter '27) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Third-party summary; none found for edition limits.
- **Source:** https://salesforcebreak.com/2026/08/20/ultimate-guide-salesforce-flow-winter-27/ (third-party) — "You can now input a static 15-character or 18-character record ID directly into the debugger panel"

### setup-admin-09: User Field History Tracking

- **Claim:** User Field History Tracking is GA and auto-enabled in Winter '27: up to 20 fields on User, with old/new values, timestamps, who changed; UI retention up to 18 months.
- **Maturity:** GA (Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Retention beyond 18 months needs other tooling; edition limits not stated.
- **Source:** https://admin.salesforce.com/blog/2026/jens-top-winter-27-release-features-for-admins (vendor-blog) — "User Field History Tracking is now Generally Available. You can track up to 20 fields on the User object"

### setup-admin-10: Field Access Summary (Object Manager)

- **Claim:** Summer '26 added Field Access Summary in Object Manager showing a field's access level across all profiles, permission sets and permission set groups; related Object Access Summary arrived in Winter '26.
- **Maturity:** GA (Summer '26) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Source written during Summer '26 preview; maturity label inferred from release inclusion, not explicit.
- **Source:** https://salesforcebreak.com/2026/05/12/field-access-permissions-changes-summer-26/ (third-party) — "a centralized view inside Object Manager that surfaces access levels for a specific field across all profiles, permission sets, and permission set groups"

### setup-admin-11: Transaction Security Policies for profile changes

- **Claim:** Summer '26 lets Transaction Security Policies generate tracking events (and optionally block) when an admin creates or modifies a profile containing critical permissions.
- **Maturity:** Unknown (Summer '26) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Transaction Security typically needs Shield/Event Monitoring licence (not confirmed in this source).
- **Source:** https://salesforcebreak.com/2026/05/12/field-access-permissions-changes-summer-26/ (third-party) — "Transaction Security Policies can now be configured to generate tracking events when an admin creates or modifies a profile that includes critical permissions."

### setup-admin-12: Scale Center edition expansion

- **Claim:** Scale Center (near real-time org performance insights, on-demand insights limited to three per week per org) is GA for all major editions including Enterprise and Professional, for production and full-copy sandboxes.
- **Maturity:** GA (2026-02) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Production and full copy sandboxes only; three on-demand insights/week/org.
- **Source:** https://admin.salesforce.com/blog/2026/empowering-admins-build-org-scalability-with-new-scale-center-features (vendor-blog) — "Scale Center is now generally available (GA) for all major editions including Enterprise Edition (EE) and Professional Edition (PE) orgs."

### setup-admin-13: API Total Usage event log retention

- **Claim:** Event Log Browser exposes API Total Usage CSVs showing every API call, but standard orgs retain Event Log Files only 24 hours, so admins must automate downloads for history.
- **Maturity:** GA (2026-03-11 (post date)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Longer retention requires Shield/Event Monitoring add-on.
- **Source:** https://admin.salesforce.com/blog/2026/stop-manually-downloading-event-logs-automate-your-api-monitoring (vendor-blog) — "Standard orgs only retain Event Log Files for 24 hours."

### setup-admin-14: Security Center Essentials

- **Claim:** Security Center Essentials is a free, no-cost org security dashboard (Health Check score vs Salesforce or custom baseline, 30-day metric retention, connected apps, installed packages, IP ranges); enabled by assigning the View Security Center Pages permission.
- **Maturity:** GA (2026-08 (post 2026-08-26)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Only 30-day retention; extended history is a higher paid Security Center tier (per search snippet, not confirmed).
- **Source:** https://admin.salesforce.com/blog/2026/security-center-essentials (vendor-blog) — "Security Center Essentials is a centralized, no-cost dashboard that provides immediate visibility into your org’s security posture."

### setup-admin-15: Security Health Review (Winter 27)

- **Claim:** A Salesforce Winter 27 blog says Security Health Review replaces the point-in-time Health Check PDF with continuous in-Setup findings, remediation and audit trail; eligibility appeared limited to a premium support tier but text was truncated.
- **Maturity:** Unknown (Winter 27) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** overlap
- **Limits:** Licence/support plan limit unconfirmed; page body not retrievable.
- **Source:** https://www.salesforce.com/blog/platform-winter-27-release/ (vendor-blog) — "replaces the point-in-time Health Check PDF with continuous, in-Setup findings, remediation, and an audit trail"

### setup-admin-16: Salesforce Optimizer retirement

- **Claim:** Salesforce Optimizer was retired in Winter 26 per a Salesforce admin blog; the suggested free replacement is Org Check from Salesforce Labs, community-built and not Salesforce-supported. Other posts give conflicting dates for non-Hyperforce orgs (Spring/Summer 26).
- **Maturity:** Retired (Winter 26) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Org Check is a free Labs/AppExchange package, no official Salesforce support; Hard Coded URL report reportedly kept on non-Hyperforce orgs (snippet).
- **Source:** https://admin.salesforce.com/blog/2025/optimizer-is-sunsetting-learn-how-to-use-org-check-kate-clicks-through-it (vendor-blog) — "with Optimizer being retired in the Winter ’26 release, it’s time to set up a new tool"

### setup-admin-17: Flow Test Mode beta timing

- **Claim:** Flow Test Mode merged debugging and testing into one workspace and was announced as Beta on 2026-09-29; saved manual tests convert to regression tests with assertions and Apex-created isolated test data.
- **Maturity:** Beta (2026-09-29) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Beta: Salesforce recommends sandbox use; enable in Process Automation Settings.
- **Source:** https://admin.salesforce.com/blog/2026/flow-test-mode-beta-the-future-of-flow-testing (vendor-blog) — "Test Mode is a new, dedicated view that replaces the Debug button, merging debugging and automated testing into a single experience"

### setup-admin-18: Agentforce for Flow (AI flow building)

- **Claim:** Agentforce for Flow (describe a flow in plain language; conversational modification) reported GA in Spring 26 for record-triggered, scheduled and screen flows; requires Data 360 and Einstein generative AI enabled.
- **Maturity:** GA (Spring 26) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** overlap
- **Limits:** Edition and credit consumption unverified; practitioner reports weakness on nested branching.
- **Source:** https://dev.to/dipojjal/agentforce-for-flow-ga-build-salesforce-flows-with-ai-2l10 (third-party) — "Agentforce for Flow GA: Build Salesforce Flows with AI"

### setup-admin-19: Field dependency lookup (Where is this used)

- **Claim:** Object Manager field page offers a one-field-at-a-time Where is this used? button listing layouts, flows, validation rules, formulas and Apex; no bulk export, so org-wide analysis still needs Tooling API MetadataComponentDependency, which has known gaps.
- **Maturity:** GA (pre-2026) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** overlap
- **Limits:** No Summer or Winter 26/27 change found; dynamic Apex references not detected.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/data-cleanup-fundamentals/clean-up-unused-fields-and-field-configuration (official-docs) — "Object Manager screen shows the Where is this used? button to help identify metadata dependencies for field deprecation analysis."

### setup-admin-20: Permission visibility features

- **Claim:** User Access Policies went GA in Winter 25 (up to 200 active policies, ordered); User Access Summary shows a user permissions/groups/queues; Object Access Summary (Winter 26) lists profiles, permission sets and groups granting object access.
- **Maturity:** GA (Winter 25 / Winter 26) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** overlap
- **Limits:** Snippet only; edition limits not found.
- **Source:** https://trailhead.salesforce.com/es-MX/content/learn/modules/salesforce-architect-certification-maintenance-winter-25/learn-whats-new-with-access-control-for-winter-25 (official-docs) — "This feature is now generally available and includes enhancements."

### setup-admin-21: Flow Trigger Explorer

- **Claim:** Flow Trigger Explorer lists and reorders record-triggered flows (and orchestrations) per object and trigger, grouped by before-save, after-save, async and scheduled path.
- **Maturity:** GA (pre-2026) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** overlap
- **Limits:** No 2026 change found.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/record-triggered-flows/meet-flow-trigger-explorer (official-docs) — "Flows are grouped by when they run: before the record is saved, after the record is saved, asynchronously, or on a scheduled path."

### setup-admin-22: Setup Audit Trail retention

- **Claim:** Setup Audit Trail covers at least the last 180 days with CSV download; no Summer or Winter 26/27 change in retention or export found.
- **Maturity:** GA (pre-2026) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** new-opportunity
- **Limits:** Longer retention requires external export; UI shows limited recent entries.
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api.meta/api/sforce_api_objects_setupaudittrail.htm (official-docs) — "changes for at least the last 180 days"

### setup-admin-23: Legacy API version usage detection

- **Claim:** API versions 7-20 retired Summer 22 and 21-30 retired Summer 25 (410 GONE); Salesforce says to use API Total Usage event type to find calls on old versions; free 1-day retention for Developer, Enterprise, Unlimited, Performance editions.
- **Maturity:** Retired (Summer 25) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** breaking-change
- **Limits:** Longer retention needs Shield or Event Monitoring add-on.
- **Source:** https://developer.salesforce.com/docs/platform/object-reference/references/eventlogfile-supported-event-types/object-eventlogfile-apitotalusage.html (official-docs) — "to identify requests made from old or unsupported API versions, use the API Total Usage event type"

### setup-admin-24: Legacy Code Builder end of support

- **Claim:** A Code Builder dashboard warning reportedly said legacy Code Builder support ends April 14, 2026, directing users to Agentforce Vibes IDE; a Salesforce-affiliated post says Web Console is intended to replace Developer Console quick query/debug/edit tasks.
- **Maturity:** Retired (2026-04-14) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** breaking-change
- **Limits:** Community post, not official notice.
- **Source:** https://trailhead.salesforce.com/trailblazer-community/feed/0D5KX00000mn8P90AI (third-party) — "legacy Code Builder support ends April 14, 2026"

## Looked for and not confirmed

- Official help.salesforce.com Winter 27 release-notes pages (JS-rendered, not fetched; relied on admin blog and third-party summaries)
- Flow usage/error monitoring dashboard official GA announcement (only Element Error Rate column per third-party snippet)
- Schema Builder 2026 changes
- Official eligibility/licence for Security Health Review
- New Data Import tooling beyond Data Import Wizard/Data Loader
- Event Monitoring Summer/Winter 27 changes
- Agentforce Vibes IDE GA/maturity statement

## Open questions

- Is Flow Test Mode GA or Beta in production Winter 27? Sources conflict.
- Does Setup with Agentforce expose any API or MCP surface usable by external toolkits?
- Final Optimizer retirement date for non-Hyperforce orgs.
