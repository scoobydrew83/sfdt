# @sfdt/extension — SFDT for Salesforce

A Chrome extension that augments Salesforce Flow Builder and Setup with productivity features for admins and developers. Works standalone; an optional local bridge to the [`@sfdt/cli`](../README.md) unlocks deploy, deactivate, quality scoring, and AI-powered analysis directly from the canvas.

This is one of three workspaces in the [`sfdt` monorepo](../README.md):
- **`@sfdt/cli`** — the npm CLI that owns deployment, testing, release management.
- **`@sfdt/extension`** — *this package*: the Chrome extension.
- **`@sfdt/flow-core`** — shared TypeScript library used by both the extension and the CLI.

---

## Workspace tab

Click the ⚡ side button on any Salesforce page and choose **Open Workspace ↗** to launch a
standalone full-page tab (`chrome-extension://…/app.html`). The Workspace hosts the extension's
tools — SOQL first — in their own browser tab, so opening a query runner or executing Apex never
disturbs the Salesforce page you were on, and closing a tool's modal no longer loses your place.

- **Org targeting** — the Workspace opens against the org you launched it from. With no org in the
  URL it falls back to your last-used org, then to an **org picker** listing every Salesforce org
  you're currently logged in to (detected from session cookies).
- **Switch org** — the top bar's *Switch org* button reloads the Workspace against another logged-in
  org, cleanly rebuilding every tool's session.

The Workspace works without a content script on the page — features run against a *synthetic*
window that reports the chosen org's URL, so the existing tools run unchanged.

---

## Features

Every feature is opt-in (toggle it off in the options page), and any feature can be remotely
disabled without a Web Store re-review via `sfdt feature-flags disable <id>`. Three features ship
**switched off** and are not built at all until you tick their row — `record-delete` and
`soql-bulk-delete`, because they delete records, and `soql-nl-generate`, because it moves org
schema out of the browser. The options page badges all three *Off by default*; `enabledByDefault`
in the catalog below is what actually decides, so read it there rather than trusting this
sentence.

