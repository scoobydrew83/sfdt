# 0021. The dashboard shows what the server computed

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The dashboard (`gui/`) offers many features of the CLI in a browser. Logic repeated in the browser drifts away from the CLI.

## Decision

- **The server renders manifests, CSV files and type lists.** The page never builds XML itself. The metadata types come from
  the Salesforce metadata registry through the server: those in the source, or every registry type when the source has none yet.
  Components are added to a manifest in one request. The JSON export of the SOQL console has the shape the CLI writes to disk.
- **The metadata types of the dependency graph come from `@sfdt/flow-core`.** Only the colors belong to the page. Gaps are read
  only for the types whose source the server can parse.
- **The graph keeps its layout when it grows.** Known nodes keep their position and the simulation starts with little energy.
- **The overlay of inferred references is built again on each change**, with one request for each expanded node. That is enough
  for the few nodes a user expands. If large graphs become slow, add a cache by node id.
- **A page is one entry in `gui/src/routes.js`** plus its icon and its component in `App.jsx`. `App.jsx` refuses to load when one
  is missing.
- **The parts for running a CLI command live in `Docs.jsx`**, because that page imports the least. The tests of the other pages
  then do not load the whole application.
- **EventSource cannot send headers.** A stream that uses it carries the CSRF token in its URL (`csrfQuery`).

## Consequences

- A change to a manifest or to an export is made in the CLI, not in the dashboard.
- A new page needs three small additions.

## Governs

- `gui/src/App.jsx`
- `gui/src/api.js`
- `gui/src/routes.js`
- `gui/src/pages/Dependency.jsx`
- `gui/src/pages/Docs.jsx`
- `gui/src/pages/ManifestBuilder.jsx`
- `gui/src/pages/Manifests.jsx`
- `gui/src/pages/SoqlConsole.jsx`
