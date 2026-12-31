/**
 * Catalog of sfdt commands surfaced in the extension. Pure data so it can be
 * asserted in tests, rendered by the Commands tree, and searched by the palette
 * quick-pick. The extension layer maps each entry to a terminal invocation.
 *
 * Deliberately free of any `vscode` import — unit-testable in isolation.
 */

/** A doc category on https://sfdt.dev that a command group links to. */
const DOCS = {
  core: 'https://sfdt.dev/cli/commands/core',
  orgHealth: 'https://sfdt.dev/cli/commands/org-health',
  testing: 'https://sfdt.dev/cli/commands/testing-quality',
  ai: 'https://sfdt.dev/cli/commands/ai',
  metadata: 'https://sfdt.dev/cli/commands/metadata',
  configUtils: 'https://sfdt.dev/cli/commands/config-utils',
} as const;

export interface CommandEntry {
  id: string;
  label: string;
  detail: string;
  /** argv passed to the sfdt CLI. Omitted for non-CLI actions (see `action`). */
  args?: string[];
  /**
   * When true, `args` is a prefix the user must complete (required positional
   * arguments, e.g. `config get <key>`). The extension types the command into
   * the integrated terminal without executing it so the user appends the rest.
   */
  argsIncomplete?: boolean;
  /** When true, the command mutates the org/repo and should confirm first. */
  destructive?: boolean;
  /**
   * When true, the CLI command accepts no `--org` flag, so the extension must
   * NOT append the configured `sfdt.defaultOrg` (Commander rejects unknown
   * options with exit 1). Applies to project-local commands like `doctor`,
   * `init`, and `feature-flags`.
   */
  noOrg?: boolean;
  /** When set, refresh the matching snapshot view after the command completes. */
  refreshes?: 'audit' | 'monitor' | 'scan' | 'drift';
  /** Non-terminal action handled by the extension (e.g. open the dashboard). */
  action?: 'dashboard';
  /** Docs page opened by "Open docs". Inherited from the group when unset. */
  docsUrl?: string;
  /** VS Code ThemeIcon id for the tree leaf. */
  icon?: string;
  /** Nested subcommands (each itself runnable). */
  children?: CommandEntry[];
}

export interface CommandGroup {
  id: string;
  label: string;
  icon: string;
  docsUrl: string;
  entries: CommandEntry[];
}

