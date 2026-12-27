# 0035. Tests that read the source of the extension

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Some defects cannot be seen in one feature test, because the next feature can repeat them. An error message lost its line breaks in sixteen places, one after the other. Tests that read the source of every feature stop this. Such a test is only worth something when it cannot go blind without anyone noticing.

## Decision

**All of them**

- They use the TypeScript compiler or one shared reader in `error-source-scan.ts`. Two tests with their own idea of what an error
  is called disagreed, and most of the holes came from that.
- `dynamicParts()` blanks comments and literals and keeps every position. It uses the spans of the compiler, since a
  backtick in a comment once blinded a hand-written version up to the end of the file. Holes in templates stay readable. Source
  with an unterminated literal or comment is refused. A string continued on the next line is legal and is accepted.
- An exemption names the file and the reason, must still match the source, and must be reported when the entry is
  removed. An exemption that stops nothing is a hole.
- Each has a test that the matcher finds the defect and that it read a plausible number of files.
- Properties are checked by placing the defect into every real file, not by a count of today's tree. The probe has a budget
  of eight positions for each file, spread over the kinds of comments, so it takes about five seconds.
- Known gaps are pinned as tests, so the next reader finds a boundary and not a surprise. `test/` itself is not scanned.

**Errors on screen**

- An error message of Salesforce has several lines: the text of the org and our advice. An element that shows it needs a
  white-space rule: inline, from a class of the shared sheet, from the sheet of its own page, or from a panel builder.
  Classes are read from the sheet and never listed.
- What carries an error is found by its binding: a catch clause, a declaration or later assignment, the head of a for-of loop, and
  `reason` in files that handle settled promises. A list of words is the fallback. `reason`, `failure` and `e` are not on it,
  because correct code uses them for other things.
- Only `ui/panels.ts` builds the error panel. A console element never gets an error text directly, and nobody passes a
  text made from an error to the renderer. The renderer accepts any value, so the type system cannot check this.
- Not covered: an error that passes through a field of an object, a parameter, or a helper in another module. Covering
  fields gave seven false reports. `org-health` checks its own case on the rendered page. The name in `.catch(name)` is claimed too
  widely, and destructuring in a loop head is not read.

**The button that opens a dialog**

- A caller does not disable the button that opens `confirmDialog`. The dialog returns the focus to it, and a disabled element
  cannot take focus. The scan finds a disable before the dialog in the same function, or in an enclosing one that waits for
  something after the disable. Wrappers of the dialog are followed.
- Disabling after the dialog and in separate callbacks is allowed. There are no exemptions.

## Consequences

- A new rule about source goes into the shared reader when two tests need it.
- When a test reports correct code, narrow the rule. Do not add an exemption first.
- Reading the source does not replace a test of the page.

## Governs

- `extension/test/error-source-scan.ts`
- `extension/test/error-source-scan.test.ts`
- `extension/test/error-render-newlines.test.ts`
- `extension/test/sf-error-panel-contract.test.ts`
- `extension/test/confirm-dialog-trigger-contract.test.ts`
- `extension/test/source-scan-guards.test.ts`
