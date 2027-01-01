# Chrome Web Store Listing

> **Store-sync status:** Updated for **v0.21.1** (48 features — the count is read from
> `generated/chrome-features.json`, never counted by hand; re-derive it each release
> instead of incrementing it). Three of those 48 ship **off by default**: Delete records
> (`record-delete`), Bulk delete from SOQL results (`soql-bulk-delete`), and Generate
> SOQL from a description (`soql-nl-generate`). v0.21.1 repairs links to
> Setup and changes nothing in the copy; v0.21.0 added the optional
> sign-in for orgs that refuse the browser session, and the production guard of the
> in-browser deploy.
> Since the last listing rewrite this
> adds the Org Health **Index view** (checks grouped under the eight AI-Readiness Index
> dimensions, with a copyable evidence pack), **Quality Results** (the last `sfdt quality` Code Analyzer run, per file, over the
> local CLI bridge) and **Deployment Status** (recent deploys, their component errors,
> read-only),
> and before it Inspect Record typed edit and clone plus the off-by-default record delete,
> on top of the surfaces already in the copy: Apex tooling (Test Runner, Code Coverage,
> Trace Flags), a **Schema Browser**, **Field Impact Analysis**, **Dependency Explorer**,
> **API Version Audit**, in-browser **Flow Scanner**, an **Org Release** badge, a
> **Command Palette**, a docked **side panel**, **SOSL** mode in the SOQL Runner, a
> right-click record inspector, the bridge tools **Org Compare / Drift Check /
> Metadata Scan**, the **Workspace Overview** home, a line-numbered
> **syntax-highlighting editor** for SOQL and Apex, **Generate query** (NL→SOQL, off
> by default), and **Bulk delete from SOQL results** (off by default).
>
> The *published extension* on the Web Store is **0.15.0** — confirmed live 2026-09-06.
> `extension.yml`'s release job uploads with `--auto-publish`.
>
> Note that is the **zip**, not this copy. The description and Privacy practices fields are
> dashboard-only and change only when a human pastes them, so the live *text* can still lag
> the code even when the zip is current. **Unverified from here:** whether the sections below
> were pasted into the CWS dashboard during the 0.15.0 upload. If they were not, the store
> still describes 0.14.0's feature set — 49 features including Quality Results and Deployment
> Status is what this file claims, and only a human looking at the dashboard can confirm the
> store says the same.
>
> **The item name is already live as "SFDT for Salesforce".** It was renamed from
> "SFDT SF Helper" in a dashboard edit and is what the store shows today. The
> store's *item title* is still a dashboard field rather than a manifest field —
> renaming it again has to be typed by hand or the store keeps the old name.
>
> **Permission justifications must be pasted into the item's Privacy practices
> tab** (not just the description) — the store rejects auto-publish until every
> permission below has a justification saved. `contextMenus` + `sidePanel` were
> the two that blocked the v0.8.0 auto-publish. The permission set is
> `storage`, `clipboardWrite`, `cookies`, `contextMenus`, `sidePanel`, `identity` plus the
> ten host permissions, verified against `wxt.config.ts`. **`identity` is new since 0.20.0**
> and needs its justification saved before the next upload.
>
> Screenshots, the store icon, and the small promo tile live alongside this file in
> `extension/store-assets/` (`store-icon-128.png`, `promo-small-440x280.png`, and the
> featured-5 `final_*` shots). Recapture is a separate human task, not this listing
> sync. CWS keeps the existing screenshots if none are uploaded.

## Dashboard field map

Everything below is ready to paste. This table says **which dashboard tab each field lives in**,
so the whole listing can be staged before the `ext-v0.15.0` zip is uploaded. Lengths were
measured from this file's own sections — the headroom column is what's left before the store
truncates or rejects.

| Field | CWS tab | Chars | Limit | Source |
|---|---|---|---|---|
| Item name | Store listing | 19 | 75 | **dashboard only — not the manifest** |
| Short description | Store listing | 119 | 132 | matches manifest `description` byte-for-byte |
| Category / Language | Store listing | — | — | dashboard only |
| Detailed description | Store listing | 6,671 | 16,000 | this file |
| Screenshots (5) | Store listing | — | 1280×800 | `store-assets/` |
| Single purpose | Privacy practices | 287 | 1,000 | this file |
| Permission justifications (8) | Privacy practices | ≤403 each | 1,000 each | this file |
| Data usage + certifications | Privacy practices | — | — | see below |
| Visibility / Regions / Pricing | Distribution | — | — | dashboard only |

