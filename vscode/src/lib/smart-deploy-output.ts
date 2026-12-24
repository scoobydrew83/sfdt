/**
 * Read `sfdt deploy --smart --dry-run --json`, decide what "Deploy now" does
 * after it, and build the Quick Deploy terminal command.
 *
 * The CLI computes everything (delta, test level, production flag, validation
 * job id, whether the job can be quick-deployed) and prints it as one sf-style
 * envelope on stdout; this module only reads it (thin-UI rule). Progress lines
 * go to stderr and are never parsed.
 *
 * Deliberately free of any `vscode` import so it can be unit-tested under
 * vitest against the CLI's envelope (test/fixtures/sfdt-deploy-smart-json).
 */

import { parseEnvelope } from './run-json.js';
import { shellQuote } from './terminal.js';

/** Remove ANSI escape sequences (colors survive capture when forced). */
export function stripAnsi(text: string): string {
  return text.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '');
}

/** The preview run: validate the smart delta and print the outcome as JSON. */
export const SMART_DEPLOY_PREVIEW_ARGS = ['deploy', '--smart', '--dry-run', '--json'];

/** One `sfdt deploy --smart --dry-run --json` outcome. */
export interface SmartDeploySummary {
  /** Target org alias, as the CLI resolved it. */
  org?: string;
  /** Base git ref of the delta. */
  base?: string;
  /** Head git ref of the delta. */
  head?: string;
  /** True when the CLI treated the org as production. */
  production: boolean;
  /** True when the run was a validation (check-only). */
  validation: boolean;
  /** Additive component count; null when the run stopped before the delta. */
  addCount: number | null;
  /** Destructive component count; null when the run stopped before the delta. */
  delCount: number | null;
  /** Components skipped by package-no-overwrite.xml. */
  overwriteProtected: number;
  /** Changed files the CLI could not map to a metadata type. */
  unmappedCount: number;
  /**
   * Removed components the CLI kept out of the destructive manifest because
   * the source may still hold them: one line each, `Type:Member: reason`.
   */
  notDeleted: string[];
  /** Chosen test level (e.g. RunLocalTests, RunSpecifiedTests). */
  testLevel?: string;
  /** Specified test classes when testLevel is RunSpecifiedTests. */
  tests: string[];
  /** The CLI's stated reason for the test level. */
  testReason?: string;
  /** True when the CLI found no metadata changes between the refs. */
  noChanges: boolean;
  /** True when the validation passed. */
  succeeded: boolean;
  /** True when the run failed (validation, preflight, or setup). */
  failed: boolean;
  /** The failure reason the CLI reported. */
  failureDetail?: string;
  /** The validation job id (0Af…) from sf's JSON result. */
  jobId?: string;
  /** True when the CLI says this job can be promoted with `sf project deploy quick`. */
  quickDeployEligible: boolean;
  /**
   * What sf reported, as the CLI prints it for a human run: component failures
   * with line:column, test failures with stack traces, coverage warnings, the
   * test summary, sf's warnings and suggestions, the deploy URL.
   */
  report: string[];
}

export type SmartDeployRead =
  | { kind: 'summary'; summary: SmartDeploySummary }
  /** An error envelope that carries no outcome (no config, an unknown option). */
  | { kind: 'error'; message: string }
  /** No envelope on stdout: a CLI without `deploy --smart --json`. */
  | { kind: 'none' };

type Outcome = Record<string, unknown>;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function isOutcome(v: unknown): v is Outcome {
  return !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Outcome).ok === 'boolean';
}

/**
 * Read the envelope `sfdt deploy --smart --dry-run --json` printed: the outcome
 * is `result` on success and `data` on an error envelope.
 */
