# 0004. Retrofit retrieves a bounded default set of metadata types

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

`sfdt retrofit` brings changes made directly in an upstream org back into source control. Retrieving every metadata type
would make each run large.

## Decision

`DEFAULT_RETROFIT_TYPES` holds the types that admins commonly change directly in an org. `--metadata` overrides the list.

## Consequences

- A default run stays small.
- A change to a type outside the list is not found unless the user passes `--metadata`.

## Governs

- `src/commands/retrofit.js`
