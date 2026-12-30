# 0018. The native host uses the libraries of the CLI and stays read-only

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

Retired on 2026-12-29: the native messaging host is removed. The extension reaches the CLI through the HTTP bridge only.

## Context

The native messaging host is a deprecated fallback for the HTTP bridge. It is published inside `@sfdt/cli`, next to the `src/` folder of the CLI.

## Decision

- **The host loads the libraries of the CLI by relative path** instead of having its own copies. Manifest XML, org discovery and
  the parser for quality results are the same code as in the HTTP bridge, so both transports give the same answers.
- **These libraries and `@sfdt/flow-core` are loaded when a request needs them.** If one is missing, the host still starts and
  answers with an error that says what to repair.
- **The host only reads.** `deploy`, `rollback` and `ai` need the HTTP bridge. The surface catalog lists them as bridge-only.
- **The installer registers the host that is bundled with the CLI** and looks for `sfdt-host` on `PATH` only if there is none.

## Consequences

- A change to one of these libraries changes both transports.
- A new request kind that writes is not added to the host.

## Governs

- `host/src/index.js`
- `host/installers/install-host.js`
- `tools/generate-catalogs.mjs`