export function readSmartDeployJson(stdout: string): SmartDeployRead {
  const envelope = parseEnvelope(stdout ?? '');
  if (!envelope) return { kind: 'none' };
  const outcome = envelope.status === 0 ? envelope.result : envelope.data;
  if (!isOutcome(outcome)) {
    return { kind: 'error', message: envelope.message || `sfdt exited with status ${envelope.status}` };
  }
  const ok = outcome.ok === true && envelope.status === 0;
  const quick = outcome.quickDeploy as Outcome | undefined;
  return {
    kind: 'summary',
    summary: {
      org: str(outcome.org),
      base: str(outcome.base),
      head: str(outcome.head),
      production: outcome.production === true,
      validation: outcome.validation === true,
      addCount: num(outcome.addCount),
      delCount: num(outcome.delCount),
      overwriteProtected: num(outcome.overwriteProtected) ?? 0,
      unmappedCount: num(outcome.unmapped) ?? 0,
      notDeleted: Array.isArray(outcome.notDeleted)
        ? outcome.notDeleted.flatMap((d) => {
            const held = d && typeof d === 'object' ? (d as Outcome) : {};
            const type = str(held.type);
            const member = str(held.member);
            return type && member ? [`${type}:${member}: ${str(held.reason) ?? 'no reason given'}`] : [];
          })
        : [],
      testLevel: str(outcome.testLevel),
      tests: Array.isArray(outcome.tests) ? outcome.tests.filter((t): t is string => typeof t === 'string') : [],
      testReason: str(outcome.testReason),
      noChanges: outcome.noChanges === true,
      succeeded: ok,
      failed: !ok,
      failureDetail: ok ? undefined : str(outcome.failure) ?? str(envelope.message),
      jobId: str(outcome.jobId),
      quickDeployEligible: quick?.eligible === true,
      report: Array.isArray(outcome.report)
        ? outcome.report
            .map((l) => (l && typeof l === 'object' ? (l as Outcome).text : undefined))
            .filter((t): t is string => typeof t === 'string')
        : [],
    },
  };
}

/** Human-readable lines describing a summary (for pickers/dialogs). */
export function summaryLines(summary: SmartDeploySummary): string[] {
  const lines: string[] = [];
  if (summary.org) lines.push(`Org: ${summary.org}${summary.production ? '  ⚠ PRODUCTION' : ''}`);
  if (summary.base && summary.head) lines.push(`Delta range: ${summary.base}...${summary.head}`);
  const notDeleted = (summary.notDeleted ?? []).map((line) => `Removed, not deleted: ${line}`);
  if (summary.noChanges) {
    lines.push('No metadata changes detected — nothing to deploy.');
    return [...lines, ...notDeleted];
  }
  if (summary.addCount !== null && summary.delCount !== null) {
    lines.push(`Delta: ${summary.addCount} additive, ${summary.delCount} destructive component(s)`);
  }
  if (summary.testLevel) {
    const tests = summary.tests.length ? ` (${summary.tests.join(', ')})` : '';
    lines.push(`Test level: ${summary.testLevel}${tests}${summary.testReason ? ` — ${summary.testReason}` : ''}`);
  }
  if (summary.overwriteProtected > 0) lines.push(`Overwrite-protected (skipped): ${summary.overwriteProtected} component(s)`);
  if (summary.unmappedCount > 0) lines.push(`Unmapped changed files (skipped): ${summary.unmappedCount}`);
  lines.push(...notDeleted);
  if (summary.jobId) lines.push(`Validation job: ${summary.jobId}`);
  if (summary.failed) lines.push(`Validation failed${summary.failureDetail ? `: ${summary.failureDetail}` : ''}`);
  return lines;
}

/** What "Deploy now" does after a passed validation, with its confirmation text. */
export type DeployAction = {
  /** Modal warning text; it names the org, and the job id for a quick deploy. */
  message: string;
  detail: string;
  /** The only button that goes ahead. */
  confirmLabel: string;
  /** Picker description of the command that will run. */
  description: string;
} & (
  | { kind: 'quick'; jobId: string; org: string; command: string }
  | { kind: 'redeploy'; args: string[] }
);

