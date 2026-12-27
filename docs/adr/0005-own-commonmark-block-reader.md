# 0005. sfdt reads Markdown fences with its own CommonMark block reader

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

sfdt replaces a marked block in Markdown files that users also edit. A marker inside a fenced code block is an example and
must not be touched. Whether a line is inside a fence depends on the blocks around it: a fence can open after a list or
block quote marker, a tab counts to the next multiple of four columns, a fence in a list item ends with the item, and an
indented fence is no fence.

## Decision

`agent-context.js` has a line reader that follows CommonMark 0.31.2 for the blocks that decide this: block quotes, list
items, fenced and indented code, HTML blocks, paragraphs with lazy continuation, headings and thematic breaks. It keeps no
text and builds no tree. It only says, line by line, whether the line belongs to a fenced code block.

## Consequences

- Tables, footnotes and other extensions are not read.
- Where renderers disagree, the file is read each way and refused when the results differ.
- A change to the reader has to be checked against the CommonMark spec.

## Governs

- `src/lib/agent-context.js`
