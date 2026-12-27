# 0030. Shared libraries of the extension

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The extension runs in content scripts, a worker and its own pages. Logic that was written in one of them could not be tested without
a browser, and copies of it differed.

## Decision

**Pure modules**

- Parsing, ranking and mapping are functions without a DOM and without browser calls: the Apex log parser, the flame chart layout,
  the view models, the command plan, the sources of the palette and the state of the popup. The entry points call them.
- `lib/field-impact.ts` and `lib/record-edit.ts` only export from `@sfdt/flow-core`, so the CLI, MCP and the extension agree.
- The Apex log parser reads the log once. Durations come from the nanosecond counter, the clock time is only shown. Line numbers
  start at 0 in the data. The flame chart gives positions as fractions of the time range.
- The matcher of the palette is our own, because the extension takes no new runtime dependencies. Its ranges do not overlap: exact,
  prefix, contained, initials, scattered letters.
- HTML text is escaped with `escapeHtml` or the `html` template. SOQL text is escaped with `escapeSoql`.

**Settings and local data**

- Everything is in `chrome.storage.local`. It has more room than the synced store, and prompts are not preferences to share.
- Settings of a feature go into `featureSettings.<id>` through `registerSettingsShape`. The four older blocks at the top level stay
  for stored data only. Theme, telemetry, the activity log, shortcuts and the place where tools open belong to the whole extension
  and cannot be switched off remotely. That last one acts in the popup only.
- A feature that the user never changed follows its manifest. An unknown id counts as switched on. This is safe only while the test
  compares `feature-manifests.json` with the code. The file adds about 9 kB to two bundles, which costs less than a second generated
  file.
- An id of a merged feature stays an alias for one minor release. If the old and new id differ, off wins.
- The bridge token is in the same store. Web pages cannot read it, but every script of the extension can. If it leaks, delete
  `~/.sfdt/bridge-token`, restart `sfdt ui` and pair again.
- The activity log and telemetry stay in the browser. The activity log is on by default, because a panel shows it. It holds the start
  of a query and never a result.

**Bridge**

- The bridge is `sfdt ui` on localhost. The native messaging host is deprecated and needs a permission that the published extension
  does not have. `auto` still tries it in a custom build.
- A request that changes an org names the org of the tab, goes to localhost only, and is sent once, after a ping to the same address
  has shown a bridge that checks the org. One gap stays: the bridge can be replaced between the ping and the request.

**Hosts**

- One org has a Lightning, a Setup and an API host. They are derived from the first segment and a known environment segment. The
  families `.com`, `.mil` and `.cn` are supported. The Setup host for China is not documented, so the `.com` one is used. A host
  behind Microsoft Defender has no API host, because its session belongs to the proxy.

**Describe data**

- One cache per org is shared by all features. It keeps the answer of Salesforce unchanged, so a new field needs only a type. Flags
  are optional in the type and must be read with `=== true`. For `updateable` and `createable` a missing value then denies the
  write. For the flags that exclude a field it does not, so they must come from the answer and never from a guess.
- The relation graph shows at most twelve neighbours, and the caller says how many are hidden.

**Look**

- Colours exist only in `lib/tokens.ts`, each with a light and a dark value. The one exception is the highlight colour that the user
  can choose. A colour that serves as background and as text has two tokens, because dark mode needs opposite values. The names with
  `text` are for text. The syntax colours are the light and dark sets of GitHub, so that code never looks like a status. The
  dimming behind a dialog is a token too, stronger in dark mode.
- Spacing names count steps of 4 px. Fonts are those of the system, because a web font would be a request or 100 kB more.
- Icons are drawn from SVG shapes in `lib/icons.ts`. Icon fonts would need a download, which an extension must not do. The emoji in
  `lib/feature-icons.ts` stay for places that have not changed yet, and a test compares both lists.
- The code editor is a text area above a coloured copy of the text. Caret, undo and input methods come from the browser. The colours
  come from one regular expression and can be wrong in odd cases. They are off above 40,000 characters. Colour only the changed part
  if someone edits files of that size.

**Workspace tools**

- `WORKSPACE_TOOLS` is chosen by hand. The Workspace reports itself as a Setup page, which would list every Setup tool.

## Consequences

- A new colour needs a light and a dark value.
- A new feature needs its entry in `feature-manifests.json`, an icon, and settings under its own id.

## Governs

- `extension/lib/`
