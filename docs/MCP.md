# sfdt DevOps MCP Server

The `sfdt` Model Context Protocol (MCP) server exposes Salesforce release management, testing, and governance tools directly to agentic workflows (such as Claude Code, Cursor, Copilot, or standard MCP clients).

---

## Startup Command

To run the MCP server locally in stdio transport mode:

```bash
sfdt mcp start
```

This starts a JSON-RPC 2.0 stdio stream on standard input and output. All operational logs are routed to standard error (`stderr`) to keep the RPC channel clean.

### Project routing

The server supports both project-bound and multi-project clients:

- When started inside an initialized Salesforce DX project, calls may omit `projectRoot`; SFDT uses the project containing both `sfdx-project.json` and `.sfdt/`.
- When started outside a project, the server remains available for tool discovery and each tool call must provide `projectRoot`.
- A call may always provide `projectRoot` to override the startup project. SFDT validates that path through the normal config loader before executing anything.

`projectRoot` is available on every tool schema:

```json
{
  "projectRoot": "/absolute/path/to/initialized-salesforce-project"
}
```

Configuration is isolated per request, so concurrent calls can safely target different projects. The project must already contain `sfdx-project.json` and a valid `.sfdt/` configuration; otherwise the call returns an error before invoking a command. This routes the local project only—it does not authorize or implicitly select a Salesforce org.

### Pinning which projects a server will serve

`projectRoot` is chosen by the **model**, and SFDT's AI surfaces feed that model
untrusted org content — Apex compile errors, flow metadata, deploy failure text. So a
call an operator reads as *"query the current project"* can name a **different checkout**
and run against that project's authenticated org, and the tool list will still present it
as read-only.

**Since 0.26.0 the default depends on how the server was launched** — which is the thing that
actually separates the safe case from the abusable one:

| Launched | `projectRoot` behaviour |
|---|---|
| **Inside a project** (an `sfdx-project.json` exists at or above the launch directory) | Serves **that project only**. `projectRoot` may restate the root, or name any path *under* it, but not point somewhere else. This is the case a model can abuse, because the operator believes the server is scoped to the project they started it in. |
| **Outside any project** (neutral) | **Unrestricted.** Routing every call is this mode's entire purpose; nothing changed for it. |

Being inside a project is decided by looking for the project, not by whether its configuration
loads. A project whose `.sfdt/config.json`, `.sfdt/environments.json`, or `sfdx-project.json` is
malformed still binds the server — the tools will report the config error rather than quietly
serving somewhere else. Those files are committed and arrive with whatever repo was cloned, so
the alternative would let a repository decide that the server reviewing it should be
unrestricted.

Subdirectories are accepted: `projectRoot: "<root>/force-app/main/default"` names the same
project, because config resolution walks up to the nearest `sfdx-project.json` + `.sfdt/` anyway.
A sibling that merely shares the prefix (`/work/customer-a-old` against `/work/customer-a`) is
still refused.

A multi-project server is therefore one you start *outside* any project — which is what it
already was. To keep a **project-bound** server serving several checkouts, name them:

```bash
export SFDT_MCP_PROJECT_ROOTS="/work/customer-a:/work/customer-b"
```

Colon-separated absolute paths (`path.delimiter`). The allowlist wins wherever it is set.

> **Upgrading from 0.25.0.** If you start the server inside one project and route calls to
> another, that now fails with *"outside this server's project"*. Either start it outside any
> project, or list the roots in `SFDT_MCP_PROJECT_ROOTS`. 0.25.0 shipped this as opt-in only,
> so the default was unchanged and the model still chose the root.

### Offering fewer tools

By default the server offers every tool. Two options of `sfdt mcp start` change that:

| Option | Environment | Effect |
|---|---|---|
| `--toolsets <list>` | `SFDT_MCP_TOOLSETS` | Offers only the tools of these groups, comma-separated: `config-utils`, `core`, `metadata`, `org-health`, `testing-quality` (`all` is every group). The option wins over the variable |
| `--read-only` | `SFDT_MCP_READ_ONLY=true` | Offers no tool that changes an org or writes files into the project. On when either asks for it |

```bash
sfdt mcp start --toolsets core,metadata --read-only
```

`toolset`, `readOnly` and `destructive` of each tool are in `generated/mcp-tools.json`. `sfdt_logs`,
`sfdt_org_list` and `sfdt_get_parked_result` only read and are always there. A call to a tool that is not offered is
refused and runs nothing.

These stop the server from starting, with an error: a toolset that does not exist; `--toolsets` or
`SFDT_MCP_TOOLSETS` given but empty, or holding only commas; and `SFDT_MCP_READ_ONLY` set to anything
that is neither true nor false, an empty value included. To get every tool, leave the option and the
variables out.

In read-only mode:

- Every tool that needs `confirmExecution` is gone, and so are the three that write their output into
  the project: `sfdt_manifest_from_git`, `sfdt_docs` and `sfdt_data_export`.
- `sfdt_monitor` stays, without its metadata backup: the `backup` argument and the check `backup` are
  not offered, and a call with one of them is refused.
- sfdt still writes its own logs and caches (`logs/` and `.sfdt/cache/` by default). They hold results
  read from the org.
- `sfdt_validate` still runs a check-only deployment in the org, which deploys nothing, and
  `sfdt_test` runs Apex tests there. `sfdt_preflight` does too when the project's config asks for it.
- `sfdt_quality` with `fixPlan` still sends the output of the analysis to the configured AI provider,
  with some project context and the latest test and preflight results.

---

## Config Options

Configure the MCP server in your `.sfdt/config.json` under the `mcp` key:

```json
{
  "mcp": {
    "parking": {
      "enabled": true,
      "thresholdBytes": 50000,
      "ttlSeconds": 86400,
      "cacheScope": "session"
    }
  }
}
```

* **`mcp.parking.enabled`:** Enables context budget governance.
* **`mcp.parking.thresholdBytes`:** Size limit above which response payloads are parked (default: 50 KB).
* **`mcp.parking.ttlSeconds`:** Time-to-live before parked cache files are deleted (default: 24 hours). The `ttlMs` field in parked envelopes is derived from this value.
* **`mcp.parking.cacheScope`:** SEP-2549 cache scope advertised on parked envelopes — `"global"`, `"user"`, or `"session"` (default: `"session"`).

---

## Exposed Tools

Coming from Salesforce's DX MCP server? [DX-MCP-MIGRATION.md](./DX-MCP-MIGRATION.md) maps its tools to these.

### What a tool returns

A tool returns JSON text. `sfdt_deploy`, `sfdt_quick_deploy`, `sfdt_validate`, `sfdt_preflight`, `sfdt_test`, `sfdt_agent_test`, `sfdt_retrieve`, `sfdt_manifest_from_git`, `sfdt_release`, `sfdt_retrofit` and `sfdt_pr_comment` return the whole envelope of the CLI command:

* Success: `{ "status": 0, "result": { ... }, "warnings": [ ... ] }`.
* Failure: `{ "status": 1, "name": "...", "message": "...", "exitCode": 1, "warnings": [ ... ], "data": { ... } }`, with `isError: true` on the tool result. `status` is the exit code of the command, and `data`, where the command has it, holds what is known about the run.

The other tools return only the `result`. When their command fails they return the whole failure envelope, also with `isError: true`. When a command has a result and still ends with a non-zero exit code (an audit check that fails, coverage below the threshold), the result carries that `exitCode`; it is an error only for a tool that changes something.

Output that cannot be read as JSON is always an error that says so and holds the raw text.

### Which arguments a call may have

The server checks every call against the declared input schema before anything runs. A value of the
wrong type (the text `"false"` where a boolean belongs), a value outside an enum, a missing required
argument, and a text that begins with `-`, which the command line would read as an option, are
refused. Notes, inline Apex and field values may begin with `-`, and so may the codes `"-1"` and
`"-2"` of `replay`. `pr` of `sfdt_pr_comment` may also be a whole positive number. An argument that a
tool which changes something does not have, such as `dryRun` on `sfdt_data_delete`, is refused too; a
tool that only reads ignores it. `null` counts as not given. The error names the argument and not its
value.

### Annotations

