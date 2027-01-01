import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { loadConfig, findProjectRoot } from './config.js';
import { assertOwnFile, realpathOrSelf } from './safe-path.js';
import { parkIfNeeded, getParkedResult } from './mcp-parking.js';
import { CHECK_IDS as AUDIT_CHECK_IDS } from './audit-runner.js';
import { CHECK_IDS as MONITOR_CHECK_IDS } from './monitor-runner.js';
import { execa } from './exec.js';
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { fileURLToPath } from 'url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolveForExternalRead, assertSetName } from './safe-path.js';
import { TOOL_POLICY, toolAnnotations, resolveToolSelection } from './mcp-toolsets.js';
import { listOrgs } from './org-list.js';
import { orgWriteTarget, confirmOrgWrite, assertNotCancelled } from './mcp-confirm.js';
import { checkToolArguments } from './mcp-args.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENTRYPOINT = path.resolve(__dirname, '..', '..', 'bin', 'sfdt.js');

// GUARD(test: test/lib/mcp-hardening.test.js::U154: a class name cannot smuggle a second word into the list the scripts split): a name with a space would become a second word or an option
const APEX_CLASS = '^[A-Za-z]\\w*(\\.\\w+)*$';
const AUTOMATION_TYPES = ['flow', 'validation-rule', 'duplicate-rule', 'workflow-rule', 'apex-trigger'];

/**
 * What a tool returns when it ended in a failure (or, with `isError` false, a
 * payload that is passed on as it is). The client gets the payload either way;
 * `isError` tells it which one it is.
 */
class ToolOutcome {
  constructor(payload, isError) {
    this.payload = payload;
    this.isError = isError;
  }
}

