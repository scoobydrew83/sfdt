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

### 1. Pre-Deployment Validation

#### `sfdt_preflight`
Runs standard pre-deployment validation checks (git state, branch naming, Apex quality checkpoints).
* **Arguments:**
  * `strict` (boolean, optional): Promote warnings to errors.

#### `sfdt_validate`
Validates a manifest deployment against the target org with `sf project deploy validate`: a check-only deployment that runs the chosen tests and deploys nothing. Returns `{ exitCode, validated, jobId, stdout, stderr }`; `jobId` is the validation job id (`0Af...`) to pass to `sfdt_quick_deploy`, or `null` when none was reported (for example a validation without tests). Preflight is not run; call `sfdt_preflight` first if you want it. The tool cannot deploy: it blanks `SFDT_DEPLOY_SOURCE_DIR` and `SFDT_VALIDATION_JOB_ID` for its run, so a value exported where the MCP server runs cannot turn it into a source-directory deploy or a quick deploy (`sfdt_deploy` with `dryRun: true` does the same).
* **Arguments:**
  * `targetOrg` (string, required): Org alias.
  * `manifest` (string, optional): Path to package.xml manifest.
  * `testLevel` (enum, optional): `NoTestRun` | `RunSpecifiedTests` | `RunLocalTests` | `RunAllTestsInOrg` | `RunRelevantTests`. `RunRelevantTests` is Beta, and Salesforce material advises against it in production pipelines; prefer `RunLocalTests` for production.
  * `testClasses` (array of strings, optional): Specific test classes to execute.

---

### 2. Deployment & Redeploy (Safety Guarded)

> [!CAUTION]
> Dangerous and modifying operations require passing `confirmExecution: true` as an explicit safety gate. If omitted or set to false, the tool will return a validation error and abort execution.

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
Performs a full metadata deployment to the target org.
* **Arguments:**
  * `targetOrg` (string, required): Org alias.
  * `manifest` (string, optional): Path to package.xml manifest.
  * `testLevel` (enum, optional): Test level. `RunRelevantTests` is Beta, and Salesforce material advises against it in production pipelines; smart deploy never uses it for production. Prefer `RunLocalTests` for production.
  * `testClasses` (array of strings, optional): Apex test classes.
  * `destructiveTiming` (enum, optional): `pre` | `post` | `none` | `only`.
  * `confirmExecution` (boolean, required): Set to `true` to acknowledge authorization.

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
  * `confirmOrg` (string, optional): Required when the org is production: repeat the org alias. An org not listed as a sandbox or scratch org by `sf org list` (or whose status cannot be read) counts as production; sandboxes and scratch orgs need no confirmation. The deploy uses `NoTestRun` for sandbox and scratch orgs and `RunLocalTests` otherwise.
  * `confirmExecution` (boolean, required): Set to `true` to acknowledge authorization.

#### `sfdt_notify`
Sends the latest audit or monitor snapshot to the configured notification channels (Slack, Teams, Google Chat, email, webhook). **Mutating: requires `confirmExecution`.** The snapshot is an org report and it leaves the machine.
* **Arguments:**
  * `type` (enum, optional): `audit` | `monitor` (default `monitor`).
  * `confirmExecution` (boolean, **required**): Set to `true` to acknowledge that the snapshot is published to external channels.

Runs `sfdt notify snapshot --json` and returns its `result`: `{ type, org, severity, attempted, sent, failed }`, where `attempted` and `sent` list channel names and `failed` lists `{ channel, error }`. If a channel fails or notifications are not configured, it returns the command's error envelope (`status`, `message`, and for a failed send `data` with the same summary). If the output is not JSON (the command could not start), it returns `{ exitCode, stdout, stderr }` unfiltered.

Each `failed[].error` is a short classified reason such as `http 404`, `http 307 redirect refused`, `dns lookup failed`, `timed out`, `tls error`, `recipient rejected`, `smtp authentication failed` or `webhook URL is not a valid http(s) URL`. It is built from fixed words, status numbers and error codes, never from a response body, SMTP reply or resolver message, and every value the channel resolved (webhook URL and its host and path, header values, SMTP host, user and password, sender and recipient addresses; whole values of four characters or more, and parts such as path segments of six or more) is masked from it. Not covered: channel names are returned as configured, and the `message` of a configuration error can name local file paths.

---

### 3. Analysis & Observe

#### `sfdt_drift`
Runs metadata drift checks between local directories and the target org.
* **Arguments:**
  * `org` (string, optional): Target org.

#### `sfdt_compare`
Compares metadata between two orgs, or local source and an org.
* **Arguments:**
  * `source` (string, required): Source org or "local".
  * `target` (string, required): Target org alias.

