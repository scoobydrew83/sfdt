# 0013. A flow is activated, deactivated and rolled back through FlowDefinition

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The extension offers rollback and deactivation of a flow. Salesforce keeps the active version in
`FlowDefinition.Metadata.activeVersionNumber`, which can be changed without deploying source.

## Decision

`flow-rollback-runner.js` looks up the FlowDefinition by developer name, then updates that field:

- `N` (1 or higher) makes version N active.
- `0` deactivates the flow. The bridge sends `toVersion: 0` for this.

Values in SOQL are escaped, backslash first and then the quote, although `DEVELOPER_NAME_RE` already refuses names that hold
either. The reverse order would escape the escape of the quote, and CodeQL reports it.

## Consequences

- A rollback needs the version to exist in the org; it never restores source.
- The escape cannot be reached by a test through the runner, because the name is checked first. Keep the order if it is moved.

## Governs

- `src/lib/flow-rollback-runner.js`
