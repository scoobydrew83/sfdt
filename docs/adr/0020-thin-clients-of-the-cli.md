# 0020. The sf plugin, the VS Code extension and the web workspace stay thin

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Several surfaces offer the features of the CLI. Logic that is copied into one of them drifts away from the CLI.

## Decision

- **The commands of the sf plugin are generated** from the Commander program of the CLI, which is the only source. Each command
  passes its arguments on unread, so unknown flags and `--json` reach the CLI. The generator reads two private Commander fields.
  Commander is pinned and a test counts the commands. If the fields change, "a leaf is a command without subcommands" is the
  fallback. The generator imports the CLI by relative path, because the root package is not linked into `node_modules`; it runs
  at build time only.
- **The VS Code extension opens dashboard pages** (for example the manifest builder) instead of having its own webviews, and
  renders findings with the function from `@sfdt/flow-core`. A copy it once had dropped license findings.
- **Quick Deploy in VS Code runs `sf project deploy quick`.** The quick-deploy path of `deployment-assistant.sh` expects a release
  manifest and would archive and tag it, so it cannot promote the job of a smart deploy.
- **There is no CodeLens for a single Apex test class** (DEC-23). The Testing view of the Salesforce extension covers that.
- **The `web/` workspace is not exported as static files**, because it needs edge routes. It has no D1, R2 or KV binding until a
  feature needs one. `sfdt-site` stays static.
- **Tests compare host names in messages as plain strings.** CodeQL reports a regular expression without anchors there as a
  permissive host check.

## Consequences

- A new CLI command appears in the sf plugin after the next build.
- A new view in VS Code starts as a dashboard page.

## Governs

- `packages/plugin/scripts/generate-commands.mjs`
- `vscode/src/extension.ts`
- `vscode/src/lib/snapshots.ts`
- `web/next.config.ts`
- `web/open-next.config.ts`
- `packages/trailhead-client/test/no-network.test.ts`