#### `sfdt_quality`
Runs Salesforce Code Analyzer on the project, runs only the ApexGuru org-side check, or generates an AI fix plan from the results.
* **Arguments:**
  * `fixPlan` (boolean, optional): Generate an AI-powered fix plan from the quality output.
  * `apexGuru` (boolean, optional): Run only the ApexGuru org-side analysis check. License/edition-gated — degrades to `skipped`/`warn`, never an error; returns `logs/apexguru-latest.json`.
  * `org` (string, optional): Target org alias for the ApexGuru check (default: the configured `defaultOrg`).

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
  * `check` (string, optional): A specific check id, `all` (default), or `backup`.
  * `org` (string, optional): Target org.
  * `backup` (boolean, optional): With `check: "all"`, also take a metadata backup.

  A backup reads the org named in `org` (or `defaultOrg`) and writes to `<monitoring.backupDir>/<org>-<timestamp>/` inside the project; in the folder name, every character of the org's name other than an ASCII letter, a digit, `_` or `-` is replaced by `_`. Every `sf` call of the backup names that org, so it does not use the Salesforce CLI's default org, and it does not write into the package directories. No retrieve of a backup runs in the project: each runs in a temporary Salesforce DX project of its own in the system's temporary folder, and the files are then moved into the backup folder. So a backup changes neither the project's source nor its source-tracking state, and a conflict between local source and the org does not keep a component out of it. Each temporary folder is deleted when its retrieve is done, has failed, or the backup is stopped by a signal it can react to; see **Backup** under `sfdt monitor` in `docs/USAGE.md` for when one can stay behind. With `check: "backup"` the tool returns the backup's result. With `check: "all"` and `backup: true` it returns the snapshot, and the backup is the entry with `id: "backup"` in `checks`. In both cases it returns the CLI's error envelope instead when the command failed before it had a result. The tool returns what the CLI prints on stdout: what the CLI prints on stderr (the warning for a metadata type that could not be listed, the warning for a setting that config loading refused) is not in the result.

  The inventory is what `sf org list metadata` returns for each type of `sf org list metadata-types`; a type that cannot be listed is left out, and the result does not say so. A backup that ran counts what is in the folder afterwards (`retrieved`, `total`, `files`). `status` is `ok` only when every component of the inventory has a file there, no reason was reported, and every Profile, PermissionSet, MutingPermissionSet and PermissionSetGroup file comes from one request that named the inventory (less a metadata type the Salesforce CLI reports it does not know). It is `warn` when at least one reason was reported and the folder holds a file, for example because components are missing or because files of those four types hold only part of their access. It is `error` in every other case: no file was written, the inventory is empty, components are missing and no reason was reported, the backup directory was refused, or the backup could not run. A result for a backup that was refused or could not run has no `retrieved`, `total` or `files`. `findings` holds the first 20 reasons, each with the components it is about in `batch`; in a `Partial backup` summary, `N reason(s) reported` counts all of them. A component counts only when the Salesforce CLI's report names a file for it and that file is on disk (a component that is written into the file of its parent, such as a single custom label, only when that file holds it), so files with no readable report count for nothing.

  The batches of a backup run side by side; a batch the Salesforce CLI ends with an error is retrieved once more on its own, and a batch that fails on a metadata type the Salesforce CLI does not know is retrieved again without that type, whose components become a reason. A Profile or PermissionSet file a batch writes holds only the access for the components of that batch, so after the batches, when they confirmed a component of these types, the backup retrieves the whole inventory once more in one request and keeps only those files from it. When that request is not made, fails, or reports no file for a component, the batch copies stay and the result is `warn` with a summary ending `N Profile or PermissionSet file(s) hold only part of their access`. The findings that name those components come last, so when 20 or more other findings come before them they are not in `findings`; the summary and the status still say that access is partial. A backup is never `ok` while a file of these types is a batch copy. A failure the Salesforce CLI reports without naming a component belongs to its batch. For a batch whose report can be read and does not say that the retrieve failed: when the batch wrote files, up to five such failures are quoted in the finding for its components that have neither a file nor a reason of their own or, when the batch has no such component, in a finding of their own with an empty `batch`; a batch that wrote no file at all has one finding with the first three reasons the Salesforce CLI gave.

  A `monitoring.backupDir` outside the project is refused before the backup reads the org (`error`). Config loading drops every absolute `monitoring.backupDir` and every one with a `..` part, also one that names a directory inside the project (unless `SFDT_ALLOW_UNSAFE_CONFIG=1` is set in the environment of the MCP server). The backup is then refused as well, with a summary that starts `Check failed: monitoring.backupDir was refused when the config was loaded`, and does not fall back to the default folder. With `check: "all"` only the backup entry is refused; the other checks run. A `monitoring.backupDir` that is, or is below, a symbolic link inside the project is refused before anything is retrieved, because a backup does not write through one. Two `.forceignore` files can apply to a backup, also in the temporary projects: the nearest one at or above the project's root folder filters what was downloaded, and the nearest one at or above the backup folder filters what is written (normally the same file; both are looked for up to the filesystem root, so either file can be in a folder above the project). When the nearest one at or above the backup folder can be read, sfdt refuses a `monitoring.backupDir` that the rules of that file exclude, or that has a path part starting with a dot below the folder holding that file (even where a rule of the file would re-include that part), before anything is retrieved, because the Salesforce CLI normally writes nothing into such a directory and still reports success. With no `.forceignore` at or above the backup folder, or when the nearest one cannot be read (it then excludes nothing), nothing is refused on these grounds.