export const TOOLS = [
  {
    name: 'sfdt_preflight',
    description: 'Run sfdt pre-deployment validation checks (git clean state, branch naming rules, Apex test runs, coverage threshold checks, etc.). Useful before validation or deployment.',
    inputSchema: {
      type: 'object',
      properties: {
        strict: { type: 'boolean', description: 'Promote warnings to errors and fail the validation run.' }
      }
    }
  },
  {
    name: 'sfdt_drift',
    description: 'Run metadata drift detection between a target Salesforce org and local source directories. driftStatus is "clean" only when everything was compared and nothing differs, "drift" when a component differs, and "incomplete" when nothing differs but components were not compared (drift "Not compared", with a reason; notCompared counts them). An org without source tracking is compared by retrieving what the local source holds (comparedBy "content").',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        direction: { type: 'string', enum: ['pull', 'deploy'], description: 'pull (default): what a retrieve from the org would change in the local source. deploy: what a deploy of the local source would change in the org.' }
      }
    },
    examples: [
      { description: 'What changed in the dev sandbox since the last retrieve', input: { org: 'dev' } },
      { description: 'What a deploy of the local source would change in production', input: { org: 'prod', direction: 'deploy' } }
    ]
  },
  {
    name: 'sfdt_compare',
    description: 'Compare metadata between two orgs, or between local source and an org, by name: "both" does not say that the content is the same (contentCompared is false). Returns compare results.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Source org alias or "local".' },
        target: { type: 'string', description: 'Target org alias.' }
      },
      required: ['source', 'target']
    },
    examples: [
      { description: 'Diff local source against the dev sandbox', input: { source: 'local', target: 'dev' } },
      { description: 'Compare two orgs directly (staging vs production)', input: { source: 'staging', target: 'prod' } }
    ]
  },
  {
    name: 'sfdt_quality',
    description: 'Run Salesforce Code Analyzer on every package directory of the project, run only the ApexGuru org-side check, or generate an AI fix plan from the results. Returns the stored scan: status (PASS, FAIL or SKIPPED; a scan that did not run is SKIPPED, never PASS), summary by severity and violations. With severityThreshold, a violation at or above it or a scan that did not run is an error.',
    inputSchema: {
      type: 'object',
      properties: {
        ruleSelector: { type: 'array', items: { type: 'string' }, description: 'Code Analyzer rule selectors to run in place of its Recommended set, e.g. ["pmd:Security"]. A selector that matches no rule gives SKIPPED.' },
        severityThreshold: { type: 'number', description: 'Fail on violations of this severity or worse, 1 (Critical) to 5 (Info). Default: quality.severityThreshold of the config, else none. 0 turns the threshold of the config off for this run.' },
        fixPlan: { type: 'boolean', description: 'Also ask the configured AI provider for a plan to fix what was found; it is in "output". A single answer, never an interactive session.' },
        apexGuru: { type: 'boolean', description: 'Run only the ApexGuru org-side analysis check (license/edition-gated; degrades to skipped, never an error).' },
        org: { type: 'string', description: 'Target org alias for the ApexGuru check (defaults to the configured defaultOrg).' }
      }
    },
    examples: [
      { description: 'Scan and fail on violations of severity High or worse', input: { severityThreshold: 2 } },
      { description: 'Generate an AI fix plan for the findings', input: { fixPlan: true } },
      { description: 'Run the ApexGuru org-side analysis against the dev sandbox', input: { apexGuru: true, org: 'dev' } }
    ]
  },
  {
    name: 'sfdt_org_list',
    description: 'List the orgs the Salesforce CLI on this machine is signed in to: alias, username, kind (sandbox, scratch or other, as sf lists it), whether it is the default org or a Dev Hub, and the expiry of a scratch org. No tokens. Read-only.',
    inputSchema: { type: 'object', properties: {} },
    examples: [
      { description: 'See which orgs can be named in the other tools', input: {} }
    ]
  },
  {
    name: 'sfdt_retrieve',
    description: 'Retrieve named metadata, or the metadata of a package.xml, from an org into the project. OVERWRITES the local files of that metadata, uncommitted changes included. Returns the files that were written; a component the org could not give is a failure that names it. Changes no org. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        metadata: { type: 'array', items: { type: 'string' }, description: 'Metadata as Type or Type:Name, e.g. ["ApexClass:MyClass", "Layout"]. Give this or manifest.' },
        manifest: { type: 'string', description: 'Project-relative path to a package.xml. Give this or metadata.' },
        org: { type: 'string', description: 'Salesforce org alias to retrieve from. Defaults to config defaultOrg.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to overwrite local files.' }
      },
      required: ['confirmExecution']
    },
    examples: [
      { description: 'Retrieve one Apex class', input: { metadata: ['ApexClass:MyClass'], org: 'uat', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_agent_test',
    description: 'Run an Agentforce agent test in an org and wait for the result. Graded from the assertions: every test case must pass unless threshold allows fewer. Returns outcome (pass, fail, unfinished, error), passRate and testCases with their results; anything but a pass is an error with the same fields in data. The test runs the agent, so its actions run in the org and can change it. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'string', description: 'API name of the agent test (AiEvaluationDefinition).' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        wait: { type: 'number', description: 'Minutes to wait for the result (default 30).' },
        threshold: { type: 'number', description: 'Pass when at least this percentage of the test cases pass (0-100, default 100).' },
        confirmExecution: { type: 'boolean', description: 'Must be true to run the agent in the org.' }
      },
      required: ['spec', 'confirmExecution']
    },
    examples: [
      { description: 'Run an agent test in a sandbox', input: { spec: 'My_Agent_Test', org: 'uat', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_logs',
    description: 'Retrieve the latest structured or raw execution logs for DevOps actions.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['preflight', 'drift', 'deploy', 'rollback', 'quality'], description: 'Type of log to retrieve.' }
      },
      required: ['type']
    },
    examples: [
      { description: 'Fetch the latest preflight log', input: { type: 'preflight' } },
      { description: 'Fetch the most recent deploy result', input: { type: 'deploy' } }
    ]
  },
  {
    name: 'sfdt_manifest_from_git',
    description: 'Generate package.xml and destructiveChanges.xml from a git diff and WRITE them into the manifest directory of the project, over files of the same name. Changes no org. Not offered in read-only mode.',
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Base git reference (default: main).' },
        head: { type: 'string', description: 'Head git reference (default: HEAD).' },
        package: { type: 'string', description: 'Target subdirectory/package name or "all".' },
        name: { type: 'string', description: 'Semantic release version/label.' }
      }
    },
    examples: [
      { description: 'Manifest for everything changed between main and the working tree', input: { base: 'main', head: 'HEAD', package: 'all' } },
      { description: 'Manifest for one package between two tags, labelled for release', input: { base: 'v0.15.1', head: 'v0.15.2', package: 'core', name: '0.15.2' } }
    ]
  },
  {
    name: 'sfdt_validate',
    description: 'Validate a manifest deployment, or the smart delta, against a Salesforce org (check-only: nothing is deployed). Returns the validation job id (result.jobId) for sfdt_quick_deploy.',
    inputSchema: {
      type: 'object',
      properties: {
        manifest: { type: 'string', description: 'Path to package.xml manifest.' },
        targetOrg: { type: 'string', description: 'Org alias.' },
        testLevel: { type: 'string', enum: ['NoTestRun', 'RunSpecifiedTests', 'RunLocalTests', 'RunAllTestsInOrg', 'RunRelevantTests'], description: 'Test level. RunRelevantTests is Beta, and Salesforce material advises against it in production pipelines; prefer RunLocalTests for production.' },
        testClasses: { type: 'array', items: { type: 'string', pattern: APEX_CLASS }, description: 'Specific test classes to run.' },
        destructiveTiming: { type: 'string', enum: ['pre', 'post', 'none', 'only'] },
        smart: { type: 'boolean', description: 'Validate the smart delta: only metadata changed between deltaBase and deltaHead, with smart test selection (manifest, testLevel and testClasses are ignored).' },
        deltaBase: { type: 'string', description: 'Base git ref for the smart delta (default: config or "main").' },
        deltaHead: { type: 'string', description: 'Head git ref for the smart delta (default: HEAD).' }
      },
      required: ['targetOrg']
    },
    examples: [
      { description: 'Validate the default manifest against staging with local tests', input: { targetOrg: 'staging', manifest: 'manifest/package.xml', testLevel: 'RunLocalTests' } },
      { description: 'Validate the git-changed metadata against staging', input: { targetOrg: 'staging', smart: true, deltaBase: 'main', deltaHead: 'HEAD' } },
      { description: 'Validate running only two named test classes', input: { targetOrg: 'staging', testLevel: 'RunSpecifiedTests', testClasses: ['AccountServiceTest', 'ContactTriggerTest'] } }
    ]
  },
  {
    name: 'sfdt_deploy',
    description: 'Perform a metadata deployment to a target Salesforce org. Supports a smart delta mode (only git-changed metadata with smart test selection). Potentially destructive. To validate without deploying, use sfdt_validate.',
    inputSchema: {
      type: 'object',
      properties: {
        manifest: { type: 'string', description: 'Path to package.xml manifest (ignored when smart=true).' },
        targetOrg: { type: 'string', description: 'Org alias.' },
        testLevel: { type: 'string', enum: ['NoTestRun', 'RunSpecifiedTests', 'RunLocalTests', 'RunAllTestsInOrg', 'RunRelevantTests'], description: 'Test level. RunRelevantTests is Beta, and Salesforce material advises against it in production pipelines; prefer RunLocalTests for production.' },
        testClasses: { type: 'array', items: { type: 'string', pattern: APEX_CLASS }, description: 'Specific test classes to run.' },
        destructiveTiming: { type: 'string', enum: ['pre', 'post', 'none', 'only'] },
        smart: { type: 'boolean', description: 'Smart delta deploy: only metadata changed between deltaBase and deltaHead, with smart test selection.' },
        deltaBase: { type: 'string', description: 'Base git ref for smart delta (default: config or "main").' },
        deltaHead: { type: 'string', description: 'Head git ref for smart delta (default: HEAD).' },
        publishAgents: { type: 'boolean', description: 'With smart=true: after a successful deploy, publish each changed draft AiAuthoringBundle of the delta. A publish creates a new agent version.' },
        activateAgents: { type: 'boolean', description: 'With smart=true: after a successful deploy, activate the highest version deployed or published for each agent of the delta. The version that was live is deactivated.' },
        confirmExecution: { type: 'boolean', description: 'Must be set to true to acknowledge safety and execute.' }
      },
      required: ['targetOrg', 'confirmExecution']
    },
    examples: [
      { description: 'Smart delta deploy of git-changed metadata to staging', input: { targetOrg: 'staging', smart: true, deltaBase: 'main', deltaHead: 'HEAD', confirmExecution: true } },
      { description: 'Confirmed manifest deploy to production running local tests', input: { targetOrg: 'prod', manifest: 'manifest/package.xml', testLevel: 'RunLocalTests', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_quick_deploy',
    description: 'Quick deploy a previously validated metadata validation job using validation job ID.',
    inputSchema: {
      type: 'object',
      properties: {
        validationJobId: { type: 'string', description: 'Salesforce validation job ID (0Af...).' },
        targetOrg: { type: 'string', description: 'Org alias.' },
        confirmExecution: { type: 'boolean', description: 'Must be set to true to acknowledge safety and execute.' }
      },
      required: ['validationJobId', 'targetOrg', 'confirmExecution']
    },
    examples: [
      { description: 'Promote a previously validated job to production', input: { validationJobId: '0Af5g00000AbCdEEAV', targetOrg: 'prod', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_rollback',
    description: 'Redeploy the previous manifest: deploys an archived package.xml from manifest/release/deployed to the org. It does not restore earlier content and does not undo later deploys. Sandbox and scratch orgs deploy with NoTestRun, all others with RunLocalTests.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias to redeploy to. Defaults to config defaultOrg.' },
        manifest: { type: 'string', description: 'Archived manifest to redeploy, for example manifest/release/deployed/package-1.0.xml. Defaults to the previous deployed manifest.' },
        confirmExecution: { type: 'boolean', description: 'Must be set to true to acknowledge safety and execute.' }
      },
      required: ['confirmExecution']
    },
    examples: [
      { description: 'Redeploy the previous manifest to a production org', input: { org: 'prod', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_audit',
    description: 'Run read-only org health diagnostics (suspicious setup audit trail, license usage, MFA coverage, SOAP login() retirement and Use Any API Auth, retiring OAuth username-password and user-agent flows, unused Apex classes, inactive users, deprecated API versions, inactive flows, unused permission sets, connected apps, missing field descriptions, unreferenced Apex, object access lint). Returns a normalised snapshot of check results.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        check: {
          type: 'string',
          enum: ['all', ...AUDIT_CHECK_IDS, 'retirements'],
          description: 'Run a single named check, "retirements" for the retirement radar (dated Salesforce retirements with exposure and days left for the org and the repository CI config), or "all" (default).'
        },
        index: {
          type: 'boolean',
          description: 'Also run the monitor checks and return the results grouped under the eight AI-Readiness Index dimensions (evidence per dimension, not a score). Implies check "all".'
        }
      }
    },
    examples: [
      { description: 'Run all read-only org-health checks on production', input: { org: 'prod', check: 'all' } },
      { description: 'Check only MFA coverage', input: { org: 'prod', check: 'mfa' } },
      { description: 'Show which dated Salesforce retirements affect this org and repository, and how many days are left', input: { org: 'prod', check: 'retirements' } },
      { description: 'Gather AI-Readiness Index evidence for an org assessment', input: { org: 'prod', index: true } }
    ]
  },
  {
    name: 'sfdt_monitor',
    description: 'Run org monitoring checks (org limit consumption, recent Apex job failures, security health-check score, org info, recent deployment health, legacy API usage, paused flow interviews, Apex compile status, record growth) and optionally a metadata backup of the components the org lists (status "warn" when a component is missing or a Profile or PermissionSet file holds only part of its access). Returns a normalised snapshot of check results. The backup writes files into the project; in read-only mode it is not offered.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        check: {
          type: 'string',
          enum: ['all', ...MONITOR_CHECK_IDS, 'backup'],
          description: 'Run a single named check, or "all" (default).'
        },
        backup: { type: 'boolean', description: 'With check "all": also retrieve the metadata of the org into a new directory of the project (monitoring-backup/ by default). check "backup" does only that.' }
      }
    },
    examples: [
      { description: 'Run all monitoring checks plus a metadata backup', input: { org: 'prod', check: 'all', backup: true } },
      { description: 'Check org limit consumption only', input: { check: 'limits' } }
    ]
  },
  {
    name: 'sfdt_retrofit',
    description: 'Retrofit metadata from a source org to a target org: retrieve specified metadata types, which OVERWRITES local files, commit them, then validate the change against the target, or deploy it with execute=true. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Org alias to retrieve changes FROM.' },
        target: { type: 'string', description: 'Org alias to deploy changes TO.' },
        metadata: { type: 'string', pattern: '^\\s*\\w+(\\s*,\\s*\\w+)*\\s*$', description: 'Comma-separated metadata types (defaults to a common admin-changed set).' },
        execute: { type: 'boolean', description: 'Perform a real deploy to the target (default: validate-only).' },
        includeDeletions: { type: 'boolean', description: 'Remove the local components the source org does not have (deleted there, or never there) in the retrofit commit. Default: they are only reported, as notInSource.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to overwrite local files and commit them, and with execute=true to deploy.' }
      },
      required: ['source', 'target', 'confirmExecution']
    },
    examples: [
      { description: 'Validate-only retrofit of admin changes from prod into a sandbox', input: { source: 'prod', target: 'dev', metadata: 'Profile,CustomField,ValidationRule', confirmExecution: true } },
      { description: 'Execute a real retrofit deploy from prod to staging', input: { source: 'prod', target: 'staging', execute: true, confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_pr_comment',
    description: 'Post the latest audit, monitor, deploy, test, coverage or quality-gate result to the current pull request as one markdown comment per type, updated on each run (GitHub via the gh CLI; GitLab, Azure DevOps and Bitbucket from inside their CI jobs).',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['audit', 'monitor', 'deploy', 'test', 'coverage', 'quality'], description: 'Which result to post (default: monitor). deploy, test, coverage and quality render what sfdt deploy --smart, sfdt test, sfdt coverage and sfdt quality --gate saved.' },
        pr: { type: 'string', description: 'PR number in the current repository (defaults to the current branch PR). A URL is refused — it could name another repository.' },
        confirmExecution: { type: 'boolean', description: 'Required. Posting publishes an org snapshot to the pull request under your identity or CI token.' }
      },
      required: ['confirmExecution']
    },
    examples: [
      { description: 'Post the latest monitor snapshot to the current PR', input: { type: 'monitor', confirmExecution: true } },
      { description: 'Post the audit snapshot to a specific PR number', input: { type: 'audit', pr: '142', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_notify',
    description: 'Send the latest audit or monitor snapshot to configured notification channels (Slack/Teams/Google Chat/email/webhook), applying each channel\'s event filter and severity threshold. Run an audit/monitor first so a snapshot exists.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['audit', 'monitor'], description: 'Which snapshot to send (default: monitor).' },
        confirmExecution: { type: 'boolean', description: 'Required. Sending publishes an org snapshot to external channels.' }
      },
      required: ['confirmExecution']
    },
    examples: [
      { description: 'Send the latest monitor snapshot to configured channels', input: { type: 'monitor', confirmExecution: true } },
      { description: 'Send the audit snapshot instead', input: { type: 'audit', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_docs',
    description: 'Generate MkDocs-compatible project documentation (custom objects + fields, Apex classes, Flows) with an optional AI overview and a Mermaid ER diagram of the data model. WRITES the pages into the docs directory of the project, over files of the same name. Not offered in read-only mode.',
    inputSchema: {
      type: 'object',
      properties: {
        ai: { type: 'boolean', description: 'Enrich the index with an AI-written project overview.' }
      }
    }
  },
  {
    name: 'sfdt_coverage',
    description: 'Report Apex code coverage for a Salesforce org — org-wide percentage plus per-class coverage. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      }
    }
  },
  {
    name: 'sfdt_scan',
    description: 'Fetch the metadata inventory of a Salesforce org: every type with its child types, and reports, dashboards, documents and email templates folder by folder. notCovered names what could not be listed. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      }
    }
  },
  {
    name: 'sfdt_dependencies',
    description: 'Show the metadata dependencies of a component — what it references and what references it. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Metadata component name (e.g. an Apex class or field API name).' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['name']
    },
    examples: [
      { description: 'Show what references the AccountService Apex class in dev', input: { name: 'AccountService', org: 'dev' } },
      { description: 'Dependencies of a custom field (defaults to config org)', input: { name: 'Account.Region__c' } }
    ]
  },
  {
    name: 'sfdt_field_impact',
    description: 'Show what WRITES a Salesforce field — flows, workflow field updates and Apex — with each finding marked confirmed (the metadata states the write) or inferred (a lead only). The result carries scope notes saying what was NOT scanned; an empty row list means no writer was found by the bounded sources scanned, never that none exists. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        field: { type: 'string', description: 'Qualified field, e.g. "Account.Region__c".' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        links: { type: 'boolean', description: 'Resolve the org instance URL so rows carry Setup deep links (one extra call).' }
      },
      required: ['field']
    },
    examples: [
      { description: 'What writes Account.Region__c in dev', input: { field: 'Account.Region__c', org: 'dev' } },
      { description: 'Check a standard field before changing an integration', input: { field: 'Opportunity.StageName' } }
    ]
  },
  {
    name: 'sfdt_field_usage',
    description: 'Sweep EVERY field on an object for references, to find cleanup candidates. Batches the dependency lookup so N fields cost ceil(N/200) queries. Fields come back in three states: unreferenced (nothing found), referenced, and UNKNOWN (not scanned — a standard field has no CustomField record, so a dependency sweep can say nothing about it). Never conflate unknown with unreferenced. With population=true it also counts non-null values, and only then can a field be flagged safeToRemove: unreferenced AND empty AND not required/unique. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        object: { type: 'string', description: 'sObject API name, e.g. "Account".' },
        offline: { type: 'boolean', description: 'Scan the local repository instead of an org. No org needed. Results are always inferred and no field can be called safe to remove.' },
        population: { type: 'boolean', description: 'Count non-null values per unreferenced field (one query each). Required before any field can be called safe to remove. Ignored with offline.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['object']
    },
    examples: [
      { description: 'Find cleanup candidates on Account, with data counts', input: { object: 'Account', population: true } },
      { description: 'Quick reference-only sweep', input: { object: 'Opportunity' } }
    ]
  },
  {
    name: 'sfdt_events_list',
    description: 'List every subscribable streaming channel in the org — custom and standard platform events, custom channels, and Change Data Capture entities — with each channel\'s Bayeux path. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      }
    },
    examples: [
      { description: 'What can I subscribe to in dev?', input: { org: 'dev' } }
    ]
  },
  {
    name: 'sfdt_events_tail',
    description: 'Subscribe to a platform event or CDC channel and collect events. ALWAYS bounded — it returns after timeoutSeconds, or earlier once max events arrive or an expectation matches. Set replay to "all" to receive events already in the retention window (roughly 24h), which is how you inspect something that has already happened. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', description: 'Channel name (e.g. "Order_Placed__e", "AccountChangeEvent") or a full Bayeux path.' },
        replay: { type: 'string', description: '"new" (default), "all" for the retention window, or a specific replay id.' },
        timeoutSeconds: { type: 'number', description: 'How long to listen. Default 60.' },
        max: { type: 'number', description: 'Stop after this many events.' },
        expect: { type: 'object', description: 'Field to value, e.g. { "Status__c": "OK" }. Stops on the first match; the result reports matched:false if none arrived.', additionalProperties: true },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['channel']
    },
    examples: [
      { description: 'Replay the last day of an event to see what happened', input: { channel: 'Order_Placed__e', replay: 'all', max: 20 } },
      { description: 'Wait up to 30s for a specific event', input: { channel: 'Order_Placed__e', expect: { Status__c: 'OK' }, timeoutSeconds: 30 } }
    ]
  },
  {
    name: 'sfdt_events_publish',
    description: 'Publish one platform event to the org\'s event bus. This FIRES real subscribers — flows, triggers, and any external system listening. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        event: { type: 'string', description: 'Platform event API name, ending in __e.' },
        fields: { type: 'object', description: 'Field API name to value.', additionalProperties: true },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        dryRun: { type: 'boolean', description: 'Return the exact request body without sending it.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to publish to the org.' }
      },
      required: ['event', 'fields', 'confirmExecution']
    },
    examples: [
      { description: 'Fire a test event', input: { event: 'Order_Placed__e', fields: { Order_Id__c: 'A-1' }, confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_packages_list',
    description: 'List every package installed in the org, with its version, and fold in any annotations recorded in .sfdt/packages.json. IMPORTANT: Salesforce exposes NO API for the latest available version of a managed package — AppExchange has no public API, and SubscriberPackageVersion is queryable only in a Dev Hub for packages you own. An updateStatus of "update-available" therefore means the installed version is behind a version a HUMAN recorded, never that an API was checked; "unknown" means nothing was recorded to compare against. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      }
    },
    examples: [
      { description: 'What is installed in prod?', input: { org: 'prod' } }
    ]
  },
  {
    name: 'sfdt_packages_compare',
    description: 'Compare installed package versions between two orgs — the one update question that IS fully answerable, since both orgs are already authenticated. Each package gets a verdict: same, source-ahead, target-ahead, only-in-source, only-in-target, or unknown (a version could not be read — NOT the same as matching). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Source org alias.' },
        target: { type: 'string', description: 'Target org alias. Defaults to config defaultOrg.' }
      },
      required: ['source']
    },
    examples: [
      { description: 'Is prod behind UAT?', input: { source: 'uat', target: 'prod' } }
    ]
  },
  {
    name: 'sfdt_packages_note',
    description: 'Record the vendor URL, the latest version you have confirmed, and the internal owner for one package. Writes .sfdt/packages.json, a COMMITTED repo file, so the annotation is shared and code-reviewed rather than trapped in one machine. Merges additively — fields not supplied are left alone. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        namespace: { type: 'string', description: 'Package namespace prefix (or its name, for an unmanaged package).' },
        url: { type: 'string', description: 'Vendor listing or release-notes URL.' },
        latest: { type: 'string', description: 'The version confirmed current, e.g. "3.10.0". Must parse as a version.' },
        owner: { type: 'string', description: 'Who owns this vendor relationship internally.' },
        notes: { type: 'string', description: 'Free-text note.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to write the file.' }
      },
      required: ['namespace', 'confirmExecution']
    },
    examples: [
      { description: 'Record that a package has a newer release', input: { namespace: 'acme', latest: '3.10.0', url: 'https://example.com/releases', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_permissions_matrix',
    description: 'Show what each profile and permission set GRANTS on one object — object-level CRUD plus per-field read/edit. CRITICAL WORDING: these are GRANTED permissions, never "effective". Muting permission sets subtract access inside a permission set group and are Metadata-API only, so they cannot be queried and a user\'s real access may be LESS than shown. Do not describe the result as effective, actual, or final access. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        object: { type: 'string', description: 'sObject API name, e.g. "Account".' },
        user: { type: 'string', description: 'Username. Narrows to that user\'s profile, permission sets and permission set groups. Requires an org.' },
        offline: { type: 'boolean', description: 'Read profiles and permission sets from the repository instead of an org. Cannot be combined with user — assignments are not in source.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['object']
    },
    examples: [
      { description: 'Who can edit fields on Account?', input: { object: 'Account' } },
      { description: 'What does one user get on Opportunity?', input: { object: 'Opportunity', user: 'ana@example.com' } }
    ]
  },
  {
    name: 'sfdt_permissions_drift',
    description: 'Compare what the org grants on an object against what this repository declares in its profiles and permission sets. Verdicts: extra-in-org (granted in the org but absent from source — the one a security review cares about), missing-in-org, changed, and only-in-org / only-in-repo for a parent present on one side. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        object: { type: 'string', description: 'sObject API name.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['object']
    },
    examples: [
      { description: 'Has anyone granted access in prod that is not in source?', input: { object: 'Account', org: 'prod' } }
    ]
  },
  {
    name: 'sfdt_automation_list',
    description: 'List every automation component in the org and whether it is on — flows (including Process Builder), validation rules, duplicate rules, workflow rules and Apex triggers. Each row carries its writeMode, because the five types are NOT written the same way: flows, validation rules and duplicate rules are a Tooling record write, while workflow rules and Apex triggers require a METADATA DEPLOY (which in production runs tests). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: AUTOMATION_TYPES, description: 'Restrict to one type.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      }
    },
    examples: [
      { description: 'What automation is switched off?', input: { org: 'dev' } }
    ]
  },
  {
    name: 'sfdt_automation_set',
    description: 'Turn one automation component on or off. This changes how the org behaves for EVERY user immediately. The prior state is recorded in the ledger, so sfdt_ledger_undo can reverse it. For a workflow rule or Apex trigger this performs a metadata deploy, not a record update — in production that runs tests. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: AUTOMATION_TYPES, description: 'What the component is.' },
        name: { type: 'string', description: 'Component name, or Object.Name where the type is named per object.' },
        enable: { type: 'boolean', description: 'true to turn on, false to turn off.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        dryRun: { type: 'boolean', description: 'Return exactly what would be written without writing it.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to change the org.' }
      },
      required: ['type', 'name', 'enable', 'confirmExecution']
    },
    examples: [
      { description: 'Deactivate a validation rule', input: { type: 'validation-rule', name: 'Account.Region_Required', enable: false, confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_permissions_grant',
    description: 'Grant or remove field access for a PERMISSION SET. Profiles are refused: Salesforce does not permit direct updates to profile-owned permission entries, which must go through the Metadata API. The prior grant is recorded in the ledger so sfdt_ledger_undo can restore it. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        parent: { type: 'string', description: 'Permission set label or API name.' },
        fields: { type: 'array', items: { type: 'string' }, description: 'Qualified field names, e.g. ["Account.Region__c"].' },
        level: { type: 'string', enum: ['read', 'edit', 'none'], description: '"none" removes the access.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        dryRun: { type: 'boolean', description: 'Return the planned changes without applying them.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to change the org.' }
      },
      required: ['parent', 'fields', 'level', 'confirmExecution']
    },
    examples: [
      { description: 'Give Sales Ops read on a field', input: { parent: 'Sales Ops', fields: ['Account.Region__c'], level: 'read', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_permissions_assign',
    description: 'Assign a PERMISSION SET to one user. Profiles are refused, and so is an unknown or inactive user. Does nothing when the user already has it. Recorded in the ledger, so sfdt_ledger_undo can remove the assignment. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        parent: { type: 'string', description: 'Permission set label or API name.' },
        user: { type: 'string', description: 'Username of the user who gets it.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        dryRun: { type: 'boolean', description: 'Check the permission set and the user without assigning.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to change the org.' }
      },
      required: ['parent', 'user', 'confirmExecution']
    },
    examples: [
      { description: 'Give a user a permission set in a sandbox', input: { parent: 'Sales Ops', user: 'user@example.com', org: 'uat', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_permissions_fix',
    description: 'Apply the field grants this REPOSITORY declares but the org is missing, for one object — the bulk fix, driven by code-reviewed source rather than a UI. Only missing-in-org grants are applied; grants the org has that source does not are deliberately left alone, because removing access nobody asked to remove is a different and riskier decision. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        object: { type: 'string', description: 'sObject API name.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        dryRun: { type: 'boolean', description: 'Return the planned changes without applying them.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to change the org.' }
      },
      required: ['object', 'confirmExecution']
    },
    examples: [
      { description: 'Bring prod in line with source for Account', input: { object: 'Account', org: 'prod', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_ledger_list',
    description: 'List org changes sfdt has recorded, newest first, with the state each replaced. Status is derived: applied, failed, undone, or PENDING — pending means the change was recorded but its outcome never was, so the command may have been interrupted mid-write and the org should be checked. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'How many to return (default 50).' }
      }
    },
    examples: [
      { description: 'What has sfdt changed recently?', input: { limit: 20 } }
    ]
  },
  {
    name: 'sfdt_ledger_undo',
    description: 'Reverse a recorded org change, restoring the state it replaced. Appends a compensating entry rather than editing history. Refuses a second undo of the same change, and refuses one that was recorded as failed. An undo is itself an org write, so a person confirms it like any other (confirmOrg). Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The change id from sfdt_ledger_list.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to change the org.' }
      },
      required: ['id', 'confirmExecution']
    },
    examples: [
      { description: 'Put back a permission change', input: { id: '…', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_flow_scan',
    description: 'Analyze a Salesforce org\'s Flows for quality issues and anti-patterns (via @sfdt/flow-core) — lists FlowDefinitions and fetches each active version from the org, then runs the health checks. Returns the flow-scan report. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      }
    }
  },
  {
    name: 'sfdt_release',
    description: 'Build a release: generate the release manifest (package.xml, and destructiveChanges.xml when something was deleted), a README for it, and the section of the version in the changelog. Writes these files into the project; commits or tags them only with commit and tag, and never pushes or deploys. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        version: { type: 'string', description: 'Release version/label (semver, free-form, or "today"). Default: the version after the last one.' },
        package: { type: 'string', description: 'Package directory: a short name or "all" (default).' },
        name: { type: 'string', description: 'Release label override.' },
        commit: { type: 'boolean', description: 'Also commit the release files (default false). Nothing is ever pushed.' },
        tag: { type: 'boolean', description: 'Also tag that commit v<version> (default false; needs commit: true).' },
        confirmExecution: { type: 'boolean', description: 'Must be true to acknowledge writing release artifacts.' }
      },
      required: ['confirmExecution']
    },
    examples: [
      { description: 'Build a release for all packages with a semver label', input: { version: '0.15.2', package: 'all', confirmExecution: true } },
      { description: "Build today's release for a single package", input: { version: 'today', package: 'core', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_scratch_create',
    description: 'Create a Salesforce scratch org. Mutating (consumes a DevHub scratch-org allocation) — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        alias: { type: 'string', description: 'Alias for the new scratch org.' },
        days: { type: 'number', description: 'Duration in days (1-30).' },
        confirmExecution: { type: 'boolean', description: 'Must be true to create the scratch org.' }
      },
      required: ['confirmExecution']
    },
    examples: [
      { description: 'Create a 7-day scratch org aliased dev1', input: { alias: 'dev1', days: 7, confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_scratch_delete',
    description: 'Delete a scratch org by alias or username. Destructive — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Scratch org alias or username to delete.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to delete the scratch org.' }
      },
      required: ['target', 'confirmExecution']
    },
    examples: [
      { description: 'Delete the dev1 scratch org', input: { target: 'dev1', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_scratch_pool_status',
    description: 'Show the scratch-org pool: its size, the orgs in it and their state. Read-only.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'sfdt_scratch_pool',
    description: 'Top up the scratch-org pool: action="fill" creates orgs to reach the target size. Mutating — requires confirmExecution. To look at the pool, use sfdt_scratch_pool_status.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['fill'], description: 'fill: create orgs up to the target size.' },
        size: { type: 'number', description: 'Desired pool size for fill (overrides config).' },
        confirmExecution: { type: 'boolean', description: 'Must be true to create the scratch orgs.' }
      },
      required: ['action', 'confirmExecution']
    },
    examples: [
      { description: 'Fill the pool up to five orgs', input: { action: 'fill', size: 5, confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_record_get',
    description: 'Read one Salesforce record and report which fields are editable, and why the rest are not. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '15 or 18 character record Id.' },
        sobject: { type: 'string', description: 'Object API name. Optional — resolved from the Id key prefix when omitted.' },
        org: { type: 'string', description: 'Org alias. Defaults to config defaultOrg.' }
      },
      required: ['id']
    },
    examples: [
      { description: 'Read an Account and see what is writable', input: { id: '001800000000001AAA' } }
    ]
  },
  {
    name: 'sfdt_record_edit',
    description: 'Update fields on one record. Fields the org reports as non-editable are refused locally, with the reason, before anything is sent. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '15 or 18 character record Id.' },
        fields: { type: 'object', description: 'Field API name to value, e.g. { "Name": "Acme" }.', additionalProperties: true },
        sobject: { type: 'string', description: 'Object API name. Optional.' },
        org: { type: 'string', description: 'Org alias. Defaults to config defaultOrg.' },
        dryRun: { type: 'boolean', description: 'Return the exact request body without sending it.' },
        skipAssignmentRules: { type: 'boolean', description: 'Skip the active lead and case assignment rules on this write (Sforce-Auto-Assign: FALSE), as sf data update record --skip-assignment-rules does.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to write to the org.' }
      },
      required: ['id', 'fields', 'confirmExecution']
    },
    examples: [
      { description: 'Rename an Account', input: { id: '001800000000001AAA', fields: { Name: 'Acme Corp' }, confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_record_clone',
    description: 'Create a copy of a record from its createable fields, with optional overrides. Mutating — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Record Id to copy.' },
        fields: { type: 'object', description: 'Overrides applied to the copy.', additionalProperties: true },
        sobject: { type: 'string', description: 'Object API name. Optional.' },
        org: { type: 'string', description: 'Org alias. Defaults to config defaultOrg.' },
        dryRun: { type: 'boolean', description: 'Return the exact request body without sending it.' },
        skipAssignmentRules: { type: 'boolean', description: 'Skip the active lead and case assignment rules on insert (Sforce-Auto-Assign: FALSE), as sf data create record --skip-assignment-rules does.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to create a record.' }
      },
      required: ['id', 'confirmExecution']
    },
    examples: [
      { description: 'Clone an Opportunity under a new name', input: { id: '006800000000001AAA', fields: { Name: 'Renewal FY27' }, confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_data_export',
    description: 'Export a configured data set from the org and WRITE the records into data files of the project, over an earlier export: a tree data set as record files with a plan, a bulk data set (bulk.json operations with a "query") as CSV over Bulk API v2. A bulk export that does not finish within the wait is an error that names the job, and its file is not written. Changes no org. Not offered in read-only mode.',
    inputSchema: {
      type: 'object',
      properties: {
        set: { type: 'string', description: 'Data set name (from config).' },
        org: { type: 'string', description: 'Org alias. Defaults to config defaultOrg.' },
        wait: { type: 'integer', minimum: 0, description: 'For a bulk data set: minutes to wait for each export job. Defaults to config data.bulk.waitMinutes (10).' }
      },
      required: ['set']
    },
    examples: [
      { description: 'Export the accounts data set from the dev org', input: { set: 'accounts', org: 'dev' } },
      { description: 'Export the bulk data set seed as CSV, waiting up to 30 minutes for each job', input: { set: 'seed', org: 'dev', wait: 30 } }
    ]
  },
  {
    name: 'sfdt_data_import',
    description: 'Import a configured data set into the org. Mutating (writes records) — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        set: { type: 'string', description: 'Data set name (from config).' },
        org: { type: 'string', description: 'Org alias. Defaults to config defaultOrg.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to write records to the org.' }
      },
      required: ['set', 'confirmExecution']
    },
    examples: [
      { description: 'Import the accounts data set into the dev org', input: { set: 'accounts', org: 'dev', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_data_load',
    description: 'Load a bulk data set (bulk.json) into the org over Bulk API v2 — insert or upsert by external id. Mutating (writes records) — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        set: { type: 'string', description: 'Data set name — must be a bulk data set (bulk.json), not a tree one.' },
        org: { type: 'string', description: 'Org alias. Defaults to config defaultOrg.' },
        wait: { type: 'integer', minimum: 0, description: 'Minutes to wait for each job. Defaults to config data.bulk.waitMinutes (10).' },
        async: { type: 'boolean', description: 'Queue each job and return immediately instead of waiting.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to write records to the org.' }
      },
      required: ['set', 'confirmExecution']
    },
    examples: [
      { description: 'Load the seed data set into the dev org', input: { set: 'seed', org: 'dev', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_data_delete',
    description: 'Bulk-delete a configured data set in the org. Destructive — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        set: { type: 'string', description: 'Data set name (from config).' },
        org: { type: 'string', description: 'Org alias. Defaults to config defaultOrg.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to delete records in the org.' }
      },
      required: ['set', 'confirmExecution']
    },
    examples: [
      { description: 'Bulk-delete the accounts data set in the dev1 scratch org', input: { set: 'accounts', org: 'dev1', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_apex_logs',
    description: 'List recent Apex debug logs, or retrieve one log body by Id. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        logId: { type: 'string', description: 'Retrieve this debug log\'s body instead of listing.' },
        limit: { type: 'number', description: 'Maximum logs to list (default 20).' }
      }
    },
    examples: [
      { description: 'List the 10 most recent debug logs in the dev org', input: { org: 'dev', limit: 10 } },
      { description: 'Fetch one debug log body by Id', input: { logId: '07L5g00000AbCdEEAV' } }
    ]
  },
  {
    name: 'sfdt_apex_trace_list',
    description: 'List the Apex debug trace flags of an org. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      }
    }
  },
  {
    name: 'sfdt_apex_trace',
    description: 'Start or stop Apex debug trace flags: writes TraceFlag records in the org, for a user or for one Apex class or trigger. A flag for a class or trigger sets the log levels of that code; a user trace flag is still needed to get a log. Mutating — requires confirmExecution. To list them, use sfdt_apex_trace_list.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'stop'], description: 'Start or stop trace flags.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        user: { type: 'string', description: 'Username to trace / stop tracing (defaults to the authenticated user).' },
        class: { type: 'string', description: 'Apex class name: start or stop the CLASS_TRACING flag of this class in place of a user flag. Not together with user, trigger or all.' },
        trigger: { type: 'string', description: 'Apex trigger name: start or stop the CLASS_TRACING flag of this trigger in place of a user flag. Not together with user, class or all.' },
        duration: { type: 'number', description: 'start only: trace window in minutes (max 1440).' },
        debugLevel: { type: 'string', description: 'start only: DebugLevel DeveloperName (default SFDT_Trace, created if missing).' },
        all: { type: 'boolean', description: 'stop only: delete every USER_DEBUG trace flag in the org.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to write to the org.' }
      },
      required: ['action', 'confirmExecution']
    },
    examples: [
      { description: 'Start a 30-minute trace for a user', input: { action: 'start', org: 'dev', user: 'admin@example.com', duration: 30, confirmExecution: true } },
      { description: 'Stop the authenticated user\'s trace flags', input: { action: 'stop', org: 'dev', confirmExecution: true } },
      { description: 'Set the log levels of one Apex class for 30 minutes', input: { action: 'start', org: 'dev', class: 'AccountService', duration: 30, confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_apex_run',
    description: 'Execute Anonymous Apex in the org from a file or inline code, and return the debug log of the run with the result. debugLevel or categoryLevels set what that log holds, unless the user has an active trace flag: then the flag\'s levels apply. Mutating (the code runs with the authenticated user\'s permissions) — requires confirmExecution.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' },
        file: { type: 'string', description: 'Path to an Apex code file (relative to the project root).' },
        apexCode: { type: 'string', description: 'Inline Apex code (used when no file is given).' },
        debugLevel: { type: 'string', description: 'Level of the returned debug log: NONE, DEBUGONLY, DB, PROFILING, CALLOUT or DETAIL. Not together with categoryLevels.' },
        categoryLevels: { type: 'array', items: { type: 'string' }, description: 'Log level per category of the returned debug log, each as Category=Level (for example "Apex_code=FINEST", "Db=FINE"). Not together with debugLevel.' },
        confirmExecution: { type: 'boolean', description: 'Must be true to execute code in the org.' }
      },
      required: ['confirmExecution']
    },
    examples: [
      { description: 'Run an Apex script file against the dev org', input: { org: 'dev', file: 'scripts/apex/reset-flags.apex', confirmExecution: true } },
      { description: 'Run a one-liner inline', input: { apexCode: 'System.debug(UserInfo.getUserName());', confirmExecution: true } },
      { description: 'Run a script and get a detailed debug log back', input: { org: 'dev', file: 'scripts/apex/reset-flags.apex', debugLevel: 'DETAIL', confirmExecution: true } }
    ]
  },
  {
    name: 'sfdt_test',
    description: 'Run Apex tests in an org. Returns { status, result: { org, passed, failed, skipped, failures, coverage } }; when a test fails, none ran or the result cannot be read, an error whose data holds the same fields or the raw output. Optionally limit to specific test classes. Consumes org test resources; not metadata-mutating.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Org alias to run the tests in. Defaults to config defaultOrg.' },
        classNames: { type: 'array', items: { type: 'string', pattern: APEX_CLASS }, description: 'Only run these Apex test classes (defaults to the configured set).' }
      }
    },
    examples: [
      { description: 'Run two specific Apex test classes', input: { org: 'staging', classNames: ['AccountServiceTest', 'ContactTriggerTest'] } }
    ]
  },
  {
    name: 'sfdt_history',
    description: 'Show recent sfdt run history (audit, monitor, quality, test, deploy, agent-test, …) from the local run index — trend org-health, test, and deploy outcomes over time. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Filter to one run type (e.g. audit | monitor | quality | test-run | deploy | agent-test).' },
        limit: { type: 'number', description: 'Maximum rows to return (default 30).' }
      }
    },
    examples: [
      { description: 'Show the last 10 audit runs', input: { type: 'audit', limit: 10 } },
      { description: 'Show recent deploy history', input: { type: 'deploy', limit: 30 } }
    ]
  },
  {
    name: 'sfdt_api_versions',
    description: 'Audit Salesforce API versions across local source and the org — per-type version distributions (Apex classes/triggers, Flows, LWC, Aura), sourceApiVersion, the org\'s max API version, and below-floor/behind-ceiling outliers. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Target org alias (default: config defaultOrg).' },
        localOnly: { type: 'boolean', description: 'Skip the org side even when an org is configured.' }
      }
    },
    examples: [
      { description: 'Full local + org API-version report', input: { org: 'dev' } },
      { description: 'Offline scan of local source only', input: { localOnly: true } }
    ]
  },
  {
    name: 'sfdt_soql_search',
    description: 'Find sObjects in the org by name substring (schema search across the org inventory). Matches carry approximate record counts (recordCounts) and the objects over 200,000 records (largeObjects), so check size before querying; recordCountWarning says why when the counts cannot be read. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        term: { type: 'string', description: 'Case-insensitive substring matched against sObject API names (omit for all).' },
        category: { type: 'string', enum: ['all', 'custom', 'standard'], description: 'Which sObjects to scan (default all).' },
        limit: { type: 'number', description: 'Maximum matches to return (default 100).' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      }
    },
    examples: [
      { description: 'Find custom objects with "invoice" in the name', input: { term: 'invoice', category: 'custom' } },
      { description: 'List the first 20 standard objects in the dev org', input: { category: 'standard', limit: 20, org: 'dev' } }
    ]
  },
  {
    name: 'sfdt_soql_describe',
    description: 'Describe an sObject — fields (type, picklists, references), key prefix, child relationships, approximate record count (recordCount) and a sizeHint for objects over 200,000 records (recordCountWarning when the count cannot be read; recordCountNote when the org counts leave the object out, which sf does for objects with no counted records). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        sobject: { type: 'string', description: 'sObject API name (e.g. Account, Invoice__c).' },
        filter: { type: 'string', description: 'Only return fields whose API name or label contains this substring.' },
        tooling: { type: 'boolean', description: 'Describe a Tooling API object.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['sobject']
    },
    examples: [
      { description: 'Describe Account, only fields matching "phone"', input: { sobject: 'Account', filter: 'phone' } },
      { description: 'Describe the ApexClass Tooling object in dev', input: { sobject: 'ApexClass', tooling: true, org: 'dev' } }
    ]
  },
  {
    name: 'sfdt_soql_validate',
    description: 'Validate a SOQL query without executing it — local static checks plus an org LIMIT 0 round-trip (degrades to local-only when the org is unreachable). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The SOQL query to validate.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['query']
    },
    examples: [
      { description: 'Validate a query against the default org', input: { query: 'SELECT Id, Name FROM Account WHERE CreatedDate = LAST_N_DAYS:7' } }
    ]
  },
  {
    name: 'sfdt_soql_plan',
    description: 'Fetch the org query plans for a SOQL query (REST explain endpoint) — leading operation, relative cost, cardinality, and notes. The query is never executed. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The SOQL query to explain.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['query']
    },
    examples: [
      { description: 'Explain a query to check it is selective', input: { query: 'SELECT Id FROM Case WHERE Status = \'Open\'' } }
    ]
  },
  {
    name: 'sfdt_soql_query',
    description: 'Execute a SOQL SELECT with a row bound enforced (config soql.defaultLimit/maxLimit — never unbounded). Returns records plus truncation metadata. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The SOQL SELECT to run.' },
        limit: { type: 'number', description: 'Row bound (default config soql.defaultLimit, clamped to soql.maxLimit).' },
        tooling: { type: 'boolean', description: 'Query the Tooling API.' },
        org: { type: 'string', description: 'Salesforce org alias. Defaults to config defaultOrg.' }
      },
      required: ['query']
    },
    examples: [
      { description: 'Fetch 10 recent accounts', input: { query: 'SELECT Id, Name FROM Account ORDER BY CreatedDate DESC', limit: 10 } },
      { description: 'Count Apex classes via the Tooling API', input: { query: 'SELECT COUNT() FROM ApexClass', tooling: true, org: 'dev' } }
    ]
  },
  {
    name: 'sfdt_get_parked_result',
    description: 'Retrieve the full payload of a previously parked tool result.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Reference string starting with parked://' }
      },
      required: ['ref']
    }
  }
];

