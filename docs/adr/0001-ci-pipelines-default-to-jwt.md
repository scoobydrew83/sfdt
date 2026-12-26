# 0001. Generated CI pipelines default to JWT login and keep missing values visible

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

`sfdt ci init` writes a pipeline that logs in to an org with a stored secret. An SFDX auth URL contains a refresh token,
and Refresh Token Rotation can invalidate it. The command can also run before every value is known, for example the name
of an agent or an agent test.

## Decision

- `--auth` defaults to `jwt`, which stores no refresh token. `sfdx-url` stays available and prints a warning.
- A value the user did not give is written as a `YOUR_...` placeholder. The file still renders.

## Consequences

- A JWT pipeline needs a connected app and a certificate.
- A pipeline with a placeholder fails when it runs, so the gap cannot be missed.

## Governs

- `src/commands/ci.js`
