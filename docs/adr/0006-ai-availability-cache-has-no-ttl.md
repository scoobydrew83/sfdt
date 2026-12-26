# 0006. AI availability is cached for the process, without a TTL

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Each AI call first checks that the provider is available. The check starts a CLI or makes a request. Most sfdt processes are
one short command.

## Decision

The result is kept in memory for the life of the process, with no expiry. The HTTP provider and the CLI providers do the
same. The HTTP provider keeps only positive results.

## Consequences

- A stale entry cannot outlive the command. In a long `sfdt ui` session a provider that stops keeps reading as available.
- Add a TTL to all providers together or to none.

## Governs

- `src/lib/ai.js`