const PROJECT_ROOT_SCHEMA = {
  type: 'string',
  description: 'Absolute or relative path to an initialized Salesforce DX project containing sfdx-project.json and .sfdt/. Required when the MCP server was launched outside a configured project.',
};

const CONFIRM_ORG_SCHEMA = {
  type: 'string',
  description: 'The alias of the org that is changed, after the person agreed. Needed when sfdt cannot confirm that the org is a sandbox and the client cannot ask the person itself; a client that can ask always does, whatever this says.',
};

for (const tool of TOOLS) {
  tool.inputSchema.properties = {
    projectRoot: PROJECT_ROOT_SCHEMA,
    ...(tool.inputSchema.properties ?? {}),
    ...(TOOL_POLICY[tool.name]?.orgArg && { confirmOrg: CONFIRM_ORG_SCHEMA }),
  };
  tool.annotations = toolAnnotations(tool.name);
}

// GUARD(test: test/lib/mcp-hardening.test.js::U154: the tool list is not advertised as shareable: it depends on how the): the list differs between servers, so clients must not share it
const TOOLS_LIST_CACHE = { ttlMs: 86_400_000, cacheScope: 'session' };

const TRACEPARENT_RE = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const TRACESTATE_MAX_LENGTH = 512;

/**
 * Extracts W3C Trace Context from a request's `_meta`, validating shape so
 * attacker-controlled values can't inject into audit logs. Invalid values are
 * treated as absent.
 *
 * @param {object|undefined} meta - `request.params._meta`
 * @returns {{ traceparent: string, tracestate?: string } | null}
 */
