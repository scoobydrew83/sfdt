# 0002. Reports state what they could not check

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Several commands infer facts from bounded scans, or from records that a crash can leave incomplete. A short or empty
report is easy to read as proof that nothing is there.

## Decision

- `field impact` lists references in their own section, apart from writers. "What writes this field" and "where does this
  field appear" are different questions.
- `field impact` says on every run, clean runs included, that an inferred row is a lead and not a write.
- `field usage` prints how many fields the gate could not judge.
- `ledger` explains a `pending` change: the write was recorded, its outcome never was.
- `record` prints read-only fields with the reason they are locked. It never drops them. The browser inspector does the same.

## Consequences

- Output is longer, also when nothing was found.
- A new report of this kind prints its limits too.

## Governs

- `src/commands/field.js`
- `src/commands/ledger.js`
- `src/commands/record.js`
