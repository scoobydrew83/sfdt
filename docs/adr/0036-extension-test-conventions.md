# 0036. Conventions of the extension tests

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The extension is tested in happy-dom, without Chrome and without an org. This decides what a test can prove and where it needs help.

## Decision

**Catalogs and rules**

- `lib/feature-manifests.json` matches the feature factories one to one. Regenerate it with
  `SFDT_WRITE_MANIFESTS=1 npx vitest run test/feature-manifests.test.ts`. Features that ship switched off are an explicit list:
  bulk delete, SOQL generation and record delete. A stored choice always wins over the manifest, in both directions.
- `listing.md` names every shipped feature. A title that differs is a product decision and gets an alias.
- No feature talks to an AI provider. The test reads two AI features for network calls and all files for provider
  hosts. This is a check of source, not a barrier: the manifest has no content policy, so a fetch to a willing host would work.
- No file next to a page touches the session id. There are no exceptions.
- The sheet: every selector starts with `.sfdt-`; colors go through tokens; a fill token is never a text color; a page sheet does not
  redefine a component; a migrated file does not style by hand; every text field declares its color; `className` is not
  assigned twice in a row. Comments are removed before a check, so it does not report its own explanation.
- The options page is checked by its source and the shared sheet, not by starting it.
- `npm run audit:ui` is a report and stops nothing. `mockups/` is never shipped; start it with `npx vite mockups`.

**Stand-ins**

- `bridge-emulator.ts` judges the protocol version by itself. A request that changes an org runs only on a bridge that checks
  the org, protocol 1.5 or later. This is tested over all pairs of transport and version. Another version is derived from our own.
- The message bus plays the worker and never returns a session id. The time limits in the client tests are written out, so
  changing one is a decision. A write that times out has an unknown result and never reads as failed.
- happy-dom differs from Chrome: it keeps focus on a disabled button, follows download links, applies `*` rules inside a shadow root,
  blocks changing the origin and has no receiver check on `fetch` or `window`. Tests simulate the Chrome side by hand. Other hosts are passed
  in as a window object. Isolation is asserted by structure, not by computed style.
- Defaults that only appear with real data, such as the clock and API versions, are pinned.
- The log parser test builds a log of 5 MB at run time and allows two seconds.

**What the tests insist on**

- A destructive path is tested first by what it refuses: no backup, no typed confirmation, no deletion. The backup is checked for
  its content, since the browser does not tell us whether a download was saved. A stopped run reads as stopped.
- Generated SOQL is never run, and no record value reaches the prompt. The request of the user is taken out by position.
  Without the heading the whole prompt is scanned; a needless refusal is better than a silent leak.
- An answer that arrives after the user left is dropped. Each clause of that check has its own case.
- Text of the org and our advice are separate nodes. A split at line breaks would mark lines of the org as ours.
- An answer of the org is final and is not repeated on another host. A reply without an error code did not come from the org.
- Results that were inferred, refused or skipped are never worded as confirmed or clean.
- Elements that act are buttons with names, menus work from the keyboard, and only the topmost view answers Escape.
- The panel and the Workspace share one DOM; only an attribute differs. A tool switched off is missing in both.
- Trace flags last at most 24 hours from their start, which is set slightly in the past because clocks differ.

## Consequences

- A test of a rule also shows that the rule can fail.
- Prefer a class or a role over a style in a query, so that moving styles does not break tests.

## Governs

- `extension/test/`
- `extension/mockups/`
- `extension/scripts/`