function extractTraceContext(meta) {
  const traceparent = meta?.traceparent;
  if (typeof traceparent !== 'string' || !TRACEPARENT_RE.test(traceparent)) {
    return null;
  }
  const tracestate = meta.tracestate;
  if (
    typeof tracestate === 'string' &&
    tracestate.length > 0 &&
    tracestate.length <= TRACESTATE_MAX_LENGTH &&
    !/[\r\n]/.test(tracestate)
  ) {
    return { traceparent, tracestate };
  }
  return { traceparent };
}

/**
 * A qualified `Object.Field` name, and nothing else.
 *
 * `sfdt_permissions_grant` is the ONLY tool that spreads a caller-supplied array
 * into child argv, and its CLI target is a Commander **variadic** positional that
 * also declares `--production`. Commander parses options anywhere in argv —
 * including in the middle of a variadic — so any element beginning with `-` is
 * consumed as a flag and silently removed from the field list. `--production` was
 * the sole gate on `guardProduction()`, so an injected element turned the
 * production refusal into a no-op and could redirect the write with `--org`.
 *
 * That input is attacker-reachable: this server is driven by an LLM whose context
 * routinely carries org-controlled text (Apex comments, flow descriptions, record
 * values). So the array is validated element-by-element here, AND passed after a
 * `--` terminator below — either alone would close it; both together mean a future
 * change to one cannot silently reopen it.
 */
