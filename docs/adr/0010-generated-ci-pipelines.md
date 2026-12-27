# 0010. What the generated CI pipelines rely on

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

`sfdt ci init` writes pipelines for GitHub, GitLab, Azure and Bitbucket. Users commit them and seldom regenerate them, so what a
template refers to must stay valid.

## Decision

- **Action reference.** GitHub pipelines use the floating major tag of the composite action, which tracks stable releases.
  Pinning an exact tag also pins the CLI (`cli-version: auto`).
- **Auth warnings.** A pipeline that stores an SFDX auth URL prints a warning about Refresh Token Rotation. It never blocks
  generation, because it is not confirmed against an org that rotation invalidates a stored URL. ADR 0001 has the default.
- **Pull request comments** (`--pr-comment`) are opt-in. GitHub and Azure use the token of the job. The GitLab job token can only
  read merge request notes, and Bitbucket Pipelines has no token for the REST API, so both need a stored token. Templates refer to
  that token by name only.

## Consequences

- A new major version of the action needs a new reference in the templates.
- If a test against an org confirms the effect of rotation, the warning can state it as a fact.

## Governs

- `src/lib/ci-templates.js`
