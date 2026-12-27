# 0028. One set of interface parts for every surface of the extension

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Features of the extension each built their own cards, buttons, menus, dialogs and error panels. The copies differed: some could not be
used by keyboard, some left listeners behind, and some hid the text of an org error.

## Decision

**Shared parts**

- `lib/ui-styles.ts` holds the look of cards, buttons, tiles and tables. `ui/panels.ts`, `ui/menu.ts`, `ui/confirm-dialog.ts`,
  `ui/clipboard.ts`, `ui/meter-card.ts` and `ui/node-graph.ts` hold the behaviour. A part owns the look, the caller owns the words.
  A variant is a new parameter, never a copy.
- Only `ui/panels.ts` builds the panel for an org error, with the text of the org and each line of advice in its own element.
- `meter-card.ts` leaves the choice of the colour band to the caller: 90% coverage is good, 90% of an API limit is not.
- The confirm dialog is not a modal of `present-view.ts`. It is a question with two answers and can open above a modal.
- `node-graph.ts` draws any graph of nodes and links, so flows and object relations use one renderer. The order within a column is
  alphabetical, so that two runs look the same. It does not reduce crossing lines, because the graphs are small.

**Where views appear**

- A feature calls `presentView()` and does not know where it runs. On a Salesforce page the view is a modal. In the Workspace it is
  a tab, which no click outside closes. The Workspace registers one receiver per page load. A second view of the same tool is a modal.
- On a Salesforce page everything is drawn in one closed shadow root. Colour tokens are inherited across its boundary and stay on
  the page. Style sheets do not cross it and are adopted into the root. Defining the tokens inside too would break the theme switch.
- Without a content root the parts use `document.body`, which is right for the pages of the extension.
- `lib/sf-panel.ts` is apart from the Workspace, so that the background worker does not load every feature.

**The Workspace**

- The sidebar shows a chosen list of tools and the rest under "All tools". Record Inspector is not listed, because it opens from a
  result row. The search filters tools and is not the command palette.
- The header names the org briefly and shows the full host on hover. An org whose version is ahead of the calendar is never called a
  preview, because its kind is not known.
- Refresh builds the overview again. That is simpler than keeping a handle to every part.

**The Apex log views**

- The analyzer reads only the parsed log. The flame chart is drawn on a canvas, which cannot be used by keyboard. The table of
  methods holds the same data and is the accessible way to it. The chart must not become the only way.
- Four limits have a tile. The other limits are in the analyzer.
- The log pane colours whole lines and hides none. Above 5,000 lines it shows plain text.
- The raw log in the analyzer has one element per line. Draw only the visible lines if logs of several hundred thousand lines prove
  slow.

## Consequences

- Escape and Tab act on the top view only. Each part checks this, so a new kind of overlay has to do the same.
- Text colours use tokens with `text` in the name. Fill colours are not readable as text in the dark theme.

## Governs

- `extension/ui/`
- `extension/lib/ui-styles.ts`
- `extension/lib/sf-panel.ts`
