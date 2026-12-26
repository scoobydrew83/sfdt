# 0031. The SOQL runner keeps one result set and one way to run

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The SOQL runner of the extension runs SOQL, SOSL, GraphQL and query plans, exports results, deletes rows and can ask an AI provider for a query. Most mistakes in it come from an old answer that is shown as a new one.

## Decision

- **An export keeps text, not records.** The columns are fixed by the first page. Each page becomes a piece of CSV and its
  records are dropped, so memory holds one page of records plus the text. JSON exports drop `attributes` and keep the nesting.
- **Pages, SOSL groups and flat results share their functions.** `groupSearchRecords` maps search rows, and one function builds
  every result table and its toolbar. The footer actions belong to the flat SOQL set, because SOSL has no next page.
- **Language and transport are separate choices.** A language the user picks stays until the query itself changes language.
  SOSL always runs through REST, and the SOQL choice is kept. There are no suggestions and no query plan for SOSL.
- **The editor is a real text area** with line numbers and highlighting around it. Caret, undo and input methods are the browser's.
- **Generating a query adds no transport.** It uses the bridge client of the AI assistant, so provider, key and redaction stay in
  the CLI. The panel sits above the editor, writes the query into it and never runs it. An answer that arrives after the user
  left that state is dropped. Its request field stays usable while an answer is on the way.
- **Bulk delete has its own report area,** because a partial delete is not a query error. Its rules live in
  `soql-bulk-delete.ts`; the runner only supplies the backup, the dialog, the request and the report. A dialog the user cancels
  is silent. Delete stands last in the row of actions. The transport is read when Delete is clicked.
- **A query handed over by another tool** is stored first and read when the runner opens, so that tools need not import each other.
- **Icons are names of `lib/icons.ts`, not emoji,** because an emoji cannot follow the theme. Hover and layout come from classes.
- **Escape belongs to the modal shell.** A handler in this file closed the runner under an open inspector.
- Copying for Excel repeats the CSV function with another separator. Join them when a third format is needed.

## Consequences

- New result actions go into the shared toolbar.
- New asynchronous work checks that its result is still wanted before it writes to the view.

## Governs

- `extension/features/soql-runner.ts`
