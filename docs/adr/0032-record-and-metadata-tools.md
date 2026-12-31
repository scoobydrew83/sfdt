# 0032. Metadata, schema, record and Apex tools of the extension

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

These four tools read or change an org from the browser. They share a describe cache, a modal shell and a component sheet.

## Decision

- **Metadata:** when `sfdt ui` answers, types, members and the manifest come from it, and the extension builds no XML. Without
  it the older SOAP path with its own small XML writer is used. Retrieve and deploy always use SOAP. Filtering managed
  packages exists on the SOAP path only. Selections are stored for each host. A member list that SOAP reports as empty is
  complete, because SOAP errors are thrown.
- **Deploy to production:** the deploy reads `Organization.IsSandbox` when its window opens and again when Deploy is clicked. An org
  that is not a sandbox, or that does not say, counts as production. There Check Only starts on and the test level starts at
  `RunLocalTests`, and a deploy that is not a validation needs the name of the org typed (the word `production` when the name
  cannot be read). An option the user picked is never changed, and the deploy uses the options as they were at the click. A sandbox
  or scratch org keeps `NoTestRun` and no Check Only.
- **The destructive warning is a callout, not an error console.** The console is for text of the org.
- **Schema browser:** describes come from the shared cache and are mapped in `lib/schema-viewmodel.ts`. The object list is
  computed once for each describe. The selection of fields survives closing the view. There are two icons only, custom and
  standard, since no API says what an object means. The field budget replaces an invented density score; its limit is a constant
  of the edition. Export is a menu, since it offers several formats.
- **Inspect Record:** every field is shown, with a reason when it cannot be edited. A dependent picklist shows all values and the
  org rejects a wrong pair. Email, phone and URL fields have no format check in the browser. Hidden rows are counted separately for
  the filter and for empty values. The banner puts our verdict first and the org text below it. Clone is a third view. Edits
  that were not saved are kept. The body of a save has no prototype, so `hasOwnProperty` does not exist on it.
- **Execute Anonymous:** the API returns no log, so a trace flag of the running user is needed. The rules of trace flags live in
  `lib/trace-flag.ts`. Our own debug level is reused. Its categories other than Apex and System stay at INFO to keep logs
  small. The log list lags behind a run and is polled a few times. History is limited, saved snippets are not. One function
  writes the whole result strip.
- **Escape and the focus trap belong to `ui/present-view.ts`,** which checks that the view is the topmost one.
- **State is set once, as an ARIA attribute,** and the sheet paints it.

## Consequences

- A tool reads describes through the shared cache.
- XML for a manifest changes in the CLI first.

## Governs

- `extension/features/metadata-retrieve.ts`
- `extension/features/schema-browser.ts`
- `extension/features/inspect-record.ts`
- `extension/features/apex-anonymous.ts`