/**
 * After a passed validation the CLI marked quick-deployable (production, tests
 * ran, a job id came back), promote that job with `sf project deploy quick
 * --job-id`; otherwise deploy the delta again with `sfdt deploy --smart`. Both
 * stay behind the same modal confirmation, with the production wording.
 */
export function deployActionFor(summary: SmartDeploySummary, fallbackOrg: string): DeployAction {
  const org = summary.org ?? fallbackOrg;
  const confirmLabel = summary.production ? 'Deploy to PRODUCTION' : 'Deploy';
  const jobId = summary.jobId;
  if (summary.quickDeployEligible && summary.org && jobId && isValidationJobId(jobId)) {
    const command = buildQuickDeployCommand({ org: summary.org, jobId });
    return {
      kind: 'quick',
      jobId,
      org: summary.org,
      command,
      confirmLabel,
      description: command,
      message: summary.production
        ? `⚠ PRODUCTION DEPLOY — this will deploy validation job ${jobId} to "${org}", which the validation flagged as a PRODUCTION org.`
        : `Deploy validation job ${jobId} to "${org}"?`,
      detail:
        'Promotes the job that just passed validation with `sf project deploy quick` in the integrated terminal. Its tests ran during the validation and are not run again. This immediately modifies the org.',
    };
  }
  return {
    kind: 'redeploy',
    args: ['deploy', '--smart'],
    confirmLabel,
    description: `sfdt deploy --smart → ${org}`,
    message: summary.production
      ? `⚠ PRODUCTION DEPLOY — this will deploy to "${org}", which the validation flagged as a PRODUCTION org.`
      : `Deploy the validated smart delta to "${org}"?`,
    detail: summary.production
      ? 'This immediately modifies a production Salesforce org. Local tests will run. Are you absolutely sure?'
      : 'Runs `sfdt deploy --smart` in the integrated terminal so you can watch the deployment stream.',
  };
}

/**
 * Validate a Salesforce deploy-request (validation job) ID: `0Af` prefix,
 * 15 or 18 alphanumeric characters total — the shape `sf project deploy
 * quick --job-id` accepts and the CLI's quick-deploy path expects.
 */
export function isValidationJobId(id: string): boolean {
  return /^0Af[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/.test(id);
}

export interface QuickDeployCommandOptions {
  /** Target org alias. */
  org?: string;
  /** The validated deploy request ID (0Af…). */
  jobId: string;
}

/**
 * Build the terminal command line for a Quick Deploy.
 *
 * This deliberately targets the sf CLI directly (`sf project deploy quick`)
 * instead of routing through the sfdt CLI's `deployment-assistant.sh`. That
 * script path cannot promote a smart-deploy validation job:
 *
 * - its quick-deploy confirmation `read` is NOT gated on
 *   `SFDT_NON_INTERACTIVE`, so under the script's `set -euo pipefail` a
 *   non-TTY stdin (EOF) aborts the run with exit 1 before the deploy starts;
 * - its non-interactive branch requires a version-named release manifest
 *   under `manifest/release/` (the smart validate's manifest lives in a temp
 *   dir the CLI deletes after the run), exiting 1 when none exists — and when
 *   an unrelated older release manifest does exist, a successful quick deploy
 *   would archive it as "deployed" and tag from its version.
 *
 * Quick Deploy is a single sf command with no sfdt-side computation, so
 * invoking sf directly (as the extension already does for `sf org list` /
 * `sf org display`) stays within the thin-UI rule without inheriting the
 * release-flow side effects. Plain argv (no env prefixes, no redirects) also
 * works in every shell, PowerShell/cmd included.
 */
export function buildQuickDeployCommand(options: QuickDeployCommandOptions): string {
  const { org, jobId } = options;
  const argv = ['sf', 'project', 'deploy', 'quick', '--job-id', jobId];
  if (org) argv.push('--target-org', org);
  return argv.map(shellQuote).join(' ');
}
