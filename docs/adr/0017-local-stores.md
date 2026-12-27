# 0017. How the local stores of a project are kept

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The CLI keeps three small stores: the pull cache and the run history (both under the project's own folders, not committed), and
the package notes in `.sfdt/packages.json` (committed).

## Decision

- **The pull cache and the run history use `node:sqlite`**, so no native dependency is needed. The module is marked experimental
  in Node.js 22, so its release notes have to be read before a Node.js upgrade. The history is an index of runs; the full results
  stay JSON files under `logs/`.
- **The package notes are read as untrusted input**, because they arrive with a clone. Property names of JavaScript objects are
  refused as keys when writing and dropped when reading. The object that is written has no prototype and is read with
  `Object.hasOwn`. These last two change nothing while the refusal stands; they are a second line of defence.

## Consequences

- Moving away from `node:sqlite` touches `pull-cache.js` and `run-history.js` only.
- A new committed store follows the same rules as the package notes.

## Governs

- `src/lib/pull-cache.js`
- `src/lib/run-history.js`
- `src/lib/packages-runner.js`