const QUALIFIED_FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/;

function validateFieldNames(fields) {
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new Error('`fields` must be a non-empty array of qualified names, e.g. ["Account.Region__c"].');
  }
  for (const f of fields) {
    if (typeof f !== 'string' || !QUALIFIED_FIELD_RE.test(f)) {
      throw new Error(`"${f}" is not a qualified <Object>.<Field> name. Field names cannot be flags or contain shell-significant characters.`);
    }
  }
  return fields;
}

/** The smart delta run: a self-contained, non-interactive CLI path. */
function smartDeployArgs(args, { validate = false } = {}) {
  const cliArgs = ['deploy', '--smart', '--agent', '--json'];
  if (validate) cliArgs.push('--dry-run');
  if (args.targetOrg) cliArgs.push('--org', args.targetOrg);
  if (args.deltaBase) cliArgs.push('--delta-base', args.deltaBase);
  if (args.deltaHead) cliArgs.push('--delta-head', args.deltaHead);
  if (!validate && args.publishAgents) cliArgs.push('--publish-agents');
  if (!validate && args.activateAgents) cliArgs.push('--activate-agents');
  return cliArgs;
}

/** Reads a result of sfdt for the model; a link could lead to a private file. */
async function readOwnJson(file) {
  assertOwnFile(file);
  return fs.readJson(file);
}

export class SfdtMcpServer {
  #server;
  #config;
  // GUARD(test: test/lib/mcp-server.test.js::stays bound and refuses a foreign root when loadConfig throws at startup): a committed config that cannot be read must not lift the project limit
  #launchRoot = null;
  #call = new AsyncLocalStorage();
  #selection;

  /** @param {{ toolsets?: string, readOnly?: boolean }} [options] see resolveToolSelection */
  constructor(options) {
    this.#selection = resolveToolSelection(options);
  }

