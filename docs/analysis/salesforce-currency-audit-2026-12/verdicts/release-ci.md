# Verdicts: Release, changelog, PR and AI review helpers, notifications, CI templates and distribution

Part of the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md), December 2026. Salesforce evidence refs such as `devops-06` are claim ids in [../research/](../research/); `M1`-`M6` and letters `B`-`H` are in [../evidence/mechanical-findings.md](../evidence/mechanical-findings.md); "installed:" means the command or rule was read from the installed tool ([../evidence/](../evidence/)). Upgrade ids (`U001`) are listed in [../upgrade-backlog.md](../upgrade-backlog.md); defect ids (`D01`) in [../defect-checks.md](../defect-checks.md).

<a id="release-command-and-hub"></a>

## Release command and GUI Release Hub: Upgrade

- **Family id:** `release-command-and-hub`
- **Covers (2: cli 1, gui 1):** `cli:release`, `gui:release`
- **What it does:** `sfdt release` builds versioned package.xml and destructiveChanges.xml from the git diff since the last release, rolls the changelog, optionally writes AI release notes, then commits and tags. The GUI Release Hub steps through manifest, changelog, notes, validate, deploy and rollback.
- **Salesforce today:** Lifecycle Center (DevOps Center renamed, GA Winter '27) runs work-item pipelines through 26 `sf devops` commands (GA) but needs its org-side product; a third-party source says GitHub cloud and Bitbucket only, with no rollback. `sf project generate manifest` (GA) takes no git refs. `sf project deploy pipeline` is Beta. Packaging commands (GA) version packages only.
- **Added value in sfdt:** Versioned, reviewable release artefacts for unpackaged projects on any git host with no org-side install: rl-<version> manifests, destructive split, changelog roll, AI notes written with read-only tools (src/commands/release.js:113), tag, and a GUI validate, quick-deploy and rollback path.
- **Why this verdict:** No GA Salesforce tool produces a git-delta release manifest, and Lifecycle Center is a different, org-hosted model with narrower git-host support (devops-09, unverified). Keep. But the CLI path runs a separate bash writer with a stale type table and unconditional prompts, so releases can miss new metadata types and cannot run from agents or CI.
- **Judge confidence:** medium · **Impact:** high · **Effort:** M · **Serves:** teams, solo, agents
- **Risk:** Moving to the JS writer may change member lists for existing release folders; needs a parity test first.
- **Per surface:** CLI uses the bash writer; the GUI Release Hub already uses the JS writer and `sfdt deploy`, so the two surfaces can produce different manifests for the same diff until merged.
- **sfdt evidence:** `src/commands/release.js:54` (CLI delegates manifest generation to the bash script.); `src/commands/release.js:202` (Commit, tag, deploy and push prompts are unconditional inquirer calls.); `gui/src/pages/ReleaseHub/ManifestStep.jsx:34` (GUI builds the manifest through the JS git writer instead.); `gui/src/pages/ReleaseHub/DeployStep.jsx:232` (GUI already labels RunRelevantTests as Beta.)
- **Salesforce evidence:** devops-01 [GA] DevOps Center rebuilt as a native product and renamed Lifecycle Center in Winter '27.; devops-04 [GA] 26 sf devops commands; need a DevOps or Lifecycle Center org; no rollback command.; sf-cli-067 [GA] generate manifest accepts metadata, source-dir or from-org, never git refs.; devops-18 [GA] sf package version create and promote cover packaged releases only.; devops-05 [Beta] sf project deploy pipeline commands still Beta; watch only.
- **Upgrade items:**
  - `U051` [stale, effort M] Generate release manifests with the JS manifest engine behind `sfdt manifest`, resolving types from the Salesforce registry; stop calling the bash writer. (`src/commands/release.js:54`). Basis: mechanical G; sf-cli-067
  - `U052` [gap, effort S] Add a non-interactive mode (--yes, --no-commit, --no-tag, --json) and skip prompts without a TTY, so the sfdt_release MCP tool and CI can run a release. (`src/commands/release.js:202`). Basis: agents audience: mcp:sfdt_release exposes this command; oss-peers-03
  - `U053` [gap, effort S] Fail, rather than ask y/n, when changed files map to no metadata type; today a keypress ships a release without them. (`scripts/core/generate-release-manifest.sh:409`). Basis: mechanical G (70 types added since June 2025)
  - `U054` [stale, effort S] Replace the 63.0 API fallback in generated manifests with the api-version registry value (68.0 today). (`scripts/core/generate-release-manifest.sh:484`). Basis: mechanical F

<a id="release-manifest-shell-writer"></a>

## Bash release manifest generator: Merge

- **Family id:** `release-manifest-shell-writer` (check id V06)
- **Covers (1: script 1):** `script:core/generate-release-manifest.sh`
- **What it does:** 951-line bash script behind `sfdt release`: detects the next version from manifests or tags, diffs git since the last release, maps files to metadata types with scripts/lib/metadata-parser.sh, writes package.xml, destructiveChanges.xml and a README, and updates the changelog.
- **Salesforce today:** `sf project generate manifest` (GA) builds manifests from metadata names, source paths or an org, not from git. The installed deploy library registers 544 metadata types (GA), 70 added since June 2025. The official CLI's plugin discovery list points to community sfdx-git-delta for git deltas.
- **Added value in sfdt:** none demonstrated over sfdt's own JS manifest engine; version detection, per-package output paths and the README with deploy instructions are the only extras, and they are small to port.
- **Why this verdict:** It is a second git-diff-to-manifest writer beside `sfdt manifest`, fed by the shell type table deploy-core already marked for merging. Two writers can disagree on the same diff, and this one prompts interactively on unknown types and falls back to API 63.0.
- **Corrected after checks:** Checks confirmed the merge but found the script is the release orchestrator, not only a manifest writer, so more has to be ported than the judge listed.
- **Judge confidence:** high · **Impact:** medium · **Effort:** M · **Serves:** teams, solo
- **Risk:** Shell-only behaviours (multi-package paths, custom type patterns) must be ported or release contents change.
- **Per surface:** Aligns with deploy-core's shell-twin-libs merge of scripts/lib/metadata-parser.sh; do both in one change.
- **Deprecation path (corrected after checks):** No user-facing removal: sfdt release and the sfdt_release MCP tool keep their flags and rl-<version> file names. Port to the JS engine: version detection, README output, the clean-tree and tag-exists guards, previous-tag and branch-divergence resolution, the move of Unreleased changelog entries, destructiveChanges output and the manifest layout options. Ship one minor release with a parity test covering each, update the release tests, USAGE.md and the skill's command reference, then delete the script with the bash mapper.
- **sfdt evidence:** `scripts/core/generate-release-manifest.sh:27` (Sources the hand-kept shell type mapper.); `scripts/core/generate-release-manifest.sh:409` (Interactive y/n when changed files have no known type.); `scripts/core/generate-release-manifest.sh:484` (Hard-coded 63.0 API version fallback.); `gui/src/pages/ReleaseHub/ManifestStep.jsx:34` (GUI release flow already uses the JS writer.)
- **Salesforce evidence:** sf-cli-067 [GA] First-party manifest command has no git input, so a writer is still needed.; installed: @salesforce/source-deploy-retrieve 13.14.5 [GA] Registry of 544 metadata types (mechanical G).; sf-cli-066 [CommunityOSS] sf plugins discover lists sfdx-git-delta for delta manifests.
- **Independent checks:**
  - Salesforce capability real and GA? **holds**. sf project generate manifest has --metadata, --source-dir, --from-org and no git-ref flag, so a git-diff writer is still needed; sf plugins discover points to community sfdx-git-delta. Merge rests mainly on sfdt internals.
  - Claim about sfdt code accurate? **partly**. Refs accurate. Missed live consumers: MCP sfdt_release tool and release tests depend on the script; it also owns changelog update and SFDT_MANIFEST_LAYOUT/package-dir handling. Merge into JS engine must carry these, not just version and README.
  - Added-value argument holds? **holds**. Merge stands: two git-diff manifest writers with different type tables, and this one blocks on a y/n prompt the MCP release tool cannot answer. But the script is the release orchestrator, not only a writer, so the judge's port list is too short.

<a id="changelog"></a>

## Changelog management: Keep

- **Family id:** `changelog`
- **Covers (5: cli 4, script 1):** `cli:changelog`, `cli:changelog generate`, `cli:changelog release`, `cli:changelog check`, `script:lib/changelog-utils.sh`
- **What it does:** Maintains a Keep-a-Changelog file per project or package: `generate` drafts [Unreleased] entries from git history with AI, `release` moves them under a version, `check` warns when git has changes but [Unreleased] is empty. Shell helpers also feed preflight and release.
- **Salesforce today:** Nothing first-party. The installed CLI's 287 commands include no changelog command (`sf info releasenotes display` shows the CLI's own notes). Lifecycle Center (GA) tracks work items in the org, not a changelog file in the repository.
- **Added value in sfdt:** Per-package changelog files tied to release manifests and preflight, with AI drafting that pre-gathers git history and grants the model read-only tools (src/commands/changelog.js:115).
- **Why this verdict:** No Salesforce equivalent exists, so there is nothing to defer to, and the feature has no Salesforce command or API dependency that can go stale. It is small glue the release and preflight flows rely on. Keep without further investment; `check` is only an empty-or-not test.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** teams, solo
- **Risk:** Low. Preflight, deployment-assistant and release scripts source the shell helpers, so removal would ripple.
- **sfdt evidence:** `src/commands/changelog.js:41` (AI generate subcommand for [Unreleased] entries.); `src/commands/changelog.js:187` (release and check shell out to changelog-utils.sh.); `scripts/lib/changelog-utils.sh:88` (move_unreleased_to_version performs the version roll.)
- **Salesforce evidence:** installed: sf commands digest (@salesforce/cli 2.161.16) [GA] No changelog command among the installed commands.; devops-04 [GA] Lifecycle Center tracks work items, not repository changelogs.

