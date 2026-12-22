# Research: DevOps Center / Lifecycle Center, deployment, packaging, scratch orgs

As of 2026-12-16. 19 claims. Collection status: complete.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### devops-01: DevOps Center renamed Lifecycle Center

- **Claim:** In Winter '27, DevOps Center was rebuilt as a native product (not a managed package) and is now named Lifecycle Center; existing projects, pipelines, environments and work items continue to work under the new name.
- **Maturity:** GA (Winter '27 (264)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Overall GA label not stated on page; licensing not stated; the sf devops plugin still uses DevOps Center naming in the installed CLI.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-development-lifecycle-for-winter-27 (official-docs) — "DevOps Center was rebuilt as a native product, as opposed to a managed package, and is now Lifecycle Center."

### devops-02: Lifecycle Center coding agent governance

- **Claim:** Winter '27 adds Coding Agent Governance and Deployment to Lifecycle Center: policy enforcement, approval workflows and audit logging, plus lifecycle automation moving agent-generated code from planning through testing and deployment. Trailhead labels the governance policies Beta.
- **Maturity:** Beta (Winter '27 (264), blog dated 2026-10-13) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Salesforce blog says features are GA unless noted and does not mark this one; Trailhead says Beta. Conflict unresolved.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-development-lifecycle-for-winter-27 (official-docs) — "included governance policies for coding agents (Beta)"

### devops-03: Lifecycle Center testing and Bitbucket

- **Claim:** Lifecycle Center (DevOps Center Testing) adds test providers, suites and quality gates at each pipeline stage; Bitbucket is listed as a new supported VCS improvement; Agentforce can help resolve merge conflicts and deployment failures; DX Inspector deploys metadata and configuration data together with dependency scanning.
- **Maturity:** Unknown (Winter '27 (264)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Per-feature maturity not stated on page. Installed CLI sf devops pipeline create accepts --repo-type github|bitbucket, consistent with Bitbucket support.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-development-lifecycle-for-winter-27 (official-docs) — "DevOps Center Testing adds test providers, suites and quality gates at each pipeline stage."

### devops-04: sf devops CLI commands

- **Claim:** The installed CLI exposes 26 sf devops commands via @salesforce/plugin-devops-center (JIT plugin) covering pipeline, project, stage branch/environment, work-item, review create, promote, promotion validate/complete and request status. None is marked beta in the digest; promote --test-level omits RunRelevantTests.
- **Maturity:** GA (installed CLI (Dec 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** Requires a DevOps Center/Lifecycle Center org and its licence; GA label inferred from absence of [BETA] marker. No rollback command exists in the list.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf devops promote (@salesforce/plugin-devops-center, JIT) - Promote work items or a pipeline stage to a target pipeline stage."

### devops-05: sf project deploy pipeline commands

- **Claim:** The five sf project deploy pipeline commands (start, validate, quick, report, resume) from plugin-devops-center are still marked [BETA] in the installed CLI.
- **Maturity:** Beta (installed CLI (Dec 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** Operate on DevOps Center pipeline stages, so need DevOps Center org; not a general replacement for plain validate/quick deploy.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf project deploy pipeline quick [BETA] (@salesforce/plugin-devops-center, JIT) - Quickly deploy a validated deployment to an org."

### devops-06: RunRelevantTests test level

- **Claim:** RunRelevantTests runs only Apex tests relevant to the deployment payload, chosen by analysing payload and dependencies. Still labelled Beta in the 264 docs. 75% per-class/trigger coverage still applies. @IsTest(critical=true) forces tests to always run.
- **Maturity:** Beta (Spring '26) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Pilot/beta under Beta Services Terms; blog says not to integrate into production pipelines; compile-time graph only, misses dynamic dispatch and dependency injection.
- **Source:** https://developer.salesforce.com/docs/get_document_content/api_meta/meta_deploy_run_relevant_tests.htm/en-us/264.0 (official-docs) — "Salesforce automatically identifies the relevant tests based on an analysis of the deployment payload and the payload dependencies."

### devops-07: RunRelevantTests annotations and CLI support

- **Claim:** Selection can be steered with @IsTest(testFor="ApexClass:Name") (include test when class changes) and @IsTest(critical=true) (include whenever any Apex changes). Installed CLI deploy start, validate and quick accept --test-level RunRelevantTests.
- **Maturity:** Beta (Spring '26) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-toolkit-stale
- **Limits:** A toolkit that does its own changed-class-to-test mapping is partly overlapped but the native mapping is beta and static-only.
- **Source:** https://www.salesforce.com/blog/faster-deployment-test-runs/ (vendor-blog) — "Because this feature is in beta, it should not yet be integrated into production pipelines."

### devops-08: Next-gen DevOps Center pilot

- **Claim:** The next-generation DevOps Center, natively integrated into the Salesforce Platform with no managed-package installation or upgrades, was announced as a Pilot on 2025-10-23 with a migration path planned at GA; it later shipped as Lifecycle Center (Winter '27).
- **Maturity:** Pilot (2025-10-23) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Community post; no GA date or VCS list given on it.
- **Source:** https://trailhead.salesforce.com/trailblazer-community/feed/0D5KX00000j8gFH0AY (vendor-blog) — "deeply integrated into the Salesforce Platform"

### devops-09: Lifecycle Center licensing and VCS support

- **Claim:** Lifecycle Center is included at no licence fee in Professional, Enterprise, Performance, Developer and Unlimited editions; supported Git hosts are GitHub cloud and Bitbucket Cloud only (no GitLab, Azure DevOps, GitHub Enterprise Server); not available in Government Cloud Plus or EU Operating Zone. Per a third-party vendor page.
- **Maturity:** Unknown (2026) · **Confidence:** low · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Competitor vendor source, not Salesforce docs; verify on help.salesforce.com. Because GitLab/Azure/self-hosted CI are unsupported, a CLI toolkit stays relevant there.
- **Source:** https://www.flosum.com/blog/salesforce-free-version-lifecycle-center-cost (third-party) — "GitLab, Azure DevOps, and self-hosted GitHub Enterprise Server are not supported."

### devops-10: Lifecycle Center rollback gap

- **Claim:** No built-in rollback or back-promotion exists after a successful promotion; a known issue 'Can't Move Promoted Changes Back to a Previous Pipeline Stage' has a manual workaround. The installed sf devops command set also has no rollback command. Per a competitor source.
- **Maturity:** Unknown (2026) · **Confidence:** low · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Third-party claim; absence verified only against the installed CLI command list, not Salesforce docs.
- **Source:** https://www.flosum.com/blog/salesforce-free-version-lifecycle-center-cost (third-party) — "Can't Move Promoted Changes Back to a Previous Pipeline Stage"

### devops-11: DevOps Center managed package closed to new installs and migration tool

- **Claim:** New installs of the original DevOps Center managed package stopped in April 2026; a migration tool moving projects to next-generation Lifecycle Center is labelled Developer Preview. Governance policy is described as preview and limited to Agentforce Vibes coding agents. Third-party report.
- **Maturity:** DeveloperPreview (April 2026) · **Confidence:** low · **Evidence:** fetched-page
- **Bearing on sfdt:** breaking-change
- **Limits:** Single competitor source.
- **Source:** https://www.flosum.com/blog/salesforce-free-version-lifecycle-center-cost (third-party) — "new downloads and installations of the managed package are no longer supported starting in April 2026."

### devops-12: Data Mask & Seed for sandboxes

- **Claim:** Data Mask & Seed is a native Salesforce app with reusable masking policies; jobs run manually, on schedule, or automatically on sandbox create or refresh; it suggests masking for likely PII fields and preserves value distribution. Winter '27 extends sandbox lifecycle and Data Mask & Seed to headless surfaces.
- **Maturity:** GA (Winter '27 (264)) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** GA not explicitly stated on page (blog says GA unless noted); licence and edition not stated, Data Mask has historically been an add-on.
- **Source:** https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-development-lifecycle-for-winter-27 (official-docs) — "Masking jobs can run manually, on a schedule, or automatically when sandboxes are created or refreshed."

### devops-13: Scratch org snapshots

- **Claim:** Scratch org snapshots capture installed packages, features, limits, licences, metadata and data of a scratch org; expire after 90 days; allocation equals active scratch org allocation by edition; share the 200 MB scratch data limit; static (delete and recreate to update). Installed CLI has org create/list/delete snapshot via signups plugin.
- **Maturity:** GA (GA targeted Summer '24 (community post); current in 264 docs) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Dev Hub bound; snapshot only from scratch orgs and only creates scratch orgs; excludes connected apps and named credentials; not a pooling feature. Docs show no beta label (GA inferred).
- **Source:** https://developer.salesforce.com/docs/get_document_content/sfdx_dev/sfdx_dev_snapshots_intro.htm/en-us/264.0 (official-docs) — "Snapshots expire after 90 days."

### devops-14: sf org create scratch options

- **Claim:** Installed CLI scratch create supports --snapshot, --source-org, --release=preview|previous, --track-source, --duration-days, --edition (incl. partner editions), --admin-email; sandbox create supports --license-type Developer|Developer_Pro|Partial|Full, --source-sandbox-name and --no-track-source. No first-party scratch-org pooling command found.
- **Maturity:** GA (installed CLI (Dec 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** Digest shows no [BETA] on these; org shape commands come from the signups plugin (JIT).
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf org create scratch ... --snapshot --no-namespace --duration-days --wait --api-version --client-id --track-source ... --release=<preview|previous> --admin-email --source-org"

### devops-15: Official Salesforce CLI Docker images

- **Claim:** Salesforce publishes salesforce/cli Docker images (slim and full flavours, latest, latest-rc and pinned versions) on Docker Hub; a weekly release-candidate image is retagged latest the following week. Slim bundles OpenJDK 11; full adds Node and utilities such as jq.
- **Maturity:** GA (current in 264 docs) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** CI templates that build their own CLI image or install via npm can use this; docs mention OpenJDK 11 (verify current).
- **Source:** https://developer.salesforce.com/docs/get_document_content/sfdx_setup/sfdx_setup_docker.htm/en-us/264.0 (official-docs) — "Each week we publish a Docker container image for that week's release candidate (latest-rc). The following week we retag the image as latest."

### devops-16: Official reusable GitHub workflows

- **Claim:** Salesforce's salesforcecli org publishes a github-workflows repo of reusable workflows and actions, but it is aimed at CLI plugin maintainers and requires a PAT secret; no official setup-sf action was found (raw README 404).
- **Maturity:** Unknown (unknown) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** none
- **Limits:** Internal-purpose workflows; not a customer deployment template.
- **Source:** https://raw.githubusercontent.com/salesforcecli/github-workflows/main/README.md (source-code) — "Reusable workflows and actions"

### devops-17: Winter '27 packaging items

- **Claim:** Per secondary sources, Winter '27 (API 68.0) lets Multi-Framework apps be packaged with 2GP, managed 2GP allows packages sharing a namespace, and 1GP-to-2GP push migration was raised from 5 to 100 subscriber orgs per day. Official release notes not read.
- **Maturity:** Unknown (Winter '27 (264)) · **Confidence:** low · **Evidence:** search-snippet-only
- **Bearing on sfdt:** none
- **Limits:** Search snippet and third-party guides only; the 264 2GP guide fetched says migration of 1GP to 2GP is not currently possible, contradicting migration text.
- **Source:** https://developer.salesforce.com/blogs/2026/10/developers-guide-to-the-winter-27-release (vendor-blog) — "2GP packaging"

### devops-18: sf package command surface

- **Claim:** Installed CLI packaging plugin covers package create/update/delete/convert, version create/report/promote/retrieve/displayancestry/displaydependencies, install/uninstall with reports, and push-upgrade schedule/list/report/abort; none flagged beta in the digest.
- **Maturity:** GA (installed CLI (Dec 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** Dev Hub required; managed 2GP is for ISVs.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf package version retrieve (@salesforce/plugin-packaging) - Retrieve package metadata for a specified package version."

### devops-19: Deploy test levels and destructive changes in CLI

- **Claim:** Installed sf project deploy start supports --test-level incl. RunRelevantTests, --pre-destructive-changes, --post-destructive-changes, --purge-on-delete, --coverage-formatters and --junit; validate and quick accept RunRelevantTests too. Destructive-change flags exist only on start and validate lines inspected.
- **Maturity:** GA (installed CLI (Dec 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** RunRelevantTests value itself is Beta server-side.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "--test-level=<NoTestRun|RunSpecifiedTests|RunLocalTests|RunAllTestsInOrg|RunRelevantTests> ... --pre-destructive-changes --post-destructive-changes"

## Looked for and not confirmed

- Official help.salesforce.com Lifecycle Center page on VCS providers, licensing and rollback (not fetched; relied on third-party)
- Official Winter '27 2GP/unlocked packaging release-note text (403/not read)
- First-party scratch org pooling (none found)
- Official setup-sf GitHub Action (raw 404)
- Winter '27 CLI release notes entries for deploy/RunRelevantTests GA status
- Summer-to-Winter '27 sandbox clone/refresh CLI changes

## Open questions

- Is Lifecycle Center overall GA, and is governance Beta (Trailhead) or GA (blog)?
- Did RunRelevantTests reach GA after 264 docs?
- Does the sf devops plugin get renamed or extended for Lifecycle Center?
