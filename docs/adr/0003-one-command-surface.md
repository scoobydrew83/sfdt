# 0003. One command surface: the live command tree and one org-pair convention

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Command names and flags appear in shell completion, in the generated catalogs and in the documentation. Lists kept by hand
drift from the commands. Two commands that compare two orgs could each name their flags differently.

## Decision

- Shell completion is generated from the live Commander tree, the same tree that `generated/commands.json` is written from.
- A command that compares two orgs uses `--source` and `--target`, as `sfdt compare` does.

## Consequences

- A new command appears in completion with no extra work.
- Users learn one convention for a pair of orgs.

## Governs

- `src/commands/completion.js`
- `src/commands/packages.js`
