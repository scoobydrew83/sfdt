# 0042. Limits of the agent hook that the tests pin

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The hook of the agent plugin reads the text of a command and asks before a deploy, a rollback or a release. It is no sandbox. Its tests state what it catches and what it does not.

## Decision

- A hook that cannot start or runs out of time blocks the call. The hook files give it 30 seconds, and its own limit is far below that. Tests of speed take
  the fastest of three runs, so other work on the machine does not count.
- An unknown agent gets the stricter answer. PowerShell is not covered.
- Commands from earlier review rounds are kept with their decisions in a fixture. The list `NOT_CAUGHT` names commands that pass although they may deploy. Its last column says whether real
  bash ran a stand-in for sfdt. The docs name the same limits, and a test compares them.
- A word such as `ship` counts only with a program that runs it. In a file that was read, or for a script that was named, the word is enough. A file that names neither sfdt nor a gated
  command is no reason to ask.
- A variable stands for one name in one folder. Folders below are not searched, unless they are named. A set that the hook cannot read makes it ask when it comes to that part of the path.
- Devices, pipes and link loops are passed over. A text over the size limit makes the hook ask. Limits for words, folders, files and input have a test on both sides.
- A quick check with `--dry-run` passes, and `--json` is no reason to pass. No gated MCP tool has a dry run, so an argument with that name changes nothing.
- The plugin has no version until the owner sets one, and installs follow the commit. Its skills are the skills of the repository, not a copy.
- The gated commands and tools are compared with the catalog, the hook files and the docs.
- Three lines of the hook handle races that no test can produce. A file is opened with `O_NONBLOCK`, because its name can be swapped for a pipe after the check. The exit code is set
  before the answer is written, in case the process ends first. A stream that takes no text is given up after a second.

## Consequences

- A new way around the hook goes into `NOT_CAUGHT` or gets a rule, together with the docs.
- The hook is a reminder for honest agents. The production check in the CLI is the barrier.

## Governs

- `agent-plugin/hooks/sfdt-confirm.mjs`
- `test/agent-plugin.test.js`
- `test/fixtures/agent-hook/earlier-rounds.json`