**Four fields never come from the zip** and are the ones that silently keep showing stale values:
the item name, the category, the data-usage disclosures, and the distribution settings.

The **item name is already live** — CWS currently displays "SFDT for Salesforce". It remains a
dashboard-only field: a future rename still has to be retyped by hand.

## Item name
SFDT for Salesforce

## Short description (max 132 chars)
Productivity tools for Salesforce admins & developers — Flow, Setup, Object Manager, record pages, SOQL/REST/SOAP & AI.

## Category
Developer Tools (alt: Workflow & Planning)

## Language
English (United States)

## Detailed description
SFDT for Salesforce adds 48 productivity features for Salesforce admins and developers across Flow Builder, Setup, Object Manager, and record pages — now including a standalone Workspace tab that runs SOQL, Apex, and other tools in their own browser tab so they never disturb the Salesforce page you're on. Features span flow analysis, schema and dependency exploration, data tooling, SOQL/REST/SOAP exploration, anonymous Apex, Apex test running and coverage, debug-log/trace-flag and event monitoring, org health diagnostics, and optional AI assistance. Every feature can be switched off via the options page; three ship off by default (Delete records, Bulk delete from SOQL results, Generate SOQL from a description); and any feature can be remotely disabled without a Web Store re-review.

Features include:
- Setup Tabs — adds an Automation Home tab plus reorderable, groupable tabs to the Setup tab bar
- Search & Highlight — Cmd/Ctrl+Shift+F search across nodes on the Flow canvas
- Missing Description Flags — inline warnings on Flow nodes and fields without descriptions
- Flow Version Manager — side panel listing active/draft Flow versions with one-click activate or rollback
- API Name Generator — auto-generates API names from labels using configurable case style
- Scheduled Flow Explorer — list and calendar view of every scheduled Flow run in the org
- Flow List Search — fuzzy search over the Flow Definitions list
- Flow Health Check — scores the currently-open Flow against the @sfdt/flow-core rules engine
- Flow Deploy — deploy the current Flow via the local sfdt CLI bridge
- Comparison Exporter — export org-vs-org compare reports from the canvas
- AI Assistant — surface answers about the current Flow via Claude, Gemini, or OpenAI through the bridge
- SOQL Query Runner — run SOQL (REST or Tooling) or SOSL text searches with field/object autocomplete, query history and bookmarks, CSV export, query plans, and a LangGraph node generator; SOSL results are grouped per object with per-object copy and export
- Bulk delete from SOQL results — delete rows from a result set after a backup CSV download and a typed confirmation; ships off
- Generate SOQL from a description (AI) — describe a query in plain English and the SOQL lands in the editor, never in the org; ships off and needs the local CLI bridge
- Org Limits — current org limit utilization at a glance
- REST API Explorer — explore the REST API of the current org
- Subflow Caller Graph — visualize which Flows call the current Flow
- Trigger Conflicts — every active record-triggered Flow in one list by object, with timing, trigger order and Flow Builder links, plus a view of the Flows that run on the same object and event, in the order Salesforce documents, with those that have no set order flagged
- Inspect Record — view a record's complete field set (including empty and system fields) via the REST API, edit fields with the control that field deserves (picklists, dates, numbers), and clone into a form you review before anything is created
- Delete records (opt-in) — delete the inspected record after typing the object's API name; ships off, with its own feature id so it can be killed without taking the inspector with it
- Data Import Wizard — guided CSV-based data import into the org
- Bulk Field Creator — create multiple custom fields at once
- Metadata Retrieve & Deploy — retrieve and deploy metadata directly from the browser
- SOAP API Explorer — build and send SOAP API requests with a payload editor and response viewer
- Event Streaming Monitor — subscribe to and monitor platform/streaming events live
- Export Schema for Prompt — copy a dense Markdown schema for an object to the clipboard for pasting into an LLM prompt (record pages and Object Manager)
- Execute Anonymous Apex — run anonymous Apex with a reusable snippet library
- Debug Logs — list ApexLog debug logs and view raw log bodies
- Saved SOQL — bookmark and re-run SOQL queries and history
- Switch Org — discover every org you're logged into and run any tool against it (multi-org)
- Org Health — five checks (Apex coverage, inactive users, licenses, API versions, limits) run live against the org with no setup, plus twelve more (MFA coverage, security health score, Apex job failures, and more) from native sfdt audit and monitor snapshots when the local CLI bridge is running
- Show API Names — toggle inline field API names and object/18-char-Id header on record pages; copy the record Id, an Apex insert, or SOQL for the current record
- Schema Browser — searchable two-pane explorer for the org's objects, fields, and relationships (Workspace or record page)
- Field Impact Analysis — "what writes this field?": the Flows (parsed, not guessed), workflow field updates, and Apex classes/triggers that write a given field, each labelled confirmed or inferred, with open links
- Dependency Explorer — "what references this / what does this reference" across Apex, Flow, fields, pages, and LWC via MetadataComponentDependency
- Command Palette — keyboard-driven launcher to find and open any SFDT tool
- Apex Test Runner — run Apex tests asynchronously and view pass/fail results in the browser
- Apex Code Coverage — org-wide and per-class Apex coverage, worst-covered first, with the 75% deploy line flagged
- Deployment Status — recent deployments with status, timing and test results, and the component errors behind a failed deploy (read-only; never starts, cancels, or retries a deploy)
- Trace Flags — create and manage TraceFlags/DebugLevels to control Apex debug logging
- API Version Audit — the org's max API version and release, with per-type API-version histograms (Apex classes/triggers, Flows, LWC, Aura) that flag components below the supported floor and expand to name exactly which ones are behind
- Flow Scanner — score any Flow against the @sfdt/flow-core rules engine, run in-browser with no bridge required
- Org Release Badge — a Setup pill showing the org's Salesforce release and whether it's a preview instance
- Org Compare — diff two orgs' metadata and export the report (via the local CLI bridge)
- Drift Check — surface untracked metadata drift against a baseline (via the local CLI bridge)
- Metadata Scan — scan org metadata for issues (via the local CLI bridge)
- Quality Results — browse the last `sfdt quality` Code Analyzer run: per-file violations with rule id, message and engine, filterable by severity, with a deep link into Setup (via the local CLI bridge)
- Right-click "Inspect this record" — optional context-menu shortcut that opens the record inspector from any Salesforce page or record link

