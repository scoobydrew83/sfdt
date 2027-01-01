# 0039. Security defects that a test keeps closed

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Reviews found defects in which a cloned repository, a text from an org or a model chose something it must not choose. Each has a test. This names the attack, so nobody loosens the test as too strict.

## Decision

**What arrives with a clone is untrusted**

- `.sfdt/config.json`, `.sfdt/prompts.json`, data sets, manifests, the ledger file and links are committed files. Permission comes from the environment of the
  person, never from the project: two switches in one file are one gate.
- AI write access needs the environment variable. A prompt from the project is used only with `SFDT_ALLOW_UNSAFE_CONFIG=1`. The editor shows the saved text as
  `current` and the text in force as `effective`, so a save loses nothing.
- A destination that the repository fixes is refused: a webhook address, the recipients of an email, an AI address that is not on this machine. The address is parsed, because
  `127.0.0.1.evil.com` and text before an `@` fooled a pattern. An address from the environment and a local address stay allowed.
- A folder in the configuration stays in the project, also when `..` is hidden in the middle, when only the start of the name matches, or through a link.
  The refusal names the setting and not its value. An absolute path is always refused, wherever it leads.
- A ledger entry can be forged, because its chain has no secret. An undo writes only inside the project, and nothing is written before the check.
- A broken committed file does not turn a project into "no project". The MCP server stays bound to it.
- `__proto__` and its relatives are refused as names in notes.

**Files**

- Containment is checked on the real path. `O_NOFOLLOW` refuses only a link at the end, so the real path is checked as well for a link among the parent
  folders. A file that another program reads is checked before the path is handed over. Writing has the same rule as reading.
- A missing file is reported as missing, not as an attack.
- The manifest viewer serves only `.xml` below the manifest or log folder.
- Release scripts and pipelines keep the key in one named temporary file, removed by a trap in the same shell.

**What a model may do**

- An empty list of tools means no tools. The absent flag once meant the defaults.
- A model never gets `git log`, `git diff` or `gh`: their options write files or publish them. History is collected first and passed as text. Release
  notes come back as text, and the command writes the file.
- Streaming chat is read-only for every provider, since a page or a commit can hold instructions.
- `required` in the schema of an MCP tool enforces nothing. The handler refuses, and a test calls every tool that changes something without the confirmation.
  A second call with it shows that the refusal was the gate.
- `confirmExecution` approves running Apex, not the file. The model still supplies the path, so the path is checked as well.
- A value that begins with a dash is refused, and `--` stands before a list, so no field becomes an option such as `--production`.
- Names that go into a request path or a query are checked by shape: `sobject`, event and channel names, fields. The CLI resolves `..` in a request path, which reached the Tooling API.
- A pull request is a number, never an address: an address names a repository.
- A bound server serves its own project, also from a subfolder, and compares real paths. A neutral server routes anywhere unless a list of roots is set.

**What leaves the machine**

- Every channel sends redacted text, email too, and every type of channel is tested with the same snapshot. Redirects are not followed: a
  307 repeats the body and the custom headers for the next host. Results name the class of an error, since the text can quote the address or an echoed header.
- Redaction works on objects before they become text. As text it once deleted whole records between two markers. The body of a private key
  must look like base64. Session ids are covered up to the end, for every org. `Basic` is found in any case and ordinary prose stays.
- The ledger keeps `before` complete, because an undo writes it back. Only what is displayed is redacted.
- The token of the dashboard is not on the command line of the browser: a small local file opens the page. A `file:` address is made with `pathToFileURL`.
- Errors about callers mask addresses, names of hosts and people, also in a text that was cut.

**Generated pipelines and the action**

- A secret or a git ref reaches a shell only through an environment variable. In Azure a macro is allowed only in an `env:` mapping, whatever it names,
  because it is written into the script file. A branch name may contain `$(id)`.
- A YAML list of commands is one shell each, so a trap and its login share one block.
- `eval` in the action needs `allow-shell-command`. Otherwise the text is checked, or an array is used.

**Test data**

- Texts that look like a token are put together at run time. A literal one blocks a push. The file that must not be read holds a plain marker.

## Consequences

- A new input from a file, an org or a model is added to the matching test.
- A test here is changed only with the attack in view.

## Governs

- `test/lib/config-trust.test.js`
- `test/lib/safe-path-symlink.test.js`
- `test/lib/mcp-server.test.js`
- `test/lib/mcp-hardening.test.js`
- `test/lib/audit-logger.test.js`
- `test/lib/api-callers.test.js`
- `test/lib/notifier.test.js`
- `test/command-policy.test.js`
- `test/commands/ci-template-injection.test.js`
- `test/commands/ui.test.js`
- `test/action.test.js`
