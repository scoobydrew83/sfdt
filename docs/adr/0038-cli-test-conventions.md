# 0038. What the CLI tests stub and what they run for real

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

A stub repeats the assumption of the person who wrote it. Several defects survived because a test stubbed the very thing that failed: the file system, git, or the loading of the configuration.

## Decision

**Real, not stubbed**

- Links, containment of paths, the ledger, notes files, file locks, source trees and project discovery use a real temporary folder. A stubbed file
  system cannot show whether a read follows a link. "Loading the configuration failed" does not mean "there is no project", and only a
  real folder can show the difference.
- git runs for real where renames, quoted paths, tags or merge bases matter, through `test/helpers/git-repo.js`. It has a fixed identity, no
  signing, and never reads the git configuration of the machine.
- A test that runs git itself first checks that the folder is below the temporary folder and outside this repository, and stops if not.
- Skills, docs and generated catalogs are read as they ship.

**Stubbed**

- The Salesforce CLI. `test/helpers/fake-sf-cli.mjs` parses flags with the table captured from the installed CLI, so an invented flag
  fails. Its project always has two orgs, and the one nobody named is the fallback, so a forgotten org is visible.
- With git stubbed, `git-stub.js` answers the file list of a ref from the stubbed diff, because the manifest engine refuses to work without it.
- A route or command test covers the wiring. The engine below has its own tests. A test of a safeguard does not stub that safeguard:
  `ledger undo` runs the real production check and the real confirmation.
- Commands that ask an org for its release have that call stubbed. The real call outlasts the time limit on a busy machine.

**State between tests**

- `process.stdin.isTTY`, `process.env` and stubbed globals are restored after each test. Workers share them, and a leaked `fetch` once
  failed a test in another file.
- Prompt tests use a new configuration folder each, because the cache is keyed by folder. Tests about sandbox status clear the answer kept per org.
- A mock that keeps a queue is reset, not only cleared. The dashboard suites restore their defaults after the reset.
- MCP tests look the handler up at the time of the call, since a second server registers new handlers. They start a bound or a neutral server explicitly.
- Temporary folders come from `mkdtemp`: the name cannot be guessed and does not collide. Removing one may fail after a timeout
  while SQLite still holds files, and that failure is ignored.

**The dashboard test client**

- `setup-supertest-origin.js` sends the origin and the token that a browser would send. A test that sets its own token is left alone.
- It listens once per app. supertest would open a socket for every request, over a thousand for each run. That led to lost
  connections, timeouts, and answers from the app of another worker. The apps stay separate.
- `Connection: close` is set explicitly. superagent does the same today, and a pooled connection could be used while the server closes it.
- The token request gets the handler, not the server of the outer request, so it does not take part in the lifetime of that server.
- The file reaches into supertest. Read it against `node_modules/supertest/lib/test.js` at every upgrade.

**Time**

- Tests that start several processes get 30 seconds or more, because the default is too short on a busy machine. A time limit of a feature is
  tested with a short limit and a call that never ends. Clocks are fixed where a date decides the result.

**Tests that check themselves**

- A scan states how many files or tools it must at least find, so it cannot pass on nothing. Lists of exemptions fail when an entry matches nothing.
- Lists of commands are compared exactly, so an unwired command and a dropped one both fail. Every audit check has a place in the readiness index.
- The deletion search changes a random project with fixed seeds and compares the result with what the Salesforce library reads from disk.
  It counts how often each case occurred. `SFDT_SEARCH_STATS=<file>` writes the counts.
- The search follows what the library does: a folder's own file is listed under the type of the folder; an empty folder is removed, since
  git keeps none; git reports a move as a rename or as a delete and an add; on a file system that ignores case two names are one file.
- Bash scripts and their JavaScript ports get the same input and must give the same files. Known differences are listed in the test:
  the README names the files that were written, and there is no question left that can lose a file.

## Consequences

- A new rule about files gets a test with real files.
- A new flag of the Salesforce CLI needs a new capture first.

## Governs

- `test/setup-supertest-origin.js`
- `test/setup-env.js`
- `test/setup-files.test.js`
- `test/helpers/`
- `test/lib/`
- `test/commands/`
- `test/integration/`