export const COMMAND_GROUPS: CommandGroup[] = [
  {
    id: 'deploy-release',
    label: 'Deploy & Release',
    icon: 'rocket',
    docsUrl: DOCS.core,
    entries: [
      { id: 'deploy', label: 'Deploy', detail: 'Deploy metadata to the org', args: ['deploy'], destructive: true, icon: 'cloud-upload' },
      { id: 'deploy-smart', label: 'Smart Deploy (validate)', detail: 'Delta validate-only deploy with smart test selection', args: ['deploy', '--smart', '--dry-run'], icon: 'cloud-upload' },
      { id: 'retrofit', label: 'Retrofit', detail: 'Retrieve from a source org, commit, and smart-deploy to a target', args: ['retrofit'], icon: 'sync' },
      { id: 'pr-comment', label: 'PR Comment (monitor)', detail: 'Post the latest monitor snapshot to the current PR', args: ['pr', 'comment', '--type', 'monitor'], icon: 'comment' },
      { id: 'preflight', label: 'Preflight', detail: 'Run pre-deployment validation checks', args: ['preflight'], noOrg: true, icon: 'checklist' },
      { id: 'rollback', label: 'Rollback', detail: 'Redeploy previous manifest (does not restore earlier content)', args: ['rollback'], destructive: true, icon: 'discard' },
      { id: 'release', label: 'Release', detail: 'Build a release (manifest + notes)', args: ['release'], icon: 'tag' },
      { id: 'manifest', label: 'Manifest', detail: 'Generate package.xml from a git diff', args: ['manifest'], icon: 'list-tree' },
      { id: 'pr-description', label: 'PR Description', detail: 'Generate a pull-request description', args: ['pr-description'], icon: 'git-pull-request' },
      {
        id: 'changelog', label: 'Changelog', detail: 'Manage the CHANGELOG', icon: 'history',
        children: [
          { id: 'changelog-generate', label: 'Generate', detail: 'Generate changelog entries from git', args: ['changelog', 'generate'] },
          { id: 'changelog-release', label: 'Release', detail: 'Cut a changelog release section', args: ['changelog', 'release'] },
          { id: 'changelog-check', label: 'Check', detail: 'Verify the changelog is current', args: ['changelog', 'check'] },
        ],
      },
      { id: 'smoke', label: 'Smoke Test', detail: 'Run post-deploy smoke checks', args: ['smoke'], icon: 'flame' },
    ],
  },
  {
    id: 'org-health',
    label: 'Org Health',
    icon: 'pulse',
    docsUrl: DOCS.orgHealth,
    entries: [
      { id: 'versions', label: 'API Versions Report', detail: 'Local + org API-version audit (Apex, Flow, LWC, Aura vs the org max)', args: ['versions'], icon: 'versions' },
      { id: 'history', label: 'Run History', detail: 'Recent sfdt runs (audit, monitor, quality, test, deploy) from the local index', args: ['history'], icon: 'history', noOrg: true },
      {
        id: 'audit', label: 'Org Audit', detail: 'Diagnose org health (read-only)', args: ['audit', 'all'], refreshes: 'audit', icon: 'shield',
        children: [
          { id: 'audit-all', label: 'All Checks', detail: 'Run every audit check', args: ['audit', 'all'], refreshes: 'audit' },
          { id: 'audit-audittrail', label: 'Setup Audit Trail', detail: 'Suspicious setup activity', args: ['audit', 'audittrail'], refreshes: 'audit' },
          { id: 'audit-licenses', label: 'License Usage', detail: 'Licenses near their limit', args: ['audit', 'licenses'], refreshes: 'audit' },
          { id: 'audit-mfa', label: 'MFA Coverage', detail: 'Users without MFA', args: ['audit', 'mfa'], refreshes: 'audit' },
          { id: 'audit-unused-apex', label: 'Unused Apex', detail: 'Apex classes with no coverage', args: ['audit', 'unused-apex'], refreshes: 'audit' },
          { id: 'audit-inactive-users', label: 'Inactive Users', detail: 'Users with no recent login', args: ['audit', 'inactive-users'], refreshes: 'audit' },
          { id: 'audit-api-versions', label: 'API Versions', detail: 'Deprecated API versions + org ceiling (Apex, triggers, Flows, LWC, Aura)', args: ['audit', 'api-versions'], refreshes: 'audit' },
          { id: 'audit-inactive-flows', label: 'Inactive Flows', detail: 'Flows with no active version', args: ['audit', 'inactive-flows'], refreshes: 'audit' },
          { id: 'audit-unused-permsets', label: 'Unused Permission Sets', detail: 'Permission sets with no assignment', args: ['audit', 'unused-permsets'], refreshes: 'audit' },
          { id: 'audit-connected-apps', label: 'Connected Apps', detail: 'Connected apps permitting all users', args: ['audit', 'connected-apps'], refreshes: 'audit' },
          { id: 'audit-field-descriptions', label: 'Field Descriptions', detail: 'Custom fields missing descriptions', args: ['audit', 'field-descriptions'], refreshes: 'audit' },
          { id: 'audit-apex-unreferenced', label: 'Unreferenced Apex', detail: 'Apex with no inbound dependencies', args: ['audit', 'apex-unreferenced'], refreshes: 'audit' },
          { id: 'audit-lint-access', label: 'Object Access', detail: 'Custom objects with no Read access', args: ['audit', 'lint-access'], refreshes: 'audit' },
          { id: 'audit-lint-access-fields', label: 'Field Access', detail: 'Custom fields with no Read access', args: ['audit', 'lint-access-fields'], refreshes: 'audit' },
          { id: 'audit-inactive-validations', label: 'Inactive Validation Rules', detail: 'Validation rules that are not active', args: ['audit', 'inactive-validations'], refreshes: 'audit' },
          { id: 'audit-inactive-workflows', label: 'Inactive Workflow Rules', detail: 'Workflow rules that are not active', args: ['audit', 'inactive-workflows'], refreshes: 'audit' },
        ],
      },
      {
        id: 'monitor', label: 'Org Monitor', detail: 'Limits, Apex failures, security score', args: ['monitor', 'all'], refreshes: 'monitor', icon: 'graph',
        children: [
          { id: 'monitor-all', label: 'All Checks', detail: 'Run every monitoring check', args: ['monitor', 'all'], refreshes: 'monitor' },
          { id: 'monitor-limits', label: 'Org Limits', detail: 'Org limits near threshold', args: ['monitor', 'limits'], refreshes: 'monitor' },
          { id: 'monitor-errors', label: 'Apex Job Failures', detail: 'Recent failed async Apex jobs', args: ['monitor', 'errors'], refreshes: 'monitor' },
          { id: 'monitor-health', label: 'Security Health Score', detail: 'Security Health Check score', args: ['monitor', 'health'], refreshes: 'monitor' },
          { id: 'monitor-org-info', label: 'Org Info', detail: 'Instance, edition, trial expiry', args: ['monitor', 'org-info'], refreshes: 'monitor' },
          { id: 'monitor-deploy-history', label: 'Deployment History', detail: 'Recent deployment success/failure', args: ['monitor', 'deploy-history'], refreshes: 'monitor' },
          { id: 'monitor-deprecated-api', label: 'Legacy API Usage', detail: 'Traffic on deprecated API versions', args: ['monitor', 'deprecated-api'], refreshes: 'monitor' },
          { id: 'monitor-flow-errors', label: 'Paused Flows', detail: 'Paused (stuck) flow interviews', args: ['monitor', 'flow-errors'], refreshes: 'monitor' },
          { id: 'monitor-apex-compile', label: 'Apex Compile Status', detail: 'Apex that does not compile or has compiler warnings', args: ['monitor', 'apex-compile'], refreshes: 'monitor' },
          { id: 'monitor-record-counts', label: 'Record Growth', detail: 'Approximate record counts and growth since the last snapshot', args: ['monitor', 'record-counts'], refreshes: 'monitor' },
          { id: 'monitor-schedule', label: 'Schedule (CI workflow)', detail: 'Generate a scheduled org-monitoring CI workflow', args: ['monitor', 'schedule'] },
        ],
      },
      { id: 'notify-monitor', label: 'Send Org Health to Notifications', detail: 'Push the latest monitor snapshot to configured channels', args: ['notify', 'snapshot', '--type', 'monitor'], icon: 'bell' },
      { id: 'notify', label: 'Send Notification (event)', detail: 'Send a lifecycle event to configured channels: deploy-success | deploy-failure | test-failure | release-created | harness-escalation | snapshot', args: ['notify'], argsIncomplete: true, icon: 'bell' },
      { id: 'backup', label: 'Backup Metadata', detail: 'Retrieve the metadata the org lists into the backup folder', args: ['monitor', 'backup'], destructive: true, icon: 'archive' },
      { id: 'scan', label: 'Scan Inventory', detail: 'Fetch the org metadata inventory', args: ['scan'], refreshes: 'scan', icon: 'search' },
      { id: 'drift', label: 'Detect Drift', detail: 'Compare local source against the org', args: ['drift'], refreshes: 'drift', icon: 'git-compare' },
      { id: 'doctor', label: 'Doctor', detail: 'Diagnose the local environment: sf, node, git, sfdt config, AI provider and org reachability', args: ['doctor', '--core'], noOrg: true, icon: 'verified' },
      { id: 'doctor-extension', label: 'Doctor: Browser-Extension Bridge', detail: 'Check the Chrome extension stack: bridge, feature flags, telemetry (expects `sfdt ui` to be running)', args: ['doctor', '--extension'], noOrg: true, icon: 'plug' },
    ],
  },
  {
    id: 'quality',
    label: 'Quality & Analysis',
    icon: 'beaker',
    docsUrl: DOCS.testing,
    entries: [
      { id: 'quality', label: 'Quality Analysis', detail: 'Run Code Analyzer on the project', args: ['quality'], noOrg: true, icon: 'beaker' },
      { id: 'test', label: 'Run Tests', detail: 'Run Apex tests', args: ['test'], icon: 'beaker' },
      { id: 'test-lwc', label: 'Run LWC Tests', detail: 'Run the project\'s LWC (Jest) unit tests locally', args: ['test', '--lwc'], noOrg: true, icon: 'beaker' },
      { id: 'agent-test', label: 'Agent Test (Agentforce)', detail: 'Run an Agentforce agent test as a CI gate (sf agent test run) — append the AiEvaluationDefinition or AiTestingDefinition API name', args: ['agent-test', '--spec'], argsIncomplete: true, icon: 'hubot' },
      { id: 'coverage', label: 'Code Coverage', detail: 'Report Apex code coverage (org-wide + per-class)', args: ['coverage'], icon: 'shield' },
      {
        id: 'apex', label: 'Apex Observability', detail: 'Trace flags, debug logs, Anonymous Apex', icon: 'debug',
        children: [
          { id: 'apex-trace-start', label: 'Trace: Start', detail: 'Start a USER_DEBUG trace flag for the authenticated user', args: ['apex', 'trace', 'start'], destructive: true },
          { id: 'apex-trace-list', label: 'Trace: List', detail: 'List trace flags in the org (read-only)', args: ['apex', 'trace', 'list'] },
          { id: 'apex-trace-stop', label: 'Trace: Stop', detail: 'Delete the authenticated user\'s USER_DEBUG trace flags', args: ['apex', 'trace', 'stop'], destructive: true },
          { id: 'apex-logs-list', label: 'Logs: List', detail: 'List recent Apex debug logs', args: ['apex', 'logs', 'list'] },
          { id: 'apex-logs-get', label: 'Logs: Get', detail: 'Retrieve one debug log body — append the log Id', args: ['apex', 'logs', 'get'], argsIncomplete: true },
          { id: 'apex-logs-watch', label: 'Logs: Watch', detail: 'Tail new debug logs (bounded, 5-minute default window)', args: ['apex', 'logs', 'watch'] },
          { id: 'apex-run', label: 'Run Anonymous Apex', detail: 'Execute an Apex script file in the org — append --file <path>', args: ['apex', 'run'], argsIncomplete: true, destructive: true },
        ],
      },
      { id: 'dependencies', label: 'Dependencies', detail: 'Show metadata dependencies for a component', args: ['dependencies'], icon: 'references' },
      {
        id: 'soql', label: 'SOQL Toolkit', detail: 'Schema search/describe, relationships, query validation, plans, bounded execution', icon: 'database',
        children: [
          { id: 'soql-search', label: 'Search Schema', detail: 'Find sObjects by name — append a search term', args: ['soql', 'search'], argsIncomplete: true },
          { id: 'soql-describe', label: 'Describe sObject', detail: 'Fields, picklists, and child relationships — append an sObject API name', args: ['soql', 'describe'], argsIncomplete: true },
          { id: 'soql-relationships', label: 'Relationships', detail: 'Parent lookups and child relationships — append an sObject API name', args: ['soql', 'relationships'], argsIncomplete: true },
          { id: 'soql-validate', label: 'Validate Query', detail: 'Validate SOQL without executing it — append the quoted query', args: ['soql', 'validate'], argsIncomplete: true },
          { id: 'soql-plan', label: 'Query Plan', detail: 'Fetch org query plans (never executes) — append the quoted query', args: ['soql', 'plan'], argsIncomplete: true },
          { id: 'soql-query', label: 'Run Query (bounded)', detail: 'Execute SOQL with the configured row bound — append the quoted query', args: ['soql', 'query'], argsIncomplete: true },
        ],
      },
      { id: 'review', label: 'Code Review', detail: 'AI review of the current diff', args: ['review'], icon: 'comment-discussion' },
      {
        id: 'flow', label: 'Flow Analysis', detail: 'Analyze Flows', icon: 'type-hierarchy',
        children: [
          { id: 'flow-scan', label: 'Scan', detail: 'Score Flow health', args: ['flow', 'scan'] },
          { id: 'flow-conflicts', label: 'Conflicts', detail: 'Flows on the same object and event, in trigger order', args: ['flow', 'conflicts'] },
        ],
      },
    ],
  },
  {
    id: 'documentation',
    label: 'Documentation',
    icon: 'book',
    docsUrl: DOCS.ai,
    entries: [
      {
        id: 'docs', label: 'Generate Docs', detail: 'Generate project documentation', icon: 'book',
        children: [
          { id: 'docs-generate', label: 'Generate', detail: 'Build the MkDocs documentation site', args: ['docs', 'generate'] },
          { id: 'docs-diagram', label: 'ER Diagram', detail: 'Build a Mermaid ER diagram', args: ['docs', 'diagram'] },
        ],
      },
      { id: 'explain', label: 'Explain', detail: 'Explain a class or flow (AI)', args: ['explain'], icon: 'lightbulb' },
      { id: 'compare', label: 'Compare', detail: 'Diff two orgs or org vs local', args: ['compare'], icon: 'diff' },
      { id: 'ai-prompt', label: 'AI Prompt', detail: 'Run a free-form prompt through the configured AI provider', args: ['ai', 'prompt'], argsIncomplete: true, icon: 'sparkle' },
    ],
  },
  {
    id: 'data-scratch',
    label: 'Data & Scratch Orgs',
    icon: 'database',
    docsUrl: DOCS.configUtils,
    entries: [
      {
        id: 'permissions', label: 'Permissions', detail: 'Object and field access granted by profiles and permission sets', icon: 'shield',
        children: [
          { id: 'permissions-matrix', label: 'Matrix', detail: 'What each profile and permission set grants', args: ['permissions', 'matrix'] },
          { id: 'permissions-drift', label: 'Drift vs Source', detail: 'Compare org grants against the repository', args: ['permissions', 'drift'] },
        ],
      },
      {
        id: 'packages', label: 'Packages', detail: 'Installed package inventory and cross-org drift', icon: 'package',
        children: [
          { id: 'packages-list', label: 'List', detail: 'Installed packages with versions and notes', args: ['packages', 'list'] },
          { id: 'packages-compare', label: 'Compare Orgs', detail: 'Version drift between two orgs', args: ['packages', 'compare'] },
        ],
      },
      {
        id: 'events', label: 'Platform Events', detail: 'Platform Events and Change Data Capture', icon: 'radio-tower',
        children: [
          { id: 'events-list', label: 'List Channels', detail: 'Every subscribable channel in the org', args: ['events', 'list'] },
          { id: 'events-tail', label: 'Tail', detail: 'Subscribe and print events as they arrive', args: ['events', 'tail'] },
          { id: 'events-publish', label: 'Publish', detail: 'Publish one platform event', args: ['events', 'publish'], destructive: true },
        ],
      },
      {
        id: 'field', label: 'Field Usage', detail: 'Analyze how a field is used across an org', icon: 'search',
        children: [
          { id: 'field-impact', label: 'Impact', detail: 'Show what writes a field (flows, field updates, Apex)', args: ['field', 'impact'] },
          { id: 'field-usage', label: 'Usage Sweep', detail: 'Find unreferenced fields on an object', args: ['field', 'usage'] },
          { id: 'field-usage-offline', label: 'Usage Sweep (repo)', detail: 'Find unreferenced fields from source, no org needed', args: ['field', 'usage', '--offline'] },
        ],
      },
      {
        id: 'record', label: 'Record', detail: 'Read, edit, or clone a single record', icon: 'symbol-field',
        children: [
          { id: 'record-get', label: 'Get', detail: 'Read a record and show what is editable', args: ['record', 'get'] },
          { id: 'record-edit', label: 'Edit', detail: 'Update fields on a record', args: ['record', 'edit'], destructive: true },
          { id: 'record-clone', label: 'Clone', detail: 'Create a copy of a record', args: ['record', 'clone'], destructive: true },
        ],
      },
      {
        id: 'data', label: 'Data Sets', detail: 'Manage data sets', icon: 'database',
        children: [
          { id: 'data-list', label: 'List', detail: 'List configured data sets', args: ['data', 'list'] },
          { id: 'data-export', label: 'Export', detail: 'Export a data set from the org', args: ['data', 'export'] },
          { id: 'data-import', label: 'Import', detail: 'Import a data set into the org', args: ['data', 'import'] },
          { id: 'data-load', label: 'Load (Bulk API)', detail: 'Load a bulk data set into the org over Bulk API v2', args: ['data', 'load'], destructive: true },
          { id: 'data-delete', label: 'Delete', detail: 'Bulk-delete a data set in the org', args: ['data', 'delete'], destructive: true },
        ],
      },
      {
        id: 'scratch', label: 'Scratch Orgs', detail: 'Scratch-org lifecycle & pool', icon: 'server-environment',
        children: [
          { id: 'scratch-create', label: 'Create', detail: 'Create a scratch org', args: ['scratch', 'create'] },
          { id: 'scratch-list', label: 'List', detail: 'List scratch orgs', args: ['scratch', 'list'] },
          { id: 'scratch-delete', label: 'Delete', detail: 'Delete a scratch org', args: ['scratch', 'delete'], destructive: true },
          { id: 'scratch-pool-status', label: 'Pool: Status', detail: 'Show the scratch-org pool', args: ['scratch', 'pool', 'status'] },
          { id: 'scratch-pool-fill', label: 'Pool: Fill', detail: 'Top up the scratch-org pool', args: ['scratch', 'pool', 'fill'] },
        ],
      },
    ],
  },
  {
    id: 'project-tools',
    label: 'Project & Tools',
    icon: 'tools',
    docsUrl: DOCS.configUtils,
    entries: [
      { id: 'init', label: 'Initialize Project', detail: 'Create .sfdt config (sfdt init)', args: ['init'], noOrg: true, icon: 'rocket' },
      {
        id: 'config', label: 'Config', detail: 'Read and write .sfdt config values', icon: 'settings-gear',
        children: [
          { id: 'config-get', label: 'Get', detail: 'Print a config value by dot-notation key (e.g. defaultOrg)', args: ['config', 'get'], argsIncomplete: true },
          { id: 'config-set', label: 'Set', detail: 'Set a config value by dot-notation key (e.g. deployment.coverageThreshold 80)', args: ['config', 'set'], argsIncomplete: true },
        ],
      },
      {
        id: 'feature-flags', label: 'Feature Flags', detail: 'Kill-switch for sfdt feature ids (.sfdt/feature-flags.json)', icon: 'symbol-boolean',
        children: [
          { id: 'feature-flags-list', label: 'List', detail: 'List currently disabled feature ids', args: ['feature-flags', 'list'], noOrg: true },
          { id: 'feature-flags-disable', label: 'Disable', detail: 'Add a feature id to the disabled list', args: ['feature-flags', 'disable'], argsIncomplete: true },
          { id: 'feature-flags-enable', label: 'Enable', detail: 'Remove a feature id from the disabled list', args: ['feature-flags', 'enable'], argsIncomplete: true },
          { id: 'feature-flags-clear', label: 'Clear', detail: 'Re-enable everything (empties the disabled list)', args: ['feature-flags', 'clear'], noOrg: true },
        ],
      },
      {
        id: 'ci', label: 'CI Templates', detail: 'Generate ready-to-use CI/CD pipeline workflows', icon: 'circuit-board',
        children: [
          { id: 'ci-init-github-monitor', label: 'GitHub · Monitor', detail: 'Scheduled org-monitoring workflow for GitHub Actions', args: ['ci', 'init', '--provider', 'github', '--type', 'monitor'] },
          { id: 'ci-init-github-deploy', label: 'GitHub · Deploy', detail: 'PR smart-deploy workflow for GitHub Actions', args: ['ci', 'init', '--provider', 'github', '--type', 'deploy'] },
          { id: 'ci-init-gitlab-monitor', label: 'GitLab · Monitor', detail: 'Scheduled org-monitoring pipeline for GitLab CI', args: ['ci', 'init', '--provider', 'gitlab', '--type', 'monitor'] },
          { id: 'ci-init-gitlab-deploy', label: 'GitLab · Deploy', detail: 'MR smart-deploy pipeline for GitLab CI', args: ['ci', 'init', '--provider', 'gitlab', '--type', 'deploy'] },
          { id: 'ci-init-azure-monitor', label: 'Azure · Monitor', detail: 'Scheduled org-monitoring pipeline for Azure DevOps', args: ['ci', 'init', '--provider', 'azure', '--type', 'monitor'] },
          { id: 'ci-init-azure-deploy', label: 'Azure · Deploy', detail: 'PR smart-deploy pipeline for Azure DevOps', args: ['ci', 'init', '--provider', 'azure', '--type', 'deploy'] },
          { id: 'ci-init-bitbucket-monitor', label: 'Bitbucket · Monitor', detail: 'Scheduled org-monitoring pipeline for Bitbucket Pipelines', args: ['ci', 'init', '--provider', 'bitbucket', '--type', 'monitor'] },
          { id: 'ci-init-bitbucket-deploy', label: 'Bitbucket · Deploy', detail: 'PR smart-deploy pipeline for Bitbucket Pipelines', args: ['ci', 'init', '--provider', 'bitbucket', '--type', 'deploy'] },
          { id: 'ci-init-github-release', label: 'GitHub · Release', detail: 'Approval-gated release deploy workflow for GitHub Actions', args: ['ci', 'init', '--provider', 'github', '--type', 'release'] },
          { id: 'ci-init-gitlab-release', label: 'GitLab · Release', detail: 'Manual, environment-bound release deploy job for GitLab CI', args: ['ci', 'init', '--provider', 'gitlab', '--type', 'release'] },
          { id: 'ci-init-azure-release', label: 'Azure · Release', detail: 'Environment-gated release deploy pipeline for Azure DevOps', args: ['ci', 'init', '--provider', 'azure', '--type', 'release'] },
          { id: 'ci-init-bitbucket-release', label: 'Bitbucket · Release', detail: 'Release deploy pipeline bound to a deployment environment for Bitbucket Pipelines', args: ['ci', 'init', '--provider', 'bitbucket', '--type', 'release'] },
          { id: 'ci-init-github-scratch', label: 'GitHub · Scratch CI', detail: 'PR scratch-org create/deploy/test/delete workflow for GitHub Actions', args: ['ci', 'init', '--provider', 'github', '--type', 'scratch'] },
          { id: 'ci-init-gitlab-scratch', label: 'GitLab · Scratch CI', detail: 'MR scratch-org create/deploy/test/delete job for GitLab CI', args: ['ci', 'init', '--provider', 'gitlab', '--type', 'scratch'] },
          { id: 'ci-init-azure-scratch', label: 'Azure · Scratch CI', detail: 'PR scratch-org create/deploy/test/delete pipeline for Azure DevOps', args: ['ci', 'init', '--provider', 'azure', '--type', 'scratch'] },
          { id: 'ci-init-bitbucket-scratch', label: 'Bitbucket · Scratch CI', detail: 'PR scratch-org create/deploy/test/delete pipeline for Bitbucket Pipelines', args: ['ci', 'init', '--provider', 'bitbucket', '--type', 'scratch'] },
          { id: 'ci-init-github-agent-test', label: 'GitHub · Agent Test Gate', detail: 'Agentforce agent test gate workflow for GitHub Actions (activate the agent, run, resume, re-run failing cases); append --agent, --agent-version and --spec', args: ['ci', 'init', '--provider', 'github', '--type', 'agent-test'], argsIncomplete: true },
          { id: 'ci-init-gitlab-agent-test', label: 'GitLab · Agent Test Gate', detail: 'Agentforce agent test gate MR job for GitLab CI (activate the agent, run, resume, re-run failing cases); append --agent, --agent-version and --spec', args: ['ci', 'init', '--provider', 'gitlab', '--type', 'agent-test'], argsIncomplete: true },
          { id: 'ci-init-azure-agent-test', label: 'Azure · Agent Test Gate', detail: 'Agentforce agent test gate pipeline for Azure DevOps (activate the agent, run, resume, re-run failing cases); append --agent, --agent-version and --spec', args: ['ci', 'init', '--provider', 'azure', '--type', 'agent-test'], argsIncomplete: true },
          { id: 'ci-init-bitbucket-agent-test', label: 'Bitbucket · Agent Test Gate', detail: 'Agentforce agent test gate pipeline for Bitbucket Pipelines (activate the agent, run, resume, re-run failing cases); append --agent, --agent-version and --spec', args: ['ci', 'init', '--provider', 'bitbucket', '--type', 'agent-test'], argsIncomplete: true },
          { id: 'ci-init-github-archive', label: 'GitHub · Evidence Archive', detail: 'Daily archive of API usage logs and Setup Audit Trail rows for GitHub Actions', args: ['ci', 'init', '--provider', 'github', '--type', 'archive'] },
          { id: 'ci-init-gitlab-archive', label: 'GitLab · Evidence Archive', detail: 'Daily archive of API usage logs and Setup Audit Trail rows for GitLab CI', args: ['ci', 'init', '--provider', 'gitlab', '--type', 'archive'] },
          { id: 'ci-init-azure-archive', label: 'Azure · Evidence Archive', detail: 'Daily archive of API usage logs and Setup Audit Trail rows for Azure DevOps', args: ['ci', 'init', '--provider', 'azure', '--type', 'archive'] },
          { id: 'ci-init-bitbucket-archive', label: 'Bitbucket · Evidence Archive', detail: 'Daily archive of API usage logs and Setup Audit Trail rows for Bitbucket Pipelines', args: ['ci', 'init', '--provider', 'bitbucket', '--type', 'archive'] },
          { id: 'ci-init-github-backup', label: 'GitHub · Org Backup', detail: 'Scheduled backup of the org metadata as git history for GitHub Actions', args: ['ci', 'init', '--provider', 'github', '--type', 'backup'] },
          { id: 'ci-init-gitlab-backup', label: 'GitLab · Org Backup', detail: 'Scheduled backup of the org metadata as git history for GitLab CI', args: ['ci', 'init', '--provider', 'gitlab', '--type', 'backup'] },
          { id: 'ci-init-azure-backup', label: 'Azure · Org Backup', detail: 'Scheduled backup of the org metadata as git history for Azure DevOps', args: ['ci', 'init', '--provider', 'azure', '--type', 'backup'] },
          { id: 'ci-init-bitbucket-backup', label: 'Bitbucket · Org Backup', detail: 'Scheduled backup of the org metadata as git history for Bitbucket Pipelines', args: ['ci', 'init', '--provider', 'bitbucket', '--type', 'backup'] },
        ],
      },
      { id: 'pull', label: 'Pull Metadata', detail: 'Retrieve metadata into the project', args: ['pull'], icon: 'cloud-download' },
      { id: 'dashboard', label: 'Open Dashboard', detail: 'Open the embedded sfdt dashboard', action: 'dashboard', icon: 'dashboard', docsUrl: 'https://sfdt.dev/cli/dashboard' },
      { id: 'mcp', label: 'Start MCP Server', detail: 'Start the stdio MCP server', args: ['mcp', 'start'], icon: 'server-process', docsUrl: 'https://sfdt.dev/cli/mcp' },
      {
        id: 'extension', label: 'Browser Extension', detail: 'Telemetry, and removal of the native messaging host of an older sfdt', icon: 'extensions',
        children: [
          { id: 'extension-status', label: 'Status', detail: 'Show which browsers still have the native messaging host of an older sfdt', args: ['extension', 'status'] },
          { id: 'extension-stats', label: 'Stats', detail: 'Show extension telemetry', args: ['extension', 'stats'] },
          { id: 'extension-uninstall-host', label: 'Uninstall Host', detail: 'Remove the native messaging host of an older sfdt from every browser', args: ['extension', 'uninstall-host'], noOrg: true },
        ],
      },
      {
        id: 'skills', label: 'Agent Skills', detail: 'Export SFDT agent skills to IDE/agent configs', icon: 'lightbulb-sparkle',
        children: [
          { id: 'skills-claude', label: 'Export → Claude Code', detail: 'Write .claude/skills/', args: ['skills', 'export', '--target', 'claude'], noOrg: true },
          { id: 'skills-agents', label: 'Export → Codex / Cursor / Windsurf', detail: 'Write .agents/skills/ and AGENTS.md', args: ['skills', 'export', '--target', 'agents'], noOrg: true },
          { id: 'skills-pack', label: 'Export → npx-skills pack', detail: 'Emit an `npx skills add`-compatible pack', args: ['skills', 'export', '--target', 'pack'], noOrg: true },
        ],
      },
      { id: 'update', label: 'Check for Updates', detail: 'Check for a newer sfdt CLI', args: ['update'], icon: 'sync' },
    ],
  },
];

