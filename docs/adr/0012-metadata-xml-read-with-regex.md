# 0012. Flat metadata XML values are read with a regular expression

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The docs generator and the API version check read a few values from `*-meta.xml` files, such as `apiVersion` and `label`.

## Decision

These values are flat text nodes. `tag()` in `src/lib/doc-generator.js` reads them with a small regular expression, and other readers
import it. There is no XML parser dependency for this.

## Consequences

- `tag()` returns the first match and does not understand nesting. A reader that needs structure needs a real parser.

## Governs

- `src/lib/doc-generator.js`
- `src/lib/api-versions.js`
