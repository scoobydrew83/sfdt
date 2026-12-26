# 0014. The change ledger does not know how to undo a change

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The ledger records changes that sfdt makes in an org, of many kinds. `undoChange` has to put a before-state back.

## Decision

Each feature that writes registers a function for its kind with `registerReverser`, and that function puts its own `before` back.
`undoChange` finds it by kind. For a kind with no reverser it fails, says so, and names the ledger file and entry that hold the
before-state, so it can be restored by hand. It is never skipped in silence.

## Consequences

- `ledger.js` imports no feature. A new kind of change needs a reverser in its own module.
- The before-state itself is not printed, because it is unredacted.

## Governs

- `src/lib/ledger.js`