**The authoritative list — every feature id, its display name, the Salesforce contexts it runs
in, and whether it needs the bridge — is [`generated/chrome-features.json`](../generated/chrome-features.json).**
That file is generated from `lib/feature-manifests.json` by `npm run generate:catalogs`, and it
is what the docs site and the skills pack consume, so it cannot disagree with what actually
ships. This README deliberately does **not** restate it. A hand-copied feature table and a
hand-incremented count are precisely the things that drift between releases: until 0.11.0 this
section carried both, and by then the count was wrong and several shipped features were missing
from the table. A number that has to be updated by hand is wrong again by the next release, so
there is no number here. `generated/` is never hand-edited (root [`CLAUDE.md`](../CLAUDE.md),
invariant #2); regenerate it with `npm run generate:catalogs` and commit the diff instead.

For a reader-friendly view of the same list, open the extension's **options page** — it is
registry-driven, so every shipped feature appears there with its toggle and settings.

What those features cover, described in categories that outlive any individual feature:

- **Navigation and workspace** — Setup tab customisation and grouping, a keyboard-driven command
  palette, multi-org switching, and the standalone Workspace tab / docked side panel above.
- **Flow tooling** — inline missing-description flags and health scoring on the canvas, search
  across canvas nodes, Flow version management, a scheduled-Flow view, one
  cross-object list of triggered Flows with the ones that share a trigger and their trigger order,
  subflow graphs, and API-name generation from labels.
- **Schema and dependency exploration** — browsing objects, fields and relationships; tracing
  what references a component; tracing what *writes* a given field; and exporting a dense
  Markdown schema for an LLM prompt.
- **Query and API consoles** — SOQL and SOSL with autocomplete, history, bookmarks and CSV
  export, plus REST and SOAP explorers against the org you are already authenticated to. Two
  opt-in additions hang off a SOQL result set, both off by default per the note above: describing
  a query in plain English and having the SOQL written into the editor — never executed — and a
  guarded bulk delete that hands your browser a backup CSV and takes a typed confirmation before
  anything reaches the org.
- **Apex, logs and events** — anonymous Apex execution, asynchronous test runs, code coverage,
  debug-log retrieval and profiling, trace-flag / debug-level management, and live
  platform-event monitoring.
- **Record and data tooling** — full record inspection (including from a right-click), inline
  field API names on record pages, guided CSV import, bulk custom-field creation, and metadata
  retrieve / deploy. In an org that is not a sandbox the deploy starts as a validation (Check
  Only) with `RunLocalTests`, and a deploy that changes the org asks you to type the org's name.
- **Org diagnostics** — governor-limit pressure, per-type API-version audits, live org-health
  checks, and the org's release information.
- **Bridge-backed tools** — deploy, deactivate, org compare, drift check, metadata scan and AI
  analysis, which need the local `@sfdt/cli` bridge described below.

Adding the next feature is a one-file change — see the existing modules in
[`extension/features/`](./features/) and the registry in
[`extension/lib/feature-registry.ts`](./lib/feature-registry.ts). A new feature must also be
declared in `lib/feature-manifests.json` (parity-tested) so it reaches the catalog above.
Keeping this README, [`PRIVACY.md`](./PRIVACY.md), the store listing and the screenshots honest
against what shipped is the release doc-staleness sweep's job — see
[`RELEASING.md`](../RELEASING.md) §5, "Chrome extension".

---

## Installation

### From source (during development)

```bash
# From the repo root:
npm install
npm run build:ext      # builds flow-core + extension
# Load extension/.output/chrome-mv3 as an unpacked extension in chrome://extensions
```

### From the Chrome Web Store

The extension is published to the Chrome Web Store as **SFDT for Salesforce**. (The store item
was previously titled "SFDT SF Helper"; see [`listing.md`](./listing.md) for the store copy.)

Publishing is automated rather than manual: merging an `extension/package.json` version bump to
`main` makes [`.github/workflows/extension.yml`](../.github/workflows/extension.yml) tag
`ext-vX.Y.Z`, attach the built zip to a GitHub Release, and upload to the Web Store with
`--auto-publish`. **Store review takes days**, so the version live on the store can lag this
repo — [`CHANGELOG.md`](./CHANGELOG.md) is the source of truth for what a given version
contains.

---

## Bridge — connecting to a local sfdt CLI

The extension can run completely standalone. To unlock deploy/deactivate/quality/AI features, install the sister CLI and start the local server:

```bash
npm install -g @sfdt/cli
cd your-salesforce-project
sfdt init        # one-time .sfdt/ setup
sfdt ui          # starts http://localhost:7654 + the bridge
```

In the extension's options page, paste the bridge token from `~/.sfdt/bridge-token` and click **Test connection**.

The bridge speaks a versioned wire protocol (`packages/flow-core/src/bridge-contract.ts`). The extension warns on minor mismatches and refuses to send requests on major mismatches.

**Deploy, Activate and Deactivate act on one org only.** The bridge runs against the org the sfdt project points at (`defaultOrg` in `.sfdt/config.json`), which need not be the org open in your browser. The extension sends the id of the org in the current tab with each of these requests, and sfdt refuses the request when its target org is a different org: nothing is deployed or changed, and the message names the target alias and both org ids. To act on the org in the browser, set `defaultOrg` to it and restart `sfdt ui`. This needs `@sfdt/cli` with bridge protocol 1.5 or later; with an older CLI the extension sends none of these requests and asks you to update. The extension asks the bridge for its protocol version on the same address just before each of these requests. Deactivating a flow from Trigger Conflicts asks for confirmation first.

### Removing an old native messaging host

`sfdt ui` is the only connection. Older versions of the CLI could also install a native messaging host. It is gone from
the CLI and the extension no longer looks for one. To remove one you installed:

```bash
sfdt extension status           # which browsers still have it
sfdt extension uninstall-host
```

---

## Sign-in for orgs that refuse the browser session

The extension works with the Salesforce session of your browser. An org can refuse that session for API calls. The usual
cause is **API Access Control**, where an admin lets only approved apps use the API. Every tool then fails with
`INVALID_SESSION_ID`, although you are logged in.

For such an org the extension can sign in through an External Client App that an admin creates in that org. It is off until
you add an app. The browser session stays first: the sign-in is used only when Salesforce refuses the session, or when the
browser has no session for the org.

### Set it up, once for each org

Steps 2 to 6 need an admin of the org.

1. Open the options of the extension and find **Sign-in for orgs that refuse the browser session**. Click **Copy** next to
   the callback URL. It looks like `https://<extension id>.chromiumapp.org/oauth2`.
2. In Salesforce Setup, type `External Client App Manager` into Quick Find and open it. Click **New External Client App**.
3. Enter a name and a contact email. Leave **Distribution State** on **Local**.
4. Open **API (Enable OAuth Settings)** and tick **Enable OAuth**. Paste the callback URL into **Callback URL**. Select the
   scope **Manage user data via APIs (api)** and no other scope.
5. Tick **Require Proof Key for Code Exchange (PKCE) extension for Supported Authorization Flows**. Untick **Require secret
   for Web Server Flow**. Create the app.
6. In the app, open **Settings**, then **OAuth Settings**, then **Consumer Key and Secret**, and copy the **Consumer Key**.
   Salesforce may ask for a verification code first. Do not copy the secret: the extension never asks for it.
7. In the options of the extension, enter the My Domain host of the org, for example `mycompany.my.salesforce.com`, and
   paste the consumer key. Click **Add app**, then **Sign in**. A window of Chrome shows the login page of your org. Log in
   and allow access.

The options then show who is signed in. Salesforce says that a new app can take up to 30 minutes before it accepts a
sign-in. In the **Policies** of the app an admin can limit who may use it. In an org with API Access Control the admin also
has to allow this app for its users, like any other approved app.

The names in steps 2 to 6 are those of Salesforce Help for External Client Apps in Winter '27 (API 68.0). They can differ
in another release.

### What it does and what it keeps

- The token is kept in the memory of the browser only (`chrome.storage.session`) and is not written to disk. Closing the
  browser ends the sign-in; click **Sign in** again. While the browser is logged in to the org, that needs no input.
- Only the background worker of the extension reads the token and sends it, and it gives it to no page. That is how the
  extension is written, not a wall of Chrome: Chrome keeps this store from web pages and from the part of the extension
  that runs inside a Salesforce page, but the extension's own pages (options, popup, Workspace, side panel) could read
  it. None of them does.
- The host and the consumer key of an app are in the ordinary settings store of the extension. The part of the extension
  that runs inside a Salesforce page can write that store, so it could change them. It never gets the token.
- The extension asks for the scope `api` only, for no refresh token and for no consumer secret.
- A token that has expired is renewed without a window, as long as the browser is logged in to the org as the same user.
  Otherwise the error says to sign in again.
- Signing in again, and a renewal, revoke the token they replace.
- **Sign out** revokes the token at Salesforce and removes it from the browser. **Remove** signs out and forgets the app;
  saving another consumer key for the org signs out as well. Saving the consumer key that is already there changes
  nothing. If the token cannot be removed from the browser, the options say so, and the token stays until that works or
  the browser is closed; **Remove** then keeps the app, so that you can click it again. If Salesforce does not confirm the
  revoke, the options say that too. Salesforce's answer for a token that had already ended counts as revoked.
- **Sign out**, **Remove** and saving another consumer key cancel a sign-in or a renewal that is still running: the
  options say that it was cancelled and why. From then on no request is sent with the token; a request that had already
  left with it is answered as usual. An event stream that was opened with the token sends nothing more and says that
  its sign-in has ended; subscribe again after you have signed in.
- The sign-in serves every tool in the same way, also the deploy and the retrieve in **Metadata Retrieve & Deploy** and the
  event stream of **Event Monitor**.
- Calls run as the user who signed in. The options show the name.
- It is not offered for orgs behind Microsoft Defender for Cloud Apps (`.mcas.ms`).

The decision and its limits are in `docs/adr/0046-extension-sign-in-through-an-external-client-app.md`.

---

## Kill-switch (no Web Store re-review needed)

Any feature can be disabled remotely. The extension reads `<project>/.sfdt/feature-flags.json` on every bridge ping; the entry there overrides the user's per-feature toggle.

```bash
sfdt feature-flags disable canvas-search   # turn off
sfdt feature-flags list                    # what's currently disabled
sfdt feature-flags enable canvas-search    # turn back on
sfdt feature-flags clear                   # re-enable everything
```

**Merged tools.** Flow Trigger Explorer Enhancer (`flow-trigger-explorer-enhancer`) is now the "All triggered flows"
view of Trigger Conflicts (`trigger-conflicts`). For one minor release the old id still counts, in the kill-switch
file and in saved options. When the two ids disagree, off wins: Trigger Conflicts is off if either id is switched off.
Saving the options page gives a saved old id the value you chose. In the kill-switch file, remove both ids to bring the tool back.

---

## Telemetry

**Opt-in. Local-only. No network egress.**

When you toggle "Enable local telemetry" in the options page, the extension counts feature activations / errors / remote-disables in `chrome.storage.local`. Counts roll over each calendar month and are capped at 500 distinct feature ids. Nothing leaves the browser profile.

When the bridge is reachable AND telemetry is enabled, opening the options page pushes a snapshot to `<project>/.sfdt/telemetry-snapshot.json` so the CLI can render it:

```bash
sfdt extension stats          # top features by activation count
sfdt extension stats --json   # for scripts
```

See [PRIVACY.md](./PRIVACY.md) for the full data-handling policy.

---

## Diagnostics

Something not working? Run the bundled doctor:

```bash
sfdt doctor --extension
```

Checks the bridge, the kill-switch file, and the telemetry snapshot.

---

## Development

```bash
# From the repo root:
npm run test:extension     # vitest in the extension workspace
npm run build:ext          # WXT build
npm run package:ext        # build + zip for Web Store submission
```

The extension is structured around a small **feature registry** ([`lib/feature-registry.ts`](./lib/feature-registry.ts)). Each feature declares its contexts (which Salesforce pages it runs on) and optional Zod settings schema on a `manifest` block. The options page is registry-driven — adding a feature with a settings schema makes its controls appear automatically.

Architecture overview lives in the root [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

## Acknowledgements

Several Flow features in this extension are derived from [SF Flow Utility Toolkit](https://github.com/ThisIsMarkJones/SF-Flow-Utility-Toolkit) by Mark Jones (MIT). See [../THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) for the notice and the list of derived files.

The colour palette takes values from the [Salesforce Lightning Design System](https://github.com/salesforce-ux/design-system). It uses values only, no SLDS code or assets. The extension is designed to sit beside [Salesforce Inspector Reloaded](https://github.com/tprouvot/Salesforce-Inspector-reloaded), not replace it. [Org Check](https://github.com/SalesforceLabs/OrgCheck) is the free in-org benchmark for the Org Health panel. No code from either project is used.

---

## License

Apache-2.0 — see [../LICENSE](../LICENSE).