#### `sfdt_docs`
Generates MkDocs-compatible documentation (custom objects + fields, Apex classes, Flows) with an optional AI project overview, or a Mermaid ER diagram.
* **Arguments:**
  * `action` (enum, optional): `generate` (default) | `diagram`.

#### `sfdt_coverage`
Reports Apex code coverage for an org — org-wide percentage plus per-class coverage. Read-only.
* **Arguments:**
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.

#### `sfdt_scan`
Fetches the complete metadata inventory of an org (all component types and members). Read-only.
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
  * `replay` (string, optional): `"new"` (default), `"all"` for the retention window, or a replay id.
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
* **Arguments:** `type`, `name` (both **required**), `enable` (**required**), `org`, `dryRun`, `production`, `confirmExecution` (**required**).

This changes how the org behaves for **every user, immediately**. The prior state is recorded, so `sfdt_ledger_undo` reverses it. Production is refused unless `production: true`; detection fails safe, so an org whose sandbox status cannot be read is treated as production.

#### `sfdt_permissions_grant`
Grants or removes field access for a **permission set**. **Mutating — requires `confirmExecution`.**
* **Arguments:** `parent`, `fields`, `level` (all **required**), `org`, `dryRun`, `production`, `confirmExecution` (**required**).

Profiles are refused: Salesforce does not permit direct updates to profile-owned permission entries. Use `level: "none"` to remove access.

#### `sfdt_permissions_fix`
Applies the grants the **repository** declares but the org is missing, for one object. **Mutating — requires `confirmExecution`.**
* **Arguments:** `object` (**required**), `org`, `dryRun`, `production`, `confirmExecution` (**required**).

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
  * `classNames` (string[], optional): only run these Apex test classes.

#### `sfdt_data_export`
Exports a configured data set from the org to local files. Read-only with respect to the org.
* **Arguments:**
  * `set` (string, **required**): data set name.
  * `org` (string, optional): org alias.

#### `sfdt_apex_logs`
Lists recent Apex debug logs, or retrieves one log body by Id. Read-only.
* **Arguments:**
  * `org` (string, optional): org alias; defaults to `config.defaultOrg`.
  * `logId` (string, optional): retrieve this log's body instead of listing.
  * `limit` (number, optional): max logs to list (default 20).

---

### 4. Release, Scratch Orgs & Data (Safety Guarded)

These mutate the repo or org and require `confirmExecution: true` (except the read-only `status`/`export` paths).

#### `sfdt_release`
Builds a release (manifest + release notes). **Requires `confirmExecution`.**
* **Arguments:** `version`, `package`, `name`, `confirmExecution` (**required**).

#### `sfdt_scratch_create`
Creates a scratch org. **Requires `confirmExecution`.**
* **Arguments:** `alias`, `days`, `confirmExecution` (**required**).

#### `sfdt_scratch_delete`
Deletes a scratch org by alias/username. **Requires `confirmExecution`.**
* **Arguments:** `target` (**required**), `confirmExecution` (**required**).

#### `sfdt_scratch_pool`
Inspects (`status`, read-only) or tops up (`fill`, requires `confirmExecution`) the scratch-org pool.
* **Arguments:** `action` (`status` | `fill`, **required**), `size`, `confirmExecution` (required for `fill`).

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

#### `sfdt_apex_trace`
Manages Apex debug trace flags. `list` is read-only; `start`/`stop` write `TraceFlag` records and **require `confirmExecution`.**
* **Arguments:** `action` (`start` | `stop` | `list`, **required**), `org`, `user`, `duration` (minutes, start only), `debugLevel` (start only), `all` (stop only), `confirmExecution` (required for `start`/`stop`).

#### `sfdt_apex_run`
Executes Anonymous Apex in the org from a project file or inline code. **Requires `confirmExecution`.**
* **Arguments:** `org`, `file` (project-relative path) or `apexCode` (inline), `confirmExecution` (**required**).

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
* **SEP-2549 cache metadata.** `tools/list` responses include `ttlMs: 86400000, cacheScope: "global"` (the catalog is static per process). Parked envelopes carry `ttlMs`/`cacheScope` instead of `expiresAt`. If a strict non-SDK client ever rejects the top-level fields on `tools/list`, relocating them into `_meta` is a one-line change.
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
- a `package.json` script that runs one: `npm run ship`;
- a shell script it can read that runs one: `bash scripts/ship.sh`;
- a call to one of the four MCP tools. `sfdt_deploy` with `dryRun: true` is let through; the other
  three do not take `dryRun`, and are asked about with it as well.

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