Every tool carries the MCP annotations `readOnlyHint` and `destructiveHint`. `readOnlyHint` is true
for a tool that changes no org and writes no file into the project, apart from sfdt's own logs and
caches. `destructiveHint` is true for a tool that can overwrite or delete, and false for one that only
reads or only adds (a new record, a comment, a scratch org). `sfdt_monitor` is not hinted read-only,
because it can write a backup, except on a read-only server, where it cannot. They are hints for the client, which may use them to decide what
to ask about. They are not a check: the checks are in the next section.

### Who confirms a write

Two things stand between a model and a write.

**1. `confirmExecution: true`** is required by every tool that changes an org, a commit or source
files, or that sends something out. The model sets it, so it shows intent, not that a person agreed.
`sfdt_manifest_from_git`, `sfdt_docs`, `sfdt_data_export` and the backup of `sfdt_monitor` write their
output into the project without it.

**2. A person's agreement**, for a call that changes data or metadata of an org, unless sfdt can
confirm that the org is a sandbox. Before every such call the org itself is asked
(`Organization.IsSandbox`). A sandbox and a scratch org answer `true` and need only `confirmExecution`.
Every other org needs a person: production, a Developer Edition org, and an org that cannot be asked.
What happens depends on the client:

| The client | What happens | What it protects against |
|---|---|---|
| declares form elicitation | The server asks the person through the client. The question shows the tool, the org alias, the project and the arguments, and the person types the alias. Nothing runs before the answer, and nothing runs when the client has cancelled the call or stopped waiting for it by then. No argument of the call replaces it | A write the person did not agree to, as far as the client shows the question to a person and does not answer it itself |
| does not | The call is refused unless `confirmOrg` repeats the org alias. The error tells the model to ask the person first | A call that reaches another org than was meant, for example the default org. **It does not prove that a person agreed: the model can write `confirmOrg` itself** |

For a client that cannot ask, use what the model cannot change: start the server with `--read-only`,
set the client's own permission rules, or log the machine's `sf` in only to orgs that may be changed.

The org tools this applies to have a `confirmOrg` argument: `sfdt_deploy`, `sfdt_quick_deploy`,
`sfdt_rollback`, `sfdt_retrofit` (with `execute`), `sfdt_agent_test`, `sfdt_apex_run`, `sfdt_apex_trace`,
`sfdt_record_edit`, `sfdt_record_clone`, `sfdt_data_import`, `sfdt_data_load`, `sfdt_data_delete`,
`sfdt_permissions_grant`, `sfdt_permissions_assign`, `sfdt_permissions_fix`, `sfdt_automation_set`, `sfdt_events_publish` and
`sfdt_ledger_undo` (the org of the recorded change). A dry run of a tool that has one is not asked
about. The scratch org tools are not asked about either: they create and delete scratch orgs only.

The question shows the first 1,500 characters of the arguments and says how many more there are. For
inline Apex it also gives the length of the code. Decline when you cannot see what would run.

A call that is cancelled before its command starts runs nothing. A command that has already started is
not stopped by a cancelled call.

The agent plugin's hook (below) asks on its own, so with it a person may be asked twice about a
deploy.

When no org is given and the project has no `defaultOrg`, such a call is refused. The old `production`
argument of some tools is gone; sending it has no effect.

### 1. Pre-Deployment Validation

#### `sfdt_preflight`
Runs standard pre-deployment validation checks (git state, branch naming, Apex quality checkpoints).
* **Arguments:**
  * `strict` (boolean, optional): Promote warnings to errors.
* **Result:** `passed`, `counts` and `checks` (each `name`, `status`, `message`). A NO-GO is an error with the same fields in `data`.