<a id="pr-description"></a>

## AI pull-request description and Slack summary: Upgrade

- **Family id:** `pr-description`
- **Covers (1: cli 1):** `cli:pr-description`
- **What it does:** `sfdt pr-description` sends commit subjects and a metadata-component breakdown of base..head to the configured AI provider and returns a PR description (GitHub or markdown) or a Slack message, to stdout or a file.
- **Salesforce today:** `sf devops review create` (GA, DevOps or Lifecycle Center orgs only) opens a pull request for a work item branch but does not write its description. No description generator appears in the installed CLI or the digests. Agentforce Vibes (GA, licensing not stated) could draft one ad hoc inside the IDE.
- **Added value in sfdt:** Salesforce-aware summary: components grouped by metadata type with additive and destructive counts (src/commands/prDescription.js:11), a Slack format, git-ref validation, and it works with any AI provider and git host.
- **Why this verdict:** No GA Salesforce equivalent; cheap and useful for teams and consultants. Its Salesforce-specific part, the component breakdown, comes from the hand-written suffix table, so newer metadata types drop out of descriptions. The fix rides on the registry change already listed in deploy-core.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** teams, solo
- **Risk:** Low; output quality depends on the configured model.
- **sfdt evidence:** `src/commands/prDescription.js:11` (Component breakdown comes from the suffix-table mapper.); `src/lib/metadata-mapper.js:146` (Files with no known type go to an unknown list.)
- **Salesforce evidence:** installed: sf devops review create [GA] Creates a PR for a work item branch; DevOps Center org required.; installed: @salesforce/source-deploy-retrieve 13.14.5 [GA] 544 registered types; sfdt's table covers a fraction (mechanical G).; vscode-ide-12 [GA] Agentforce Vibes 2.0 GA; IDE agent, licensing not stated.
- **Upgrade items:**
  - `U055` [stale, effort S] Build the component breakdown from the registry-backed mapper and list unmapped changed files in the prompt instead of dropping them. (`src/commands/prDescription.js:11`). Basis: mechanical G

