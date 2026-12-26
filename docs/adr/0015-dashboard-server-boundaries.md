# 0015. What the dashboard server does itself, and what it leaves to others

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

`src/lib/gui-server/index.js` serves the dashboard on localhost. Most of what it shows also exists as a CLI command, an MCP tool or
a VS Code view.

## Decision

The routes are thin and reuse the engine of the CLI:

- **SOQL** goes through `soql-runner.js`, with its row limits. Responses are the raw result of the runner, because the
  `{status, result, warnings}` envelope belongs to stdout only. A failure shows the real message. No route takes an output path or
  writes an export; the browser downloads it.
- **Manifests** are rendered by `renderPackageXml` only. Type lists and member lists come from one registry-backed inventory of the
  local source (`source-inventory.js`), so a picker never offers a type without members. A page asks for several lists in a row,
  so one scan is kept for a few seconds.
- **Scratch orgs, data sets and coverage** are read by running `sfdt ... --json` and unwrapping the envelope. These routes only
  read; changes go through the command runner. Generating docs is a change, so the docs route shows the settings only.
- **Flow Core** is a dependency of the CLI, so updating it means updating the CLI. Its info route always answers 200 and shows the
  installed version when npm cannot be reached.

`config-trust.js` and the list of config keys that the API refuses to write guard different things. The first refuses what a
cloned repository supplies, and the operator can override it. The second refuses what the HTTP API writes, and nothing overrides
it. `defaultOrg` is refused by the second only, because every project sets it. `deployment.preflight.*` stays writable: the
Settings page edits it and shows a warning.

## Consequences

- A new route calls an existing runner. If there is none, the logic goes into `src/lib/`, not into the route.
- A key that only the operator may set belongs in `config-trust.js`; the API list takes it from there.

## Governs

- `src/lib/gui-server/index.js`
- `src/lib/config-trust.js`
