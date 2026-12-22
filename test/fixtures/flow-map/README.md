# flow-map fixtures

Records captured from an org with `sf data query --json` (the Tooling API for every object but
`Organization`), then scrubbed. The org's API version, 68.0, was seen in the org check, not in the
captures (the `v68.0` in `attributes.url` was put back after the scrub, see below). They are what `sfdt flow map` and
`sfdt flow scan` read, in the shape the Salesforce CLI returns: `result.records`, relationship
fields nested, every field of `Flow.Metadata` present (absent lists as `[]`, absent values as
`null`, so `start.schedule` carries null `dayOfMonthToRun`, `endDate` and the like, and connectors
carry `isGoTo` and `processMetadataValues`).

- `tooling-records.json`: one key per query. `FlowDefinition` lists the org's ten active flows;
  `Flow` holds the active version of five of them (the ones the capture selected), keyed by
  version id; `FlowTestList` and `FlowTest` the three Flow tests (one query per test);
  `FlowTestResult`, `FlowTestCoverage`, `FlowElementTestCoverage` and `Organization` the rows the
  map's queries returned.
- `flow-invalid-draft-sync-callout.json`: the whole `sf data query` envelope for a record-triggered
  flow with an External Services action on its immediate path. The version is stored with
  `Status: InvalidDraft` (that the org refused to activate it was seen in the org check), so `sfdt flow scan`, which reads active versions,
  does not read it.

Scrubbing: every record id was replaced with a placeholder that keeps the key prefix
(`300PLACEHOLDER0001`, `301…`, `320…`), and any value with an `@` or a URL was removed (there were
none in these records). `attributes.url` was dropped with the ids; it is restored, host-less and
with the placeholder id, on records whose `Id` the query selected
(`/services/data/v68.0/tooling/sobjects/<type>/<id>`), and left out on the others. No usernames,
emails, org ids or hosts appear. Flow names, labels and values are the test flows' own.

## Confirmed against the org

The capture shows each of these unless the line says it was only seen in the org check.

- The active version carries its trigger order: `X14_Acct_Before_A`'s active version 2 has order 30,
  and the map shows 30. Its version 1 was deployed with order 10 (seen in the org check; that
  version is not in the capture).
- Scheduled paths (`start.scheduledPaths`, including `AsyncAfterCommit`) and wait elements
  (`waits` with `waitEvents`) have the shapes the checks read.
- A FlowTest's Metadata names the flow it tests in `flowApiName`.
- `FlowTestResult` rows are newest first, and no test has more than one row for the same start time.
  The capture script asked for `ORDER BY TestStartDateTime DESC`; the capture shows only the row order.
- Coverage rows (`FlowTestCoverage`, `FlowElementTestCoverage`) name a flow version: three
  `FlowTestCoverage` rows point at active versions, and two at `301PLACEHOLDER0011`, which is no
  flow's active version. Seen in the org check, not in the capture: rows are written only when a run
  asks for coverage, on the version the run tested, and stay there when a new version is activated.
- `Organization.TimeZoneSidKey` is an IANA zone id (`America/Los_Angeles`).
- A schedule's `startTime` (`03:30:00.000Z`) is a wall-clock reading in the org's time zone,
  whatever the `Z` says, and the zone of the user who activated the flow does not change it. The org
  refused `timeZoneSidKey` on a schedule-triggered flow, and its own next-run times matched the ones
  `sfdt flow map` printed. All of this was seen in the org check and is not in the capture, which
  holds only the stored `startTime` values and the org's zone.
- The org refused a wait element in an after-save record-triggered and in a platform
  event-triggered flow, as Active and as Draft (seen in the org check; these two flows are not in
  the capture). The capture holds an active schedule-triggered flow with one (`X14_Wait_Sched`).

## Not confirmed against an org

- `FlowTestResult.FlowVersionNumber` and the `Flow` version lookup (`Id`, `DefinitionId`,
  `VersionNumber`) were not part of the capture. A later read-only check saw the org accept both
  queries, but the org had no active flows left, so no stale version was shown. `FlowVersionNumber`
  is in the Salesforce type definitions bundled with the Salesforce CLI; the tests add version
  numbers themselves and say so, and which version `301PLACEHOLDER0011` is was inferred from the
  timeline, not read.
- The daylight-saving gap and repeated hour: the capture was taken in December.
- Row caps on a long result list (the Tooling API's 2000-row batches and the Salesforce CLI's
  record limit): tested only with mocked totals.
- A flow whose active version comes back without Metadata.
- The loop rule (`LOOP_MISSING_NEXT_VALUE`) against an org.
- A wait element in any trigger type not named above, and a callout on the start path of any flow but
  an after-save record-triggered one (before-save and before-delete flows among both), and whether a
  before-delete flow can have a scheduled or Run Asynchronously path. (The "Scheduled Paths" page of
  Salesforce Help lists "A record is deleted" among the record-triggered flows that can have scheduled
  paths, marked under "A Condition Exists".)
