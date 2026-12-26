# 0024. One model decides which record fields can be edited

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

`sfdt record`, the MCP tools and the Chrome extension all edit records. When each decides on its own which field is writable, the same
field is accepted in one place and refused in another.

## Decision

`record-edit.ts` answers three questions for every surface: may this field be written, what is sent, and what changed.

- A field can be edited when the browser has a control that keeps its value intact and the format on the wire is clear. Every
  other field stays visible as read-only, with the reason.
- Rich text would need an editor for HTML. The parent of an address or a location is not written like its parts. An encrypted
  value is read masked, so writing it back destroys it. `base64`, `combobox`, `anytype` and `json` have no clear format.
- The types of the describe data are declared in the module, because flow-core depends on none of its callers. Every flag is
  compared with `=== true`. A missing permission therefore denies the write, and a missing flag such as `calculated` excludes
  nothing.
- A date and time keeps its seconds and milliseconds, so that reading and writing back changes nothing. The precision belongs to
  the value. The page needs `step="1"`, or `step="0.001"` with milliseconds, or the browser reports an invalid value. Comparing
  only to the minute was rejected: the model would then have to know the `step` of the control.
- The two functions for a single value trust their input. The functions that build the save, map the errors and classify a field
  accept malformed data, because an exception there costs the user the edits.
- A value in the hour that occurs twice when daylight saving ends is ambiguous. The model skips a field whose control still holds
  exactly what was shown. A browser that shortens the text defeats this check, so the page has its own test for it.

The design is described in `docs/design/record-edit-clone.md`.

## Consequences

- `patchBody` has no prototype. Use `Object.prototype.hasOwnProperty.call` and `JSON.stringify` on it.
- A test value for a date and time needs seconds that are not zero. With zero seconds it cannot show that they were lost.

## Governs

- `packages/flow-core/src/record-edit.ts`