<a id="pr-comment"></a>

## Pull-request comment helper: Upgrade

- **Family id:** `pr-comment`
- **Covers (2: cli 2):** `cli:pr`, `cli:pr comment`
- **What it does:** `sfdt pr comment` posts a redacted markdown comment on the current GitHub pull request through the gh CLI: the latest audit or monitor snapshot summary, a file, or inline text. Also exposed as the MCP tool sfdt_pr_comment.
- **Salesforce today:** The official Code Analyzer GitHub Action v2 (GA) posts a PR review with static-analysis findings, on GitHub only. `sf devops review create` (GA) opens PRs inside Lifecycle Center pipelines. Nothing first-party comments deploy, test or org-health results on a pull request.
- **Added value in sfdt:** Puts sfdt results where reviewers read them, with secrets redacted and the target limited to a PR number in the current repository (src/lib/github-pr.js:30).
- **Why this verdict:** No GA Salesforce equivalent for deploy or org-health PR feedback. But it only speaks GitHub while `sfdt ci init` generates GitLab, Azure and Bitbucket pipelines, and it renders only audit and monitor snapshots although the command description promises deploy results. Fix reach first.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** teams, agents
- **Risk:** Each provider needs its own token scope and redaction test; posting org data to PRs is a disclosure path.
- **sfdt evidence:** `src/lib/github-pr.js:57` (Only transport is `gh pr comment`.); `src/commands/pr.js:33` (Snapshot types limited to audit and monitor.); `src/lib/ci-capabilities.js:11` (CI templates cover four providers.)
- **Salesforce evidence:** code-quality-17 [GA] run-code-analyzer v2 creates a PR review; GitHub only, Code Analyzer findings only.; installed: sf devops review create [GA] Opens a PR for a work item; needs DevOps Center org.; oss-peers-02 [CommunityOSS] sfdx-hardis 8.0 redesigned its pull request comments.
- **Upgrade items:**
  - `U056` [gap, effort M] Add merge-request and PR comment back ends for GitLab, Azure DevOps and Bitbucket using each CI's job token, matching the four providers `ci init` supports. (`src/lib/github-pr.js:57`). Basis: sfdt source check (src/lib/ci-capabilities.js:11); oss-peers-02
  - `U057` [gap, effort M] Add deploy or validation, test, coverage and quality summary types, and update one sticky comment instead of adding a new one per run. (`src/commands/pr.js:33`). Basis: oss-peers-02; code-quality-17
  - `U058` [gap, effort S] Add an opt-in comment step to the generated deploy templates so validation results reach the PR. (`scripts/ci/github-deploy.yml:41`). Basis: code-quality-17

<a id="ai-code-review"></a>

## AI review of the branch diff: Upgrade

