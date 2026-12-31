# 0034. Small panels of the extension share rules, shell and scale

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

About thirty features are small panels. Copies of rules, controls and storage code in them had drifted apart.

## Decision

- **Rules come from `@sfdt/flow-core`:** coverage bands, dependency queries, health findings, limits, release detection and the flow
  score. A panel only fetches and draws. A type with no counterpart in the dependency explorer has no link to it.
- **Features without a user interface are manifests.** The command palette, the context menu and record deletion are registered to
  get an id, an option and a remote switch. The remote switch is a list of feature ids, so deletion has its own id. It ships off,
  because a deleted record is hard to get back. The menu itself runs in the service worker.
- **Health is one tool.** Its five checks in the browser always run. Those of the CLI are added when `sfdt ui` answers, and a
  missing CLI is a hint, not an error.
- **Bridge tools show the answer as JSON.** Flow quality runs in the browser instead. Flow deploy needs the developer name, so it
  looks it up from the id in the URL. Deactivating is a rollback to version 0. The native host does not run these requests.
- **Deployment status only reads.** It refreshes while a deployment runs. A refused query is a warning, as in the CLI.
- **The API version audit opens on demand** and lists the component names without another request.
- **Quality results** show the last recorded run and never start one.
- **Show API names** works on Lightning record pages only; Classic pages and URLs without an object name are left out. Its switch is
  a feature setting, because switching the feature off would also hide the copy buttons.
  It finds the field labels and the record header by Salesforce's own class names, which can change with a release. When
  neither is on a page that has loaded, is visible and has not changed for five seconds, it says "layout not recognised": once
  for a record as a message, and in its window. A page that still changes is never called unrecognised.
- **Shared parts:** histories use `lib/history.ts`, storage uses `lib/storage.ts`, menus use `ui/menu.ts`. Controls sit in a toolbar
  at the top of the body, because the header holds the title only. Colors and tones come from classes. Bare inputs are not used,
  since the page behind them declares no color scheme.
- **The subflow graph** uses the shared renderer `ui/node-graph.ts`, without a graph library.
- **Saved queries:** built-in templates cannot be deleted. The language of an entry decides how it runs.

## Consequences

- A new threshold or finding goes into `@sfdt/flow-core`.
- A new feature needs a manifest even when it draws nothing.

## Governs

- `extension/features/ai-assistant.ts`
- `extension/features/apex-test-runner.ts`
- `extension/features/api-name-generator.ts`
- `extension/features/api-version-audit.ts`
- `extension/features/bridge-tools.ts`
- `extension/features/canvas-search.ts`
- `extension/features/code-coverage.ts`
- `extension/features/command-palette.ts`
- `extension/features/comparison-exporter.ts`
- `extension/features/context-menu-inspect.ts`
- `extension/features/dependency-explorer.ts`
- `extension/features/deploy-status.ts`
- `extension/features/export-for-prompt.ts`
- `extension/features/field-creator.ts`
- `extension/features/flow-deploy.ts`
- `extension/features/flow-health-check.ts`
- `extension/features/flow-list-search.ts`
- `extension/features/flow-quality.ts`
- `extension/features/flow-version-manager.ts`
- `extension/features/missing-description-flags.ts`
- `extension/features/org-health-checks.ts`
- `extension/features/org-health.ts`
- `extension/features/org-limits.ts`
- `extension/features/org-release-badge.ts`
- `extension/features/org-switcher.ts`
- `extension/features/quality-results.ts`
- `extension/features/record-delete.ts`
- `extension/features/rest-explore.ts`
- `extension/features/saved-soql.ts`
- `extension/features/scheduled-flow-explorer.ts`
- `extension/features/setup-tabs.ts`
- `extension/features/show-api-names.ts`
- `extension/features/soap-explore.ts`
- `extension/features/soql-templates.ts`
- `extension/features/subflow-graph.ts`
