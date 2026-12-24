/**
 * COMMAND_POLICY — security and cross-surface intent for every top-level CLI
 * command. Commander (createCli) is the source of truth for what exists and
 * its flags; this map records what Commander cannot express:
 *
 * - mutating:        changes org/repo/machine state in a way that is not a
 *                    regenerable artifact (deploys, data loads, source pulls,
 *                    installs). Read-only analysis that writes regenerable
 *                    output files (manifest, docs, quality reports) is NOT
 *                    mutating. Additive external posts (notifications, PR
 *                    comments) keep the command `mutating: false` and are noted
 *                    in `sideEffects`; the MCP tool that sends them is still
 *                    `mutating: true` and gated by confirmExecution.
 * - requiresProject: needs an initialized .sfdt project to run.
 * - requiresOrg:     needs a resolvable org (--org or defaultOrg) for its
 *                    primary path.
 * - supportsJson:    the command (or a subcommand) emits the sf-native
 *                    envelope via --json.
 * - docsCategory:    the sfdt.dev command-reference group.
 * - surfaces:        declared intent for non-CLI exposure. `cli` and
 *                    `sfPlugin` are implicit (every command; the plugin is
 *                    code-generated from this same Commander tree). `mcpTools`
 *                    maps the MCP tools that shell to this command; each is
 *                    classified mutating or not — a mutating MCP tool MUST
 *                    declare confirmExecution in its input schema (enforced by
 *                    test/command-policy.test.js).
 *                    A mutating tool also says:
 *                    - `orgArg`: the argument that names the org whose data or
 *                      metadata it changes ('ledger': the org of the recorded
 *                      change), or null when it changes none. A person confirms
 *                      such a call unless the org is a confirmed sandbox
 *                      (src/lib/mcp-confirm.js). The scratch tools are null:
 *                      they only create and delete scratch orgs.
 *                    - `onlyWith`: it writes to that org only with this argument.
 *                    - `dryRun: true`: it honours dryRun and then writes nothing.
 *                    A tool that changes no org but writes files into the project,
 *                    without confirmExecution, says so in `writesFiles`: true, or
 *                    the argument values it does so with. A read-only server
 *                    offers neither (src/lib/mcp-toolsets.js). The logs and caches
 *                    of sfdt itself are not project files.
 *                    A tool that writes may say `destructive: false`: it only
 *                    adds, never overwrites or deletes (the MCP destructiveHint;
 *                    the default is true).
 *
 * Enforced invariants (test/command-policy.test.js):
 * - every createCli() top-level command has exactly one entry here (and no
 *   entry is orphaned);
 * - every mcpTools name exists in mcp-server.js TOOLS, every TOOLS entry is
 *   claimed by exactly one command or listed in MCP_INTERNAL_TOOLS;
 * - every mcpTools entry with mutating:true has confirmExecution in its
 *   schema, and no non-mutating tool does;
 * - supportsJson matches the actual --json option on the command tree.
 *
 * tools/generate-catalogs.mjs merges this map into generated/commands.json
 * and generated/surface-parity.json.
 */

/** MCP tools that exist for the MCP transport itself, not a CLI command. */
export const MCP_INTERNAL_TOOLS = [
  'sfdt_logs', // reads log files directly
  'sfdt_org_list', // lists the orgs sf is signed in to; every toolset needs it
  'sfdt_get_parked_result', // retrieves a parked long-running result
];

