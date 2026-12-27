# 0027. How the entry points of the extension divide the work

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The extension has a background worker, a content script on Salesforce pages, and four pages of its own: popup, options, side panel and
Workspace tab. Session cookies, features and settings must not be handled twice or in the wrong place.

## Decision

**The worker is the only part that touches credentials**

- The worker reads the `sid` cookie, adds it to the request and returns only the text of the answer. No action returns a session id.
  `getSidForUrls` did and had no caller left. It was removed (sfdt-private#21), because a second bug would have turned it into a
  way to steal sessions. Do not add it back.
- The cache of resolved sessions is in `chrome.storage.session`: only in memory and not visible to content scripts. It holds the
  API address and the org id, never the session id.
- The ping to the local bridge runs in the worker, because Chrome blocks requests from an HTTPS page to HTTP on localhost, also
  with host permissions.
- Keyboard commands are declared in the manifest and handled in the worker, so they work before the content script has settled.

**The features run unchanged on every surface**

- The Workspace tab and the side panel share `ui/workspace-host.ts`. It gives each feature a window object whose location is the
  chosen org. The entry points add only what differs: where the org comes from and what a switch does.
- The side panel binds to the org of the active tab and follows it. Following resets the open tools. The panel reads the settings
  once, because a new render would close the open tools too.
- Following uses the `sidePanel` permission and the host permissions. The broad `tabs` permission is not needed.
- A content script keeps a reference to a feature when another feature opens it: Schema Browser, SOQL Runner, Field Impact, Export
  for Prompt, Record Inspector and Dependency Explorer. Field Impact is one surface with two entry points.
- Org Health and Apex Coverage ask the org directly. The bridge version of Org Health shows the snapshots of the CLI.
- The API version of the org is read once per page. Calls made earlier use the base version, which every org serves.

**Capabilities that delete or send data are off**

- Record delete, bulk delete and query generation are registered as features without a menu entry, so that each has a toggle and a
  kill switch. Their controls appear only when the user switches them on.

**The options page and the popup**

- Shared looks come from `lib/ui-styles.ts`. The pages hold layout only.
- The options page imports every feature before it loads the settings, so that each feature has registered its settings.
- The options page has two columns, long lists on the left, and a save bar that stays visible.
- The popup asks the worker for the session and the bridge status and never reads the cookie.

## Consequences

- The setting for the default surface affects only the popup. Features on a page still open as a modal.
- A comment inside a style string becomes part of the page, and `test/error-render-newlines.test.ts` can read it as an error text.

## Governs

- `extension/entrypoints/background.ts`
- `extension/entrypoints/content.ts`
- `extension/entrypoints/app/main.ts`
- `extension/entrypoints/sidepanel/main.ts`
- `extension/entrypoints/popup/main.ts`
- `extension/entrypoints/options/main.ts`