#### `sfdt_validate`
Validates a manifest deployment, or with `smart: true` the smart delta, against the target org: a check-only deployment that runs the chosen tests and deploys nothing. Returns `result: { org, operation: "validate", validated, deployed: false, jobId, output }`; `output` is the text of the run and `jobId` is the validation job id (`0Af...`) to pass to `sfdt_quick_deploy`, or `null` when `sf` printed none; a validation that ran no tests cannot be quick deployed. Preflight is not run; call `sfdt_preflight` first if you want it. The tool cannot deploy: it blanks `SFDT_DEPLOY_SOURCE_DIR` and `SFDT_VALIDATION_JOB_ID` for its run, so a value exported where the MCP server runs cannot turn it into a source-directory deploy or a quick deploy.
* **Arguments:**
  * `targetOrg` (string, required): Org alias.
  * `manifest` (string, optional): Path to package.xml manifest.
  * `testLevel` (enum, optional): `NoTestRun` | `RunSpecifiedTests` | `RunLocalTests` | `RunAllTestsInOrg` | `RunRelevantTests`. `RunRelevantTests` is Beta, and Salesforce material advises against it in production pipelines; prefer `RunLocalTests` for production.
  * `testClasses` (array of strings, optional): Specific test classes to execute.
  * `destructiveTiming` (enum, optional): `pre` | `post` | `none` | `only`.
  * `smart` (boolean, optional), `deltaBase`, `deltaHead` (strings, optional): validate only the metadata changed between the two refs, with smart test selection. The result is then the one of `sfdt deploy --smart --json` (see [USAGE.md](./USAGE.md#sfdt-deploy---smart)), and the manifest and test arguments are ignored.

---

### 2. Deployment & Redeploy (Safety Guarded)

> [!CAUTION]
> Dangerous and modifying operations require passing `confirmExecution: true`. If omitted or set to false, the tool returns an error and runs nothing. A write to an org also needs a person's agreement: see [Who confirms a write](#who-confirms-a-write).

> [!IMPORTANT]
> **`confirmExecution` is not the control for path arguments.** It authorises the
> *operation*, while the model still supplies the *argument* — so since 0.23.1 every
> path-shaped argument is contained independently of it:
>
> - `file` (`sfdt_apex_run`) and `manifest` (`sfdt_validate`, `sfdt_deploy`) must be
>   relative paths that resolve **inside** the project. Absolute paths and `..` segments
>   are rejected.
> - `set` (`sfdt_data_export` / `_import` / `_load` / `_delete`) must be a bare
>   identifier matching `^[A-Za-z0-9][A-Za-z0-9_-]*$` — no dots, slashes, or leading `-`.
>
> A rejected argument returns an error and the tool does not run. This is deliberate: MCP
> arguments are chosen by a model, and this CLI's AI surfaces feed that model untrusted
> org content (Apex compile errors, flow metadata, deploy failure text), so a path
> argument is untrusted input. See `src/lib/safe-path.js`.

#### `sfdt_deploy`
Deploys a manifest, or with `smart: true` the smart delta, to the target org. It always deploys: a call with `dryRun: true`, which older versions validated, is refused and names `sfdt_validate`.
* **Arguments:**
  * `targetOrg` (string, required): Org alias.
  * `manifest` (string, optional): Path to package.xml manifest.
  * `testLevel` (enum, optional): Test level. `RunRelevantTests` is Beta, and Salesforce material advises against it in production pipelines; smart deploy never uses it for production. Prefer `RunLocalTests` for production.
  * `testClasses` (array of strings, optional): Apex test classes.
  * `destructiveTiming` (enum, optional): `pre` | `post` | `none` | `only`.
  * `smart` (boolean, optional), `deltaBase`, `deltaHead` (strings, optional): deploy only the metadata changed between the two refs, with smart test selection.
  * `publishAgents`, `activateAgents` (booleans, optional, with `smart: true`): after a successful deploy, publish the changed draft agent bundles and activate the highest version deployed or published for each agent (`--publish-agents`, `--activate-agents`). Without `smart: true` the call is refused and nothing runs. `sfdt_validate` does not have them.
  * `confirmExecution` (boolean, required): Set to `true` to acknowledge authorization.
* With `smart: true`, a delta with agent metadata is checked first, in the mode of `deployment.smart.agentChecks`
  (see [USAGE](./USAGE.md#sfdt-deploy)); the envelope carries `agents` with the checks and the published and
  activated versions. `sfdt_validate` with `smart: true` and `sfdt_retrofit` run the same checks.
* The overwrite guard of `sfdt deploy --smart` (see [USAGE](./USAGE.md#sfdt-deploy)) runs with `smart: true`
  and in `sfdt_retrofit`, in the mode of `deployment.smart.overwriteGuard`; no tool argument changes it.
  A validation (the default of `sfdt_retrofit`) is never stopped. In a real deploy with `block`, a changed
  or unverified member stops the deploy and the call fails.
* `sfdt_retrofit` returns `notInSource`, the local components the source org does not have (deleted there, or
  never there), and `notJudged`, those its listing cannot prove absent. `includeDeletions: true` removes the
  first in the retrofit commit; without it nothing is removed (see [USAGE](./USAGE.md#sfdt-retrofit)).

#### `sfdt_quick_deploy`
Promotes a previously validated metadata validation job (`sf project deploy quick`). The manifest is archived and the `deploy-success` notification is sent only after the promotion succeeds; a failed promotion exits non-zero and archives nothing.
* **Arguments:**
  * `validationJobId` (string, required): Salesforce job ID (`0Af...`).
  * `targetOrg` (string, required): Org alias.
  * `confirmExecution` (boolean, required): Set to `true` to acknowledge authorization.

#### `sfdt_rollback`
Redeploy previous manifest: deploys an archived `package.xml` to the org. It does not restore earlier content and does not undo later deploys.
* **Arguments:**
  * `org` (string, optional): Org alias to redeploy to. Defaults to `config.defaultOrg`.
  * `manifest` (string, optional): Archived manifest to redeploy. Defaults to the previous deployed manifest.
  * `confirmOrg` (string, optional): see [Who confirms a write](#who-confirms-a-write). The deploy uses `NoTestRun` for an org that says it is a sandbox or scratch org and `RunLocalTests` otherwise.
  * `confirmExecution` (boolean, required): Set to `true` to acknowledge authorization.

#### `sfdt_notify`
Sends the latest audit or monitor snapshot to the configured notification channels (Slack, Teams, Google Chat, email, webhook). **Mutating: requires `confirmExecution`.** The snapshot is an org report and it leaves the machine.
* **Arguments:**
  * `type` (enum, optional): `audit` | `monitor` (default `monitor`).
  * `confirmExecution` (boolean, **required**): Set to `true` to acknowledge that the snapshot is published to external channels.

Runs `sfdt notify snapshot --json` and returns its `result`: `{ type, org, severity, attempted, sent, failed }`, where `attempted` and `sent` list channel names and `failed` lists `{ channel, error }`. If a channel fails or notifications are not configured, it returns the command's error envelope (`status`, `message`, and for a failed send `data` with the same summary) as an error. If the output is not JSON (the command could not start), the error holds `exitCode`, `stdout` and `stderr` unfiltered.

Each `failed[].error` is a short classified reason such as `http 404`, `http 307 redirect refused`, `dns lookup failed`, `timed out`, `tls error`, `recipient rejected`, `smtp authentication failed` or `webhook URL is not a valid http(s) URL`. It is built from fixed words, status numbers and error codes, never from a response body, SMTP reply or resolver message, and every value the channel resolved (webhook URL and its host and path, header values, SMTP host, user and password, sender and recipient addresses; whole values of four characters or more, and parts such as path segments of six or more) is masked from it. Not covered: channel names are returned as configured, and the `message` of a configuration error can name local file paths.

---

### 3. Analysis & Observe

#### `sfdt_drift`
Runs metadata drift checks between local directories and the target org. `driftStatus` is `clean` only when everything was compared and nothing differs, `drift` when a component differs, and `incomplete` when nothing differs but components were not compared (their `drift` is `Not compared`, with a `reason`; `notCompared` counts them). An org without source tracking is compared by retrieving what the local source holds (`comparedBy` is `content`); see `sfdt drift` in `docs/USAGE.md`.
* **Arguments:**
  * `org` (string, optional): Target org.
  * `direction` (`pull` | `deploy`, optional): `pull` (default) is what a retrieve from the org would change in the local source, `deploy` what a deploy of the local source would change in the org.

#### `sfdt_compare`
Compares metadata between two orgs, or local source and an org, by name. `contentCompared` in the result is `false`: `both` says that both sides have a member of that name, not that its content is the same. `notCompared` names the types that were left out.
* **Arguments:**
  * `source` (string, required): Source org or "local".
  * `target` (string, required): Target org alias.

#### `sfdt_quality`
Runs Salesforce Code Analyzer on every package directory of the project, runs only the ApexGuru org-side check, or generates an AI fix plan from the results. Returns the stored scan (`logs/quality-latest.json`): `status` (`PASS`, `FAIL` or `SKIPPED`; a scan that did not run is `SKIPPED`, never `PASS`), `summary` by severity and `violations`.
* **Arguments:**
  * `ruleSelector` (string array, optional): Code Analyzer rule selectors to run in place of its Recommended set, e.g. `["pmd:Security"]`. A selector that matches no rule gives `SKIPPED`.
  * `severityThreshold` (number, optional): `1` (Critical) to `5` (Info). A violation of this severity or worse, or a scan that did not run, is then an error. Default: `quality.severityThreshold` of the config, else none. `0` turns the threshold of the config off for this run.
  * `fixPlan` (boolean, optional): Also ask the configured AI provider for a plan to fix what was found. The output of the run, with the plan, is then in `output` (or `stdout`, when the analyzer left no result file). It is one answer; no interactive AI session is started.
  * `apexGuru` (boolean, optional): Run only the ApexGuru org-side analysis check. License/edition-gated — degrades to `skipped`/`warn`, never an error; returns `logs/apexguru-latest.json`.
  * `org` (string, optional): Target org alias for the ApexGuru check (default: the configured `defaultOrg`).

#### `sfdt_org_list`
Lists the orgs the Salesforce CLI on this machine is signed in to: `alias`, `username`, `kind` (`sandbox`, `scratch` or `other`, as `sf` lists it), `isDefault`, `isDevHub`, `expirationDate`, `isExpired`. No tokens. It lists every org of the machine, also with `SFDT_MCP_PROJECT_ROOTS` set. Read-only.

#### `sfdt_agent_test`
Runs an Agentforce agent test in an org and waits for the result (see [`sfdt agent-test`](./USAGE.md#sfdt-agent-test)). The test runs the agent, so its actions run in the org and can change it. **Requires `confirmExecution`**, and a person's agreement like any other org write.
* **Arguments:** `spec` (**required**, the API name of the test), `org`, `wait` (minutes, default 30), `threshold` (percent of test cases that must pass, default 100), `confirmExecution` (**required**).
* **Result:** `outcome` (`pass`, `fail`, `unfinished`, `error`), `passRate`, `runId`, `resume` and `testCases` as `sf` returned them, with their assertions. Anything but a pass is an error with the same fields in `data`.

#### `sfdt_logs`
Reads the latest deployment, preflight, quality, or drift logs.
* **Arguments:**
  * `type` (enum, required): `preflight` | `drift` | `deploy` | `rollback` | `quality`.

#### `sfdt_audit`
Runs native org-health diagnostics (audit trail, license usage, MFA coverage, SOAP `login()` retirement and Use Any API Auth, retiring OAuth username-password and user-agent flows, connected apps and External Client Apps, unused Apex, inactive users, deprecated API versions, and more) and returns the normalised snapshot.
* **Arguments:**
  * `check` (string, optional): A specific check id, `retirements` for the retirement radar (`sfdt audit retirements`: dated Salesforce retirements with exposure and days left for the org and the repository CI config), or `all` (default) to run every check.
  * `org` (string, optional): Target org.
  * `index` (boolean, optional): Also run the monitor checks and return every result grouped under the eight AI-Readiness Index dimensions (`sfdt audit --index`). The result is evidence per dimension, not a score. Implies `check: "all"`.

#### `sfdt_monitor`
Runs native org monitoring (limits, Apex job failures, Security Health Check score, org info, deploy history, legacy API usage, paused flows, Apex compile status (`apex-compile`), record growth (`record-counts`)) and optionally a metadata backup of the components the org lists.
* **Arguments:**
  * `check` (string, optional): A specific check id, `all` (default), or `backup` for the backup alone.
  * `backup` (boolean, optional): With `check: "all"`, also make the backup.
  * `org` (string, optional): Target org.
  * `backup` (boolean, optional): With `check: "all"`, also take a metadata backup.

  A backup reads the org named in `org` (or `defaultOrg`) and writes to `<monitoring.backupDir>/<org>-<timestamp>/` inside the project; in the folder name, every character of the org's name other than an ASCII letter, a digit, `_` or `-` is replaced by `_`. Every `sf` call of the backup names that org, so it does not use the Salesforce CLI's default org, and it does not write into the package directories. No retrieve of a backup runs in the project: each runs in a temporary Salesforce DX project of its own in the system's temporary folder, and the files are then moved into the backup folder. So a backup changes neither the project's source nor its source-tracking state, and a conflict between local source and the org does not keep a component out of it. Each temporary folder is deleted when its retrieve is done, has failed, or the backup is stopped by a signal it can react to; see **Backup** under `sfdt monitor` in `docs/USAGE.md` for when one can stay behind. With `check: "backup"` the tool returns the backup's result. With `check: "all"` and `backup: true` it returns the snapshot, and the backup is the entry with `id: "backup"` in `checks`. In both cases it returns the CLI's error envelope instead when the command failed before it had a result. The tool returns what the CLI prints on stdout: what the CLI prints on stderr (the warning for a metadata type that could not be listed, the warning for a setting that config loading refused) is not in the result.

  The inventory is what `sf org list metadata` returns for each type of `sf org list metadata-types`; a type that cannot be listed is left out, and the result does not say so. A backup that ran counts what is in the folder afterwards (`retrieved`, `total`, `files`). `status` is `ok` only when every component of the inventory has a file there, no reason was reported, and every Profile, PermissionSet, MutingPermissionSet and PermissionSetGroup file comes from one request that named the inventory (less a metadata type the Salesforce CLI reports it does not know). It is `warn` when at least one reason was reported and the folder holds a file, for example because components are missing or because files of those four types hold only part of their access. It is `error` in every other case: no file was written, the inventory is empty, components are missing and no reason was reported, the backup directory was refused, or the backup could not run. A result for a backup that was refused or could not run has no `retrieved`, `total` or `files`. `findings` holds the first 20 reasons, each with the components it is about in `batch`; in a `Partial backup` summary, `N reason(s) reported` counts all of them. A component counts only when the Salesforce CLI's report names a file for it and that file is on disk (a component that is written into the file of its parent, such as a single custom label, only when that file holds it), so files with no readable report count for nothing.

  The batches of a backup run side by side; a batch the Salesforce CLI ends with an error is retrieved once more on its own, and a batch that fails on a metadata type the Salesforce CLI does not know is retrieved again without that type, whose components become a reason. A Profile or PermissionSet file a batch writes holds only the access for the components of that batch, so after the batches, when they confirmed a component of these types, the backup retrieves the whole inventory once more in one request and keeps only those files from it. When that request is not made, fails, or reports no file for a component, the batch copies stay and the result is `warn` with a summary ending `N Profile or PermissionSet file(s) hold only part of their access`. The findings that name those components come last, so when 20 or more other findings come before them they are not in `findings`; the summary and the status still say that access is partial. A backup is never `ok` while a file of these types is a batch copy. A failure the Salesforce CLI reports without naming a component belongs to its batch. For a batch whose report can be read and does not say that the retrieve failed: when the batch wrote files, up to five such failures are quoted in the finding for its components that have neither a file nor a reason of their own or, when the batch has no such component, in a finding of their own with an empty `batch`; a batch that wrote no file at all has one finding with the first three reasons the Salesforce CLI gave.

  A `monitoring.backupDir` outside the project is refused before the backup reads the org (`error`). Config loading drops every absolute `monitoring.backupDir` and every one with a `..` part, also one that names a directory inside the project (unless `SFDT_ALLOW_UNSAFE_CONFIG=1` is set in the environment of the MCP server). The backup is then refused as well, with a summary that starts `Check failed: monitoring.backupDir was refused when the config was loaded`, and does not fall back to the default folder. With `check: "all"` only the backup entry is refused; the other checks run. A `monitoring.backupDir` that is, or is below, a symbolic link inside the project is refused before anything is retrieved, because a backup does not write through one. Two `.forceignore` files can apply to a backup, also in the temporary projects: the nearest one at or above the project's root folder filters what was downloaded, and the nearest one at or above the backup folder filters what is written (normally the same file; both are looked for up to the filesystem root, so either file can be in a folder above the project). When the nearest one at or above the backup folder can be read, sfdt refuses a `monitoring.backupDir` that the rules of that file exclude, or that has a path part starting with a dot below the folder holding that file (even where a rule of the file would re-include that part), before anything is retrieved, because the Salesforce CLI normally writes nothing into such a directory and still reports success. With no `.forceignore` at or above the backup folder, or when the nearest one cannot be read (it then excludes nothing), nothing is refused on these grounds.

The backup writes the retrieved metadata into a new directory of the project (`monitoring-backup/` by default). It is not offered in read-only mode.

#### `sfdt_docs`
Generates MkDocs-compatible documentation (custom objects + fields, Apex classes, Flows) with a Mermaid ER diagram and an optional AI project overview. It writes the pages into the docs directory of the project, over files of the same name. Not offered in read-only mode.
* **Arguments:**
  * `ai` (boolean, optional): Add an AI-written project overview.

#### `sfdt_coverage`
Reports Apex code coverage for an org — org-wide percentage plus per-class coverage. Read-only.
* **Arguments:**
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

#### `sfdt_scan`
Fetches the metadata inventory of an org: every type the org lists with its child types, and reports, dashboards, documents and email templates folder by folder. `notCovered` in the result names the types that could not be listed (`failed`), the types the org cannot list (`unlistable`) and the folders that could not be listed (`folders`). Read-only.
* **Arguments:**
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

#### `sfdt_dependencies`
Shows a component's metadata dependencies — what it references and what references it. Read-only.
* **Arguments:**
  * `name` (string, **required**): component name (e.g. an Apex class or field API name).
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

#### `sfdt_field_impact`
Shows what **writes** a field — flows (parsed, not merely referencing it), workflow field updates, and an Apex text search — plus, separately, everything that merely references it. Read-only.
* **Arguments:**
  * `field` (string, **required**): qualified field, e.g. `Account.Region__c`.
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.
  * `links` (boolean, optional): resolve the org instance URL so rows carry Setup deep links (one extra call).

Every row in `rows` is `confirmed` (the metadata itself states the write) or `inferred` (a lead only — an Apex text hit may read the field, mention it in a comment, or merely share a name).

`references` is a SEPARATE list of components that mention the field **without writing it** — validation rules, layouts, reports, email templates, list views. Do not merge it into `rows`: "what writes this field" and "where does this field appear" are different questions, and a validation rule reported as a writer answers the wrong one. The result's `notes` say what was **not** scanned: which caps bound the scan, which queries were refused, and the Flow constructs the parser does not model. Those notes also travel in the envelope's `warnings`.

An empty `rows` array means *no writer was found by three bounded scans* — never that none exists. A caller that reports it as "nothing writes this field" is overstating the result.

#### `sfdt_field_usage`
Sweeps **every** field on an object for references — the cleanup-candidate view. Read-only.
* **Arguments:**
  * `object` (string, **required**): sObject API name.
  * `offline` (boolean, optional): scan the local repository instead of an org — no org needed. Results are always inferred, and no field is ever reported as safe to remove.
  * `population` (boolean, optional): count non-null values per unreferenced field.
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

Fields come back in three states: `unreferenced: true`, `false`, and **`null` — not scanned**. A standard field has no `CustomField` record for a dependency edge to point at, and a failed batch leaves its fields `null` too. Never report `null` as unreferenced.

`safeToRemove` is `null` unless `population: true` was passed, and is `true` only when the field is custom, scanned, unreferenced, measured at zero values, and neither required nor unique. Anything short of that carries a `keepReason` naming the condition it failed — including `population not measured`, which is what a metadata-only answer always is.

#### `sfdt_events_list`
Lists every subscribable streaming channel — custom and standard platform events, custom channels, and CDC entities — with each channel's Bayeux path. Read-only.
* **Arguments:**
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

#### `sfdt_events_tail`
Subscribes to a channel and collects events. **Always bounded** — returns after `timeoutSeconds`, or earlier once `max` events arrive or `expect` matches. Read-only.
* **Arguments:**
  * `channel` (string, **required**): channel name or full Bayeux path.
  * `replay` (string, optional): `"new"` (default), `"all"` for the retention window, or a replay id. Salesforce's codes `"-1"` (new) and `"-2"` (all) work too.
  * `timeoutSeconds` (number, optional): default 60.
  * `max` (number, optional): stop after this many events.
  * `expect` (object, optional): field → value; stops on the first match.
  * `org` (string, optional): org alias.

`replay: "all"` replays events already in the retention window (roughly 24h), which is how to inspect something that has already happened rather than waiting for it to recur. When `expect` is set, check `matched` — `false` means the event never arrived, which is usually the finding, not an error.

#### `sfdt_events_publish`
Publishes one platform event. **Mutating — requires `confirmExecution`.**
* **Arguments:**
  * `event` (string, **required**): platform event API name, ending in `__e`.
  * `fields` (object, **required**): field API name → value.
  * `org` (string, optional): org alias.
  * `dryRun` (boolean, optional): return the request body without sending it.
  * `confirmExecution` (boolean, **required**): must be true to publish.

This fires **real subscribers** — flows, triggers, and any external system listening on the channel. CDC events cannot be published; they are produced by Salesforce.

#### `sfdt_automation_list`
Lists every automation component and whether it is on — flows (including Process Builder), validation rules, duplicate rules, workflow rules and Apex triggers. Read-only.
* **Arguments:** `type` (optional), `org` (optional).

Each row carries `writeMode`. The five types are **not** written the same way: `tooling-metadata` is a record write; `metadata-deploy` (workflow rules, Apex triggers) is a retrieve-edit-deploy, and in production an Apex trigger's Status change *is* a code deployment that runs tests. Do not present them as equivalent toggles.

#### `sfdt_automation_set`
Turns one automation component on or off. **Mutating — requires `confirmExecution`.**
* **Arguments:** `type`, `name` (both **required**), `enable` (**required**), `org`, `dryRun`, `confirmOrg`, `confirmExecution` (**required**).

This changes how the org behaves for **every user, immediately**. The prior state is recorded, so `sfdt_ledger_undo` reverses it.

#### `sfdt_permissions_grant`
Grants or removes field access for a **permission set**. **Mutating — requires `confirmExecution`.**
* **Arguments:** `parent`, `fields`, `level` (all **required**), `org`, `dryRun`, `confirmOrg`, `confirmExecution` (**required**).

Profiles are refused: Salesforce does not permit direct updates to profile-owned permission entries. Use `level: "none"` to remove access.

#### `sfdt_permissions_assign`
Assigns a **permission set** to one user. **Mutating — requires `confirmExecution`.**
* **Arguments:** `parent`, `user` (a username) (both **required**), `org`, `dryRun`, `confirmOrg`, `confirmExecution` (**required**).

Does nothing when the user already has it. Recorded, so `sfdt_ledger_undo` can remove the assignment.

#### `sfdt_permissions_fix`
Applies the grants the **repository** declares but the org is missing, for one object. **Mutating — requires `confirmExecution`.**
* **Arguments:** `object` (**required**), `org`, `dryRun`, `confirmOrg`, `confirmExecution` (**required**).

Only `missing-in-org` grants are applied. Grants the org has that source does not are left alone — removing access nobody asked to remove is a different decision, and a riskier one. Do not describe this as "syncing permissions"; it is one-directional by design.

#### `sfdt_ledger_list`
Lists recorded org changes, newest first, with the state each replaced. Read-only.
* **Arguments:** `limit` (optional).

`status` is derived: `applied`, `failed`, `undone`, or **`pending`** — pending means the change was recorded but its outcome never was, so the command may have been interrupted mid-write and the org should be checked before anything is undone.

#### `sfdt_ledger_undo`
Reverses a recorded change, restoring the state it replaced. **Mutating — requires `confirmExecution`.**
* **Arguments:** `id` (**required**), `confirmExecution` (**required**).

Appends a compensating entry rather than editing history. A second undo of the same change is refused, as is one recorded as failed.

#### `sfdt_permissions_matrix`
Shows what each profile and permission set **grants** on one object — object-level CRUD plus per-field read/edit. Read-only.
* **Arguments:**
  * `object` (string, **required**): sObject API name.
  * `user` (string, optional): username; narrows to that user's profile, permission sets and permission set groups. Requires an org.
  * `offline` (boolean, optional): read from the repository instead of an org. Cannot be combined with `user` — assignments are not in source.
  * `org` (string, optional): org alias.

**Never describe this result as "effective", "actual" or "final" access.** Muting permission sets subtract access inside a permission set group and are Metadata-API only, so they cannot be queried and a user's real access may be **less** than shown. Every response carries that caveat in `notes`; pass it on rather than dropping it.

An empty result is not "nobody has access" — Salesforce stores a permission entry only where access differs from the default.

#### `sfdt_permissions_drift`
Compares what the org grants on an object against what the repository declares. Read-only.
* **Arguments:**
  * `object` (string, **required**): sObject API name.
  * `org` (string, optional): org alias.

Verdicts: `extra-in-org` (granted in the org but absent from source — the one a security review cares about), `missing-in-org`, `changed`, and `only-in-org` / `only-in-repo` for a parent present on one side. Parents are matched by label, since the org knows them by id and the repo by filename.

#### `sfdt_packages_list`
Lists every package installed in the org, with its version and any annotation recorded in `.sfdt/packages.json`. Read-only.
* **Arguments:**
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

**Do not report `updateStatus` as though an API was checked.** Salesforce exposes no API for the latest available version of a managed package — AppExchange has no public API, and `SubscriberPackageVersion` is queryable only in a Dev Hub for packages you own. `update-available` means the installed version is behind one a **human recorded**; `unknown` means nothing was recorded to compare against, which is *not* "up to date"; `ahead-of-record` means the note is stale, not the org.

#### `sfdt_packages_compare`
Compares installed package versions between two orgs — the one update question that is fully answerable, since both are already authenticated. Read-only.
* **Arguments:**
  * `source` (string, **required**): source org alias.
  * `target` (string, optional): target org alias; defaults to `config.defaultOrg`.

Verdicts: `same`, `source-ahead`, `target-ahead`, `only-in-source`, `only-in-target`, and `unknown` — installed in both but a version could not be read. `unknown` is **not** the same as matching.

#### `sfdt_packages_note`
Records the vendor URL, the latest confirmed version, and the internal owner for one package. **Mutating — requires `confirmExecution`.**
* **Arguments:**
  * `namespace` (string, **required**): namespace prefix, or the name for an unmanaged package.
  * `url`, `latest`, `owner`, `notes` (strings, optional).
  * `confirmExecution` (boolean, **required**).

Writes `.sfdt/packages.json`, a **committed repo file**, so the annotation is shared and code-reviewed rather than trapped on one machine. Merges additively — fields not supplied are left alone, including keys written by a newer sfdt. `latest` must parse as a version or the write is refused.

#### `sfdt_flow_scan`
Analyzes a Salesforce org's Flows for quality issues and anti-patterns (via `@sfdt/flow-core`) — lists FlowDefinitions and fetches each active version from the org, then runs the health checks. Read-only.
* **Arguments:**
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

#### `sfdt_history`
Shows recent sfdt run history (audit/monitor/quality/test/deploy/agent-test) from the local SQLite run index — trend outcomes over time. Read-only.
* **Arguments:**
  * `type` (string, optional): filter to one run type.
  * `limit` (number, optional): max rows (default 30).

#### `sfdt_soql_search`
Finds sObjects in the org by name substring (schema search). Matches carry approximate record counts (`recordCounts`) and the objects over 200,000 records (`largeObjects`); when the counts cannot be read, `recordCountWarning` says why. Read-only.
* **Arguments:**
  * `term` (string, optional): case-insensitive substring matched against API names (omit for all).
  * `category` (enum, optional): `all` | `custom` | `standard` (default `all`).
  * `limit` (number, optional): max matches (default 100).
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

#### `sfdt_soql_describe`
Describes an sObject — fields (type, picklists, references), key prefix, child relationships, approximate record count (`recordCount`) and a `sizeHint` for objects over 200,000 records (`recordCountWarning` when the count cannot be read; `recordCountNote` when the org counts leave the object out, which sf does for objects with no counted records). Read-only.
* **Arguments:**
  * `sobject` (string, **required**): sObject API name.
  * `filter` (string, optional): only fields whose name/label contains this substring.
  * `tooling` (boolean, optional): describe a Tooling API object.
  * `org` (string, optional): org alias.

#### `sfdt_soql_validate`
Validates a SOQL query without executing it — local static checks plus an org `LIMIT 0` round-trip (degrades to local-only when the org is unreachable). Read-only.
* **Arguments:**
  * `query` (string, **required**): the SOQL query.
  * `org` (string, optional): org alias.

#### `sfdt_soql_plan`
Fetches the org's query plans for a SOQL query (REST explain endpoint — the query is never executed). Read-only.
* **Arguments:**
  * `query` (string, **required**): the SOQL query.
  * `org` (string, optional): org alias.

#### `sfdt_soql_query`
Executes a SOQL SELECT with a row bound enforced (`soql.defaultLimit`/`soql.maxLimit` — never unbounded); returns records plus truncation metadata. Read-only.
* **Arguments:**
  * `query` (string, **required**): the SOQL SELECT.
  * `limit` (number, optional): row bound (clamped to `soql.maxLimit`).
  * `tooling` (boolean, optional): query the Tooling API.
  * `org` (string, optional): org alias.

#### `sfdt_test`
Runs Apex tests via the enhanced test runner, optionally limited to specific classes. Consumes org test resources; not metadata-mutating.
* **Arguments:**
  * `org` (string, optional): org alias to run the tests in. Defaults to `config.defaultOrg`.
  * `classNames` (string[], optional): only run these Apex test classes.
* **Result:** `org`, `passed`, `failed`, `skipped`, `failures` (each `name`, `message`) and `coverage` (`testRun`, `orgWide`, `threshold`, `belowThreshold`). `threshold` is `testConfig.coverageThreshold`; `belowThreshold` is `true` when the coverage of the run is below it, which is not an error. `testRun` and `belowThreshold` are `null` when the run reported no coverage of its own. A failing test, a run without tests and results that cannot be read are errors with what is known in `data`.

#### `sfdt_data_export`
Exports a configured data set from the org into data files of the project, over an earlier export: a tree data set as record files with a plan, a bulk data set (`bulk.json` operations with a `query`) as one CSV per query over Bulk API v2. Changes no org. Not offered in read-only mode.
* **Arguments:**
  * `set` (string, **required**): data set name.
  * `org` (string, optional): org alias.
  * `wait` (integer, optional): for a bulk data set, minutes to wait for each export job. Defaults to `config.data.bulk.waitMinutes` (10).
* **Result:** for a tree data set `set`, `org`, `outputDir`, `planFile` and `records`. For a bulk data set `set`, `org`, `kind: "bulk"`, `waitMinutes`, `errorCount` and `operations` (each `sobject`, `file`, `status` and, by status, `records` and `outputFile`, `error` and `jobId`, or `reason`). A bulk export with a failed operation is an error with that same result: an export that did not finish within the wait names its job in `jobId` and in `error`, its file is not written, and the way on is a longer `wait`.

#### `sfdt_apex_logs`
Lists recent Apex debug logs, or retrieves one log body by Id. Read-only.
* **Arguments:**
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.
  * `logId` (string, optional): retrieve this log's body instead of listing.
  * `limit` (number, optional): max logs to list (default 20).

---

### 4. Release, Scratch Orgs & Data (Safety Guarded)

These mutate the repo or org and require `confirmExecution: true`, except the tools marked read-only.

#### `sfdt_retrieve`
Retrieves metadata from an org into the project. It **overwrites the local files of that metadata**, uncommitted changes included, and changes no org. **Requires `confirmExecution`.**
* **Arguments:** `metadata` (array of `Type` or `Type:Name`) or `manifest` (project-relative path), one of the two **required**; `org`, `confirmExecution` (**required**).
* **Result:** `retrieved` and `files` (each `type`, `fullName`, `state`, `filePath`). A component the org could not give is an error that names it; `data.files` lists what was written all the same.

#### `sfdt_release`
Builds a release: the manifest, a README for it, and the section of the version in the changelog. AI release notes are written only by `sfdt release` at a terminal. It only writes the files unless `commit` or `tag` asks for more, and it never pushes or deploys. **Requires `confirmExecution`.**
* **Arguments:** `version` (default: the version after the last one), `package`, `name`, `commit` (boolean, commit the release files), `tag` (boolean, tag that commit; needs `commit`), `confirmExecution` (**required**).
* **Result:** `version`, `package`, `files`, `notDeleted` (removed components that are not in `destructiveChanges.xml`, each with its reason), `committed`, `commit`, `tag`, `pushed`, `deployed`.
* **Errors:** nothing changed since the previous release; a changed file has no metadata type (the message lists the files; add files that are not metadata to `.forceignore`) or a type no manifest can list (the Data Cloud files of a `d360` folder); with `commit`, tracked files have uncommitted changes. Nothing is written in these cases.

#### `sfdt_scratch_create`
Creates a scratch org. **Requires `confirmExecution`.**
* **Arguments:** `alias`, `days`, `confirmExecution` (**required**).
* The Dev Hub, edition, snapshot, source org and release come from `scratch` in `.sfdt/config.json` (see `sfdt scratch` in [USAGE.md](./USAGE.md)); this tool and `sfdt_scratch_pool` have no arguments for them.

#### `sfdt_scratch_delete`
Deletes a scratch org by alias/username. **Requires `confirmExecution`.**
* **Arguments:** `target` (**required**), `confirmExecution` (**required**).

#### `sfdt_scratch_pool_status`
Shows the scratch-org pool: its size and the orgs in it. Read-only.
* **Arguments:** none.

#### `sfdt_scratch_pool`
Tops up the scratch-org pool. **Requires `confirmExecution`.**
* **Arguments:** `action` (`fill`, **required**), `size`, `confirmExecution` (**required**).

#### `sfdt_record_get`
Reads one record and reports which fields are editable, and why the rest are not. Read-only.
* **Arguments:** `id` (**required**), `sobject`, `org`.

#### `sfdt_record_edit`
Updates fields on one record. Non-editable and unknown fields are refused locally, with the reason, before anything is sent. **Requires `confirmExecution`.**
* **Arguments:** `id` (**required**), `fields` (**required**, object of API name → value), `sobject`, `org`, `dryRun`, `skipAssignmentRules` (skip the active lead and case assignment rules on this write), `confirmExecution` (**required**).

#### `sfdt_record_clone`
Creates a copy of a record from its createable fields, with optional overrides. **Requires `confirmExecution`.**
* **Arguments:** `id` (**required**), `fields`, `sobject`, `org`, `dryRun`, `skipAssignmentRules` (skip the active lead and case assignment rules on insert), `confirmExecution` (**required**).

#### `sfdt_data_import`
Imports a data set into the org. **Requires `confirmExecution`.**
* **Arguments:** `set` (**required**), `org`, `confirmExecution` (**required**).

#### `sfdt_data_load`
Loads a bulk data set (`bulk.json`) into the org over Bulk API v2 — insert, or upsert by external id. **Requires `confirmExecution`.**
* **Arguments:** `set` (**required**, must be a bulk data set), `org`, `wait` (minutes), `async` (queue the jobs: each operation returns `status: "queued"`, `jobId` and the `resume` command), `confirmExecution` (**required**).

#### `sfdt_data_delete`
Bulk-deletes a data set in the org: for each query it exports the matching record Ids with `sf data export bulk`, then deletes them with `sf data delete bulk --file`. Each fully deleted object reports `matched`, `deleted`, `failed` and `jobId`. When Salesforce rejects records, sf reports only the job id, so that object is an `error` with `matched`, `jobId` and sf's message (`sf data bulk results --job-id <id>` lists the records); an object whose counts sf did not report, or whose delete processed fewer records than the export matched, is an `error` too; a query that is not a plain SELECT of records from one object is `skipped` with a `reason` and nothing is deleted for it. Skipped are: an aggregate or grouping function (`COUNT`, `COUNT_DISTINCT`, `SUM`, `AVG`, `MIN`, `MAX`, `GROUPING`) anywhere in the select list, also inside another function (`FORMAT(SUM(Amount))`) or a child subquery; a `GROUP BY` or `HAVING` outside parentheses; a select-list function other than `toLabel`, `FORMAT`, `convertCurrency`, `convertTimezone`, `FIELDS`, `DISTANCE`, `GEOLOCATION`; a select list that is empty or holds anything besides field names, those functions, child subqueries and `TYPEOF … END`; a comment marker (`/*`, `*/`, `//`, `--`) outside a string literal; a `FROM` clause with a second object, with text after the object that is neither an alias nor a clause, or a second top-level `FROM`; and text that cannot be read as SOQL (not a SELECT with a top-level `FROM <object>`, not a string, an unclosed string literal, unbalanced parentheses, a control character, or a character outside a string literal other than letters, digits, whitespace and `_ . , ( ) = ! < > + - :`). Everything from the top-level `FROM` onward, `LIMIT` and `OFFSET` included, runs as written. Destructive — **requires `confirmExecution`.**
* **Arguments:** `set` (**required**), `org`, `confirmExecution` (**required**).

#### `sfdt_apex_trace_list`
Lists the Apex debug trace flags of the org. Read-only.
* **Arguments:** `org`.

#### `sfdt_apex_trace`
Starts or stops Apex debug trace flags: writes `TraceFlag` records, for a user or for one Apex class or trigger. A flag for a class or trigger sets the log levels of that code; a user trace flag is still needed to get a log. **Requires `confirmExecution`.**
* **Arguments:** `action` (`start` | `stop`, **required**), `org`, one of `user`, `class` and `trigger`, `duration` (minutes, start only), `debugLevel` (start only), `all` (stop only: every user's `USER_DEBUG` flags), `confirmExecution` (**required**).
* **Result:** `start` returns `traceFlagId`, `logType`, `user` and `userId` (or `class` or `trigger` with `tracedEntityId`), `debugLevel`, `debugLevelCreated`, `durationMinutes`, `startDate` and `expirationDate`; `stop` returns `deleted` and `ids`.
* User flags go through `sf apex trace`. With a Salesforce CLI that does not have that command, and for a class or trigger, the Tooling API is used. A flag the org refuses is an error and is not tried a second way.

#### `sfdt_apex_run`
Executes Anonymous Apex in the org from a project file or inline code, and returns the debug log of the run in `logs`. **Requires `confirmExecution`.**
* **Arguments:** `org`, `file` (project-relative path) or `apexCode` (inline), `debugLevel` (`NONE`, `DEBUGONLY`, `DB`, `PROFILING`, `CALLOUT` or `DETAIL`) or `categoryLevels` (array of `Category=Level`), not both, `confirmExecution` (**required**).
* `debugLevel` and `categoryLevels` are passed to `sf apex run`. An active trace flag of the user wins over them: the log then has the levels of the flag.

`sfdt apex capture -- <command>` (run a command and save the debug logs it left, see [USAGE.md](./USAGE.md)) has no MCP tool: it would run any command the caller names.

---

### 5. Context Budget Governance & Parking

When a tool result exceeds `mcp.parking.thresholdBytes`, the server writes the full payload to `.sfdt/cache/parked/<uuid>.json` and returns a lightweight envelope instead:

```json
{
  "_parked": true,
  "ref": "parked://<uuid>",
  "byteSize": 123456,
  "rowCount": 42,
  "preview": "...",
  "ttlMs": 86400000,
  "cacheScope": "session"
}
```

> [!NOTE]
> **Breaking envelope change:** the `expiresAt` ISO timestamp field was replaced by `ttlMs` + `cacheScope` to match the SEP-2549 cache metadata shape in the MCP 2026-07-28 release candidate. Consumers should treat `ttlMs` as relative to when the envelope was received.

#### `sfdt_get_parked_result`
Retrieves the full content of an oversized payload cached under `.sfdt/cache/parked/`.
* **Arguments:**
  * `ref` (string, required): The reference URI (e.g. `parked://<uuid>`).

---

## MCP RC Alignment (2026-07-28)

The server is aligned with the MCP 2026-07-28 release candidate at the application level. The pinned SDK (`~1.32.1`) predates the RC, so protocol-level negotiation is unchanged; the items below are sfdt's own surface:

* **No deprecated primitives.** The server advertises a tools-only capability — `Roots`, `Sampling`, and `Logging` (deprecated in the RC with a 12-month removal runway) are not exposed and must not be added.
* **Stateless per-request design.** Every tool call shells out to the sfdt CLI; no session state exists beyond the parked-file cache, matching the RC's stateless posture (SEP-2567).
* **SEP-2549 cache metadata.** `tools/list` responses include `ttlMs: 86400000, cacheScope: "session"` (the list does not change while the server runs, and depends on how it was started). Parked envelopes carry `ttlMs`/`cacheScope` instead of `expiresAt`. If a strict non-SDK client ever rejects the top-level fields on `tools/list`, relocating them into `_meta` is a one-line change.
* **W3C Trace Context (SEP-414).** `traceparent`/`tracestate` are read from `params._meta` on `tools/call`, validated, included in stderr audit logs for correlation, and echoed back in the result `_meta`.
* **Redacted audit logging.** Tool-call logs record the tool name, argument keys, payload size, and traceparent — never argument values.
* **Deferred until an RC-aware SDK ships:** consuming server-advertised `ttlMs` (sfdt has no MCP client of its own), and any Streamable HTTP transport (which would require `Mcp-Method`/`Mcp-Name` header enforcement plus an OAuth/OIDC story).

---

## Client Integration Examples

### As a Claude Code or Codex plugin

`agent-plugin/` in this repository bundles three things for coding agents:

| Part | File | What it does |
|---|---|---|
| Skills | `agent-plugin/skills` (the repository's `skills/`) | The sfdt agent skills |
| MCP server | `agent-plugin/.mcp.json` | Starts this server with `sfdt mcp start` (needs `sfdt` on the `PATH`) |
| Confirmation hook | `agent-plugin/hooks/sfdt-confirm.mjs` | Runs before each call of the agent's `Bash` tool and before the `sfdt_deploy`, `sfdt_quick_deploy`, `sfdt_rollback` and `sfdt_release` tools. Other shell tools, such as Claude Code's PowerShell tool on Windows, are not covered (see below) |

The marketplace files at the repository root list the plugin: `.claude-plugin/marketplace.json` for
Claude Code and `.agents/plugins/marketplace.json` for Codex. Nothing is published to a plugin
directory. To try it from a clone in Claude Code:

```text
/plugin marketplace add ./path/to/sfdt
/plugin install sfdt@sfdt
```

**What has not been run.** The Codex marketplace file (`.agents/plugins/marketplace.json`),
`${PLUGIN_ROOT}` in the Codex hook command, the hook's `deny` output and the `Bash` matcher have not
been tested in Codex; they follow Codex's documentation. The claims that Codex, Cursor and Windsurf
discover skills in `.agents/skills/` (used by `sfdt skills export --target agents`) are taken from
their documentation and were not tested with those agents. The Claude Code manifests are checked by
`claude plugin validate`, and the hook script by the repository's tests. `agent-plugin/skills` is a
symbolic link to the repository's `skills/`. A clone made without symbolic link support (Git on
Windows without developer mode, or with `core.symlinks=false`) leaves a small text file there instead
of the folder, so the plugin has no skills; that case has not been tested. Installing from a
marketplace added as a local folder, as above, was run with Claude Code 2.1.354: the installed copy
of the plugin holds the skills as real folders. Installing from a marketplace added by its Git
address has not been run. `claude plugin validate` warns that a linked folder is loaded only when it
points inside the plugin's installed folder (or, for a local marketplace folder read in place, inside
that folder), and `agent-plugin/skills` points outside `agent-plugin/`, so such an install may have
no skills. The MCP server entry and the hook do not depend on the link. Where the skills are missing,
`sfdt skills export --target claude` writes them into the project's `.claude/skills/`.

**Analysing a debug log: a server you add yourself.** sfdt saves debug logs (`sfdt apex logs get`,
`sfdt apex capture`) and sums up their governor limits; it has no tools that read a log for slow
methods, queries or its call tree. Certinia's
[`@certinia/apex-log-mcp`](https://github.com/certinia/debug-log-analyzer-mcp) (BSD-3-Clause; 2.1.0
when this was written; needs Node.js 22 or later) is an MCP server that does, from a log file on
disk such as the ones `sfdt apex capture` writes. The plugin does not contain it and does not start
it: `agent-plugin/.mcp.json` lists only sfdt. To use it, add it to your client's MCP configuration
yourself. This is the entry its README gives, with `--read-only` added:

```json
{
  "mcpServers": {
    "apex-log-mcp": {
      "command": "npx",
      "args": ["-y", "@certinia/apex-log-mcp", "--read-only"]
    }
  }
}
```

It is another project's code, run under your account: read its README before you add it. Besides
the tools that analyse a file, it has tools that run Anonymous Apex and create trace flags in an org
through the Salesforce CLI. `--read-only`, as above, refuses those two; its README also describes
`--deny-orgs` and `--deny-org-writes`. sfdt's confirmation hook and `confirmExecution` do not cover
its tools. sfdt has not been tested together with it.

**The hook.** `agent-plugin/hooks/sfdt-confirm.mjs` asks for the person's confirmation before a call
it takes for `sfdt deploy`, `sfdt rollback` or `sfdt release`. The plugin's hook files send it two
kinds of call: a command for the agent's `Bash` tool, and a call to one of the MCP tools
`sfdt_deploy`, `sfdt_quick_deploy`, `sfdt_rollback` and `sfdt_release`. What the person then sees:

- **Claude Code:** the hook answers `ask`, so the person approves or refuses the call in the client;
  the model cannot grant it itself (unlike `confirmExecution`).
- **Codex:** Codex hooks have no `ask`, so the hook denies the call with the reason, and the person
  runs the command themselves. (Not tested in Codex, as said above.)

Below, "asks" means that answer in either client. The hook comes with the plugin: the hook files
(`agent-plugin/hooks/hooks.json` for Claude Code, `agent-plugin/hooks/codex-hooks.json` for Codex)
register it, and sfdt has no setting of its own for it.

**It is a best-effort prompt: a guard against accidents, not a security boundary and not a
sandbox.** The hook runs nothing. It reads the text of the command, and the scripts and
`package.json` files it can find from that text, and looks for sfdt together with `deploy`,
`rollback` or `release`. It does not read a command the way a shell does. So a command can be
written, on purpose or not, that reaches one of the three without a prompt, and some commands that
would deploy nothing are asked about. A prompt is a reason to look at the call; no prompt is not a
sign that a call is harmless.

Protection for an org has to come from elsewhere, for example: from which orgs the `sf` CLI on that
machine is logged in to and what those users may do there (`sfdt deploy` and `sfdt rollback` deploy
through `sf`); from the agent client's own permission settings; and from reading a call before you
approve it. The CLI has brakes of its own, described in [USAGE.md](./USAGE.md), such as `--dry-run`
on `sfdt deploy` and `sfdt rollback`, and `--confirm-org`, which a non-interactive `sfdt rollback`
to a production org needs.

**What it asks about, for example.** In a project whose `package.json` has the script
`"ship": "sfdt deploy --org prod"` and whose `scripts/ship.sh` runs `sfdt deploy --org prod`:

- a direct call: `sfdt deploy --org prod`, `sfdt rollback --org prod`, `sfdt release 1.2.0`;
- one of these run by `sfdt apex capture`: `sfdt apex capture -- sfdt deploy --org prod`;
- a script that runs one: `npm run ship` (in `package.json`), `bash scripts/ship.sh` (a file it can read);
- a call to one of the four MCP tools. None of them takes `dryRun`, and they are asked about with it
  as well.

In that project it lets through, with no output, calls such as `sfdt deploy --dry-run`,
`sfdt deploy --help`, `sfdt doctor`, `npm test` and `git status`.

**What it does not catch, for example.** These are examples, not a list of every kind. Each was run
in the same project: the hook let the command through, and bash then ran it with a stand-in program
that recorded the `sfdt deploy` call (for the last example, the `sf` call).

- `sf$(echo dt) deploy --org prod`: the word sfdt is put together when the command runs.
- `cd "$DIR" && ./ship.sh`, with `DIR=scripts` in the environment: the command does not name the
  directory the script is in.
- `node build.js`, where the whole of `build.js` is
  `require("child_process").execSync("./scripts/ship.sh", { stdio: "inherit" });`: the path inside
  a `.js` file that does not start with `#!` is not looked up.
- `sf project deploy start --target-org prod`: a deploy that does not go through sfdt.

Claude Code's PowerShell tool on Windows is not covered either: the hook files have no matcher for
it, so a command run through that tool is not checked. Set the client's own permission rules for it.

**What it asks about although nothing would deploy, for example.** `echo "sfdt deploy"`, which only
prints the words, and `cat scripts/ship.sh` in the project above, which only reads the script.

**Time, and input it cannot read.** The hook gives itself 2,000 milliseconds: at its first look at
the clock after that it stops and asks, so its answer can come later than that. Two of the tests
time the whole process on inputs made to be slow, taking the fastest of up to three runs: one
requires the answer within 3,000 milliseconds for each of five such inputs, the other within 5,000
for the slowest input known. The hook files give the process 30 seconds. The tests also cover hook
input that is not a tool call (not JSON, no tool name, a `Bash` call with no command string): the
hook blocks it with exit code 2. In Claude Code, `onFailure: "block"` in
`agent-plugin/hooks/hooks.json` also blocks the call when the hook cannot start or times out.

**The exact rules** are in the comments of `agent-plugin/hooks/sfdt-confirm.mjs` and in
`test/agent-plugin.test.js`. This section does not restate them.

### Claude Code

Register the server with the `claude mcp add` command (add `--scope project` to write it to the project's `.mcp.json`, or `--scope user` for all projects):

```bash
claude mcp add sfdt -- node /absolute/path/to/sfdt/bin/sfdt.js mcp start
```

Or put this entry in the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "sfdt": {
      "command": "node",
      "args": ["/absolute/path/to/sfdt/bin/sfdt.js", "mcp", "start"]
    }
  }
}
```

### VS Code (SFDT extension)

The SFDT for Salesforce extension registers the server with VS Code's MCP server definition
provider API (`contributes.mcpServerDefinitionProviders`, id `sfdt.mcpServer`), so chat in VS Code,
and in editors built on it that support the API, lists **sfdt** without an `mcp.json` entry. The
server is `sfdt mcp start` (the `sfdt.cliPath` setting, default `sfdt`).

It is offered only for a Salesforce DX project: the first workspace folder when it holds
`sfdx-project.json`, or the project that folder is inside (the nearest folder above it with
`sfdx-project.json`, found the way the CLI finds it from the folder its commands run in). The
server starts in that project and its definition sets `SFDT_MCP_PROJECT_ROOTS` to it, so it serves
that project only: a `projectRoot` that names any other path, another checkout or a subfolder of
the project alike, is refused (see
[Pinning which projects a server will serve](#pinning-which-projects-a-server-will-serve)). With no
folder open, or with the project only in a subfolder of the workspace folder (a monorepo, say), no
server is offered; open the project folder itself. On Windows an npm-installed `sfdt` is started as
`node` and the CLI's entry point, without a shell. Changing `sfdt.cliPath` or the workspace
folders updates the definition, and so does creating or deleting an `sfdx-project.json` inside a
workspace folder. The extension is told only about files inside the workspace folders, so when
the workspace folder is inside the project and that project's `sfdx-project.json`, in a folder
above it, is created or deleted, reload the window to update the definition.

### Cursor

1. Open **Settings** -> **Features** -> **MCP**.
2. Click **+ Add New MCP Server**.
3. Set Name to `sfdt`.
4. Set Type to `stdio`.
5. Set Command to:
   ```bash
   node /absolute/path/to/sfdt/bin/sfdt.js mcp start
   ```