- **Family id:** `ai-code-review`
- **Covers (2: cli 1, gui 1):** `cli:review`, `gui:review`
- **What it does:** `sfdt review` sends the branch diff against a base, plus project settings, affected metadata types, recent test runs and preflight status, to the configured AI provider with a fixed Salesforce rubric and read-only tools. The GUI page streams the same review.
- **Salesforce today:** Code Analyzer v5 (GA) gives rule-based review and its GitHub Action v2 (GA) posts a PR review. Agentforce Vibes 2.0 (GA; licensing not stated, Developer Edition capped at 110 requests a month) with the official skill pack's platform-apex-generate skill does agent-led Apex review inside an IDE. No headless first-party LLM diff review is in evidence.
- **Added value in sfdt:** A provider-agnostic, headless diff review grounded in project state (src/commands/review.js:63) with read-only tools (src/commands/review.js:91); needs no Salesforce licence, IDE or org.
- **Why this verdict:** Worth keeping for solo developers and teams without Vibes. But the rubric is stale against Salesforce's own guidance, it asks the model to rediscover what Code Analyzer detects deterministically, and it has no machine output or exit code, so it cannot gate CI.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** solo, teams
- **Risk:** LLM findings are unverified; a stale rubric can push developers toward code that sfdt's own scanner rejects.
- **sfdt evidence:** `src/lib/prompts.js:122` (Rubric flags missing WITH SECURITY_ENFORCED as a security finding.); `src/lib/api-readiness.js:5` (sfdt's own scanner says that clause no longer compiles at v67.); `src/commands/review.js:87` (Whole diff appended with no size cap or path filter.); `src/commands/review.js:89` (Output is streamed text only; no JSON, exit code or PR comment.)
- **Salesforce evidence:** sf-cli-063 [GA] Code Analyzer v5 is the supported static-analysis CLI.; code-quality-17 [GA] Official action creates a PR review and severity outputs on GitHub.; package: @salesforce/afv-skills 1.75.0 skills/platform-apex-generate/SKILL.md:139 [GA] USER_MODE is the default for Apex at API 67.0 and later; pack may change.; vscode-ide-12 [GA] Agentforce Vibes 2.0 GA; licensing not stated.; vscode-ide-14 [GA] Developer Edition gets 110 requests and 1.5M tokens a month.
- **Upgrade items:**
  - `U059` [stale, effort S] Rewrite the Security rubric line to recommend WITH USER_MODE and AccessLevel.USER_MODE, version-aware from sourceApiVersion, and stop recommending WITH SECURITY_ENFORCED, which sfdt's own API 67 scanner flags. (`src/lib/prompts.js:122`). Basis: afv-skills 1.75.0 platform-apex-generate SKILL.md:139; src/lib/api-readiness.js:5
  - `U060` [gap, effort M] Run `sf code-analyzer run` on the changed files and pass its findings as grounding, so the model triages and explains instead of hunting rule-detectable issues. (`src/commands/review.js:63`). Basis: sf-cli-063; code-quality-05
  - `U061` [gap, effort M] Add --json or SARIF output, a severity-based exit code and a --comment option that posts through `sfdt pr comment`. (`src/commands/review.js:89`). Basis: code-quality-17
  - `U062` [gap, effort S] Limit the diff to package directories and cap its size; today lockfiles and static resources go to the model too. (`src/commands/review.js:87`). Basis: sfdt source check

<a id="deploy-error-explain"></a>

## Deployment error explanation: Upgrade

- **Family id:** `deploy-error-explain`
- **Covers (2: cli 1, gui 1):** `cli:explain`, `gui:explain`
- **What it does:** `sfdt explain` reads a deploy log (file, stdin or newest log), prints offline hints from eight regex patterns, then optionally asks the configured AI for error type, root cause, failing components and fixes. The GUI page offers the same on stored logs.
- **Salesforce today:** The CLI prints raw component failures and, since 2.151.7, deploy notifications (GA). The official skill pack's platform-metadata-deploy skill (GA-labelled, may change between releases) guides agents to triage componentFailures and lists common failure patterns. Lifecycle Center says Agentforce can help resolve deployment failures; maturity not stated (devops-03).
- **Added value in sfdt:** Pipe-friendly diagnosis that works offline first (src/lib/explain-heuristics.js:6) and adds deploy history, preflight and test context to an AI pass with any provider; usable on CI logs and in the GUI without an IDE agent.
- **Why this verdict:** No GA Salesforce explainer exists outside agent skills, so keep. The implementation is behind what Salesforce's own skill does: it pattern-matches English text instead of reading the structured deploy result, knows eight errors, and by default may pick a log that is not a deploy log.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** M · **Serves:** solo, teams
- **Risk:** English-only patterns fail silently on wording changes; AI advice may cite outdated commands.
- **sfdt evidence:** `src/lib/explain-heuristics.js:6` (Eight regex patterns over English log text.); `src/commands/explain.js:50` (Heuristic pass always runs before the optional AI pass.); `src/lib/prompts.js:161` (Prompt asks the model to recall sf commands unaided.); `docs/USAGE.md:804` (Example pipes the deprecated alias sf deploy metadata.)
- **Salesforce evidence:** sf-cli-018 [GA] Deploy notifications print in deploy output since CLI 2.151.7.; package: @salesforce/afv-skills 1.75.0 skills/platform-metadata-deploy/SKILL.md:178 [GA] Official skill triages from result.details.componentFailures; pack may change.; sf-cli-045 [GA] 2026 command renames show why recalled commands go stale.; oss-peers-06 [CommunityOSS] sfdx-hardis offers coding-agent auto-fix of deployment errors.
- **Upgrade items:**
  - `U063` [gap, effort M] Read the structured deploy result first (componentFailures and test failures from `sf project deploy start|report --json`); keep regex only for pasted text. (`src/lib/explain-heuristics.js:6`). Basis: afv-skills 1.75.0 platform-metadata-deploy SKILL.md:178
  - `U064` [gap, effort S] Extend the offline catalogue: dependency ordering, CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY, test failures and API-version retirement notices. (`src/lib/explain-heuristics.js:8`). Basis: afv-skills platform-metadata-deploy SKILL.md:240; sf-cli-018
  - `U065` [gap, effort S] Make the default pick the latest deploy log or deploy-history entry, not the newest log or text file of any kind. (`src/commands/explain.js:29`). Basis: sfdt source check
  - `U066` [stale, effort S] Give the prompt the current sf command names instead of asking the model to recall them. (`src/lib/prompts.js:161`). Basis: sf-cli-045
  - `U067` [stale, effort S] Replace the `sf deploy metadata` alias in the usage example with `sf project deploy start`. (`docs/USAGE.md:804`). Basis: mechanical B

<a id="notifications"></a>

## Notification dispatcher: Keep

- **Family id:** `notifications`
- **Covers (2: cli 1, gui 1):** `cli:notify`, `gui:notifications`
- **What it does:** `sfdt notify <event>` and --notify flags send deploy, test, release and snapshot events to configured channels (Slack, Teams, Google Chat, generic webhook, email) with per-channel event and severity filters, env-var secrets and redaction. The GUI page lists channels and sends a test.
- **Salesforce today:** Nothing first-party for CLI or CI notifications: the installed CLI has no notify command and the digests show no Lifecycle Center webhook feature. Deploy notifications in `sf project deploy start` (GA) are advisories printed in deploy output, not messages to a channel.
- **Added value in sfdt:** One dispatcher for every sfdt workflow, with secrets by env-var name, whole-message redaction before send (src/lib/notifier.js:191) and no following of redirects (src/lib/notifier.js:121); generated CI templates pass --notify out of the box.
- **Why this verdict:** No Salesforce capability to defer to and no Salesforce dependency that can go stale. It is the outlet for the monitor, audit and deploy results that CI produces. Keep; the one open currency question concerns Microsoft Teams, not Salesforce.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo
- **Risk:** The Teams channel relies on a format the code itself calls legacy; see needsResearch.
- **Per surface:** The MCP tool sfdt_notify lacks confirmExecution; that item is tracked in agent-surface (mcp-org-health-reporting).
- **sfdt evidence:** `src/lib/notifier.js:191` (Message redacted before any channel send.); `src/lib/notifier-formatters.js:115` (Teams payload is the legacy MessageCard connector format.); `src/commands/notify.js:98` (Event list covers deploy, test, release, harness and snapshot.); `scripts/ci/github-release.yml:45` (Release template calls deploy with --notify.)
- **Salesforce evidence:** installed: sf commands digest (@salesforce/cli 2.161.16) [GA] No notification command in the installed CLI.; sf-cli-018 [GA] Deploy notifications are in-output advisories only.; oss-peers-05 [CommunityOSS] sfdx-hardis ships comparable monitoring notifications.

<a id="ci-pipeline-templates"></a>

## CI pipeline generator and templates: Upgrade

- **Family id:** `ci-pipeline-templates`
- **Covers (21: cli 2, ci 19):** `cli:ci`, `cli:ci init`, `ci:azure-deploy.yml`, `ci:azure-monitor.yml`, `ci:azure-release.yml`, `ci:azure-scratch.yml`, `ci:bitbucket-deploy.yml`, `ci:bitbucket-monitor.yml`, `ci:bitbucket-release.yml`, `ci:bitbucket-scratch.yml`, `ci:github-deploy.action.yml`, `ci:github-deploy.yml`, `ci:github-monitor.action.yml`, `ci:github-monitor.yml`, `ci:github-release.action.yml`, `ci:github-release.yml`, `ci:github-scratch.yml`, `ci:gitlab-deploy.yml`, `ci:gitlab-monitor.yml`, `ci:gitlab-release.yml`, `ci:gitlab-scratch.yml`
- **What it does:** `sfdt ci init` renders pipeline files for GitHub, GitLab, Azure and Bitbucket in four types (monitor, smart-delta validation, release deploy, scratch-org CI), with sfdx-url or JWT auth and npx, Docker or composite-action runners. Interpolated values are charset-validated before writing.
- **Salesforce today:** No official customer pipeline templates or setup action were found (devops-16: salesforcecli/github-workflows targets plugin maintainers). Salesforce ships CLI Docker images (GA), the Code Analyzer GitHub Action v2 (GA) and Lifecycle Center pipelines (GA, org-hosted; GitHub and Bitbucket only per a third-party source). Scratch org snapshots are GA; RunRelevantTests is Beta.
- **Added value in sfdt:** Working delta-validate and release pipelines for four CI hosts in one command, including GitLab and Azure, which Lifecycle Center reportedly does not support, with injection-safe interpolation (src/commands/ci.js:48) and private key-file handling for JWT.
- **Why this verdict:** Every sf command and flag in the templates exists in CLI 2.161.16, so nothing is broken. They lag 2026 changes: auth-URL secrets under token rotation, external client app Dev Hubs, runtimes the quality step needs, and official building blocks they could call.
- **Judge confidence:** medium · **Impact:** high · **Effort:** M · **Serves:** teams, solo
- **Risk:** Changing the default auth method affects users regenerating pipelines; keep sfdx-url selectable.
- **Per surface:** All 19 templates share one verdict. Scratch templates call raw sf commands; the rest call sfdt. Generated GitHub workflows pin older action majors (checkout@v4, setup-node@v4) than action.yml (setup-node@v7).
- **sfdt evidence:** `src/commands/ci.js:136` (sfdx-url is the default auth method.); `src/commands/ci.js:48` (Template values validated against a safe character set.); `scripts/ci/github-scratch.yml:30` (Scratch flow: create, deploy, test, always delete; all flags current.); `scripts/ci/partials/gitlab-quality.yml:1` (Quality step runs in the job image; failure is ignored.); `src/lib/ci-templates.js:29` (Secret doc already points to sf org auth show-sfdx-auth-url.)
- **Salesforce evidence:** installed: sf org login sfdx-url, org login jwt, org create scratch, apex run test, org delete scratch [GA] Every flag the templates use exists in 2.161.16.; sf-cli-019 [GA] Refresh Token Rotation can invalidate a stored SFDX auth URL; SF_SKIP_SCRATCH_ORG_CHECK speeds JWT login.; sf-cli-020 [GA] External client app Dev Hubs need two env vars for scratch creation.; sf-cli-012 [GA] Auth URLs redacted from org display; show-sfdx-auth-url replaces it.; code-quality-17 [GA] Official Code Analyzer action v2 for GitHub.; code-quality-04 [GA] Flow engine needs Python, SFGE needs Java.; devops-13 [GA] Scratch org snapshots, 90-day expiry.; devops-04 [GA] Lifecycle Center CLI needs its org product.; devops-06 [Beta] RunRelevantTests still Beta; do not default to it.
- **Upgrade items:**
  - `U068` [stale, effort S] Make JWT the documented default and warn that a stored SFDX auth URL can stop working once Refresh Token Rotation rotates its token. (`src/commands/ci.js:136`). Basis: sf-cli-019; sf-cli-036
  - `U069` [gap, effort S] In scratch templates with JWT, document or set SF_SCRATCH_SIGNUP_CONNECTED_APP and SF_SCRATCH_SIGNUP_CALLBACK_URL for Dev Hubs authorised through an external client app. (`scripts/ci/github-scratch.yml:30`). Basis: sf-cli-020
  - `U070` [gap, effort S] Provide a Java runtime (and Python in the sfdt image) for the quality step in GitLab and Bitbucket container jobs; engines needing them cannot run and the failure is ignored. (`scripts/ci/partials/gitlab-quality.yml:1`). Basis: code-quality-04; code-quality-05
  - `U071` [gap, effort S] On GitHub, offer forcedotcom/run-code-analyzer@v2 as the quality step (PR review, job summary, severity outputs) beside the custom SARIF upload. (`scripts/ci/partials/github-quality.yml:2`). Basis: code-quality-17
  - `U072` [gap, effort S] Add optional --snapshot support to scratch templates and SF_SKIP_SCRATCH_ORG_CHECK on JWT login for faster runs. (`scripts/ci/github-scratch.yml:30`). Basis: devops-13; devops-14; sf-cli-019

<a id="github-action"></a>

## Composite GitHub Action: Keep

- **Family id:** `github-action`
- **Covers (1: dist 1):** `dist:action.yml`
- **What it does:** Composite GitHub Action that sets up Node, installs the Salesforce CLI and a pinned @sfdt/cli, optionally authenticates with an SFDX auth URL or JWT, and runs one sfdt command from a JSON argument array without a shell.
- **Salesforce today:** No official setup or deploy action for customers was found (devops-16: salesforcecli/github-workflows is aimed at CLI plugin maintainers). The only customer-facing official action in evidence is forcedotcom/run-code-analyzer v2 (GA), for static analysis only.
- **Added value in sfdt:** One step replaces setup, install and auth; the CLI version is pinned to the action ref; arguments are passed without a shell (action.yml:209); the JWT key goes to a private temp file that is removed (action.yml:187).
- **Why this verdict:** Nothing first-party to defer to, and both login commands and the flags it uses are current in CLI 2.161.16. It is the distribution channel the GitHub action-runner templates rely on. Keep.
- **Judge confidence:** medium · **Impact:** medium · **Effort:** S · **Serves:** teams, solo
- **Risk:** If Salesforce publishes an official setup action, the install and auth half should switch to it.
- **sfdt evidence:** `action.yml:164` (SFDX auth URL login through --sfdx-url-stdin.); `action.yml:190` (JWT login with current flag names.); `action.yml:209` (Arguments read from JSON and spawned without a shell.)
- **Salesforce evidence:** installed: sf org login sfdx-url, sf org login jwt [GA] Flags --sfdx-url-stdin, --jwt-key-file, --client-id and --set-default present.; code-quality-17 [GA] Only official customer action covers Code Analyzer.; sf-cli-003 [GA] CLI needs Node 22 or later; action defaults to 22.

<a id="docker-image"></a>

## sfdt Docker image: Upgrade

- **Family id:** `docker-image`
- **Covers (1: dist 1):** `dist:Dockerfile`
- **What it does:** Docker image (node:22-slim plus git, bash, jq, curl, the Salesforce CLI and the published @sfdt/cli) for running sfdt against a mounted project and as the job image for `sfdt ci init --runner docker` on GitLab and Bitbucket. Published for amd64 and arm64.
- **Salesforce today:** Salesforce publishes official salesforce/cli images (GA): slim with the CLI and OpenJDK 11, full with Node, OpenJDK 11 and utilities such as jq, tagged per version and release channel. Only amd64 manifests were seen in the newest tags sampled.
- **Added value in sfdt:** sfdt preinstalled on Node 22 (22.15 or later is needed for node:sqlite) and built for amd64 and arm64 (.github/workflows/docker-publish.yml:130), so GitLab and Bitbucket jobs skip per-run installs.
- **Why this verdict:** The official image is GA but lacks sfdt and, from what was sampled, arm64, so a full hand-over would lose something. The image still needs work: no Java or Python for the Code Analyzer engines `sfdt quality` drives, and its bundled Salesforce CLI ages between sfdt releases.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** teams
- **Risk:** Java and Python grow the image; rebasing on the official image could drop arm64.
- **sfdt evidence:** `Dockerfile:28` (Base image node:22-slim.); `Dockerfile:34` (System packages are git, bash, jq, curl; no Java or Python.); `Dockerfile:39` (Salesforce CLI installed at @latest when the image is built.); `.github/workflows/docker-publish.yml:13` (Image is built on sfdt release or manual dispatch, not on a schedule.)
- **Salesforce evidence:** devops-15 [GA] Official salesforce/cli images, slim and full flavours.; sf-cli-006 [GA] Sampled tags amd64 only; OpenJDK 11 bundled.; code-quality-04 [GA] Flow engine needs Python, SFGE needs Java.; sf-cli-001 [GA] Salesforce supports only the most current CLI version; weekly releases.
- **Upgrade items:**
  - `U073` [gap, effort S] Add a Java runtime and Python so `sfdt quality` can run Code Analyzer's Java and Python based engines inside the image. (`Dockerfile:34`). Basis: code-quality-04; code-quality-05
  - `U074` [stale, effort S] Rebuild the image on a weekly schedule so the bundled Salesforce CLI tracks Salesforce's weekly releases. (`.github/workflows/docker-publish.yml:13`). Basis: sf-cli-001
  - `U075` [gap, effort S] Evaluate rebasing on salesforce/cli:latest-full, keeping only the sfdt layer, once its Node version, Java version and arm64 availability are confirmed. (`Dockerfile:28`). Basis: devops-15; sf-cli-006; sf-cli-003

<a id="install-script"></a>

## Shell installer: Keep

- **Family id:** `install-script`
- **Covers (1: dist 1):** `dist:install.sh`
- **What it does:** Pipe-to-bash installer that checks Node 22.15 or later, npm, the Salesforce CLI, jq, bash 4 and optionally gh, warns about an unwritable npm prefix without using sudo, then runs `npm install -g @sfdt/cli`.
- **Salesforce today:** Not applicable: Salesforce distributes its own CLI through installers, TAR files, npm and Docker (GA) and has no role in installing third-party tools. The CLI itself requires Node 22 or later for npm installs (GA).
- **Added value in sfdt:** Fails early with a clear message on the Node 22.15 floor (install.sh:52) and on a missing sf or jq (install.sh:69), which a bare npm install would only reveal at first run.
- **Why this verdict:** Small, current and harmless: the Node floor matches the package and the Salesforce CLI install hint uses a supported channel. No Salesforce capability replaces it. Keep with no investment.
- **Judge confidence:** medium · **Impact:** low · **Effort:** S · **Serves:** solo, teams
- **Risk:** Low; some teams forbid pipe-to-bash installs, and npm install remains the documented alternative.
- **sfdt evidence:** `install.sh:52` (Node 22.15 version gate.); `install.sh:69` (Requires sf; hint installs @salesforce/cli from npm.); `install.sh:109` (Final step is a plain global npm install.)
- **Salesforce evidence:** sf-cli-004 [GA] CLI distributed as installers, TAR files, npm package and Docker images.; sf-cli-003 [GA] CLI itself requires Node 22 or later.

## Build ideas raised by this group's judge

The consolidated, ranked list is in [../build-ideas.md](../build-ideas.md).

- **CI template type `agent-test`: JWT login, `sf agent activate`, run sfdt's agent-test gate, poll with resume, and fail on assertion results rather than the CLI exit code.** Salesforce's own CI guidance says exit code 1 does not mean assertions failed, and a timed-out run exits 0; no official action exists. sfdx-hardis already deploys and activates agents in CI. (serves: teams, agents; depends on: GA; effort M; impact high; evidence: agentforce-dev-054, agentforce-dev-005, oss-peers-07)
- **`sfdt ci doctor`: check that the stored CI secret still authenticates, flag SFDX auth URLs at risk from token rotation, JWT certificate expiry and external-client-app Dev Hub settings.** 2026 CLI changes broke common CI auth habits: secrets redacted from org display, refresh tokens rotate, external client apps need a scratch signup workaround. Teams find out when a release pipeline fails. (serves: teams, solo; depends on: GA; effort M; impact high; evidence: sf-cli-012, sf-cli-019, sf-cli-020, sf-cli-036)
- **Capture DeployNotification advisories (for example ApexApiVersionRetirement) from validation JSON and carry them into PR comments, notifications and the Release Hub.** The CLI has printed these advisories since 2.151.7, but only in deploy output for the payload, where few people look. sfdt already owns the PR and notification channels. (serves: teams; depends on: GA; effort S; impact medium; evidence: sf-cli-018)
- **Scheduled `snapshot-refresh` pipeline plus --snapshot scratch templates: rebuild a scratch org snapshot on a cron so pull-request scratch CI starts from a prepared org.** Snapshots are GA but static and expire after 90 days, and Salesforce ships no pooling command. A generated refresh job removes the manual upkeep. (serves: teams; depends on: GA; effort M; impact medium; evidence: devops-13, devops-14)
- **Lifecycle Center bridge: a `ci init --type lifecycle` template and release step that drive `sf devops promote` while adding sfdt preflight, notifications and a rollback manifest.** Lifecycle Center is GA, yet the installed CLI has no rollback command and promote omits RunRelevantTests. Teams adopting it still need those layers; third-party reports of the rollback gap need confirming. (serves: teams; depends on: GA; effort L; impact medium; evidence: devops-01, devops-04, devops-10, dx-mcp-skills-10)
- **Generate an AGENTS.md and a `sfdt ci describe --json` pipeline description alongside CI templates so coding agents know the project's release rules, target orgs and gates.** sfdx-hardis ships agent-oriented commands such as project:pipeline:describe and a generated AGENTS.md; Salesforce's plugin gates production deploys with a hook. sfdt pipelines are opaque to agents today. (serves: agents; depends on: CommunityOSS; effort S; impact medium; evidence: oss-peers-03, dx-mcp-skills-13)

## Not settled by the evidence

- Official Lifecycle Center documentation on supported git hosts, licence and rollback (devops-09 and devops-10 rest on a third-party page). This decides how much of sfdt release and ci init Lifecycle Center replaces for GitHub and Bitbucket teams.
- Whether an official Salesforce setup or deploy GitHub Action, or customer pipeline templates, exist (devops-16 could not read the README). A GA one would turn the github-action and GitHub template verdicts into thin-wrap.
- Whether Refresh Token Rotation invalidates SFDX auth URLs stored as CI secrets in practice (open question under sf-cli-019); this sets the urgency of moving the template default to JWT.
- Whether the salesforce/cli full image ships Node 22.15 or later, a Java version Code Analyzer v5 accepts, and arm64 manifests (sf-cli-006 sampled amd64 only); needed before rebasing the sfdt image on it.
- Whether WITH SECURITY_ENFORCED really fails to compile at API 67. sfdt's api-readiness scanner says so; the official skill pack only states that USER_MODE is the default from 67.0. No digest covers it.
- Maturity, licence and scope of Agentforce help with deployment failures in Lifecycle Center (devops-03) and whether Agentforce Vibes ships a diff or pull-request review feature; a GA, unlicensed one would change the review and explain verdicts.
- Whether Microsoft Teams incoming webhooks still accept the legacy MessageCard payload that renderTeams sends, or require Adaptive Cards through Workflows. Not a Salesforce fact and no digest covers it.
- Whether Code Analyzer v5 writes SARIF natively (code-quality-14 could not confirm); affects whether the GitHub quality step needs sfdt's own SARIF output at all.