Privacy
- No user data is sent to any third-party service.
- No analytics, telemetry, or usage tracking is sent off your device by default.
- No advertising, no ad networks, no tracking pixels.
- No accounts. No sign-up. No PII collected.
- All network traffic is to your Salesforce org (same origin you're already authenticated to), or to localhost when you've started the sfdt CLI yourself.

Full source code: https://github.com/scoobydrew83/sfdt
Privacy policy: https://github.com/scoobydrew83/sfdt/blob/main/extension/PRIVACY.md
Third-party open source notices: https://github.com/scoobydrew83/sfdt/blob/main/THIRD_PARTY_NOTICES.md

## Single purpose
Enhance Salesforce for admins and developers with opt-in productivity features across Flow Builder, Setup, Object Manager, and record pages — including flow analysis, schema and data tooling, SOQL/REST/SOAP exploration, deploy/deactivate via a local CLI bridge, and optional AI assistance.

## Permission justifications

### storage
Saves user preferences and per-feature toggle settings to chrome.storage.local so the user can disable individual features and configure the optional local-CLI bridge connection.

### clipboardWrite
Lets the user one-click copy generated API names, compare-report data, SOQL results, the SOQL-derived LangGraph node, and the object schema produced by Export Schema for Prompt to the clipboard.

### cookies
Reads the user's existing Salesforce session cookies so the extension can authenticate Tooling API and REST calls to the user's own org(s). The Switch Org / Workspace multi-org feature reads Salesforce session cookies to list the orgs you're already logged into and target tools at the one you pick. No cookies are ever sent off-origin.

### contextMenus
Adds an optional right-click "SFDT: Inspect this record" item on the user's Salesforce pages that opens the record inspector for the record Id in the page URL or a right-clicked record link. The menu only reads the URL to locate a record Id — it reads no cookies or session data — and it appears only on Salesforce hosts. It can be turned off from Options → Features.

### sidePanel
Lets the user dock the extension's own tool panel beside the Salesforce page (a "Workspace-in-a-dock"), opened from the toolbar popup's "Open side panel" button. It reads no new data and requests no additional host access — the panel resolves the org session the same way the Workspace tab does.

### identity
Used only by the optional "Sign-in for orgs that refuse the browser session". Some Salesforce orgs let only approved apps use the API and refuse the browser session the extension normally works with. The user can then add an External Client App that an admin created in their own org and sign in through it. chrome.identity.launchWebAuthFlow opens the login page of the user's own Salesforce org and returns the answer (OAuth 2.0 authorization code with PKCE). Nothing happens until the user adds an app and clicks Sign in. The extension does not use chrome.identity.getAuthToken or getProfileUserInfo, reads no Google account data, and declares no oauth2 block. The access token stays in the background worker and in memory-only session storage, and is sent only to the org it belongs to.

### host_permissions: https://*.salesforce.com/*, https://*.salesforce-setup.com/*, https://*.my.salesforce.com/*, https://*.lightning.force.com/*
The extension only operates on Salesforce origins. Required to inject UI and call the Tooling/REST APIs of the user's logged-in org.

### host_permissions: https://*.my.salesforce.mil/*, https://*.lightning.force.mil/*, https://*.sfcrmapps.cn/*, https://*.mcas.ms/*
Extends the same Salesforce-only support to orgs served on non-standard domains: US Government Cloud (GovCloud, `.mil`), Salesforce China (`.sfcrmapps.cn`), and orgs fronted by a Microsoft Defender for Cloud Apps reverse proxy (`.mcas.ms`). Used only to resolve and call the user's own org session on those domains; no data leaves the device.

### host_permissions: http://localhost/*, http://127.0.0.1/*
Optional connection to the user's local sfdt CLI HTTP bridge (default port 7654) for Flow Deploy, Deactivate, and AI Assistant features. Disabled until the user starts the bridge themselves.

## Privacy practices — data usage & certifications

The **Privacy practices** tab is what actually blocks auto-publish, and none of it comes from
the zip. Alongside the Single purpose and the nine permission justifications above, the tab
asks for the following. Answers verified against the built manifest and the code on this ref,
not from memory:

### Are you using remote code?
**No — all code is bundled in the package.** Verified: the built manifest declares no
`content_security_policy`, no `sandbox`, no `web_accessible_resources` and no
`externally_connectable`, and there is no `<script src="http…">`, no `import()` of a URL, and
no `eval`/`new Function` anywhere in `entrypoints/`, `features/`, `ui/` or `lib/`.

### Data usage — what the item collects
Chrome's definition of *collect* is transmitting data **off the user's device to a server you
or a third party control**. On that definition the answer is **none of the listed categories**:

| Category | Answer |
|---|---|
| Personally identifiable information | No |
| Health information | No |
| Financial and payment information | No |
| Authentication information | No |
| Personal communications | No |
| Location | No |
| Web history | No |
| User activity | No |
| Website content | No |

All Salesforce traffic goes to **the user's own org** — the same origin they are already
authenticated to — or to **localhost** when they have started the sfdt CLI themselves. The access token of the optional sign-in is
sent only to the org it was issued by, like the session cookie. Session
cookies are read locally to resolve the org session and never leave the device
(`test/sid-never-leaves-worker.test.ts` enforces this with zero allowlisted exceptions).
Telemetry is off by default, local-only, and has no network egress (`test/telemetry.test.ts`,
11/11 passing on this ref).

> **One answer needs your call before you save the tab — the AI Assistant.** When a user
> explicitly enables it, Flow content is sent to Claude / Gemini / OpenAI **through the local
> CLI bridge, using an API key the user supplies and is billed for**. `PRIVACY.md`'s "Third
> parties" section states the position: the extension is a pass-through and we neither see,
> log, nor store prompts or completions. Because the developer operates no server and the
> destination is the user's own provider account, "No" to *Website content* is defensible and
> is the answer this file records. The opposing reading is that content does leave the device
> to a third party, opt-in or not. It is a disclosure decision rather than a technical one, so
> confirm it rather than pasting it unread — an under-disclosure here is the kind of thing
> that gets an item pulled after the fact, not rejected at review.

### The three certification checkboxes
All three are truthful for this item and must be ticked or the submission will not save:

- [ ] Data is not being sold to third parties, outside of approved use cases
- [ ] Data is not being used or transferred for purposes unrelated to the item's single purpose
- [ ] Data is not being used or transferred to determine creditworthiness or for lending purposes

## Screenshots — upload plan

**Specs:** 1280×800, PNG, max 5 shown as the featured set, and **slot 1 is the hero**. The featured-5 order and the rationale for it live in `store-assets/README.md` — that file is the source of truth, not duplicated here.

The featured-5 files in `store-assets/` (`final_01-workspace.png`, `final_02-field-impact.png`, `final_03-schema-browser.png`, `final_04-SOQL-Runner.png`, `final_05-side-panel.png`) are the current set. Recapturing is a separate human task against a scratch org, never a production one.

The listing can be fully pre-positioned without touching these — the store keeps the existing screenshots if none are uploaded.

## Distribution
- Visibility: Public
- Regions: All
- Pricing: Free