/** All runnable leaf entries (entries without children, plus all children). */
export function flattenCommands(groups: CommandGroup[] = COMMAND_GROUPS): CommandEntry[] {
  const out: CommandEntry[] = [];
  const walk = (entry: CommandEntry) => {
    if (entry.children && entry.children.length > 0) {
      entry.children.forEach(walk);
    } else {
      out.push(entry);
    }
  };
  groups.forEach((g) => g.entries.forEach(walk));
  return out;
}

/** Find any entry (group entry or nested child) by id. */
export function findCommand(id: string, groups: CommandGroup[] = COMMAND_GROUPS): CommandEntry | undefined {
  const search = (entry: CommandEntry): CommandEntry | undefined => {
    if (entry.id === id) return entry;
    for (const child of entry.children ?? []) {
      const hit = search(child);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const group of groups) {
    for (const entry of group.entries) {
      const hit = search(entry);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** Resolve the docs URL for an entry, inheriting from its group when unset. */
export function docsUrlFor(id: string, groups: CommandGroup[] = COMMAND_GROUPS): string | undefined {
  for (const group of groups) {
    const inGroup = (entry: CommandEntry): boolean =>
      entry.id === id || (entry.children ?? []).some(inGroup);
    if (group.entries.some(inGroup)) {
      return findCommand(id, groups)?.docsUrl ?? group.docsUrl;
    }
  }
  return undefined;
}

/** Backward-compatible flat list (used by the palette quick-pick). */
export const COMMAND_CATALOG: CommandEntry[] = flattenCommands();