  async start() {
    try {
      this.#config = await loadConfig();
      // GUARD(test: test/lib/mcp-server.test.js::compares the launch project by where it physically is): a launch path with a symlink would never match a resolved request
      this.#launchRoot = this.#config?._projectRoot
        ? await realpathOrSelf(path.resolve(this.#config._projectRoot))
        : null;
    } catch (err) {
      this.#config = null;
      const discovered = findProjectRoot(process.cwd());
      this.#launchRoot = discovered ? await realpathOrSelf(discovered) : null;
      console.error(`sfdt MCP starting without a default project: ${err.message}`);
      if (this.#launchRoot) {
        console.error(
          `sfdt MCP remains bound to ${this.#launchRoot} — its config failed to load, ` +
            'but a project whose config is broken is still a project.',
        );
      }
    }

    this.#server = new Server(
      { name: 'sfdt-devops-server', version: '1.0.0' },
      { capabilities: { tools: {} } }
    );

    this.#setupHandlers();

    const transport = new StdioServerTransport();
    await this.#server.connect(transport);
    console.error('sfdt MCP Stdio Server running...');
  }

  #setupHandlers() {
    this.#server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.#selection.offered(TOOLS),
      ttlMs: TOOLS_LIST_CACHE.ttlMs,
      cacheScope: TOOLS_LIST_CACHE.cacheScope,
    }));

    this.#server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const { name, arguments: args } = request.params;
      const trace = extractTraceContext(request.params._meta);
      const traceSuffix = trace ? ` traceparent=${trace.traceparent}` : '';

      // GUARD(test: test/lib/mcp-server.test.js::an argument name cannot forge a second log line): argument names are chosen by the caller and could forge log lines
      const argKeys = Object.keys(args ?? {}).map((k) => k.replace(/[^\w.-]/g, '_'));
      const argBytes = Buffer.byteLength(JSON.stringify(args ?? {}), 'utf8');
      console.error(`MCP Call: ${name} argKeys=[${argKeys.join(',')}] argBytes=${argBytes}${traceSuffix}`);

      const signal = extra?.signal;
      let failed = false;
      try {
        const refusal = this.#selection.refusal(name, args ?? {});
        if (refusal) throw new Error(refusal);
        const tool = TOOLS.find((t) => t.name === name);
        if (!tool) throw new Error(`Unknown tool: ${name}`);
        const { projectRoot, ...checked } = checkToolArguments(tool, args, { writes: !tool.annotations.readOnlyHint });
        const config = await this.#resolveCallConfig(projectRoot);
        let toolArgs = checked;
        // GUARD(test: test/command-policy.test.js::refuses without confirmExecution, and runs nothing): the org is only looked up for a call that may run
        const target = toolArgs.confirmExecution
          ? await orgWriteTarget(name, toolArgs, { config, logDir: config.logDir ?? path.join(config._projectRoot, 'logs') })
          : null;
        if (target) toolArgs = target.args;
        let confirmation = null;
        const confirm = async () => {
          if (!target) return false;
          confirmation ??= confirmOrgWrite(this.#server, { name, alias: target.alias, args: toolArgs, projectRoot: config._projectRoot, signal });
          return confirmation;
        };
        assertNotCancelled(signal);
        const processed = await this.#call.run({ config, confirm, signal }, async () => {
          const result = await this.#executeTool(name, toolArgs);
          const outcome = result instanceof ToolOutcome ? result : new ToolOutcome(result, false);
          // GUARD(test: test/lib/mcp-hardening.test.js::is an error that keeps the exit code and the data): a parked failure must still read as a failure
          return new ToolOutcome(await parkIfNeeded(outcome.payload, config), outcome.isError);
        }).then(({ payload, isError }) => {
          failed = isError;
          return payload;
        });

        return {
          ...(trace && { _meta: trace }),
          ...(failed && { isError: true }),
          content: [
            {
              type: 'text',
              text: typeof processed === 'string' ? processed : JSON.stringify(processed, null, 2),
            },
          ],
        };
      } catch (err) {
        console.error(`Tool execution failed (${name})${traceSuffix}:`, err.stack || err.message);
        return {
          ...(trace && { _meta: trace }),
          isError: true,
          content: [
            {
              type: 'text',
              text: `Error executing tool "${name}": ${err.message}`,
            },
          ],
        };
      }
    });
  }

  /**
   * Refuse a `projectRoot` that redirects a **project-bound** server elsewhere.
   *
   * `projectRoot` is accepted by every tool and was validated only as a non-empty
   * string. It is chosen by a model, and this CLI feeds that model untrusted org
   * content (Apex compile errors, flow metadata, deploy failure text) — so a call
   * the operator reads as "query the current project" could name a *different*
   * checkout and run against that project's authenticated org, while the tool
   * list still presented it as read-only. With `SFDT_ALLOW_UNSAFE_CONFIG=1`
   * exported it also applied that project's otherwise refused settings.
   *
   * The distinction that makes a default safe here is **how the server was
   * launched**, not what the argument says:
   *
   *   - **Project-bound** — started inside a project, i.e. `findProjectRoot` located an
   *     `sfdx-project.json` walking up from the launch cwd. `projectRoot` may re-state
   *     that root, or name anything *under* it, but not point somewhere else. This is
   *     the case a model can abuse, because the operator believes the server is scoped
   *     to the project they started it in.
   *   - **Neutral** — started outside any project, so there is no default and every
   *     call must route itself. Multi-project routing is this server's documented
   *     purpose, so it is unrestricted. Nothing changes for it.
   *
   * Note what "project-bound" does NOT depend on: whether `loadConfig()` succeeded. It
   * throws on the *content* of committed files, so keying the decision off the throw let
   * a cloned repo ship one malformed file and downgrade itself to unrestricted. Discovery
   * and loading are asked separately for that reason. See `start`.
   *
   * `SFDT_MCP_PROJECT_ROOTS` (colon-separated) widens a project-bound server to a
   * known set, for anyone who deliberately wants one project-bound server across
   * several checkouts.
   *
   * This replaces the opt-in-only mitigation shipped in 0.25.0, which left the
   * default unchanged and so left the model choosing the root. See
   * sfdt-private#23 for why the first attempt was not default-deny: refusing
   * *any* other root broke three tests including one named "isolates concurrent
   * calls routed to different project roots". Scoping the refusal to project-bound
   * servers keeps that case working — it just has to be launched neutrally, which
   * is what a multi-project server is.
   */
  async #assertRootAllowed(requested) {
    // GUARD(test: test/lib/mcp-server.test.js::compares the launch project by where it physically is): a committed symlink could lead to another project and its org
    const resolved = await realpathOrSelf(path.resolve(requested));

    const allowed = await Promise.all(
      (process.env.SFDT_MCP_PROJECT_ROOTS ?? '')
        .split(path.delimiter)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => realpathOrSelf(path.resolve(p))),
    );
    if (allowed.length) {
      if (allowed.includes(resolved)) return;
      throw new Error(
        `projectRoot "${requested}" is not in SFDT_MCP_PROJECT_ROOTS. ` +
          `This server is pinned to: ${allowed.join(', ')}.`,
      );
    }

    if (!this.#launchRoot) return;

    // GUARD(test: test/lib/mcp-server.test.js::still refuses a sibling that merely shares the root as a prefix): a subfolder names the same project; a sibling with the same prefix does not
    if (resolved === this.#launchRoot || resolved.startsWith(this.#launchRoot + path.sep)) return;
    throw new Error(
      `projectRoot "${requested}" is outside this server's project (${this.#launchRoot}). ` +
        'This server was launched inside a project, so it serves that project only. ' +
        'To serve several projects from one server, start it outside any project, ' +
        'or list them in SFDT_MCP_PROJECT_ROOTS (colon-separated).',
    );
  }

  async #resolveCallConfig(projectRoot) {
    if (projectRoot !== undefined) {
      if (typeof projectRoot !== 'string' || projectRoot.trim() === '') {
        throw new Error('projectRoot must be a non-empty path to an initialized Salesforce DX project.');
      }
      await this.#assertRootAllowed(projectRoot);
      const cfg = await loadConfig(projectRoot);
      // GUARD(test: test/lib/mcp-server.test.js::checks the project that is served, not only the path that was asked for): config loading walks up, so another project may be served than was allowed
      if (cfg?._projectRoot) await this.#assertRootAllowed(cfg._projectRoot);
      return cfg;
    }
    if (this.#config) return this.#config;
    throw new Error('No default Salesforce project is configured. Pass projectRoot for this tool call.');
  }

  async #executeTool(name, args) {
    const { config } = this.#call.getStore();
    const projectRoot = config._projectRoot;
    const logDir = config.logDir ?? path.join(projectRoot, 'logs');

    switch (name) {
      case 'sfdt_preflight': {
        const cmdArgs = ['preflight', '--json'];
        if (args.strict) cmdArgs.push('--strict');
        return this.#runEnvelope(cmdArgs);
      }

      case 'sfdt_drift': {
        const cmdArgs = ['drift', '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        if (args.direction) cmdArgs.push('--direction', args.direction);

        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_coverage': {
        const cmdArgs = ['coverage', '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_scan': {
        const cmdArgs = ['scan', '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_field_impact': {
        const cmdArgs = ['field', 'impact', args.field, '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        if (args.links) cmdArgs.push('--links');
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_field_usage': {
        const cmdArgs = ['field', 'usage', args.object, '--json'];
        if (args.offline) cmdArgs.push('--offline');
        if (args.population) cmdArgs.push('--population');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_events_list': {
        const cmdArgs = ['events', 'list', '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_events_tail': {
        const cmdArgs = ['events', 'tail', args.channel, '--json'];
        if (args.replay) cmdArgs.push('--replay', String(args.replay));
        if (args.timeoutSeconds) cmdArgs.push('--timeout', String(args.timeoutSeconds));
        if (args.max) cmdArgs.push('--max', String(args.max));
        for (const [k, v] of Object.entries(args.expect ?? {})) {
          cmdArgs.push('--expect', `${k}=${v}`);
        }
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_events_publish': {
        // GUARD(test: test/command-policy.test.js::refuses without confirmExecution, and runs nothing): nothing else enforces the confirmation; the SDK does not validate inputs
        if (!args.confirmExecution) {
          throw new Error('Publishing an event fires every real subscriber — flows, triggers, and any external system on the channel. Pass confirmExecution: true to proceed.');
        }
        const cmdArgs = ['events', 'publish', args.event, '--json', '--yes'];
        if (await this.#confirmed()) cmdArgs.push('--production');
        for (const [k, v] of Object.entries(args.fields ?? {})) {
          cmdArgs.push('--field', `${k}=${v}`);
        }
        if (args.dryRun) cmdArgs.push('--dry-run');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_packages_list': {
        const cmdArgs = ['packages', 'list', '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_packages_compare': {
        const cmdArgs = ['packages', 'compare', '--source', args.source, '--json'];
        if (args.target) cmdArgs.push('--target', args.target);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_packages_note': {
        // GUARD(test: test/command-policy.test.js::refuses without confirmExecution, and runs nothing): nothing else enforces the confirmation; this writes a committed file
        if (!args.confirmExecution) {
          throw new Error('Annotating a package writes .sfdt/packages.json, a committed repo file. Pass confirmExecution: true to proceed.');
        }
        const cmdArgs = ['packages', 'note', args.namespace, '--json'];
        if (args.url !== undefined) cmdArgs.push('--url', args.url);
        if (args.latest !== undefined) cmdArgs.push('--latest', args.latest);
        if (args.owner !== undefined) cmdArgs.push('--owner', args.owner);
        if (args.notes !== undefined) cmdArgs.push('--notes', args.notes);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_permissions_matrix': {
        const cmdArgs = ['permissions', 'matrix', args.object, '--json'];
        if (args.user) cmdArgs.push('--user', args.user);
        if (args.offline) cmdArgs.push('--offline');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_permissions_drift': {
        const cmdArgs = ['permissions', 'drift', args.object, '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_automation_list': {
        const cmdArgs = ['automation', 'list', '--json'];
        if (args.type) cmdArgs.push('--type', args.type);
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_automation_set': {
        if (!args.confirmExecution) {
          throw new Error('Toggling automation changes how the org behaves for every user. Pass confirmExecution: true to proceed.');
        }
        const cmdArgs = ['automation', args.enable ? 'enable' : 'disable', args.type, args.name, '--json', '--yes'];
        if (args.dryRun) cmdArgs.push('--dry-run');
        if (await this.#confirmed()) cmdArgs.push('--production');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_permissions_grant': {
        if (!args.confirmExecution) {
          throw new Error('Changing field permissions alters who can see org data. Pass confirmExecution: true to proceed.');
        }
        const verb = args.level === 'none' ? 'revoke' : 'grant';
        const fields = validateFieldNames(args.fields);
        const cmdArgs = ['permissions', verb, '--parent', args.parent, '--json', '--yes'];
        if (verb === 'grant') cmdArgs.push('--level', args.level);
        if (args.dryRun) cmdArgs.push('--dry-run');
        if (await this.#confirmed()) cmdArgs.push('--production');
        if (args.org) cmdArgs.push('--org', args.org);
        // GUARD(test: test/lib/mcp-server.test.js::passes valid fields AFTER a `--` terminator so nothing later can be read as an): a field name that starts with a dash would be read as an option
        cmdArgs.push('--', ...fields);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_permissions_assign': {
        if (!args.confirmExecution) {
          throw new Error('Assigning a permission set alters who can see org data. Pass confirmExecution: true to proceed.');
        }
        const cmdArgs = ['permissions', 'assign', '--json', '--yes', '--parent', String(args.parent), '--user', String(args.user)];
        if (args.dryRun) cmdArgs.push('--dry-run');
        if (await this.#confirmed()) cmdArgs.push('--production');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_permissions_fix': {
        if (!args.confirmExecution) {
          throw new Error('Applying source permissions alters who can see org data. Pass confirmExecution: true to proceed.');
        }
        const cmdArgs = ['permissions', 'fix', args.object, '--json', '--yes'];
        if (args.dryRun) cmdArgs.push('--dry-run');
        if (await this.#confirmed()) cmdArgs.push('--production');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_ledger_list': {
        const cmdArgs = ['ledger', 'list', '--json'];
        if (args.limit) cmdArgs.push('--limit', String(args.limit));
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_ledger_undo': {
        if (!args.confirmExecution) {
          throw new Error('Undoing a change writes to the org. Pass confirmExecution: true to proceed.');
        }
        // GUARD(test: test/lib/mcp-hardening.test.js::a confirmed sfdt_ledger_undo passes --yes, without which the CLI refuses): with --json the CLI refuses to run without --yes
        const cmdArgs = ['ledger', 'undo', args.id, '--json', '--yes'];
        if (await this.#confirmed()) cmdArgs.push('--production');
        return this.#runJson(name, cmdArgs);
      }
      case 'sfdt_dependencies': {
        const cmdArgs = ['dependencies', args.name, '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_flow_scan': {
        const cmdArgs = ['flow', 'scan', '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_release': {
        if (!args.confirmExecution) {
          throw new Error('Building a release writes release artifacts to the repo. Pass confirmExecution: true to proceed.');
        }
        const cliArgs = ['release'];
        if (args.version) cliArgs.push(String(args.version));
        if (args.package) cliArgs.push('--package', args.package);
        if (args.name) cliArgs.push('--name', args.name);
        // GUARD(test: test/lib/mcp-hardening.test.js::U159: %s returns the whole CLI envelope): a commit and a tag are made only when the call asks
        if (args.tag && !args.commit) {
          throw new Error('tag: true needs commit: true, because the tag names the release commit.');
        }
        cliArgs.push('--json', args.commit ? '--yes' : '--no-commit');
        if (args.commit && !args.tag) cliArgs.push('--no-tag');
        return this.#runEnvelope(cliArgs);
      }

      case 'sfdt_scratch_create': {
        if (!args.confirmExecution) {
          throw new Error('Creating a scratch org consumes a DevHub allocation. Pass confirmExecution: true to proceed.');
        }
        const cliArgs = ['scratch', 'create', '--json'];
        if (args.alias) cliArgs.push('--alias', args.alias);
        if (args.days != null) cliArgs.push('--days', String(args.days));
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_scratch_delete': {
        if (!args.confirmExecution) {
          throw new Error('Deleting a scratch org is destructive. Pass confirmExecution: true to proceed.');
        }
        const cliArgs = ['scratch', 'delete', args.target, '--yes', '--json'];
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_scratch_pool_status': {
        return this.#runJson(name, ['scratch', 'pool', 'status', '--json']);
      }

      case 'sfdt_scratch_pool': {
        if (args.action !== 'fill') {
          throw new Error('sfdt_scratch_pool only fills the pool (action: "fill"). Use sfdt_scratch_pool_status to look at it. Nothing was run.');
        }
        if (!args.confirmExecution) {
          throw new Error('Filling the scratch pool creates scratch orgs. Pass confirmExecution: true to proceed.');
        }
        const cliArgs = ['scratch', 'pool', 'fill', '--json'];
        if (args.size != null) cliArgs.push('--size', String(args.size));
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_record_get': {
        const cliArgs = ['record', 'get', args.id, '--json'];
        if (args.sobject) cliArgs.push('--sobject', args.sobject);
        if (args.org) cliArgs.push('--org', args.org);
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_record_edit': {
        if (!args.confirmExecution) {
          throw new Error('Editing a record writes to the org. Pass confirmExecution: true to proceed.');
        }
        const cliArgs = ['record', 'edit', args.id, '--json'];
        for (const [field, value] of Object.entries(args.fields ?? {})) {
          cliArgs.push('--set', `${field}=${value}`);
        }
        if (args.sobject) cliArgs.push('--sobject', args.sobject);
        if (args.org) cliArgs.push('--org', args.org);
        if (args.dryRun) cliArgs.push('--dry-run');
        if (args.skipAssignmentRules) cliArgs.push('--skip-assignment-rules');
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_record_clone': {
        if (!args.confirmExecution) {
          throw new Error('Cloning a record creates one in the org. Pass confirmExecution: true to proceed.');
        }
        const cliArgs = ['record', 'clone', args.id, '--json'];
        for (const [field, value] of Object.entries(args.fields ?? {})) {
          cliArgs.push('--set', `${field}=${value}`);
        }
        if (args.sobject) cliArgs.push('--sobject', args.sobject);
        if (args.org) cliArgs.push('--org', args.org);
        if (args.dryRun) cliArgs.push('--dry-run');
        if (args.skipAssignmentRules) cliArgs.push('--skip-assignment-rules');
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_data_export': {
        // GUARD(test: test/lib/mcp-server.test.js::rejects a traversing data-set name for): the set name becomes a path and an argument
        assertSetName(args.set);
        const cliArgs = ['data', 'export', args.set, '--json'];
        if (args.org) cliArgs.push('--org', args.org);
        if (args.wait != null) cliArgs.push('--wait', String(args.wait));
        const exported = await this.#runJson(name, cliArgs);
        // GUARD(test: test/lib/mcp-org-tools.test.js::U127: an export that did not finish in time is a tool error that names the job): the tool changes no org, so a failed run of it would otherwise come back as a success
        return exported instanceof ToolOutcome && exported.payload?.errorCount > 0 ? new ToolOutcome(exported.payload, true) : exported;
      }

      case 'sfdt_data_import': {
        if (!args.confirmExecution) {
          throw new Error('Importing a data set writes records to the org. Pass confirmExecution: true to proceed.');
        }
        // GUARD(test: test/lib/mcp-server.test.js::still refuses a set name that is a path or a flag): the set name becomes a path and an argument
        assertSetName(args.set);
        const cliArgs = ['data', 'import', args.set, '--json'];
        if (args.org) cliArgs.push('--org', args.org);
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_data_load': {
        if (!args.confirmExecution) {
          throw new Error('Loading a data set writes records to the org. Pass confirmExecution: true to proceed.');
        }
        // GUARD(test: test/lib/mcp-server.test.js::still refuses a set name that is a path or a flag): the set name becomes a path and an argument; --yes repeats the confirmation
        assertSetName(args.set);
        const cliArgs = ['data', 'load', args.set, '--json', '--yes'];
        if (await this.#confirmed()) cliArgs.push('--production');
        if (args.org) cliArgs.push('--org', args.org);
        if (args.wait != null) cliArgs.push('--wait', String(args.wait));
        if (args.async) cliArgs.push('--async');
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_data_delete': {
        if (!args.confirmExecution) {
          throw new Error('Deleting a data set is destructive. Pass confirmExecution: true to proceed.');
        }
        // GUARD(test: test/lib/mcp-server.test.js::still refuses a set name that is a path or a flag): the set name becomes a path and an argument
        assertSetName(args.set);
        const cliArgs = ['data', 'delete', args.set, '--yes', '--json'];
        if (await this.#confirmed()) cliArgs.push('--production');
        if (args.org) cliArgs.push('--org', args.org);
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_apex_logs': {
        const cliArgs = args.logId
          ? ['apex', 'logs', 'get', args.logId, '--json']
          : ['apex', 'logs', 'list', '--json'];
        if (!args.logId && args.limit != null) cliArgs.push('--limit', String(args.limit));
        if (args.org) cliArgs.push('--org', args.org);
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_apex_trace_list': {
        const cliArgs = ['apex', 'trace', 'list', '--json'];
        if (args.org) cliArgs.push('--org', args.org);
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_apex_trace': {
        const { action } = args;
        if (action !== 'start' && action !== 'stop') {
          throw new Error('sfdt_apex_trace starts or stops trace flags (action: "start" or "stop"). Use sfdt_apex_trace_list to list them. Nothing was run.');
        }
        if (!args.confirmExecution) {
          throw new Error('Starting or stopping a trace flag writes to the org. Pass confirmExecution: true to proceed.');
        }
        const cliArgs = ['apex', 'trace', action, '--json'];
        if (args.org) cliArgs.push('--org', args.org);
        if (args.user) cliArgs.push('--user', args.user);
        if (args.class) cliArgs.push('--class', args.class);
        if (args.trigger) cliArgs.push('--trigger', args.trigger);
        if (action === 'start' && args.duration != null) cliArgs.push('--duration', String(args.duration));
        if (action === 'start' && args.debugLevel) cliArgs.push('--level', args.debugLevel);
        if (action === 'stop' && args.all) cliArgs.push('--all');
        return this.#runJson(name, cliArgs);
      }

      case 'sfdt_apex_run': {
        if (!args.confirmExecution) {
          throw new Error('Anonymous Apex executes code in the org. Pass confirmExecution: true to proceed.');
        }
        if (!args.file && !args.apexCode) {
          throw new Error('Provide "file" (a path in the project) or "apexCode" (inline Apex).');
        }
        const categoryLevels = Array.isArray(args.categoryLevels) ? args.categoryLevels : [];
        if (args.debugLevel && categoryLevels.length > 0) {
          throw new Error('Pass debugLevel or categoryLevels, not both. Nothing was run.');
        }
        // GUARD(test: test/lib/mcp-server.test.js::rejects an absolute file for sfdt_apex_run despite confirmExecution): sf opens the file itself, so a symlink must be refused before
        let apexFile = args.file ? await resolveForExternalRead(projectRoot, args.file, 'file') : null;
        let tmpDir = null;
        if (!apexFile) {
          tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-mcp-apex-'));
          apexFile = path.join(tmpDir, 'anonymous.apex');
          await fs.writeFile(apexFile, args.apexCode);
        }
        try {
          const cliArgs = ['apex', 'run', '--file', apexFile, '--json'];
          if (args.org) cliArgs.push('--org', args.org);
          if (args.debugLevel) cliArgs.push('--debug-level', args.debugLevel);
          for (const entry of categoryLevels) cliArgs.push('--category-level', entry);
          // GUARD(test: test/lib/mcp-hardening.test.js::U158, U159: the file with the code is there when the command runs, also after a): without await the file is deleted before sf reads it
          return await this.#runJson(name, cliArgs);
        } finally {
          if (tmpDir) await fs.remove(tmpDir).catch(() => {});
        }
      }

      case 'sfdt_test': {
        const cliArgs = ['test', '--json'];
        if (args.org) cliArgs.push('--org', args.org);
        if (Array.isArray(args.classNames) && args.classNames.length > 0) {
          cliArgs.push('--class-names', args.classNames.join(','));
        }
        return this.#runEnvelope(cliArgs);
      }

      case 'sfdt_history': {
        const cmdArgs = ['history', '--json'];
        if (args.type) cmdArgs.push('--type', args.type);
        if (args.limit != null) cmdArgs.push('--limit', String(args.limit));
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_soql_search': {
        const cmdArgs = ['soql', 'search'];
        if (args.term) cmdArgs.push(args.term);
        cmdArgs.push('--json');
        if (args.category) cmdArgs.push('--category', args.category);
        if (args.limit != null) cmdArgs.push('--limit', String(args.limit));
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_soql_describe': {
        const cmdArgs = ['soql', 'describe', args.sobject, '--json'];
        if (args.filter) cmdArgs.push('--filter', args.filter);
        if (args.tooling) cmdArgs.push('--tooling');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_soql_validate': {
        const cmdArgs = ['soql', 'validate', args.query, '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_soql_plan': {
        const cmdArgs = ['soql', 'plan', args.query, '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_soql_query': {
        const cmdArgs = ['soql', 'query', args.query, '--json'];
        if (args.limit != null) cmdArgs.push('--limit', String(args.limit));
        if (args.tooling) cmdArgs.push('--tooling');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_api_versions': {
        const cmdArgs = ['versions', '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        if (args.localOnly) cmdArgs.push('--local-only');
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_compare': {
        const cmdArgs = ['compare', '--source', args.source, '--target', args.target];
        const { exitCode, stdout, stderr } = await this.#runCliCommand(cmdArgs);

        const latestPath = path.join(logDir, 'compare-latest.json');
        if (exitCode === 0 && await fs.pathExists(latestPath)) {
          return await readOwnJson(latestPath);
        }
        return new ToolOutcome({ exitCode, stdout, stderr }, exitCode !== 0);
      }

      case 'sfdt_quality': {
        if (args.generateStubs) {
          throw new Error(
            'The generateStubs input of sfdt_quality was removed; nothing was run and no stubs were written. ' +
              'Use `sf template generate apex class` to create test classes, and sfdt_coverage to check coverage.',
          );
        }
        const cmdArgs = ['quality'];
        for (const selector of [args.ruleSelector ?? []].flat()) cmdArgs.push('--rule-selector', String(selector));
        if (args.severityThreshold !== undefined) cmdArgs.push('--severity-threshold', String(args.severityThreshold));
        if (args.fixPlan) cmdArgs.push('--fix-plan');
        if (args.apexGuru) cmdArgs.push('--apexguru');
        if (args.org) cmdArgs.push('--org', args.org);

        const { exitCode, stdout, stderr } = await this.#runCliCommand(cmdArgs);
        const latestPath = path.join(logDir, args.apexGuru ? 'apexguru-latest.json' : 'quality-latest.json');
        if (exitCode === 0 && await fs.pathExists(latestPath)) {
          const latest = await readOwnJson(latestPath);
          // GUARD(test: test/lib/mcp-server.test.js::returns the fix plan, which is only in the output of the CLI): the fix plan is only in the output
          return args.fixPlan ? { ...latest, output: stdout } : latest;
        }
        return new ToolOutcome({ exitCode, stdout, stderr }, exitCode !== 0);
      }

      case 'sfdt_org_list':
        return { orgs: await listOrgs({ cwd: projectRoot }) };

      case 'sfdt_retrieve': {
        if (!args.confirmExecution) {
          throw new Error('A retrieve overwrites local files. Pass confirmExecution: true to proceed.');
        }
        const cmdArgs = ['pull', '--json'];
        for (const item of args.metadata ?? []) cmdArgs.push('--metadata', String(item));
        if (args.manifest) cmdArgs.push('--manifest', await resolveForExternalRead(projectRoot, args.manifest, 'manifest'));
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runEnvelope(cmdArgs);
      }

      case 'sfdt_agent_test': {
        if (!args.confirmExecution) {
          throw new Error('An agent test runs the agent, and its actions can change the org. Pass confirmExecution: true to proceed.');
        }
        const cmdArgs = ['agent-test', '--json', '--spec', String(args.spec)];
        if (args.org) cmdArgs.push('--org', args.org);
        if (args.wait !== undefined) cmdArgs.push('--wait', String(args.wait));
        if (args.threshold !== undefined) cmdArgs.push('--threshold', String(args.threshold));
        return this.#runEnvelope(cmdArgs);
      }

      case 'sfdt_logs': {
        const type = args.type;
        if (type === 'preflight' || type === 'drift' || type === 'quality') {
          const fileMap = {
            preflight: 'preflight-latest.json',
            drift: 'drift-latest.json',
            quality: 'quality-latest.json',
          };
          const filePath = path.join(logDir, fileMap[type]);
          if (await fs.pathExists(filePath)) {
            return await readOwnJson(filePath);
          }
          return { error: `No latest log found for type: ${type}` };
        }

        const subDirMap = {
          deploy: 'deploy-results',
          rollback: 'rollback-results',
        };
        const archiveDir = path.join(logDir, subDirMap[type]);
        if (!(await fs.pathExists(archiveDir))) {
          return { error: `No log history found for type: ${type}` };
        }

        const files = (await fs.readdir(archiveDir))
          .filter((f) => f.endsWith('.json'))
          .sort();
        if (files.length === 0) {
          return { error: `No log files found in ${archiveDir}` };
        }

        const newestFile = files[files.length - 1];
        return await readOwnJson(path.join(archiveDir, newestFile));
      }

      case 'sfdt_manifest_from_git': {
        const cmdArgs = ['manifest', '--json'];
        if (args.base) cmdArgs.push('--base', args.base);
        if (args.head) cmdArgs.push('--head', args.head);
        if (args.package) cmdArgs.push('--package', args.package);
        if (args.name) cmdArgs.push('--name', args.name);
        return this.#runEnvelope(cmdArgs);
      }

      case 'sfdt_validate': {
        if (args.smart) return this.#runEnvelope(smartDeployArgs(args, { validate: true }));

        // GUARD(test: test/lib/mcp-validate.test.js::U002: a source directory or job id exported where the server runs cannot turn): exported values must not turn the validation into another deploy
        const env = {
          SFDT_NON_INTERACTIVE: 'true',
          SFDT_TARGET_ORG: args.targetOrg,
          SFDT_DRY_RUN: 'true',
          SFDT_DEPLOY_SOURCE_DIR: '',
          SFDT_VALIDATION_JOB_ID: '',
        };
        if (args.manifest) env.SFDT_MANIFEST_PATH = await resolveForExternalRead(projectRoot, args.manifest, 'manifest');
        if (args.testLevel) env.SFDT_TEST_LEVEL = args.testLevel;
        if (args.destructiveTiming) env.SFDT_DESTRUCTIVE_TIMING = args.destructiveTiming;
        if (Array.isArray(args.testClasses) && args.testClasses.length > 0) {
          env.SFDT_SPECIFIED_TESTS = args.testClasses.join(' ');
        }

        return this.#runEnvelope(['deploy', '--skip-preflight', '--json'], env);
      }

      case 'sfdt_deploy': {
        if (args.dryRun) {
          throw new Error('sfdt_deploy deploys; it no longer takes dryRun. Call sfdt_validate with the same arguments to validate only. Nothing was run.');
        }
        if (!args.confirmExecution) {
          throw new Error('A deployment is a potentially destructive action. Pass confirmExecution: true (or call sfdt_validate to validate only).');
        }

        const agentFlag = ['publishAgents', 'activateAgents'].find((flag) => args[flag] && !args.smart);
        if (agentFlag) throw new Error(`${agentFlag} needs smart: true. Nothing was run.`);
        if (args.smart) return this.#runEnvelope(smartDeployArgs(args));

        const env = {
          SFDT_NON_INTERACTIVE: 'true',
          SFDT_TARGET_ORG: args.targetOrg,
          SFDT_DRY_RUN: 'false',
          // GUARD(test: test/lib/mcp-hardening.test.js::U159: a quick deploy or deploy cannot be redirected by variables exported where): exported values must not redirect the deploy
          SFDT_DEPLOY_SOURCE_DIR: '',
          SFDT_VALIDATION_JOB_ID: '',
        };
        if (args.manifest) env.SFDT_MANIFEST_PATH = await resolveForExternalRead(projectRoot, args.manifest, 'manifest');
        if (args.testLevel) env.SFDT_TEST_LEVEL = args.testLevel;
        if (args.destructiveTiming) env.SFDT_DESTRUCTIVE_TIMING = args.destructiveTiming;
        if (Array.isArray(args.testClasses) && args.testClasses.length > 0) {
          env.SFDT_SPECIFIED_TESTS = args.testClasses.join(' ');
        }

        return this.#runEnvelope(['deploy', '--json'], env);
      }

      case 'sfdt_quick_deploy': {
        if (!args.confirmExecution) {
          throw new Error('Quick deploy is a release-modifying action. You must pass confirmExecution: true to acknowledge authorization.');
        }

        const env = {
          SFDT_NON_INTERACTIVE: 'true',
          SFDT_TARGET_ORG: args.targetOrg,
          SFDT_VALIDATION_JOB_ID: args.validationJobId,
          SFDT_DEPLOY_SOURCE_DIR: '',
          SFDT_DRY_RUN: 'false',
        };

        return this.#runEnvelope(['deploy', '--json'], env);
      }

      case 'sfdt_rollback': {
        if (!args.confirmExecution) {
          throw new Error('Redeploying the previous manifest changes the org. You must pass confirmExecution: true to acknowledge authorization.');
        }

        const cmdArgs = ['rollback', '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        if (args.manifest) cmdArgs.push('--manifest', args.manifest);
        // GUARD(test: test/lib/mcp-hardening.test.js::passes the agreed org to the CLI as its confirmation): the CLI asks for the org alias again
        if (await this.#confirmed()) cmdArgs.push('--confirm-org', args.org);
        else if (args.confirmOrg) cmdArgs.push('--confirm-org', args.confirmOrg);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_audit': {
        // GUARD(test: test/lib/mcp-server.test.js::sfdt_audit index:true runs audit all --index even when a single check is named): --index exists only on audit all
        const check = !args.index && args.check && args.check !== 'all' ? args.check : 'all';
        const cmdArgs = ['audit', check, '--json'];
        if (args.index === true) cmdArgs.push('--index');
        if (args.org) cmdArgs.push('--org', args.org);
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_monitor': {
        const check = args.check && args.check !== 'all' ? args.check : 'all';
        const cmdArgs = ['monitor', check, '--json'];
        if (args.org) cmdArgs.push('--org', args.org);
        if (check === 'all' && args.backup) cmdArgs.push('--backup');
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_notify': {
        if (!args.confirmExecution) {
          throw new Error('Sending a notification publishes an org snapshot to external channels (Slack/Teams/Google Chat/email/webhook). Pass confirmExecution: true.');
        }
        return this.#runJson(name, ['notify', 'snapshot', '--type', args.type ?? 'monitor', '--json']);
      }

      case 'sfdt_retrofit': {
        // GUARD(test: test/command-policy.test.js::refuses without confirmExecution, and runs nothing): retrofit commits to the checkout even without execute
        if (!args.confirmExecution) {
          throw new Error(
            args.execute
              ? 'A real retrofit deploy is potentially destructive. Pass confirmExecution: true (or omit execute for validate-only).'
              : 'Retrofit retrieves metadata over your checkout and commits the result, even without execute. Pass confirmExecution: true.',
          );
        }
        const cliArgs = ['retrofit', '--source', args.source, '--target', args.target, '--json'];
        if (args.metadata) cliArgs.push('--metadata', args.metadata);
        if (args.execute) cliArgs.push('--execute');
        if (args.includeDeletions) cliArgs.push('--include-deletions');
        return this.#runEnvelope(cliArgs);
      }

      case 'sfdt_pr_comment': {
        if (!args.confirmExecution) {
          throw new Error('Posting a PR comment publishes an org snapshot to the pull request under your identity or CI token. Pass confirmExecution: true.');
        }
        const cliArgs = ['pr', 'comment', '--type', args.type ?? 'monitor', '--json'];
        if (args.pr) cliArgs.push('--pr', String(args.pr));
        return this.#runEnvelope(cliArgs);
      }

      case 'sfdt_docs': {
        const cmdArgs = ['docs', 'generate', '--json'];
        if (args.ai) cmdArgs.push('--ai');
        return this.#runJson(name, cmdArgs);
      }

      case 'sfdt_get_parked_result': {
        return await getParkedResult(args.ref, config);
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  /**
   * Run an sfdt `--json` command and return its whole envelope
   * (`{ status, result, warnings }`, or `{ status, message, data, … }`). A
   * failure is marked as one. Output that is no envelope is a failure too, even
   * with exit code 0: nobody can say what it means, so the text is handed over.
   */
  async #runEnvelope(cliArgs, env) {
    const { exitCode, stdout, stderr } = await this.#runCliCommand(cliArgs, env);
    let envelope = null;
    try {
      envelope = JSON.parse(stdout);
    } catch {
    }
    if (!envelope || typeof envelope !== 'object' || !('status' in envelope)) {
      const status = exitCode || 1;
      return new ToolOutcome({
        status,
        name: 'UnreadableOutput',
        message: `The output of "sfdt ${cliArgs[0]}" (exit code ${exitCode}) could not be read as JSON. The text is in data.`,
        exitCode: status,
        warnings: [],
        data: { stdout, stderr },
      }, true);
    }
    return new ToolOutcome(envelope, envelope.status !== 0 || !('result' in envelope) || exitCode !== 0);
  }

  /**
   * Run an sfdt `--json` command and return only the `result` of its envelope, or
   * the whole envelope when it failed. A command that returned a result and still
   * ended with a non-zero code has findings (an audit check that fails, coverage
   * below the threshold): the result gets that `exitCode`, and it is marked as an
   * error only for a tool that writes, where it means the write did not succeed.
   */
  async #runJson(name, cliArgs) {
    const { exitCode, stdout, stderr } = await this.#runCliCommand(cliArgs);
    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return new ToolOutcome({
        message: `The output of "sfdt ${cliArgs.slice(0, 2).join(' ')}" (exit code ${exitCode}) could not be read as JSON.`,
        exitCode, stdout, stderr,
      }, true);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('result' in parsed)) {
      return new ToolOutcome(parsed, true);
    }
    const { result } = parsed;
    if (exitCode === 0) return result;
    const plain = result && typeof result === 'object' && !Array.isArray(result);
    return new ToolOutcome(plain ? { ...result, exitCode } : { result, exitCode }, !!TOOL_POLICY[name]?.mutating);
  }

  /**
   * Let a person agree to the org write of this call, when it is one and the org
   * is not a confirmed sandbox. True when that was needed and given. Asked once
   * per call.
   */
  async #confirmed() {
    return (await this.#call.getStore()?.confirm()) ?? false;
  }

  async #runCliCommand(args, envOverrides = {}) {
    // GUARD(test: test/lib/mcp-hardening.test.js::asks the person through the client, naming the org, and runs nothing before the): no org write may run before the person agreed
    await this.#confirmed();
    const { config, signal } = this.#call.getStore();
    assertNotCancelled(signal);
    const projectRoot = config._projectRoot;

    // GUARD(test: test/lib/mcp-start-e2e.test.js::is asked, and the deploy runs after the person typed the alias): output of the child on stdout would corrupt the MCP protocol
    const result = await execa('node', [ENTRYPOINT, ...args], {
      cwd: projectRoot,
      env: {
        ...process.env,
        SFDT_NON_INTERACTIVE: 'true',
        ...envOverrides,
      },
      reject: false,
    });

    return {
      exitCode: result.exitCode,
      stdout: (result.stdout ?? '').trim(),
      stderr: (result.stderr ?? '').trim(),
    };
  }
}
