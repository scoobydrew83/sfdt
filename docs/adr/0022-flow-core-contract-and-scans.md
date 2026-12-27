# 0022. flow-core holds the bridge contract and the org scans once for every surface

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The CLI, the dashboard and the Chrome extension answer the same questions about an org and talk to each other over the bridge. Rules
written once per surface drift apart, and a user cannot tell which of two different answers is right.

## Decision

**The package**

- `@sfdt/flow-core` has no dependencies, no DOM, no network and no file access. The caller supplies storage and queries. Defaults
  are embedded, so nothing is read on first use. The validators are written by hand for the same reason, and return errors
  instead of throwing, so a route can answer with status 400.
- `src/version.ts` is written from `package.json` before each build and test and is not in git.
- Coverage bands, dependency queries and the field scan live here, so every surface gives the same answer.

**The bridge contract** (`bridge-contract.ts`)

- Messages are flat JSON. `PROTOCOL_VERSION` follows semver for the shape of the messages, not the CLI release. A new kind, a new
  optional field or a new error code is a minor change. A removed kind, a changed type or a removed fallback is a major change.
- History: 1.1 `telemetry.snapshot`; 1.2 `org-health`; 1.3 `manifest.discover` and `manifest.render`; 1.4 `quality.results`;
  1.5 `orgId` on deploy and rollback, with the error codes `ORG_MISMATCH` and `ORG_UNVERIFIED`.
- `orgId` is required on deploy and rollback, so a 1.5 bridge refuses a request from an older extension. A 1.4 bridge ignores the
  field. The client must therefore send these kinds only to the localhost bridge, ask that same address for its version right
  before each request, and send once without a retry or another transport. A bridge replaced by an older one between the two
  requests stays possible. 1.5 is a minor version because a major one would stop every other feature until both sides are updated.
- `flowApiName` is the developer name. The id in a Flow Builder URL is a Salesforce id, which `sf project deploy` cannot use.
- `flowXml` holds the JSON of `Flow.Metadata`, not XML. The name stays until the next major version, which should rename it to
  `flowMetadata`.
- The error codes are stable, because the extension chooses its message by them.

**The field scan** (`field-impact.ts`)

- `confirmed` means that the metadata itself states the write. `inferred` means that a signal was found, such as a text match in
  Apex. An inferred row is never shown as confirmed, and the two are counted apart.
- The limits stand beside the queries that use them, so the browser and the CLI scan to the same depth. What a limit leaves out is
  stated in a note.
- The notes are part of the result, so the whole scan lives here and a surface supplies only the two queries.
- The parsers for dependencies that Salesforce does not record use regular expressions and are best effort.

## Consequences

- A change to a message, a limit or a note is made once, in this package.
- A caller has to pass on the notes with the rows.

## Governs

- `packages/flow-core/src/bridge-contract.ts`
- `packages/flow-core/src/field-impact.ts`
- `packages/flow-core/src/dependencies.ts`
- `packages/flow-core/src/dependency-parsers.ts`
- `packages/flow-core/src/coverage.ts`
- `packages/flow-core/src/api-name.ts`
- `packages/flow-core/src/api-name-defaults.ts`
- `packages/flow-core/scripts/write-version.mjs`
