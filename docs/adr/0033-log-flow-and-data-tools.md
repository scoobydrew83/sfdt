# 0033. Field impact, logs, triggers, import and events in the extension

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

These tools read much of an org or change many records. Their limits and sources need to be the same as in the CLI.

## Decision

- **Field impact:** the scan lives in `@sfdt/flow-core`; the extension supplies the Tooling client. Its query builders are exported
  again here, so both surfaces keep one depth. A flow write that was parsed and a workflow field update are confirmed. An Apex
  text match and a flow that could not be parsed are inferred. The status is always text, never color alone.
- **Debug logs:** the view refreshes every 15 seconds when switched on. A local file goes through the same analyzer without any
  Salesforce call and may have 30 MB. The filter works in memory on the loaded page. Limits come from the log body already
  fetched. Deletes run ten at a time; make that adaptive only if the org limits it.
- **Bulk delete** passes three gates in order: eligibility, backup, typed confirmation. An object name that is no API name is
  refused.
- **Generating SOQL** assembles the prompt by position, so the place of the request is known. The instructions are one constant,
  and the feature has no icon because it is a control inside the runner.
- **Trigger conflicts:** the list needs one query. Only the conflict view reads flow definitions, five at a time. Detection and
  wording are in `@sfdt/flow-core`. Activating and deactivating go through `sfdt ui` with the id of the org in the tab, and
  deactivating asks first. After a success the row changes without a new scan. The native host does not run these requests.
- **Data import:** the settings are a toolbar and the actions stay at the bottom.
- **Trace flags:** eight debug categories exist in every org; Nba and Wave are left out until somebody needs them. The managed
  levels are reused. All log types are listed. An expired row is not dimmed, because its buttons still work.
- **Event monitor:** the worker holds the session and the connection. The page sends subscribe and unsubscribe and draws what it
  receives. The channel queries are in `@sfdt/flow-core`, so `sfdt events list` offers the same channels.

## Consequences

- A change of a scan or a channel query is made in `@sfdt/flow-core`.
- A new destructive action needs a gate and a confirmation.

## Governs

- `extension/features/field-impact.ts`
- `extension/features/debug-log-viewer.ts`
- `extension/features/soql-bulk-delete.ts`
- `extension/features/soql-nl-generate.ts`
- `extension/features/trigger-conflicts.ts`
- `extension/features/data-import.ts`
- `extension/features/trace-flags.ts`
- `extension/features/event-monitor.ts`