export const COMMAND_POLICY = {
  init: {
    mutating: true, // writes .sfdt/ into the target project
    requiresProject: false,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'core',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  deploy: {
    mutating: true,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'core',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: {
      sfdt_deploy: { mutating: true, orgArg: 'targetOrg' },
      sfdt_quick_deploy: { mutating: true, orgArg: 'targetOrg' },
      sfdt_validate: { mutating: false }, // check-only `sf project deploy validate`: deploys nothing
    },
  },
  release: {
    mutating: true,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'core',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_release: { mutating: true, orgArg: null } },
  },
  test: {
    mutating: false, // runs tests; no metadata/data change
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'testing-quality',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_test: { mutating: false } },
  },
  'agent-test': {
    mutating: true, // the test runs the agent, and its actions run in the org
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'testing-quality',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_agent_test: { mutating: true, orgArg: 'org' } },
  },
  apex: {
    mutating: true, // trace-flag create/delete and Anonymous Apex change org state
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'testing-quality',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {
      sfdt_apex_logs: { mutating: false }, // log list/retrieve is read-only
      sfdt_apex_trace_list: { mutating: false },
      sfdt_apex_trace: { mutating: true, orgArg: 'org' }, // start/stop write TraceFlag records
      sfdt_apex_run: { mutating: true, orgArg: 'org' }, // Anonymous Apex executes code in the org
    },
  },
  pull: {
    mutating: true, // overwrites local source from the org
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: { sfdt_retrieve: { mutating: true, orgArg: null } }, // it writes local files, not the org
  },
  quality: {
    mutating: false,
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'testing-quality',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_quality: { mutating: false } },
  },
  preflight: {
    mutating: false,
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'core',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_preflight: { mutating: false } },
  },
  rollback: {
    mutating: true,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'core',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_rollback: { mutating: true, orgArg: 'org' } },
  },
  smoke: {
    mutating: false,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: false,
    docsCategory: 'core',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  review: {
    mutating: false,
    requiresProject: true,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'ai',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  notify: {
    mutating: false,
    sideEffects: 'sends notifications to configured channels',
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_notify: { mutating: true, destructive: false, orgArg: null } },
  },
  drift: {
    mutating: false,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: true, vscode: true, chrome: true },
    mcpTools: { sfdt_drift: { mutating: false } },
  },
  changelog: {
    mutating: true, // writes/releases changelog files
    requiresProject: true,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'testing-quality',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  manifest: {
    mutating: false, // regenerable package.xml artifact
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: { sfdt_manifest_from_git: { mutating: false, writesFiles: true } },
  },
  explain: {
    mutating: false,
    requiresProject: true,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'ai',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  'pr-description': {
    mutating: false,
    requiresProject: true,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'ai',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  ui: {
    mutating: false, // launches the local dashboard server
    requiresProject: true,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'platform-bridge',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  compare: {
    mutating: false,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: false,
    docsCategory: 'metadata',
    surfaces: { gui: true, vscode: true, chrome: true },
    mcpTools: { sfdt_compare: { mutating: false } },
  },
  completion: {
    mutating: false,
    requiresProject: false,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'config-utils',
    surfaces: { gui: false, vscode: false, chrome: false },
    mcpTools: {},
  },
  update: {
    mutating: true, // updates the installed CLI
    requiresProject: false,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'config-utils',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  config: {
    mutating: true, // `config set` writes .sfdt/config.json
    requiresProject: true,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'config-utils',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: {},
  },
  ai: {
    mutating: false,
    requiresProject: true,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'ai',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: {},
  },
  scan: {
    mutating: false,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: true, vscode: true, chrome: true },
    mcpTools: { sfdt_scan: { mutating: false } },
  },
  dependencies: {
    mutating: false,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_dependencies: { mutating: false } },
  },
  coverage: {
    mutating: false,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'testing-quality',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_coverage: { mutating: false } },
  },
  audit: {
    mutating: false,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: true, vscode: true, chrome: true },
    mcpTools: { sfdt_audit: { mutating: false } },
  },
  monitor: {
    mutating: false, // backup writes a regenerable local snapshot
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: true, vscode: true, chrome: true },
    mcpTools: { sfdt_monitor: { mutating: false, destructive: false, writesFiles: { backup: true, check: 'backup' } } },
  },
  docs: {
    mutating: false, // regenerable documentation output
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_docs: { mutating: false, writesFiles: true } },
  },
  record: {
    mutating: true, // edit/clone write records
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: false, vscode: true, chrome: true },
    mcpTools: {
      sfdt_record_get: { mutating: false },
      sfdt_record_edit: { mutating: true, orgArg: 'org', dryRun: true },
      sfdt_record_clone: { mutating: true, destructive: false, orgArg: 'org', dryRun: true },
    },
  },
  field: {
    mutating: false, // read-only analysis over Tooling queries
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: false, vscode: true, chrome: true },
    mcpTools: {
      sfdt_field_impact: { mutating: false },
      sfdt_field_usage: { mutating: false },
    },
  },
  permissions: {
    // `grant`/`revoke`/`fix` change who can see and edit org data.
    mutating: true,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {
      sfdt_permissions_matrix: { mutating: false },
      sfdt_permissions_drift: { mutating: false },
      sfdt_permissions_grant: { mutating: true, orgArg: 'org', dryRun: true },
      sfdt_permissions_assign: { mutating: true, destructive: false, orgArg: 'org', dryRun: true },
      sfdt_permissions_fix: { mutating: true, orgArg: 'org', dryRun: true },
    },
  },
  automation: {
    // Toggling automation changes how the org behaves for every user.
    mutating: true,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {
      sfdt_automation_list: { mutating: false },
      sfdt_automation_set: { mutating: true, orgArg: 'org', dryRun: true },
    },
  },
  ledger: {
    // `undo` reverses a recorded org change, which is itself an org write.
    mutating: true,
    requiresProject: true,
    // Reading and verifying the ledger is entirely local; only `undo` touches
    // an org, and it gets the org from the entry it is reversing.
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'config-utils',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {
      sfdt_ledger_list: { mutating: false },
      sfdt_ledger_undo: { mutating: true, orgArg: 'ledger' },
    },
  },
  packages: {
    // `note` writes .sfdt/packages.json, a committed repo file. `list` and
    // `compare` are read-only.
    mutating: true,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: {
      sfdt_packages_list: { mutating: false },
      sfdt_packages_compare: { mutating: false },
      sfdt_packages_note: { mutating: true, orgArg: null },
    },
  },
  events: {
    // `publish` writes an event to the org's event bus. `list` and `tail` are
    // read-only, but the command as a whole can mutate.
    mutating: true,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: false, vscode: true, chrome: true },
    mcpTools: {
      sfdt_events_list: { mutating: false },
      sfdt_events_tail: { mutating: false },
      sfdt_events_publish: { mutating: true, orgArg: 'org', dryRun: true },
    },
  },
  data: {
    mutating: true, // import/delete change org data
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: {
      // Deliberately un-gated (sfdt-private#6): it reads a queries.json, runs
      // SOQL, and writes results under the data dir — no org mutation.
      //
      // What the fix closed is the *set name*: it is validated at the argv
      // boundary and again inside dataSetDir(). What it does NOT close is
      // `config.data.dir` itself, which dataSetDir() honours absolutely
      // (data-runner.js:44) and config-trust.js does not strip — so a cloned
      // repo's committed config can point the data dir out of the project.
      // Not currently exploitable (export/import/delete all short-circuit on a
      // queries.json or *-plan.json that must already exist there, which the
      // repo author does not control), but the containment claim stops at the
      // set name and this comment should not read wider than it is.
      sfdt_data_export: { mutating: false, writesFiles: true },
      sfdt_data_import: { mutating: true, destructive: false, orgArg: 'org' },
      sfdt_data_load: { mutating: true, orgArg: 'org' },
      sfdt_data_delete: { mutating: true, orgArg: 'org' },
    },
  },
  scratch: {
    mutating: true, // creates/deletes orgs
    requiresProject: true,
    requiresOrg: false, // uses the Dev Hub, not a target org
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: {
      sfdt_scratch_create: { mutating: true, destructive: false, orgArg: null },
      sfdt_scratch_delete: { mutating: true, orgArg: null },
      sfdt_scratch_pool_status: { mutating: false },
      sfdt_scratch_pool: { mutating: true, destructive: false, orgArg: null },
    },
  },
  flow: {
    mutating: false,
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: true, vscode: true, chrome: true },
    mcpTools: { sfdt_flow_scan: { mutating: false } },
  },
  extension: {
    mutating: true, // installs native-host manifests on the machine
    requiresProject: false,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'platform-bridge',
    surfaces: { gui: false, vscode: true, chrome: true },
    mcpTools: {},
  },
  'feature-flags': {
    mutating: true, // writes the extension kill-switch state
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'platform-bridge',
    surfaces: { gui: false, vscode: true, chrome: true },
    mcpTools: {},
  },
  doctor: {
    mutating: false,
    requiresProject: false,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'platform-bridge',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  mcp: {
    mutating: false, // starts/cleans the MCP server process
    requiresProject: true,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'platform-bridge',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  skills: {
    mutating: true, // writes exported skill files
    requiresProject: false,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'platform-bridge',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  ci: {
    mutating: true, // writes a workflow file into the project
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'core',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: {},
  },
  pr: {
    // Posts to a third-party service under the operator's GitHub identity, and
    // the body is an org snapshot. `sideEffects` prose alone left it ungated:
    // command-policy drives the confirmExecution contract, so a tool the MCP
    // client renders as read-only could publish org findings without a prompt.
    mutating: true,
    sideEffects: 'posts a comment on the current pull request',
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'core',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: { sfdt_pr_comment: { mutating: true, destructive: false, orgArg: null } },
  },
  retrofit: {
    mutating: true, // deploys to the target org when --execute
    requiresProject: true,
    requiresOrg: true,
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: true, vscode: true, chrome: false },
    mcpTools: { sfdt_retrofit: { mutating: true, orgArg: 'target', onlyWith: 'execute' } },
  },
  history: {
    mutating: false,
    requiresProject: true,
    requiresOrg: false,
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: false, vscode: true, chrome: false },
    mcpTools: { sfdt_history: { mutating: false } },
  },
  version: {
    mutating: false,
    requiresProject: false,
    requiresOrg: false,
    supportsJson: false,
    docsCategory: 'config-utils',
    surfaces: { gui: false, vscode: false, chrome: false },
    mcpTools: {},
  },
  versions: {
    mutating: false,
    requiresProject: true,
    requiresOrg: false, // org side is optional; local scan always works
    supportsJson: true,
    docsCategory: 'org-health',
    surfaces: { gui: false, vscode: true, chrome: true }, // chrome = the org-side api-version-audit feature
    mcpTools: { sfdt_api_versions: { mutating: false } },
  },
  soql: {
    mutating: false, // read-only query/schema lifecycle; exports are regenerable local files
    requiresProject: true,
    requiresOrg: true, // `validate --local-only` works offline, but the primary path queries the org
    supportsJson: true,
    docsCategory: 'metadata',
    surfaces: { gui: true, vscode: true, chrome: false }, // gui = the SOQL Console page (D-4)
    mcpTools: {
      sfdt_soql_search: { mutating: false },
      sfdt_soql_describe: { mutating: false },
      sfdt_soql_validate: { mutating: false },
      sfdt_soql_plan: { mutating: false },
      sfdt_soql_query: { mutating: false },
    },
  },
};
