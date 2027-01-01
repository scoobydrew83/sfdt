# 0016. What an MCP server serves, and which tools carry examples

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

`sfdt mcp` is started by an AI client, in a project folder or outside one. Every tool takes a `projectRoot`, which a model
chooses. Tool descriptions cost tokens in every conversation.

## Decision

- **Scope is decided at launch.** A server started inside a project serves that project only. One started outside any project
  routes each call by its `projectRoot`. `SFDT_MCP_PROJECT_ROOTS` replaces both rules with a fixed list. The scope is a property
  of the launch, never of one request.
- **`projectRoot` stays optional** on every tool, because older setups start the server in a project and never send it.
- **Tools with two or more inputs, an enum or an array carry examples**, because the schema alone does not show how the inputs are
  combined. Tools with one simple input carry none: the examples would cost tokens and add nothing. `projectRoot` does not count
  as an input here, because every tool takes it to choose the project.
- **Validation runs `sfdt deploy` with `SFDT_DRY_RUN=true`**, which makes the script run `sf project deploy validate`. The
  `--dry-run` flag of the CLI only prints the plan, so it validates nothing and returns no job id.

## Consequences

- A new tool needs no example unless it meets the rule above.
- A client that works on several projects starts the server outside all of them, or lists them.

## Governs

- `src/lib/mcp-server.js`
