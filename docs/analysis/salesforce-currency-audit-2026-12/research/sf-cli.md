# Research: Salesforce CLI

As of 2026-12-16. 76 claims. Collection status: partial. Collection was cut short by a usage limit after five sub-topics; the installed-tool captures in `../evidence/` cover the command surface in full.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### sf-cli-001: Salesforce CLI current stable version

- **Claim:** As of 2026-12-16 the stable (npm dist-tag 'latest') Salesforce CLI is @salesforce/cli 2.161.16, dated December 9, 2026 in the release notes; the release candidate (latest-rc / stable-rc) is 2.162.7 and nightly is 2.163.3.
- **Maturity:** GA (2.161.16 published to npm 2026-12-05, promoted to stable 2026-12-09) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Salesforce supports only the most current CLI version (Setup Guide, System Requirements).
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "## 2.161.16 (December 9, 2026) [stable]"
- **Source:** https://registry.npmjs.org/@salesforce/cli (package-registry) — ""latest": "2.161.16", "nightly": "2.163.3", "latest-rc": "2.162.7""
- **Source:** (local capture of the installed tool or package) (installed-binary) — ""cliVersion": "@salesforce/cli/2.161.16""

### sf-cli-002: Salesforce CLI release cadence and channels

- **Claim:** Salesforce publishes a new stable CLI every Wednesday, a release candidate at the same time (next week's stable), and a nightly build every night; installer channels are stable / stable-rc / nightly and npm tags are latest / latest-rc / nightly. Weeks are skipped for Dreamforce (Sept 9 and 16, 2026), TDX (April 15, 2026), US Thanksgiving and year-end holidays.
- **Maturity:** GA (ongoing; cadence unchanged through December 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We publish a new stable version of Salesforce CLI on Wednesdays. At the same time we also publish a release candidate"
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_install_cli_rc.htm (official-docs) — "We recommend you run your continuous integration (CI) jobs against both the current release and the release candidate to identify potential breaking changes"

### sf-cli-003: Node.js requirement for Salesforce CLI

- **Claim:** Since CLI 2.147.7 (August 12, 2026) the Salesforce CLI requires Node.js 22 or later (the 18.x and 20.x lines were dropped) and the installers bundle Node.js 24; the installed 2.161.16 package.json declares engines node >=22.0.0. The 2.162.7 release candidate tightens the npm-install minimum to ^22.20.0 || >=24.5.0 (EBADENGINE warning below that).
- **Maturity:** GA (2.147.7 (2026-08-12); tightening in 2.162.7 (stable-rc, 2026-12-09)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Applies to npm installs; installers, TAR files and Docker images bundle a supported Node.js.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Salesforce CLI now requires Node.js version 22 or later." The note adds that support for the 18.x and 20.x lines, which reached end-of-life, was dropped.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The minimum Node.js version for installing Salesforce CLI with `npm` is now `^22.20.0 || >=24.5.0`."
- **Source:** (local capture of the installed tool or package) (package-registry) — ""engines": {"node": ">=22.0.0"}"

### sf-cli-004: Salesforce CLI installers and retired platforms

- **Claim:** Salesforce CLI is distributed as a macOS .pkg (Intel and Apple Silicon), Windows x64 .exe, TAR files (linux-x64, linux-arm64, darwin-x64, darwin-arm64, win32-x64), npm package and Docker images; support for the Windows x86 installer and the Linux ARM (32-bit) TAR file ended in early 2026.
- **Maturity:** GA (Windows x86 / Linux ARM end-of-support announced in 2.121.7 (2026-02-04)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Documented OS support: Windows 8.1/Server 2012 64-bit or later, macOS 13.5 or later, Ubuntu 20.04.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Over the next few weeks we're ending support for these two operating system-specific installers and TAR files: Windows x86, Linux ARM"
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_install_cli.htm (official-docs) — "sf-linux-x64.tar.gz, sf-linux-x64.tar.xz, sf-linux-arm64.tar.gz, or sf-linux-arm64.tar.xz"

### sf-cli-005: Salesforce CLI auto-update behaviour

- **Claim:** Installer/TAR-based installs auto-update themselves when a command is run (disable with SF_AUTOUPDATE_DISABLE=true; 'sf update [stable|stable-rc|nightly|--version X|--available]' updates manually); npm-based installs have no auto-update and must be updated with npm install --global @salesforce/cli.
- **Maturity:** GA (ongoing) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** none found
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_update_cli.htm (official-docs) — "By default, the CLI periodically checks for and installs updates. To disable auto-update, set the SF_AUTOUPDATE_DISABLE environment variable to true."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_update_cli.htm (official-docs) — "If You Installed Salesforce CLI Using npm The auto-update option isn't available."

### sf-cli-006: salesforce/cli Docker images

- **Claim:** Salesforce publishes official Docker images at salesforce/cli on Docker Hub in two flavours per version - slim (CLI from TAR file plus OpenJDK 11) and full (CLI installed with npm on full Node.js plus OpenJDK 11 and utilities such as jq) - with tags latest-slim, latest-full, latest-rc-slim, latest-rc-full, nightly-slim, nightly-full and <version>-slim/-full. Docker Hub listed 2,842 tags on 2026-12-16, newest 2.163.3 (nightly) pushed 2026-12-15; sampled tags are amd64 only.
- **Maturity:** GA (ongoing; weekly retag of latest-rc as latest) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Images sampled show only amd64 (no arm64 manifest seen in the 40 newest tags). OpenJDK 11 is bundled; Code Analyzer v5 engines may need a newer Java - not verified here.
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_docker.htm (official-docs) — "full-The CLI installed on Linux with npm on a full Node.js installation, plus OpenJDK 11 and additional utilities such as jq."
- **Source:** https://hub.docker.com/v2/repositories/salesforce/cli/tags?page_size=40 (package-registry) — ""count": 2842 ... "name": "latest-slim", "last_updated": "2026-12-09T18:08:56""

### sf-cli-007: CLI deprecation policy and JSON-output stability

- **Claim:** Salesforce's CLI deprecation policy is that a deprecated command or flag shows a warning for a minimum of 4 months before removal, with deprecations announced in the weekly release notes; the warning is on stderr in human output and a property in --json output.
- **Maturity:** GA (ongoing) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Salesforce 'can deprecate a command or flag at any time'.
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_dev_cli_deprecation.htm (official-docs) — "Salesforce removes the deprecated command or flag 4 months, or more, after the deprecation warning first appears."

### sf-cli-008: Core versus just-in-time (JIT) plugins in CLI 2.161.16

- **Claim:** CLI 2.161.16 bundles 18 Salesforce core plugins (agent, apex, api, auth, data, deploy-retrieve, info, limits, marketplace, org, packaging, schema, settings, sobject, telemetry, templates, trust, user) and auto-installs 10 JIT plugins on first use: code-analyzer 5.17.0, community, custom-metadata, dev, devops-center 2.3.18, flow 2.0.2, lightning-dev 6.2.24, signups, ui-bundle-dev 1.2.5 and sfdx-plugin-lwc-test.
- **Maturity:** GA (2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** package-source
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** JIT plugins need network access to npm on first use (relevant to air-gapped CI and Docker slim images).
- **Source:** (local capture of the installed tool or package) (package-registry) — ""@salesforce/plugin-code-analyzer": "5.17.0" ... "@salesforce/plugin-devops-center": "2.3.18", "@salesforce/plugin-flow": "2.0.2""
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf code-analyzer run (@salesforce/plugin-code-analyzer, JIT)"

### sf-cli-009: sf apex trace create / delete / list

- **Claim:** The Salesforce CLI has native commands to manage Apex debug-log trace flags: `sf apex trace create` (for a user, Apex class or trigger; flags --traced-entity-id, --debug-level, --log-type DEVELOPER_LOG|USER_DEBUG, --duration), `sf apex trace delete --trace-flag-id` and `sf apex trace list`. They are core (plugin-apex) commands with no beta marker.
- **Maturity:** GA (CLI 2.153.5 (2026-10-07); first in @salesforce/plugin-apex 4.3.0 (npm 2026-09-28)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Requires an existing DebugLevel name (e.g. SFDC_DevConsole); the CLI does not create DebugLevel records with these commands. No edition limits found.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "NEW: Manage Apex debug log trace flags in your org with these new `apex trace` commands"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf apex trace create (@salesforce/plugin-apex) - Create a trace flag for a user, Apex class, or Apex trigger."

### sf-cli-010: sf apex get compile-status

- **Claim:** `sf apex get compile-status --target-org` reports which Apex classes in an org are currently invalid or have compilation warnings.
- **Maturity:** GA (CLI 2.154.4 (2026-10-14); first in @salesforce/plugin-apex 4.3.3 (npm 2026-10-05)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "See which Apex classes in your org are invalid or have compilation warnings with the new `apex get compile-status` command."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf apex get compile-status (@salesforce/plugin-apex) - Fetches the compilation status for Apex classes that are currently invalid or have compilation warnings."

### sf-cli-011: sf apex run --debug-level / --category-level

- **Claim:** Anonymous Apex execution via `sf apex run` accepts --debug-level (NONE, DEBUGONLY, DB, PROFILING, CALLOUT, DETAIL) or repeatable --category-level Category=Level flags (mutually exclusive) to control the returned debug log.
- **Maturity:** GA (CLI 2.152.14 (2026-09-30)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The `apex run` command has two new flags for controlling the debug log level when you execute anonymous Apex."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf apex run ... flags: --target-org* --api-version --file --debug-level=<NONE|DEBUGONLY|DB|PROFILING|CALLOUT|DETAIL> --category-level"

### sf-cli-012: Credential redaction in CLI output (org display, org list, org login --json) and sf org auth show-* commands

- **Claim:** Since CLI 2.136.8 (May 27, 2026) access tokens, SFDX auth URLs and passwords are removed from the output of org display, org list --json, org create/resume scratch --json, org display user, org list users --json, all org login * --json commands and org list auth --json; the temporary SF_TEMP_SHOW_SECRETS override was removed in 2.156.8 (October 28, 2026), so secrets are now permanently redacted. The replacements are `sf org auth show-access-token`, `sf org auth show-sfdx-auth-url` and `sf org auth show-user-password` (each with --target-org and --no-prompt).
- **Maturity:** GA (show-* commands and redaction: 2.136.8 (2026-05-27, plugin-org 5.11.0); override removed: 2.156.8 (2026-10-28)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Scripts that parsed accessToken / sfdxAuthUrl from `sf org display` with its verbose flag and `--json` stop working on CLI >= 2.156.8; requires CLI >= 2.136.8 for the show-* commands.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We removed sensitive credentials from the output of these CLI commands: - `org display` - `org list --json`"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Access tokens, SFDX auth URLs, and passwords are permanently redacted from standard and `--json` output, even if the variable is set."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org auth show-sfdx-auth-url (@salesforce/plugin-org) - Show the SFDX Auth URL for an org. flags: --target-org* --no-prompt"

### sf-cli-013: api request rest / api request graphql reach GA

- **Claim:** `sf api request rest` and `sf api request graphql` are generally available (no longer beta) as of CLI 2.148.3 (August 19, 2026); they were introduced as beta in 2.56.7 / 2.57.7 (August-September 2024).
- **Maturity:** GA (GA in 2.148.3 (2026-08-19); beta since 2.56.7 (2024-08-28) for rest and 2.57.7 (2024-09-04) for graphql) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** REST path is relative to the org instance; `api request rest` has no --api-version flag (version is part of the URL). Behaviour change in 2.161.16: non-GET requests send no body unless --body/--file is given.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The `api request rest` and `api request graphql` commands are now generally available (GA) and no longer beta."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Try the new BETA `api request rest` command to send REST calls to your org!"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf api request rest (@salesforce/plugin-api) - Make an authenticated HTTP request using the Salesforce REST API."

### sf-cli-014: sf data create record / update record --skip-assignment-rules

- **Claim:** `sf data create record` and `sf data update record` have a --skip-assignment-rules flag that prevents Account, Case or Lead assignment rules from firing.
- **Maturity:** GA (CLI 2.148.3 (2026-08-19)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Add a `--skip-assignment-rules` flag to the `data create record` and `data update record` commands to prevent Account, Case, or Lead assignment rules from running"

### sf-cli-015: Salesforce Development plugin for Claude Code announced in the CLI release notes

- **Claim:** The CLI release notes for 2.148.3 (August 19, 2026) announce an official "Salesforce Development plugin for Claude Code" (install: /plugin install salesforce-development@claude-plugins-official) that detects the DX project and provides Salesforce-specific skills and org context through hosted MCP servers; its definition lives in the forcedotcom/sf-skills repository.
- **Maturity:** GA (Announced 2026-08-19 (CLI 2.148.3 release notes); release notes give no beta/preview label) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Maturity label not stated in the release note (recorded as GA because no beta/preview wording is used; verify in the sf-skills repo). Requires Claude Code and the plugin prerequisites.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Use natural language prompts to quickly build Salesforce apps and agents with the new [Salesforce Development plugin for Claude Code]"

### sf-cli-016: sf project retrieve start --root-type-with-dependencies

- **Claim:** `sf project retrieve start` has a --root-type-with-dependencies flag that also retrieves all components a root type depends on, but it accepts only `Bot` and `AiAgentDefinitionVersion`; there is no general dependency-expanding retrieve or deploy flag.
- **Maturity:** GA (CLI 2.149.9 (2026-08-26)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Dependency expansion is limited to Agentforce agent root types.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Currently the flag accepts only `Bot` and `AiAgentDefinitionVersion` as valid values."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf project retrieve start ... --root-type-with-dependencies=<Bot|AiAgentDefinitionVersion>"

### sf-cli-017: SF_SOURCE_TRACKING_ASSUME_SYNCED environment variable

- **Claim:** Setting SF_SOURCE_TRACKING_ASSUME_SYNCED=true skips the local filesystem scan during source-tracked deploy/retrieve (release notes cite savings of 60+ minutes on very large projects); Salesforce labels it an advanced feature with a warning that it can push org and project further out of sync.
- **Maturity:** GA (CLI 2.149.9 (2026-08-26)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Only for source-tracked orgs (scratch orgs, tracked sandboxes).
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Skip the local filesystem scan when you synchronize (deploy or retrieve) your DX project with a source-tracking-enabled org by setting the new `SF_SOURCE_TRACKING_ASSUME_SYNCED` environment variable"

### sf-cli-018: Deploy notifications (ApexApiVersionRetirement) in sf project deploy start output

- **Claim:** Since CLI 2.151.7 (September 23, 2026) `sf project deploy start` prints deploy-level DeployNotification advisories - for example ApexApiVersionRetirement - in the human-readable table as well as in JSON, with no flag needed.
- **Maturity:** GA (CLI 2.151.7 (2026-09-23)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Only surfaces at deploy time for the components in the payload; it is not an org-wide audit.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Notifications are informational, non-blocking, deploy-level advisories represented by the DeployNotification metadata type—for example, ApexApiVersionRetirement."

### sf-cli-019: Refresh Token Rotation and JWT login changes (September 2026)

- **Claim:** CLI 2.151.7 added automatic support for OAuth Refresh Token Rotation (persists the server-rotated refresh token and handles concurrent refreshes) and a SF_SKIP_SCRATCH_ORG_CHECK environment variable to skip the post-login scratch-org identification check in CI for faster `sf org login jwt`.
- **Maturity:** GA (CLI 2.151.7 (2026-09-23)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** With Refresh Token Rotation enabled, a stored SFDX auth URL (which embeds a refresh token) can be invalidated after the token rotates - relevant to CI templates that keep an sfdx-url secret (inference from the mechanism; not stated in the release note).
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Salesforce CLI now supports Refresh Token Rotation (RTR). When your connected app has RTR enabled, the CLI persists the server-rotated refresh token"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "You can also skip the check entirely in CI/CD by setting the new `SF_SKIP_SCRATCH_ORG_CHECK` environment variable."

### sf-cli-020: External client app Dev Hub workaround for scratch org creation

- **Claim:** When the Dev Hub is authenticated with an external client app via JWT, `sf org create scratch` fails unless SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI and SF_SCRATCH_SIGNUP_CALLBACK_URL are set; Salesforce calls these a temporary workaround because external client apps cannot be replicated during scratch org signup.
- **Maturity:** GA (CLI 2.147.7 (2026-08-12)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Applies to Dev Hubs authorized with an External Client App + JWT.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Because external client apps can't be replicated during the signup process, set these environment variables before running `org create scratch`"

### sf-cli-021: org generate password hardening and force user * removal date

- **Claim:** `sf org generate password` now fails validation for --length below 20 or --complexity below 3 (CLI 2.148.3, August 19, 2026); from April 30, 2027 displaying plaintext passwords will require confirmation unless --no-prompt/--json is used (announced in 2.162.7 RC); the deprecated `force user password generate`, `force user permset assign` and `force user permsetlicense assign` commands will be removed on March 1, 2027.
- **Maturity:** GA (Enforcement 2.148.3 (2026-08-19); removal warning 2.158.7 (2026-11-04); confirmation warning 2.162.7 RC (2026-12-09)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Commands that specify `--length` below 20 or `--complexity` below 3 now fail with a validation error instead of being silently corrected."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The deprecated `force user password generate`, `force user permset assign`, and `force user permsetlicense assign` commands now warn that they'll be removed on March 1, 2027."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "now warn that displaying plaintext passwords will require confirmation starting April 30, 2027"

### sf-cli-022: sf code-analyzer ast-dump

- **Claim:** Code Analyzer v5 gained `sf code-analyzer ast-dump --file <path> [--language apex|visualforce|html|xml|javascript] [--format json|xml]`, which prints the abstract syntax tree PMD produces for a source file (intended for writing custom PMD rules).
- **Maturity:** GA (CLI 2.142.7 (2026-07-08)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** JIT plugin; needs Java for the PMD engine.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Generate and display the abstract syntax tree (AST) that PMD produces when parsing a source file with the new `code-analyzer ast-dump` command."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf code-analyzer ast-dump (@salesforce/plugin-code-analyzer, JIT) - Dump the Abstract Syntax Tree (AST) for a given source file."

### sf-cli-023: sf agent mcp * commands (API Catalog MCP server registrations)

- **Claim:** CLI 2.142.7 (July 8, 2026) added `sf agent mcp create|get|list|update|delete|fetch` and `sf agent mcp asset list|replace` to manage MCP server registrations in an org's API Catalog; plugin-agent 2.4.0 (November 16, 2026) added `sf agent mcp asset afscript`. All nine are marked preview in the installed CLI and described as developer preview in the release notes.
- **Maturity:** DeveloperPreview (CLI 2.142.7 (2026-07-08); first in @salesforce/plugin-agent 1.43.0 (npm 2026-06-25); still state=preview in 2.161.16 and in nightly plugin-agent 2.5.3) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Developer preview; requires an Agentforce-enabled org with the API Catalog. Registers external MCP servers for use by Agentforce agents - it does not run a local MCP server.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "**NOTE**: The `agent mcp` CLI commands are in developer preview."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent mcp create [PREVIEW] (@salesforce/plugin-agent) - Create an MCP server in the API Catalog."
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-agent/main/CHANGELOG.md (changelog) — "add sf agent mcp asset afscript (W-24729191)"

### sf-cli-024: sf agent adl * (Agentforce Data Library) commands

- **Claim:** CLI 2.138.6 (June 10, 2026) added ten `sf agent adl` commands (create, delete, get, list, status, update, upload, file add|delete|list) labelled Developer Preview in the release notes; the plugin manifest changed their state from preview to GA (no marker) in @salesforce/plugin-agent 1.44.4 (npm 2026-07-02) and they carry no preview marker in CLI 2.161.16. No release note announcing GA was found.
- **Maturity:** GA (Developer Preview 2.138.6 (2026-06-10); manifest state GA from plugin-agent 1.44.4 (2026-07-02) - sources disagree, the manifest is newer) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** none
- **Limits:** Requires Agentforce / Data Cloud-backed data libraries in the org; licensing not established here.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "**NOTE**: The `agent adl` commands are in Developer Preview."
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent (package-registry) — "oclif.manifest.json of 1.43.0: agent:adl:create state "preview"; of 1.44.4 and 2.5.3: no state (GA)"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent adl create (@salesforce/plugin-agent) - Create an Agentforce Data Library."

### sf-cli-025: sf agent express-context * commands

- **Claim:** The installed CLI 2.161.16 (plugin-agent 2.4.1) contains seven `sf agent express-context` commands (create, delete, files, get, list, status, upload) that create an "Agentforce Express Context library" from files and add its retriever action to a subagent of a local authoring bundle. They have no beta/preview marker and are not mentioned in the CLI release notes or the plugin CHANGELOG as of December 16, 2026.
- **Maturity:** Unknown (First in @salesforce/plugin-agent 2.4.1 (npm publish 2026-12-02); shipped in CLI 2.161.16 (2026-12-09)) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** none
- **Limits:** Undocumented in release notes; manifest shows no beta flag, so maturity is recorded as Unknown rather than GA.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent express-context create (@salesforce/plugin-agent) - Create an Agentforce Express Context library from files and add its retriever action to a subagent of a local authoring bundle."
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent (package-registry) — "oclif.manifest.json: agent:express-context:create absent in 2.4.0, present in 2.4.1"

### sf-cli-026: Agent test runners: --test-runner agentforce-studio | testing-center

- **Claim:** Since CLI 2.142.7 (July 8, 2026) `sf agent generate test-spec` can produce a "next-generation" test spec based on the AiTestingDefinition metadata type via --test-runner; in CLI 2.161.16 the flag --test-runner=<agentforce-studio|testing-center> is present on agent generate test-spec, agent test create, run, resume and results. `sf agent test run` remains GA; `sf agent test run-eval` remains Beta.
- **Maturity:** GA (CLI 2.142.7 (2026-07-08) for generate test-spec; other commands per plugin-agent changelog mid-2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-product-stale
- **Limits:** Two test back ends now exist (Testing Center and Agentforce Studio / AiTestingDefinition); a wrapper that assumes only the original AiEvaluationDefinition-based runner covers half of them. Requires an Agentforce-enabled org.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Generate a next-generation agent test spec which is based on the AiTestingDefinition metadata type with the new `--test-runner` flag"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent test run ... --result-format=<json|human|junit|tap> --output-dir --test-runner=<agentforce-studio|testing-center> --verbose"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent test run-eval [BETA] (@salesforce/plugin-agent) - Run rich evaluation tests against an Agentforce agent."

### sf-cli-027: DevOps Center `sf devops` command topic (26 commands)

- **Claim:** The JIT plugin @salesforce/plugin-devops-center 2.3.18 in CLI 2.161.16 exposes 26 `sf devops` commands - pipeline create/get/list/update, pipeline stage add/delete/update, pipeline project add/delete, project create/list/update, stage branch add/delete, stage environment add/delete, work-item create/list/update/prepare/combine, promote, promotion validate/complete, review create (pull request) and request status - that call the org's /services/data/vXX/connect/devops/* Connect API. They carry no beta marker in the manifest, were added between plugin versions 1.2.28 (2026-06-26) and 1.4.1 (2026-07-24), and are not announced in the CLI release notes; the plugin README still opens with a generic beta notice. The official Salesforce CLI Command Reference (fetched 2026-12-16) has a "devops Commands" section listing all 26 commands with no Beta/Pilot label on the index or on the `devops promote` page, so they are treated here as GA-by-documentation rather than announced GA.
- **Maturity:** GA (First `devops:*` commands in plugin-devops-center 1.2.28 (npm 2026-06-26); `devops promote` from 1.4.1 (2026-07-24); 26 commands by 2.3.x (October-December 2026)) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** overlap
- **Limits:** Requires an org with DevOps Center and its Connect API (devops) enabled; repo types limited to github|bitbucket in `devops pipeline create`; test levels exclude RunRelevantTests. Maturity is inferred, not announced: the manifest and the official command reference carry no beta label, but the README carries a beta notice and no release note or GA announcement was found. `devops promote` offers NoTestRun|RunSpecifiedTests|RunLocalTests|RunAllTestsInOrg only.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf devops promote (@salesforce/plugin-devops-center, JIT) - Promote work items or a pipeline stage to a target pipeline stage."
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-devops-center/main/CHANGELOG.md (changelog) — "add and restructure devops center commands"
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-cli-reference/guide/cli_reference_devops.html (official-docs) — "Commands for DevOps and Application Lifecycle Management."

### sf-cli-028: sf project deploy pipeline * (DevOps Center, managed-package API)

- **Claim:** The five `sf project deploy pipeline` commands (start, validate, quick, report, resume) are still Beta in CLI 2.161.16, more than three years after their introduction in 2.7.11 (September 6, 2023); they call the DevOps Center managed-package Apex REST endpoint /services/apexrest/sf_devops/pipeline/promote/v1/.
- **Maturity:** Beta (Beta since CLI 2.7.11 (2023-09-06); unchanged as of 2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Needs the DevOps Center managed package and a DevOps Center project; --test-level has no RunRelevantTests option.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Execute DevOps Center actions at the command line with these new beta CLI commands"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf project deploy pipeline start [BETA] (@salesforce/plugin-devops-center, JIT) - Deploy changes from a branch to the pipeline stage’s org."

### sf-cli-029: template generate ui-embedding and lightning-out

- **Claim:** `sf template generate ui-embedding` (LWC bundle wrapping the <lightning-ui-embedding> base component) first shipped as beta in @salesforce/plugin-templates 56.20.0 (2026-07-27) and its manifest state became GA in 57.3.0 (2026-09-21); `sf template generate lightning-out` (scaffolds a Lightning Out 2.0 app with an external client app; runtimes LWR_CORE|CLWR) shipped as beta in 57.4.0 (2026-09-24) and was promoted to GA in 57.5.0 (2026-10-27). Neither is announced in the CLI release notes.
- **Maturity:** GA (ui-embedding GA in plugin-templates 57.3.0 (2026-09-21); lightning-out GA in 57.5.0 (2026-10-27)) · **Confidence:** high · **Evidence:** package-source
- **Bearing on sfdt:** none
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-templates/main/CHANGELOG.md (changelog) — "**lightning-out:** @W-24501804@ promote command to GA and improve post-run guidance"
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-templates/main/CHANGELOG.md (changelog) — "promote ui-embedding command to GA"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf template generate lightning-out (@salesforce/plugin-templates) - Generate the required metadata to scaffold a Lightning Out 2.0 app."

### sf-cli-030: Nightly-only commands not yet in stable (December 2026)

- **Claim:** The nightly plugin builds contain two commands absent from stable 2.161.16: `sf agent test conversation ephemeral` (plugin-agent 2.5.0, 2026-12-04: "Run conversation-level agent tests from a local test spec without saving a test suite in your org") and `sf template generate compute` (plugin-templates 57.10.x: "Generate a compute app in an existing project").
- **Maturity:** Announced (plugin-agent 2.5.0 (2026-12-04); plugin-templates 57.10.3 (2026-12-14); not in stable 2.161.16) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** new-opportunity
- **Limits:** Unreleased in stable; subject to change.
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-agent/main/CHANGELOG.md (changelog) — "add agent test conversation ephemeral @W-24861403@"
- **Source:** https://registry.npmjs.org/@salesforce/plugin-templates (package-registry) — "oclif.manifest.json 57.10.3: template:generate:compute "Generate a compute app in an existing project.""

### sf-cli-031: Deploy zip entry-count warning fix

- **Claim:** Since CLI 2.156.8 (October 28, 2026) the zip file count for `sf project deploy start` includes folder entries, which count toward the Metadata API 10,000-entry limit, so the approaching-limit warning fires correctly; --verbose labels the count "Entries:".
- **Maturity:** GA (CLI 2.156.8 (2026-10-28); 80% size/file-count warning originally added in 2.62.6 (2024-10-16)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Threshold adjustable with SF_DEPLOY_SIZE_THRESHOLD.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The zip file count for `project deploy start` now includes folder entries, which count toward the Metadata API's 10,000-entry limit."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Salesforce CLI now warns you when you deploy metadata with the `project deploy start` command and either the total size of the metadata or the number of metadata files is over 80%"

### sf-cli-032: sf project deploy start --test-level RunRelevantTests

- **Claim:** The `RunRelevantTests` value of --test-level on `sf project deploy start`, `sf project deploy validate` and `sf project delete source` is still Beta in CLI 2.161.16 (help text reads "RunRelevantTests (Beta)") and in the Winter '27 Metadata API Developer Guide ("Run Relevant Apex Tests in a Deployment (Beta)"). Test selection is done server-side: "Salesforce automatically identifies the relevant tests based on an analysis of the deployment payload and the payload dependencies"; each class and trigger in the payload must still reach 75% coverage individually. Test classes can be forced in with @IsTest(critical=true) (always run) or @IsTest(testFor='...') (run when named classes/triggers change), both also Beta.
- **Maturity:** Beta (Beta since CLI 2.114.5 (2025-12-03), orgs on Spring '26 / API 66.0 or later; still Beta 2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Beta services terms apply. Requires org API version 66.0+ (Spring '26). Not offered on `sf apex run test`, `sf logic run test`, `sf devops promote` or `sf project deploy pipeline start` (their --test-level lists omit it). Selection algorithm is not documented beyond "analysis of the deployment payload and the payload dependencies"; 75% per-class coverage still required.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "NEW: (Beta) Specify that you want to run only relevant Apex tests when you deploy metadata to your org with the new `RunRelevantTests` value of the `--test-level` flag"
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_deploy_run_relevant_tests.htm (official-docs) — "The RunRelevantTests test level and the associated @IsTest() annotations are pilot or beta services that are subject to the Beta Services Terms"
- **Source:** (local capture of the installed tool or package) (source-code) — "RunRelevantTests (Beta) — Runs only tests that are relevant to the files being deployed."

### sf-cli-033: sf logic run test / sf logic get test (unified Apex + Flow tests)

- **Claim:** `sf logic run test` and `sf logic get test` run Apex and Flow tests through one command (--test-category Apex|Flow, Flow tests addressed as FlowTesting.<name>, same --test-level/--tests/--class-names/--suite-names/--code-coverage/--result-format flags as apex run test). They have been Beta since CLI 2.107.6 (September 24, 2025) and are still marked BETA in CLI 2.161.16 and in nightly plugin-apex 4.4.11.
- **Maturity:** Beta (Beta since CLI 2.107.6 (2025-09-24); first in @salesforce/plugin-apex 3.8.0 (npm 2025-09-16); unchanged 2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** --test-level offers RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests only (no RunRelevantTests). By default runs asynchronously and returns a test run ID; use --synchronous or `logic get test`. Beta: "can change without advanced notice".
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "NEW: (Beta) Run tests for multiple Salesforce features, such as Apex classes and Flows, in a single and unified way with these new commands"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf logic run test [BETA] (@salesforce/plugin-apex) - Invoke tests for Apex and Flows in an org."

### sf-cli-034: sf flow run test / sf flow get test

- **Claim:** `sf flow run test` and `sf flow get test` (JIT plugin @salesforce/plugin-flow 2.0.2) run Flow tests in an org and fetch results, with --result-format human|tap|junit|json and --code-coverage; they carry no beta marker in CLI 2.161.16.
- **Maturity:** GA (Introduced CLI 2.86.9 (2025-04-30) with no beta label; plugin-flow 2.0.2 (2026-10-29)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Runs existing Flow tests (FlowTest metadata) only; it does not create tests or scan Flow quality.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "NEW: Run flow tests in your org with these new CLI commands, which are contained in the just-in-time (JIT) [plugin-flow]"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf flow run test (@salesforce/plugin-flow, JIT) - Invoke flow tests in an org."

### sf-cli-035: sf apex run test --poll-interval

- **Claim:** `sf apex run test` gained --poll-interval (seconds between status polls; previously hard-coded to 1 second) in CLI 2.116.6 (December 17, 2025). Its --test-level values remain RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests.
- **Maturity:** GA (CLI 2.116.6 (2025-12-17)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Specify the number of seconds to poll the org to check for the test status when you run `apex test run` with the new `--poll-interval`."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf apex run test ... --test-level=<RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests> --class-names --result-format=<human|tap|junit|json> --suite-names --tests --poll-interval --wait --synchronous --detailed-coverage --concise"

### sf-cli-036: sf org login device removed; OAuth device flow blocked

- **Claim:** `sf org login device` was deprecated and hidden in CLI 2.103.7 (August 27, 2025) and removed in 2.119.8 (January 20, 2026) because the OAuth 2.0 device flow is blocked in the default Salesforce CLI connected app from August 28, 2025; Salesforce directs users to `org login jwt` (headless/CI) or `org login web`.
- **Maturity:** Retired (Deprecated 2.103.7 (2025-08-27); removed 2.119.8 (2026-01-20)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Headless environments without a browser must use JWT, an SFDX auth URL, or an access token.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We removed the `org login device` command from Salesforce CLI, as announced on [August 27, 2025]"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Starting 8/28/2025, the OAuth 2.0 Device Flow is blocked in the default `Salesforce CLI` connected app."

### sf-cli-037: sf org login web: --client-app/--scopes linking, timeout

- **Claim:** `sf org login web` can link additional connected apps to an already-authenticated user with --client-app, --username and --scopes (CLI 2.93.7, June 18, 2025); it times out after 2 minutes instead of hanging, configurable with SF_WEB_OAUTH_SERVER_TIMEOUT (2.109.7, October 22, 2025); --scopes was fixed to request the specified scopes in 2.115.15.
- **Maturity:** GA (CLI 2.93.7 (2025-06-18); timeout 2.109.7 (2025-10-22)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Link multiple connected apps in an org to an authenticated user, enabling Salesforce CLI commands to use these connected apps for API-specific requirements"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "the CLI command now times out after 2 minutes rather than hang indefinitely"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org login web ... flags: --browser=<chrome|edge|firefox> --client-id --instance-url --set-default-dev-hub --set-default --alias --client-app --username --scopes"

### sf-cli-038: sf org open single-use frontdoor URLs

- **Claim:** URLs produced by `sf org open` are single-use and expire after 60 seconds: for browser opens since CLI 2.81.9 (March 26, 2025) and for --json / --url-only output since 2.102.6 (August 20, 2025); the SF_SINGLE_USE_ORG_OPEN_URL variable is no longer supported.
- **Maturity:** GA (CLI 2.102.6 (2025-08-20) for --json/--url-only) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Any tool that caches or re-uses a frontdoor URL from `sf org open --url-only` breaks after first use or 60 seconds.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "the generated URLs in the output will be single-use only. This means that the URLs can be used only one time; subsequent use won’t allow you to log into the org."

### sf-cli-039: Source-tracking requirement for flag-less deploy/retrieve

- **Claim:** Salesforce announced (CLI 2.105.6, September 10, 2025) that from December 2025 `sf project deploy start` and `sf project retrieve start` would require a source-tracked target org unless --metadata, --source-dir or --manifest is given. In CLI 2.161.16 (December 2026) the deploy and retrieve commands still only print this as a warning ("Starting in December 2025, this command will require...").
- **Maturity:** Announced (Announced 2025-09-10 for December 2025; still a warning in plugin-deploy-retrieve 4.4.7 (CLI 2.161.16)) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Affects production orgs and non-tracked sandboxes/scratch orgs when no component selector flag is passed.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Starting in December 2025, the `project deploy start` and `project retrieve start` commands will require that the target org use source tracking, unless you specify the metadata"
- **Source:** (local capture of the installed tool or package) (source-code) — "this.warn(messages.getMessage('noSourceTrackingWarning'));"

### sf-cli-040: Bulk data commands: --async removed

- **Claim:** The --async flag was removed from `sf data delete bulk`, `data export bulk`, `data import bulk`, `data update bulk` and `data upsert bulk` in CLI 2.103.7 (August 27, 2025) because the commands are asynchronous by default (use --wait to block); earlier, 2.81.9 (March 26, 2025) removed --verbose from data delete|upsert bulk and removed failed records from their --json output in favour of `sf data bulk results`.
- **Maturity:** GA (CLI 2.103.7 (2025-08-27); 2.81.9 (2025-03-26)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Scripts passing --async or parsing failed records from --json output break.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The commands don't need the `--async` flag because they're asynchronous by default."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We no longer include the records that failed after running `data delete|upsert bulk --json` in the JSON output; use the `data bulk results` command to get this information."

### sf-cli-041: Code Analyzer v4 `sf scanner` no longer JIT-installed

- **Claim:** CLI 2.101.5 (August 13, 2025) removed @salesforce/sfdx-scanner (Code Analyzer v4, `sf scanner run` etc.) from the just-in-time plugin list because v4 is being retired; the `scanner` commands exist only if the plugin is installed manually. Code Analyzer v5 (`sf code-analyzer run|rules|config|ast-dump`) is the JIT replacement.
- **Maturity:** Retired (JIT removal: CLI 2.101.5 (2025-08-13); v5 commands introduced as Beta in 2.73.9 (2025-01-22)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-product-stale
- **Limits:** Any reference to `sf scanner run` is to a retired v4 plugin that the CLI no longer auto-installs.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We removed the `@salesforce/sfdx-scanner` plugin from the list of JIT (just in time) plugins."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Ensure that your code adheres to best practices with these Code Analyzer v5 (Beta) commands in the just-in-time (JIT) `code-analyzer` plugin"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf code-analyzer run (@salesforce/plugin-code-analyzer, JIT) - Analyze your code with a selection of rules to ensure good coding practices."

### sf-cli-042: Agentforce DX with Agent Script: beta December 2025, GA February 2026

- **Claim:** Agentforce DX authoring with Agent Script (`sf agent generate|validate|publish authoring-bundle`, AiAuthoringBundle metadata) shipped as Beta in CLI 2.115.15 (December 10, 2025) and became generally available in 2.123.1 (February 18, 2026); the programmatic preview commands `sf agent preview start|send|sessions|end` were Beta in 2.123.1 and GA in 2.129.8 (April 1, 2026). In April 2026 Agent Script "topics" were renamed "subagents" (compiler 2.0.0, CLI 2.131.7).
- **Maturity:** GA (GA CLI 2.123.1 (2026-02-18); programmatic preview GA 2.129.8 (2026-04-01)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Requires an Agentforce-enabled org; plugin-agent has been a core (bundled) plugin since CLI 2.92.7 (June 2025).
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "we're happy to announce the generally availability of Agentforce DX to build hybrid reasoning Salesforce agents that use Agent Script"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "(Generally Available) The commands to preview an agent programmatically, without starting an interactive session, are now generally available."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "All references to `topic` in Agent Script files have been changed to `subagent` to align with industry standards."

### sf-cli-043: sf agent trace read|list|delete and sf agent test run-eval

- **Claim:** CLI 2.135.7 (May 20, 2026) added `sf agent trace read|list|delete` for locally recorded agent preview session traces (formats summary|detail|raw; dimensions actions|grounding|routing|errors) and `sf agent test run-eval` (Beta) to run "rich evaluation tests" from a YAML test spec or JSON payload. run-eval was briefly promoted to GA in plugin-agent 1.37.0 and reverted to beta in 1.40.0; it is still BETA in CLI 2.161.16.
- **Maturity:** Beta (CLI 2.135.7 (2026-05-20); run-eval first in plugin-agent 1.31.0 (2026-03-06) as beta) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Trace commands are GA (no marker) and operate on local files under the DX project; run-eval is Beta.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "(Beta) Run rich evaluation tests against an Agentforce agent with the new `agent test run-eval` command."
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-agent/main/CHANGELOG.md (changelog) — "revert run-eval command to beta state"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent trace read (@salesforce/plugin-agent) - Read trace files from an agent preview session."

### sf-cli-044: sf org create agent-user

- **Claim:** `sf org create agent-user` creates the default Salesforce user that runs an agent (assigning required profiles and permission sets), with --first-name, --last-name and --base-username flags.
- **Maturity:** GA (CLI 2.129.8 (2026-04-01)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Needs Agentforce licences/permission sets available in the org.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Easily create the default Salesforce user that is used to run an agent in your org with the new `org create agent-user` CLI command."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org create agent-user (@salesforce/plugin-org) - Create the default Salesforce user that is used to run an agent."

### sf-cli-045: plugin-templates reorganised under `sf template generate`

- **Claim:** In CLI 2.124.7 (February 25, 2026) all generator commands moved under `sf template generate ...` (e.g. `sf template generate project`, `template generate apex class`, `template generate lightning component`); the old names (`sf project generate`, `sf apex generate class`, `sf lightning generate component`, `sf static-resource generate`, `sf visualforce generate page`, ...) still work as deprecated aliases that print a warning. New in the same release: `template generate flexipage` (still Beta in 2.161.16) and `template generate digital-experience site` (still Preview).
- **Maturity:** GA (CLI 2.124.7 (2026-02-25)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-product-stale
- **Limits:** Deprecated aliases are subject to the 4-month minimum deprecation policy; no removal date announced in the release notes.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We reorganized all the commands in [plugin-templates] under a top-level topic called `template generate`."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf template generate project (@salesforce/plugin-templates) ... aliases: force project create, project generate (aliases deprecated)"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf template generate flexipage [BETA] (@salesforce/plugin-templates) - Generate a FlexiPage, also known as a Lightning page."

### sf-cli-046: UI bundles (React / Angular / Vue) in the CLI: template generate ui-bundle, project templates, sf ui-bundle dev

- **Claim:** The CLI scaffolds and previews non-LWC front ends: `sf template generate ui-bundle --template default|reactbasic|angularbasic|vuebasic` (first in plugin-templates 56.13.0, 2026-03-30), `sf template generate project --template reactinternalapp|reactexternalapp|angularinternalapp|angularexternalapp|vueinternalapp|vueexternalapp` (Vue options added November 2026), the UIBundle metadata type (replacing WebApplication, CLI 2.130.9, April 8, 2026) and the JIT command `sf ui-bundle dev` to preview a UI bundle locally (plugin-ui-bundle-dev, first npm version 1.2.1 on 2026-03-31). None carries a beta marker in the 2.161.16 manifest; the CLI release notes mention only the metadata type.
- **Maturity:** GA (template generate ui-bundle: plugin-templates 56.13.0 (2026-03-30); UIBundle metadata: CLI 2.130.9 (2026-04-08); vue templates: plugin-templates 57.6.0/57.8.0 (November 2026)) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** new-opportunity
- **Limits:** Platform-side availability/licensing of UI bundles (Multi-Framework) is outside this domain and not established here; maturity recorded from manifest state only.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "UIBundle (replaces WebApplication)"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf template generate ui-bundle (@salesforce/plugin-templates) - Generate a UI bundle, which contains the code and metadata to build a UI experience that uses non-native Salesforce frameworks, such as React or Angular."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf ui-bundle dev (@salesforce/plugin-ui-bundle-dev, JIT) - Preview a UI bundle locally and in real-time, without deploying it to your org."

### sf-cli-047: Lightning Local Dev commands are JIT: sf lightning dev app|component|site

- **Claim:** `sf lightning dev app` (preview a Lightning Experience app locally, desktop|ios|android), `sf lightning dev component` (preview LWC in isolation) and `sf lightning dev site` (preview an Experience Builder site) became just-in-time commands in CLI 2.128.5 (March 25, 2026); they carry no beta marker in CLI 2.161.16 (plugin-lightning-dev 6.2.24).
- **Maturity:** GA (JIT since CLI 2.128.5 (2026-03-25)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Local Dev must be enabled in the org (Setup); GA status of the underlying Local Dev feature per org type not verified here.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The Lightning Local Dev CLI commands are now just-in-time (JIT)."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf lightning dev component (@salesforce/plugin-lightning-dev, JIT) - Preview LWC components in isolation."

### sf-cli-048: plugins link and flags-dir changes

- **Claim:** From March 2026 `sf plugins link` no longer auto-installs dependencies for yarn-based plugins (announced in 2.112.6, November 12, 2025); --flags-dir flag files accept # and // comments (announced 2.120.3) and work with third-party plugin commands since 2.127.2 (March 18, 2026).
- **Maturity:** GA (Announced 2.112.6 (2025-11-12); --flags-dir fix 2.127.2 (2026-03-18)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Affects plugin developers using yarn.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Starting March 2026, the `plugins link` command will no longer automatically install dependencies after it links the specified plugin into Salesforce CLI."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Using `--flags-dir` to [read flag values from a file] now correctly works with commands in non-core third-party plugins."

### sf-cli-049: Packaging additions mid-2025 to 2026

- **Claim:** Packaging commands added since mid-2025: `sf package push-upgrade schedule|abort|list|report` (2.93.7, June 2025), `sf package convert` GA (2.92.7), `sf package version displaydependencies` (2.101.5, August 2025; --installation-key in 2.142.7), `sf package version retrieve` (2.111.7, November 2025), `sf package update --recommended-version-id` (2.117.7, January 2026, API 66.0+) and `sf package version create --generate-pkg-zip` (2.123.1).
- **Maturity:** GA (CLI 2.92.7 (2025-06-11) through 2.142.7 (2026-07-08)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** displaydependencies and version retrieve apply to unlocked and 2GP managed packages only and need a Dev Hub.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Display the dependency graph for an unlocked or 2GP managed package version with the new `package version displaydependencies` CLI command."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Retrieve package metadata for a specified package version with the new `package version retrieve` command."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Simplify your packaging push upgrades by leveraging the four new CLI commands"

### sf-cli-050: Source Mobility GA and deploy/retrieve performance work

- **Claim:** Source Mobility (moving source files within a DX project without source tracking treating it as delete+create) became GA and enabled by default in CLI 2.93.7 (June 18, 2025; opt out with SF_DISABLE_SOURCE_MOBILITY); deploy/retrieve performance was improved in 2.98.6 and 2.99.6 (July 2025), and `--dev-debug` lists files ignored by .forceignore since 2.117.7 (January 2026).
- **Maturity:** GA (CLI 2.93.7 (2025-06-18)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** File moves only, not renames.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We're happy to announce that the Source Mobility feature is now generally available (GA)!"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The debug log information outputted by the `--dev-debug` flag now includes the list of files that were ignored during a deployment or retrieval."

### sf-cli-051: Scratch org definition and user additions (2026)

- **Claim:** Scratch org tooling changes in 2026: user definition files accept `roleDeveloperName` to assign a role (CLI 2.133.4, May 6, 2026); `emailAuthorizationSettings.enableSubstituteFromAddress` lets Apex tests that send email run in scratch orgs despite the verified-email-domain requirement (2.134.6, May 13, 2026); `sf org create user` works on Hyperforce scratch orgs with a JWT-authenticated Dev Hub (2.152.14, September 30, 2026).
- **Maturity:** GA (CLI 2.133.4 (2026-05-06) to 2.152.14 (2026-09-30)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Automatically assign a user role to a new [scratch org user] with the new `roleDeveloperName` option of the user definition file."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Successfully run Apex tests in a scratch org that send emails to users with unverified email domains by setting the `EmailAuthorizationSettings.enableSubstituteFromAddress` field"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We removed the Hyperforce/JWT gate that blocked `sf org create user` on Hyperforce orgs when the Dev Hub used JWT authentication."

### sf-cli-052: sf org refresh sandbox: source change and permission fix

- **Claim:** `sf org refresh sandbox` (introduced CLI 2.31.8, March 2024) can change the sandbox's source with --source-id / --source-sandbox-name since 2.86.9 (April 30, 2025), and works for users with only the Manage Dev Sandboxes permission since 2.119.8 (January 20, 2026). `sf org create sandbox` supports --license-type Developer|Developer_Pro|Partial|Full, cloning via --source-sandbox-name/--source-id, and --no-track-source.
- **Maturity:** GA (refresh: CLI 2.31.8 (2024-03-08); source change 2.86.9 (2025-04-30)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Sandbox licences live on the production org; refresh intervals per sandbox type still apply (platform limit, not verified here).
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "you can now use the new `--source-id` or `--source-sandbox-name` flags to change its original source org to a new org"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Users who have the Manage Dev Sandboxes user permission can now successfully run the `org refresh sandbox` command."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org refresh sandbox (@salesforce/plugin-org) - Refresh a sandbox org using the sandbox name."

### sf-cli-053: sf apex tail log

- **Claim:** `sf apex tail log` is a GA command in core plugin-apex 4.4.7 that activates debug logging and streams Apex logs to the terminal, with only --color, --debug-level and --skip-trace-flag as command-specific flags; the old name `force apex log tail` survives as a deprecated alias. Together with the October 2026 `apex trace create|delete|list` commands (see the apex trace claim) the CLI now covers trace-flag lifecycle plus live tailing natively.
- **Maturity:** GA (Pre-dates sf v2 (sfdx force:apex:log:tail); unchanged in CLI 2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Streams raw log text only: no filtering, parsing, analysis or persistence flags. Tailing is for the authenticated user by default; other users need `sf apex trace create --traced-entity`.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf apex tail log (@salesforce/plugin-apex) - Activate debug logging and display logs in the terminal."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The colorization of the log output when you run `apex get log` and `apex tail log` is now the same"

### sf-cli-054: Bulk API 2.0 data command family (export/import/update/upsert/delete bulk, resume, results)

- **Claim:** The CLI has a complete GA Bulk API 2.0 command family in plugin-data 5.1.32: `data export bulk`/`export resume` (2.62.6, October 16, 2024), `data import bulk`/`import resume` (2.64.6, October 30, 2024), `data update bulk`/`update resume` and `data bulk results` (2.66.7, November 13, 2024), plus `data delete bulk`/`delete resume` and `data upsert bulk`/`upsert resume`. Export supports --query/--query-file, --all-rows, csv|json output, --column-delimiter and --line-ending; ingest commands take one CSV for one sObject.
- **Maturity:** GA (Family completed between CLI 2.62.6 (2024-10-16) and 2.66.7 (2024-11-13); present unchanged in 2.161.16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** One sObject per ingest job; no relationship resolution across objects (that is `data import tree --plan`). Bulk API 2.0 SOQL limits apply (no aggregate functions). The --async flag was removed in 2.103.7 (see separate claim); use --wait 0 semantics/resume commands.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Export a large number of records from an org with the new `data export bulk` command."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Import a large number of records into a Salesforce object from a comma-separated values (CSV) file with the new `data import bulk` command."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Get the results of a previously run and completed bulk ingest (import, update, upsert, or delete) job with the new `data bulk results` command."

### sf-cli-055: sf data query --bulk removed; Bulk API 1.0 force data bulk commands remain

- **Claim:** The `--bulk`, `--wait` and `--async` flags of `sf data query` and the `data query resume` command were deprecated in 2.71.6 (January 8, 2025) and removed in 2.87.7 (May 7, 2025) in favour of `data export bulk|resume`. The three Bulk API 1.0 commands `sf force data bulk delete|status|upsert` are still shipped in CLI 2.161.16 and are not marked deprecated.
- **Maturity:** GA (Removal in CLI 2.87.7 (2025-05-07)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Any wrapper that still passes `sf data query --bulk` or calls `sf data query resume` fails on CLI 2.87.7+.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "we removed the `--bulk`, `--wait`, and `--async` flags of the `data query` command. We also removed the `data query resume` command."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf force data bulk upsert (@salesforce/plugin-data) - Bulk upsert records to an org from a CSV file. Uses Bulk API 1.0."

### sf-cli-056: sf data search (SOSL)

- **Claim:** `sf data search` executes a SOSL text search from --query or --file with --result-format human|csv|json; it was added in CLI 2.55.6 (August 21, 2024) and carries no beta marker.
- **Maturity:** GA (CLI 2.55.6 (2024-08-21)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** SOSL only; csv output writes one file per returned sObject.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Execute a SOSL text-based search query in your org with the new `data search` command."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf data search (@salesforce/plugin-data) - Execute a SOSL text-based search query."

### sf-cli-057: sf data export tree / sf data import tree (sObject tree JSON, --plan)

- **Claim:** The CLI's only relational data-seeding primitive is `sf data export tree` / `sf data import tree`: export a SOQL result (with nested child sub-queries) to sObject-tree JSON files, optionally with --plan to produce one file per object plus a plan definition file, then import the files or plan into another org. The redesigned commands became GA in 2.49.7 (July 10, 2024) and the hidden `data import|export legacy tree` fallbacks were removed in 2.72.21 (January 15, 2025). The export query "can return a maximum of 2,000 records".
- **Maturity:** GA (GA redesign in CLI 2.49.7 (2024-07-10); legacy variants removed 2.72.21 (2025-01-15)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** No notion of a named, versioned data set; no anonymisation/masking, no upsert by external ID, no delete-by-set, 2,000-record ceiling per export query; larger volumes need the single-object bulk commands. Community plugin sfdmu is what `sf plugins discover` lists for richer data moves.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "After a successful beta period, the `data import|export beta tree` commands are now generally available."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "As we announced on July 10, 2024, we removed these two hidden commands: * `data import legacy tree` * `data export legacy tree`"
- **Source:** (local capture of the installed tool or package) (source-code) — "The SOQL query can return a maximum of 2,000 records."

### sf-cli-058: sf org create sandbox

- **Claim:** `sf org create sandbox` (GA, core plugin-org 7.0.20) creates or clones sandboxes from a definition file or flags: --license-type Developer|Developer_Pro|Partial|Full, --source-sandbox-name or --source-id to clone (the latter added in 2.66.7, November 13, 2024, when --clone was renamed --source-sandbox-name), --async/--wait/--poll-interval, and --no-track-source; `sf org resume sandbox` and `sf org refresh sandbox` complete the lifecycle.
- **Maturity:** GA (--source-id and rename of --clone in CLI 2.66.7 (2024-11-13); org refresh sandbox since 2.31.8 (2024-03-08)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Requires a production org with sandbox licenses as --target-org. No pooling, scheduling or post-create data seeding built in (only the sandbox definition `apexClassId` post-copy hook defined by the platform).
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Specify the ID of the sandbox you want to clone with the new `--source-id` flag of the `org create sandbox` command."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org create sandbox (@salesforce/plugin-org) - Create a sandbox org."

### sf-cli-059: Scratch org snapshots and org shapes (sf org create|get|list|delete snapshot, create|list|delete shape)

- **Claim:** Scratch org snapshot and org shape commands live in the just-in-time plugin @salesforce/plugin-signups 3.0.20 and carry no beta marker in CLI 2.161.16: `org create snapshot` makes "a point-in-time copy of a scratch org" referenced by name via the `snapshot` option of a scratch definition file, and `org create shape` captures a source org's features, limits, edition and Metadata API settings for use via `sourceOrg`.
- **Maturity:** GA (Commands present as non-beta JIT commands in CLI 2.161.16; the first GA date was not established from sources read this session) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Snapshots are the platform's substitute for pre-warmed scratch orgs, but the CLI has no pool/claim/replenish concept. Snapshot and shape availability depends on Dev Hub edition and feature enablement, which was not verified here.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org create snapshot (@salesforce/plugin-signups, JIT) - Create a snapshot of a scratch org."
- **Source:** https://unpkg.com/@salesforce/plugin-signups@3.0.20/messages/snapshot.create.md (source-code) — "A snapshot is a point-in-time copy of a scratch org. The copy is referenced by its unique name in a scratch org definition file."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_plugins_overview.htm (official-docs) — "Create and manage scratch org snapshots and shapes: The plugin-signups plugin contains commands"

### sf-cli-060: sf org list limits / sf org list sobject record-counts

- **Claim:** `sf org list limits` and `sf org list sobject record-counts` (core plugin-limits 4.0.6) are the GA commands for org API limits and per-object record counts; they were renamed from `limits api display` and `limits recordcounts display` in CLI 2.17.14 (November 15, 2023), and the old names (also `force limits api display`) still resolve as deprecated aliases in 2.161.16.
- **Maturity:** GA (Renamed in CLI 2.17.14 (2023-11-15)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Record counts come from the REST recordCount resource and are approximate/eventually consistent. The product references the deprecated alias `sf limits api display` (2 references in the crosscheck); it still works but emits a deprecation warning.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org list limits (@salesforce/plugin-limits) - Display information about limits in your org. aliases: force limits api display, limits api display (aliases deprecated)"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org list sobject record-counts (@salesforce/plugin-limits) - Display record counts for the specified standard or custom objects."

### sf-cli-061: sf project convert source-behavior (decomposed metadata types)

- **Claim:** `sf project convert source-behavior` is still BETA in CLI 2.161.16, two and a half years after its introduction; every --behavior value is itself beta-named: decomposeCustomLabelsBeta, decomposeCustomLabelsBeta2, decomposePermissionSetBeta, decomposePermissionSetBeta2, decomposeSharingRulesBeta, decomposeWorkflowBeta and decomposeExternalServiceRegistrationBeta (the last added in 2.75.5, February 5, 2025).
- **Maturity:** Beta (Beta since CLI 2.44.8 (2024-06-05); still Beta 2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Projects that opt in store permission sets, custom labels, workflows and sharing rules as many small files; any tool that maps changed files to metadata members (git-delta, manifest builders, dependency analysis) must understand the `sourceBehaviorOptions` in sfdx-project.json.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf project convert source-behavior [BETA] (@salesforce/plugin-deploy-retrieve) - Enable a behavior of your project source files, and then update your Salesforce DX project to implement the behavior."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "(Beta) You can now decompose the ExternalServiceRegistration metadata component into two source files when you retrieve it"

### sf-cli-062: sf plugins trust allowlist add | list | remove

- **Claim:** CLI 2.161.16 ships three `sf plugins trust allowlist` commands (add --name, list, remove) in core plugin-trust 4.1.11 that manage the unsigned-plugin allowlist file (`unsignedPluginAllowList.json` under ~/.config/sf) without hand-editing; they first appear in plugin-trust 3.8.0 (npm 2026-04-30) and were not announced in the CLI release notes.
- **Maturity:** GA (plugin-trust 3.8.0 (npm 2026-04-30); no release-note entry found) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** A third-party (unsigned) sf plugin still triggers an interactive trust prompt unless allow-listed; CI docs for an unsigned plugin should use `sf plugins trust allowlist add --name <plugin>` or the JSON file. Maturity inferred from absence of a beta marker.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf plugins trust allowlist add (@salesforce/plugin-trust) - Add plugins to the plugin allowlist."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_allowlist.htm (official-docs) — "To automatically install a plugin without prompting, even when unsigned, create an allowlist file on your local file system and add the plugins you trust."
- **Source:** https://registry.npmjs.org/@salesforce/plugin-trust (package-registry) — ""3.8.0": "2026-04-30T16:06:40.252Z""

### sf-cli-063: sf code-analyzer run | rules | config (Code Analyzer v5)

- **Claim:** Salesforce Code Analyzer v5 (`sf code-analyzer run|rules|config|ast-dump`, JIT plugin @salesforce/plugin-code-analyzer 5.17.0) has been GA since April 2025 and is the only supported static-analysis CLI: v4 (`sf scanner`) "is retired and no longer supported as of August 2025". `run` takes --workspace, --target, --rule-selector, --severity-threshold, --config-file, --output-file, --view, --no-suppressions, plus --include-fixes/--include-suggestions (v5.12.0, April 2026) and --target-org for ApexGuru.
- **Maturity:** GA (v5.0.0 GA April 2025 (npm 2025-04-29); v4 retired August 2025; 5.17.0 on npm 2026-12-01) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** JIT plugin: first use downloads it (network needed in CI and in Docker images that do not pre-install it). Engines per the Setup Guide: PMD, CPD, ESLint, RetireJS, Flow Scanner, Regex (plus SFGE and ApexGuru). Output formats are chosen by --output-file extension. The audited product's script already calls `sf code-analyzer run`, but 6+ doc/test references still say `sf scanner run`.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "We’re thrilled to announce that Code Analyzer v5 is now generally available!"
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "Code Analyzer v4 is retired and no longer supported as of August 2025. Use Code Analyzer v5 instead."
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "Use the --include-fixes and --include-suggestions CLI flags to view fixes and suggestions for ESLint violations."

### sf-cli-064: Code Analyzer v5.16.0: ApexGuru engine, UIBundle engine, ESLint config hardening

- **Claim:** Code Analyzer v5.16.0 (August 2026) "natively integrates ApexGuru": `sf code-analyzer run --target-org` executes real-time ApexGuru scans against a connected org and reports SOQL inefficiencies, expensive schema calls and scalability issues with severity and recommendations, usable in CI. The same release adds a UIBundle engine as Developer Preview and stops auto-executing JavaScript ESLint config files.
- **Maturity:** GA (Code Analyzer v5.16.0 (August 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** ApexGuru needs an authenticated target org and its org-side entitlement/eligibility (edition and licensing rules were not verified here). The UIBundle engine is Developer Preview only.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "Salesforce Code Analyzer now natively integrates ApexGuru. Detect SOQL inefficiencies, expensive schema calls, and scalability issues across your Apex codebase."
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "To run ApexGuru scans, connect to a target org."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf code-analyzer run flags: --workspace --target --target-org --rule-selector --severity-threshold --view --output-file --config-file --include-fixes --include-suggestions --no-suppressions"

### sf-cli-065: Code Analyzer agent skills and MCP toolset

- **Claim:** Code Analyzer v5.14.0 (June 2026) ships agent skills - dx-code-analyzer-run, dx-code-analyzer-configure and dx-code-analyzer-create-custom-rules - distributed through the Salesforce Skills Library (@forcedotcom/sf-skills) for Claude Code, Cursor and Windsurf and built into Agentforce Vibes; the Code Analyzer toolset in the Salesforce DX MCP Server had been declared GA in v5.9.0 (January 2026), before that local MCP server itself reached end of life on November 2, 2026.
- **Maturity:** GA (MCP toolset GA January 2026 (v5.9.0); skills June 2026 (v5.14.0)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Skill names and behaviour are taken from the release notes only; the skill files themselves are covered by the dx-mcp-skills research domain.
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "For Claude Code, Cursor, or Windsurf, install and manage portable skills via the core Salesforce Skills Library (@forcedotcom/sf-skills)."
- **Source:** https://developer.salesforce.com/docs/platform/salesforce-code-analyzer/guide/release-notes.html (release-notes) — "The Code Analyzer toolset in the Salesforce DX MCP Server is now generally available."

### sf-cli-066: sf plugins discover: Salesforce points to community plugins for delta deploys, CI/CD and flow scanning

- **Claim:** `sf plugins discover` (core plugin-marketplace 2.0.33) prints a hard-coded list of 21 third-party plugins, including sfdx-git-delta, sfdx-hardis, @dxatscale/sfpowerscripts, sfdx-git-packager, sfdmu, lightning-flow-scanner, sfdx-browserforce-plugin, texei-sfdx-plugin and @jayree/sfdx-plugin-manifest - i.e. the official CLI surfaces community tools for git-delta manifests, CI/CD orchestration, data migration and flow linting rather than shipping native equivalents.
- **Maturity:** CommunityOSS (List read from plugin-marketplace 2.0.33 as installed with CLI 2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** new-opportunity
- **Limits:** The list is hard-coded in the plugin source; how a plugin gets added (application/review process) was not established. The audited product's own oclif plugin is not on the list.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf plugins discover (@salesforce/plugin-marketplace) - See a list of 3rd-party sf plugins you can install."
- **Source:** (local capture of the installed tool or package) (source-code) — "'@dxatscale/sfpowerscripts', 'sfdx-git-packager', 'texei-sfdx-plugin', 'sfdx-git-delta', 'sfdmu', 'aura-helper-sfdx', 'sfdx-browserforce-plugin', 'sfdx-plugin-source-read', 'lightning-flow-scanner'"
- **Source:** https://registry.npmjs.org/sfdx-git-delta (package-registry) — "Generate the sfdx content in source format and destructive change from two git commits"

### sf-cli-067: sf project generate manifest

- **Claim:** `sf project generate manifest` builds package.xml or destructive manifests (--type package|pre|post|destroy) from --metadata names, --source-dir paths or an entire org (--from-org, with --include-packages managed|unlocked and --excluded-metadata); it has no flag that takes git refs, commits or a diff.
- **Maturity:** GA (GA command; flags as of plugin-deploy-retrieve 4.4.7 in CLI 2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** none
- **Limits:** Evidence is the flag list of the installed command; a git-aware manifest must come from a third-party tool (sfdx-git-delta, @jayree/sfdx-plugin-manifest) or from DevOps Center.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf project generate manifest flags: --api-version --metadata --source-dir --name --type=<pre|post|destroy|package> --include-packages=<managed|unlocked> --excluded-metadata --from-org --output-dir"
- **Source:** (local capture of the installed tool or package) (source-code) — "Create a manifest from a list of metadata components (--metadata) or from one or more local directories that contain source files (--source-dir)."

### sf-cli-068: sf project deploy preview / retrieve preview / validate / quick / --dry-run

- **Claim:** Native pre-deploy checks consist of `sf project deploy preview` and `sf project retrieve preview` (what would deploy/retrieve, conflicts and ignored files; conflict detection only where the org allows source tracking), `sf project deploy start --dry-run`, and check-only `sf project deploy validate` (runs tests, supports RunRelevantTests, JUnit and coverage formatters) followed by `sf project deploy quick --job-id|--use-most-recent` to release a validated deployment.
- **Maturity:** GA (GA commands in plugin-deploy-retrieve 4.4.7 (CLI 2.161.16, 2026-12-09)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** These are single checks, not a suite: no bundled static analysis, API-version, coverage-threshold, destructive-change or naming gates. Preview conflict detection does not work against production orgs ("never allow source tracking").
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf project deploy validate (@salesforce/plugin-deploy-retrieve) - Validate a metadata deployment without actually executing it."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf project deploy quick (@salesforce/plugin-deploy-retrieve) - Quickly deploy a validated deployment to an org."
- **Source:** (local capture of the installed tool or package) (source-code) — "If your org allows source tracking, then this command displays potential conflicts between the org and your local project."

### sf-cli-069: sf doctor

- **Claim:** `sf doctor` (core plugin-info) diagnoses the CLI installation, not the org: it gathers CLI configuration, runs plugin-provided diagnostic tests, can re-run a command in debug mode (--command), writes a JSON diagnosis file and can open a GitHub issue (--create-issue).
- **Maturity:** GA (GA command; present in CLI 2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** No org-health content. A third-party oclif plugin can hook the "sf-doctor" event to contribute its own diagnostics to the same report.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf doctor (@salesforce/plugin-info) - Gather CLI configuration data and run diagnostic tests to discover and report potential problems in your environment."
- **Source:** (local capture of the installed tool or package) (source-code) — "Plugin providers can also implement their own doctor diagnostic tests by listening to the "sf-doctor" event"

### sf-cli-070: Removal of force:mdapi:*, force:source:* and force:org:create|delete

- **Claim:** The sfdx-style `force:mdapi:*` (8 commands), `force:source:*` (14 commands) and `force:org:create|delete` commands were removed from Salesforce CLI in 2.65.8 on November 6, 2024, after a removal date was added to their deprecation warning in July 2024; they no longer exist under any name in CLI 2.161.16. Replacements are `sf project deploy|retrieve|convert|delete ...`, `sf project generate manifest` and `sf org create|delete scratch|sandbox`.
- **Maturity:** Retired (Removed in CLI 2.65.8 (2024-11-06); removal date announced in 2.48.6 (2024-07-03)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Scripts, CI templates or skill docs that still call `sfdx force:source:deploy|push|pull|retrieve` or `force:mdapi:deploy` fail outright on any CLI from November 2024 on.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "As we announced back in July 2024, we removed these deprecated commands from this release of Salesforce CLI"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The deprecation warning for the sfdx-style `force:org:create`, `force:org:delete`, `force:mdapi:*`, and `force:source:*` commands now include the date when they will be removed: November 6, 2024."

### sf-cli-071: Surviving deprecated sfdx-style aliases

- **Claim:** In CLI 2.161.16, 116 of the 287 visible commands still carry deprecated aliases from the sfdx era (for example `force apex test run` for `sf apex run test`, `force data tree export` for `sf data export tree`, `limits api display` for `sf org list limits`, `deploy metadata` for `sf project deploy start`, `project generate` for `sf template generate project`, `env create scratch` for `sf org create scratch`). They resolve today but are flagged "aliases deprecated" and are subject to removal under the CLI deprecation policy; `sf dev convert script` exists to rewrite scripts to sf-style names.
- **Maturity:** Deprecated (State as of CLI 2.161.16 (2026-12-09); `force user *` aliases have an announced removal date of 2027-03-01 (see separate claim)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Count derived from the oclif manifests of the installed CLI (commands with deprecateAliases). Deprecated aliases print a warning on stderr, which can break strict stderr handling in wrappers.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf apex run test (@salesforce/plugin-apex) ... aliases: force apex test run (aliases deprecated)"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf dev convert script (@salesforce/plugin-dev, JIT) - Convert a script file that contains deprecated sfdx-style commands to use the new sf-style commands instead."

### sf-cli-072: The sfdx executable and the sfdx-cli npm package

- **Claim:** `sfdx` (v7) and `sf` (v1) stopped receiving updates when `sf` (v2) became generally available on July 12, 2023; the npm package sfdx-cli is frozen at 7.209.6 and marked deprecated. The `sfdx` executable still exists only as an alias of `sf`: @salesforce/cli 2.161.16 declares both `sf` and `sfdx` bin entries pointing at the same bin/run.js, so `sfdx project deploy start` and `sf project deploy start` are identical.
- **Maturity:** Deprecated (sf v2 GA 2023-07-12; sfdx-cli last modified on npm 2023-07-17) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Installing sfdx-cli alongside @salesforce/cli via npm fails with EEXIST. Any prerequisite check that looks for `sfdx-cli/7` or installs `sfdx-cli` is obsolete.
- **Source:** https://registry.npmjs.org/sfdx-cli (package-registry) — "sfdx-cli is deprecated, and no updates are planned. Use @salesforce/cli instead."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_setup.meta/sfdx_setup/sfdx_setup_move_to_sf_v2.htm (official-docs) — "sf (v2) became generally available on July 12, 2023. At that time we stopped publishing updates to sfdx (v7) and sf (v1)."
- **Source:** (local capture of the installed tool or package) (source-code) — ""bin": {"sf":"./bin/run.js","sfdx":"./bin/run.js"}"

### sf-cli-073: --loglevel flag deprecated in favour of SF_LOG_LEVEL

- **Claim:** The legacy `--loglevel` flag is a hidden, deprecated no-op on 117 commands of the 18 core plugins in CLI 2.161.16: "You may use it without error, but it will be ignored. Set the log level using the `SF_LOG_LEVEL` environment variable."
- **Maturity:** Deprecated (State as of CLI 2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Count covers core plugins only (JIT plugins not counted). A wrapper that forwards --loglevel gets no extra logging.
- **Source:** (local capture of the installed tool or package) (source-code) — "The loglevel flag is no longer in use on this command. You may use it without error, but it will be ignored. Set the log level using the `SF_LOG_LEVEL` environment variable."

### sf-cli-074: Connected apps being deprecated; external client apps preferred for CLI auth

- **Claim:** The Winter '27 Salesforce DX Developer Guide states that "Connected apps are being deprecated", that creating connected apps "is now disabled by default" (Salesforce Customer Support must enable an org permission; "New connected apps can no longer be created in Spring '26"), and that an external client app is "the preferred integration framework" for `org login web --client-id` and required-custom-app flows such as `org login jwt`. The one documented exception is a Dev Hub used to create scratch orgs or sandboxes, where a connected app is still required.
- **Maturity:** GA (Connected app creation disabled by default from Spring '26 (per the doc); state as of Winter '27 docs fetched 2026-12-16) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** The default "Salesforce CLI" connected app used by flag-less `org login web` still exists; an org admin must install it and should set refresh-token expiry (doc: "Use the Default Connected App Securely"). The Dev Hub exception interacts with the SF_SKIP_SCRATCH_ORG_CHECK-era workaround described in the external-client-app Dev Hub claim.
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_dev.meta/sfdx_dev/sfdx_dev_auth_connected_app.htm (official-docs) — "Creating connected apps is now disabled by default, because connected apps are being deprecated."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_dev.meta/sfdx_dev/sfdx_dev_auth_connected_app.htm (official-docs) — "Create a connected app in your org only if it's your Dev Hub and you plan to later create scratch orgs or sandboxes"
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_dev.meta/sfdx_dev/sfdx_dev_auth_eca.htm (official-docs) — "You're required to create an external client app when authorizing the org with the org login jwt command."

### sf-cli-075: Salesforce Functions and plugin-login removed

- **Claim:** Two whole command families that older tooling may still reference are gone: the generic `sf org login` / `sf org logout`-style commands of plugin-login were removed in 2.19.7 (November 29, 2023) in favour of specific commands such as `org login web` and `org login jwt`, and the Salesforce Functions plugin stopped being JIT-installed in 2.75.5 (February 5, 2025) after Functions retired on January 31, 2025. Surviving `env create|delete|resume scratch|sandbox` names are only deprecated aliases of `org ...` commands; there is no `sf env` topic in CLI 2.161.16.
- **Maturity:** Retired (plugin-login removed CLI 2.19.7 (2023-11-29); Functions plugin dropped CLI 2.75.5 (2025-02-05)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** The release note calls the removed plugin-login commands "`org login` and `org logout`" (generic, interactive variants); today's `sf org logout` is a different command in plugin-auth.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We removed the `plugin-login` plugin from Salesforce CLI. The plugin contained two general commands, both of which are deprecated"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "On January 31, 2025, Salesforce will retire Salesforce Functions, also known as Salesforce Elastic Services."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org create sandbox (@salesforce/plugin-org) - Create a sandbox org. aliases: env create sandbox (aliases deprecated)"

### sf-cli-076: LWC Jest test commands remain sfdx-style and JIT

- **Claim:** LWC unit-test commands exist only as `sf force lightning lwc test create|run|setup` in the just-in-time plugin @salesforce/sfdx-plugin-lwc-test; they have no sf-style name and no summaries in the manifest, so the CLI offers no modern first-class LWC Jest runner.
- **Maturity:** GA (State as of CLI 2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** none
- **Limits:** Most projects run `npm run test:unit` (sfdx-lwc-jest) directly; the JIT command is a thin wrapper.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf force lightning lwc test run (@salesforce/sfdx-plugin-lwc-test, JIT) -"

## Looked for and not confirmed

- A release note or documentation page stating the maturity of the 26 `sf devops` commands (manifest shows GA state; README carries a beta notice).
- Any release note or changelog entry for `sf agent express-context` (present in the binary only).
- A release note confirming that the December 2025 source-tracking requirement for flag-less deploy/retrieve was actually enforced (the installed 2.161.16 code still warns).
- First GA date/release for scratch org snapshots and org shapes (commands are non-beta in plugin-signups 3.0.20; no release note in the mid-2023 to 2026 notes introduces them).
- A release-note entry announcing `sf plugins trust allowlist add|list|remove` (found only in the plugin-trust manifest from 3.8.0).
- Licensing/edition requirements for the ApexGuru engine in Code Analyzer v5.16.0 (release notes say only that a target org is required).
- A dated end-of-support announcement for the remaining deprecated aliases as a class (only `force user *` has a published removal date of March 1, 2027).
- A CLI release note describing a breaking JSON output shape change in 2025-2026 other than credential redaction (2.136.8) and the removal of failed-record details from `data delete|upsert bulk --json` (2.81.9).

## Open questions

- Whether salesforce/cli Docker images publish arm64 variants (only the 40 newest tags were inspected; all amd64).
- Whether Refresh Token Rotation invalidates SFDX auth URLs stored as CI secrets in practice (the release note describes the mechanism but not the CI impact).
- When (or whether) RunRelevantTests is scheduled for GA; no date found in CLI release notes, CLI help, or the Winter '27 Metadata API guide.
- Is there a documented process for getting a third-party plugin onto the `sf plugins discover` list?
- When will the Dev Hub connected-app requirement for scratch org and sandbox creation be lifted (the docs say the connected-app topic stays "only until the requirement ... is removed")?
