# 0019. What the repository checks leave out, and why

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The lint rules and the contract checks in `tools/` have a few exemptions. Without the reason, an exemption looks like an oversight.

## Decision

- **`any` and unused expressions are allowed in the extension.** Storage adapters, message buses and bridge passthroughs carry
  values whose type really is open, and tests reshape types.
- **`check-auth-docs` allows reading the auth URL from the verbose org details in `src/lib/ci-templates.js`**, as the fallback for Salesforce CLI versions
  before 2.136, and in `CHANGELOG.md`, which is history. Its Slack pattern starts at the URL scheme, so that another host whose
  name ends in `hooks.slack.com` does not match.
- **`check-node-version-consistency` skips the changelog and dated plans**, which are never updated afterwards. It checks the
  locked dependencies only. Users resolve our ranges anew, so a range that admits a stricter release still needs a cap in
  `package.json`.
- **The postinstall script stays minimal**: no network calls and no telemetry.
- **Harness telemetry has one writer**, `src/lib/harness-telemetry.js`, for `record-verdict` and for the agent loop. The split
  between the public and the private file, and the redaction, live there.

## Consequences

- A new exemption is added to this list.

## Governs

- `eslint.config.js`
- `scripts/postinstall.js`
- `tools/check-auth-docs.mjs`
- `tools/check-node-version-consistency.mjs`
- `tools/record-verdict.mjs`
