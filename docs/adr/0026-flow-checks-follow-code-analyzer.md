# 0026. The extra flow checks follow Salesforce Code Analyzer

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Salesforce Code Analyzer has a Flow engine that reads the XML files of flows. sfdt reads the same flows as JSON from the Tooling
API. Users compare the two results.

## Decision

**The checks in `rules-parity.ts`**

- The rules are adapted from the engine, version 0.42.0: which lists hold resources and elements, which tags refer to a resource,
  and that a callout is an action of the type `externalService`. The code is new. The licence is in `THIRD_PARTY_NOTICES.md`.
- The two trigger checks apply to every flow whose start has a trigger type, as in the engine. Limited to record-triggered flows,
  the check for wait elements found nothing among the active flows of the org it was tried on.
- One difference is intended and documented in `docs/USAGE.md`: the engine follows subflows, these checks see one flow.

**What an org was seen to do**

- An active schedule-triggered flow had a wait element. An after-save flow with an External Services action on its immediate path
  was stored as an invalid draft. Both are in `packages/flow-core/test/fixtures/flow-map`.
- The org refused a wait element in an after-save flow and in a platform event-triggered flow, and refused to activate the flow
  with the callout. No other combination was tried.
- Salesforce Help lists "A record is deleted" among the flows that can have scheduled paths. Whether a before-delete flow can have
  one was not confirmed in an org, so the advice for it names no path.
- `sfdt flow scan` reads active versions and does not see such a draft. The extension reads the version it is given, or the newest
  saved one, and can see it.
- A schedule runs in the default time zone of the org. The org refused `timeZoneSidKey` on a schedule-triggered flow, and the time
  zone of the user who activated it made no difference.

**The streaming client**

- `SalesforceBayeuxClient` uses only `fetch`, `AbortController` and `setTimeout`, so one client serves the extension and
  `sfdt events tail`. The list of channels is shared for the same reason.
- The session id is a credential. It is sent only in the `Authorization` header to the given address and is never logged. The
  extension reads it in the background worker, never in page code.

## Consequences

- The Tooling API returns a missing connector as null and a missing list as `[]`. Test data has to look the same.
- The tests of the flow map must pass in every time zone. Run them with `TZ=UTC`, `TZ=Asia/Tokyo` and `TZ=America/Los_Angeles`.
- The depth of a flow inside a cycle depends on the order in which the flows are read. Tests check only that it is finite.
- `readiness-index.test.ts` lists the ids of all checks. A new check needs an entry there and in the index.

## Governs

- `packages/flow-core/src/rules-parity.ts`
- `packages/flow-core/src/streaming.ts`
- `packages/flow-core/src/subflow-graph.ts`
- `packages/flow-core/src/readiness-index.ts`
