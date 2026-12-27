# 0007. Event log columns: documented names, with fallbacks where unconfirmed

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

sfdt reads the callers of retired API versions from Salesforce event log files. The column names are not equally well
documented.

## Decision

- `ApiTotalUsage` uses the names that appear in API Total Usage logs (Salesforce Help 000389618, 005132110, 005321531).
- The object reference lists the `CompositeApi` fields by label only (URI, user id, client IP, session), so the names are
  not confirmed. The version comes from `API_VERSION` when that column exists, else from `URI`.

## Consequences

- A log without a needed column is reported as unusable instead of being read as zero calls.
- When a real `CompositeApi` log confirms the names, the fallback can go.

## Governs

- `src/lib/api-callers.js`
