# 0023. A scan says what it found and what it could not check

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Salesforce gives incomplete answers to the questions these modules ask. A result that hides this leads a user to delete a field that
is in use or to trust an access list that is wrong.

## Decision

**Field usage** (`field-usage.ts`, `field-usage-offline.ts`)

- The word is `unreferenced`, never "unused". `MetadataComponentDependency` does not record every kind of reference. A standard
  field has no `CustomField` row, so its state is unknown. References also say nothing about data.
- The field ids are sent in groups of `DEPENDENCY_CHUNK`, so 300 fields need 2 queries and not 300. A group that returns the
  maximum number of rows is reported as cut off.
- `safeToRemove` stays `null` until a caller has counted the values. Counting costs one query per field, so the caller decides.
- The offline scan reads the source tree, so it runs in CI without an org. Layouts, profiles, permission sets, list views and
  field sets name a field because it exists. They are `structural` references: they are listed, but only `logical` references
  count as use. A text match is always `inferred`.

**Field writes** (`field-writes.ts`)

- This is the only parser for writes in a flow. It reads the elements Create Records, Update Records and Assignment. Reads,
  filters and entry criteria are not writes.
- It does not read Transform elements, invocable and quick actions, or called subflows. A caller has to say so.

**Permissions** (`permissions.ts`)

- The result is what is granted, never "effective" access. Muting permission sets take access away and can be read only through
  the Metadata API, so a computed total can be higher than the real access. Every result carries this note.
- Each query is limited to one object. All field permissions of an org can be a million rows.

**Installed packages** (`packages.ts`)

- Salesforce has no API for the newest version of a package from another vendor. The module compares two orgs, or compares with a
  version that a person recorded, and names that source.

**AI-Readiness Index** (`readiness-index.ts`)

- The module groups the existing checks under the eight dimensions. A dimension shows the worst status of its checks. There is no
  score, because a person scores the index.

**One place for each rule**

- The thresholds for org health, the release detection, the flow score and the prompt library live in `@sfdt/flow-core` without
  access to files or the browser. The surfaces load the data and pass it in.
- `SalesforceBayeuxClient` serves the extension and `sfdt events tail`, so the protocol exists once.

## Consequences

- A new source of data needs a sentence about what it does not show.
- A caller has to show the notes with the result.

## Governs

- `packages/flow-core/src/field-usage.ts`
- `packages/flow-core/src/field-usage-offline.ts`
- `packages/flow-core/src/field-writes.ts`
- `packages/flow-core/src/permissions.ts`
- `packages/flow-core/src/packages.ts`
- `packages/flow-core/src/readiness-index.ts`
- `packages/flow-core/src/flow-quality.ts`
- `packages/flow-core/src/org-health-checks.ts`
- `packages/flow-core/src/org-release.ts`
- `packages/flow-core/src/prompts.ts`
