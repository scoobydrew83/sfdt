import fs from 'node:fs/promises';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { execa } from './exec.js';
import { safeParse } from './org-query.js';

/**
 * Deploy advisories: the DeployNotification entries Salesforce returns with a
 * deploy or validation (`result.notifications` in `sf project deploy
 * start|validate|report --json`; type in @salesforce/source-deploy-retrieve:
 * `notifications?: DeployNotification | DeployNotification[]`, each
 * `{ messageCode, messageText }`). The CLI prints them as a "Notifications"
 * table; nothing gated on them. The one documented code is
 * ApexApiVersionRetirement (Apex saved at a retiring API version); other codes
 * are passed through as they come.
 *
 * `deployment.advisories.failOn` lists the codes that fail the smart deploy
 * and `sfdt preflight` ("*" = any). Empty (the default) gates nothing.
 *
 * A configured gate fails closed: when `failOn` lists something and the
 * deploy or validate result cannot be read (missing, not JSON, an sf error
 * envelope, or JSON that is not a deploy result), the gate fails with the
 * reason. "Read, no advisories" passes; "could not read" never does.
 *
 * The result is always the one of a named deploy job, never "the most recent":
 * the deploy cache behind `sf project deploy report --use-most-recent` is
 * global to the machine (plugin-deploy-retrieve 4.4.7, lib/utils/deployCache.js,
 * `isGlobal: true`; `resolveLatest` takes the newest job of any project or
 * org, and that job's own `target-org` wins over `--target-org`). The smart
 * deploy reads the id of the job it started from that run's own output
 * (src/lib/deploy-run.js) and saves what it read; a caller with no run of its own
 * (preflight) uses what the project last saved from an `sfdt deploy --smart`, for
 * the same org. With no job id the advisories are "could not be read".
 */

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

// GUARD(test: test/lib/deploy-advisories.test.js::G03: readDeployResult tells "read, no advisories" from "could not read"): every sf envelope has status, so it cannot mark a deploy result
const DEPLOY_RESULT_KEYS = ['notifications', 'done', 'success', 'numberComponentsTotal', 'numberComponentsDeployed', 'checkOnly', 'details'];
const looksLikeDeployResult = (o) => isObject(o) && DEPLOY_RESULT_KEYS.some((k) => k in o);

/** `[{ code, message }]` from deploy JSON: an envelope, its stdout, a bare result, or a failure envelope's `data`. */
export function extractAdvisories(input) {
  const parsed = typeof input === 'string' ? safeParse(input) : input;
  if (!parsed || typeof parsed !== 'object') return [];
  const holder = parsed.result ?? parsed.data ?? parsed;
  const raw = holder?.notifications;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .filter((n) => n && typeof n === 'object' && (n.messageCode || n.messageText))
    .map((n) => ({ code: String(n.messageCode ?? 'Unknown'), message: String(n.messageText ?? '') }));
}

/** The advisories whose code is in `failOn` ("*" matches any). */
export function blockingAdvisories(found, failOn) {
  const codes = Array.isArray(failOn) ? failOn : [];
  if (!codes.length) return [];
  const any = codes.includes('*');
  return (found ?? []).filter((a) => any || codes.includes(a.code));
}

/** Markdown block for a PR comment ('' when there is nothing to say). */
export function formatAdvisoriesMarkdown(found, { blocking = [], unread = false } = {}) {
  if (unread) return '**Salesforce advisories:** could not be read from `sf project deploy report`.';
  if (!found?.length) return '';
  const blocked = new Set(blocking.map((a) => a.code));
  const cell = (s) => String(s).replace(/\r?\n/g, ' ');
  return [
    '**Salesforce advisories:**',
    ...found.map((a) => `- \`${a.code}\`${blocked.has(a.code) ? ' (blocks: deployment.advisories.failOn)' : ''}: ${cell(a.message)}`),
  ].join('\n');
}

/** One line for a notification message ('' when there is nothing to say). */
export function formatAdvisoriesText(found, { unread = false } = {}) {
  if (unread) return 'Salesforce advisories could not be read.';
  if (!found?.length) return '';
  return `Salesforce advisories: ${found.map((a) => `${a.code} — ${String(a.message).replace(/\r?\n/g, ' ')}`).join('; ')}`;
}

/**
 * Read a deploy or validate result: `{ advisories, reason: null }` when it is
 * one (possibly with no advisories), `{ advisories: null, reason }` when it
 * cannot be read. Accepts an sf JSON envelope (or its stdout) whose `result`,
 * or a failure envelope's `data`, is a deploy result, or a bare deploy result.
 * A job that has not finished (`done: false`) is unread: its advisories are not
 * there yet.
 */
export function readDeployResult(input) {
  if (input == null || input === '') return { advisories: null, reason: 'empty' };
  const parsed = typeof input === 'string' ? safeParse(input) : input;
  if (parsed == null) return { advisories: null, reason: 'not JSON' };
  if (!isObject(parsed)) return { advisories: null, reason: 'not a deploy or validate result' };
  const holder = [parsed.result, parsed.data, parsed].find(looksLikeDeployResult);
  if (!holder) {
    const err = parsed.name || parsed.code;
    return {
      advisories: null,
      reason: err
        ? `sf error ${err}${parsed.message ? `: ${String(parsed.message).replace(/\s+/g, ' ').trim()}` : ''}`
        : 'not a deploy or validate result (no result object)',
    };
  }
  if (holder.done === false) {
    return { advisories: null, reason: `the deploy has not finished (status ${holder.status ?? 'unknown'})`, unfinished: true };
  }
  return { advisories: extractAdvisories(holder), reason: null };
}

// GUARD(test: test/lib/deploy-advisories.test.js::G03: with no job id nothing is fetched and the result is unread): sf takes only 15- or 18-character ids that start with 0Af
const JOB_ID = /^0Af[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/** True for a 15- or 18-character deploy job id (`0Af…`). */
export const isDeployJobId = (v) => typeof v === 'string' && JOB_ID.test(v);

// GUARD(test: test/lib/deploy-advisories.test.js::G03: a report of another job than the one asked for is not used): 15- and 18-character forms of one id must match
const sameJob = (a, b) =>
  isDeployJobId(a) && isDeployJobId(b) && (a.length === b.length ? a === b : a.slice(0, 15) === b.slice(0, 15));

/** The job id in `sf project deploy start --async --json` output (`result.id`), or null. */
export function deployJobIdFrom(input) {
  const parsed = typeof input === 'string' ? safeParse(input) : input;
  const id = isObject(parsed) ? parsed.result?.id : null;
  return isDeployJobId(id) ? id : null;
}

/**
 * The job id in the text `sf project deploy start|validate|resume` prints for
 * people: the first "Deploy ID: 0Af…" line (deployStages.js prints it as soon as
 * the job exists). The id must be followed by another character, so one cut off
 * at the end of a chunk is not taken for a whole one. Null when there is none.
 */
export function deployJobIdFromText(text) {
  const m = stripVTControlCharacters(String(text ?? '')).match(/Deploy ID:\s*(0Af[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?)(?=[^0-9A-Za-z])/);
  return m ? m[1] : null;
}

/**
 * The deploy or validate result of job `jobId` (`sf project deploy report
 * --job-id <id> --json`), read as `readDeployResult` does, and only when the
 * report is that job. Without a job id nothing is run and the result is
 * unread. Never throws.
 */
export async function fetchDeployResult(jobId, orgAlias) {
  if (!isDeployJobId(jobId)) {
    return { advisories: null, reason: 'no deploy job id to report on' };
  }
  try {
    const args = ['project', 'deploy', 'report', '--job-id', jobId];
    if (orgAlias) args.push('--target-org', orgAlias);
    args.push('--json');
    // GUARD(test: test/lib/deploy-advisories.test.js::G03: fetches the advisories of a named deploy job by --job-id, never): a failed deploy exits non-zero but still carries its result
    const res = await execa('sf', args, { reject: false });
    const parsed = safeParse(res?.stdout);
    const read = readDeployResult(parsed ?? res?.stdout);
    if (!read.advisories) return { ...read, reason: `sf project deploy report: ${read.reason}` };
    const got = [parsed.result, parsed.data, parsed].find(looksLikeDeployResult)?.id;
    if (!sameJob(got, jobId)) {
      return { advisories: null, reason: `sf project deploy report returned job ${got ?? '(no id)'}, not ${jobId}` };
    }
    return read;
  } catch (err) {
    return { advisories: null, reason: `sf project deploy report: ${String(err?.message ?? err).split('\n')[0]}` };
  }
}

/**
 * Advisories of job `jobId`: an array (possibly empty), or null when they
 * cannot be read (no job id included). For display only; a gate uses
 * `fetchDeployResult` and `evaluateAdvisoryGate`.
 */
export async function fetchDeployAdvisories(jobId, orgAlias) {
  return (await fetchDeployResult(jobId, orgAlias)).advisories;
}

const readDeploySnapshot = async (config) => (await import('./pr-summary.js')).readSummarySnapshot(config, 'deploy');

/**
 * What a smart deploy saves with its summary about the job it read advisories
 * from: `jobId`, `jobOrg`, and `jobAdvisories`, the read itself: `{ jobId, readAt,
 * complete, found }`, with a `reason` when it is not `complete`. The gated
 * preflight uses that instead of asking sf again: sf keeps the path of the
 * delta's destructiveChanges.xml in its deploy cache, and `report` opens the file
 * again (plugin-deploy-retrieve 4.4.7, report.js, unless the cached status is
 * Succeeded, which a validation never gets), after sfdt has removed it.
 *
 * A run that read its advisories (`read`, from `fetchDeployResult`) saves its own
 * job, or null when it got no id, so a gate never falls back to an older job after
 * a run whose job is unknown. A run that did not read them (`read` null) says
 * nothing about its job: it keeps the job on record, with what was read of it, so
 * the next gated preflight for that org still has one.
 */
export async function deployJobRecord(config, { read, jobId, org }) {
  if (read) {
    if (!isDeployJobId(jobId)) return { jobId: null, jobOrg: null };
    const complete = Array.isArray(read.advisories);
    return {
      jobId,
      jobOrg: org,
      jobAdvisories: {
        jobId,
        readAt: new Date().toISOString(),
        complete,
        ...(complete ? {} : { reason: read.reason }),
        found: complete ? read.advisories : [],
      },
    };
  }
  const prev = await readDeploySnapshot(config);
  if (!isDeployJobId(prev?.jobId)) return { jobId: null, jobOrg: null };
  return {
    jobId: prev.jobId,
    jobOrg: prev.jobOrg ?? prev.org ?? null,
    ...('jobAdvisories' in prev ? { jobAdvisories: prev.jobAdvisories } : {}),
  };
}

/**
 * The saved read of job `jobId` (`jobAdvisories`, see `deployJobRecord`), in the
 * shape of `readDeployResult` plus `readAt`. Anything but a complete, well-formed
 * read of that job is unread, never "no advisories".
 */
function readSavedAdvisories(saved, jobId) {
  const usable = isObject(saved) && sameJob(saved.jobId, jobId) && typeof saved.complete === 'boolean' &&
    typeof saved.readAt === 'string' && !Number.isNaN(Date.parse(saved.readAt)) &&
    Array.isArray(saved.found) && saved.found.every((a) => isObject(a) && typeof a.code === 'string' && typeof a.message === 'string');
  if (!usable) return { advisories: null, reason: `the advisories saved for job ${jobId} in the deploy summary are not usable` };
  if (!saved.complete) {
    return { advisories: null, reason: `the run of job ${jobId} did not read its advisories: ${saved.reason ?? 'no reason saved'}` };
  }
  return { advisories: saved.found, reason: null, readAt: saved.readAt };
}

/**
 * The job this project has on record for `org` (see `deployJobRecord`):
 * `{ jobId }`, with `read` when the run saved its advisories (a summary from
 * before they were saved has none), or `{ jobId: null, reason }` when there is
 * no job or it was for another org (compared as written: an alias and its
 * username differ). Never the machine's latest job.
 */
export async function savedDeployJob(config, org) {
  const snap = await readDeploySnapshot(config);
  if (!snap) return { jobId: null, reason: 'no deploy or validation by sfdt deploy --smart is on record for this project' };
  if (!isDeployJobId(snap.jobId)) return { jobId: null, reason: 'the last sfdt deploy --smart run saved no job id' };
  // GUARD(test: test/lib/deploy-advisories.test.js::G03: reads the job this project's last sfdt deploy saved, for the same org, by): a snapshot without jobOrg is from the run org
  const jobOrg = snap.jobOrg ?? snap.org;
  if (!org || jobOrg !== org) {
    return { jobId: null, reason: `the job sfdt deploy --smart saved was for "${jobOrg ?? 'no org'}", not "${org ?? 'no org'}"` };
  }
  return { jobId: snap.jobId, ...('jobAdvisories' in snap ? { read: readSavedAdvisories(snap.jobAdvisories, snap.jobId) } : {}) };
}

/**
 * How to follow a job sf stopped waiting for, or null when it did not.
 *
 * With a deletion in the delta neither `report` nor `resume` works once the run
 * has ended: both build the component set from the deploy cache, which names the
 * destructiveChanges.xml sfdt removed (report.js, resume.js, utils/deploy.js
 * `buildComponentSet`). `resume` is for deploys only (see deploy-run.js). And sf's
 * `--json` error for a wait that ran out has no job id in it.
 */
export function followJobAdvice({ jobId, unfinished, message, validation, deletions }) {
  const inSetup = "Follow it in the org's Setup, under Deployment Status";
  const kind = validation ? 'validation' : 'deploy';
  if (!jobId) {
    return /\b(?:client|command) has timed out\b/i.test(message ?? '')
      ? `sf stopped waiting before the ${kind} ended, and its JSON has no job id. ${inSetup}.`
      : null;
  }
  if (!unfinished) return null;
  const still = `Job ${jobId} has not finished in the org.`;
  if (deletions) return `${still} ${inSetup} (sf project deploy report and resume cannot read a job whose delta deletes components after this run ends).`;
  return `${still} Follow it with: sf project deploy ${validation ? 'report' : 'resume'} --job-id ${jobId}`;
}

const PREFLIGHT_HINT =
  'run a validation of your changes with sfdt for this org and let it finish (sfdt deploy --smart --dry-run; it saves the advisories it reads), or pass --deploy-result <file> (from sf project deploy validate --json)';

/**
 * Apply `failOn` to a read (`readDeployResult` / `fetchDeployResult`).
 * `failed` when a listed advisory is present, or when `failOn` lists
 * something and the result could not be read. With `failOn` empty an unread
 * result only carries a warning `message`.
 *
 * @returns {{ readable: boolean, advisories: object[], blocking: object[], failed: boolean, message: string|null }}
 */
export function evaluateAdvisoryGate(read, failOn, { source, hint } = {}) {
  const codes = Array.isArray(failOn) ? failOn : [];
  const readable = Array.isArray(read?.advisories);
  const advisories = readable ? read.advisories : [];
  const from = source ? `${source}: ` : '';
  if (!readable) {
    const why = `${from}${read?.reason ?? 'no result'}`;
    return codes.length
      ? {
          readable, advisories, blocking: [], failed: true,
          message: `Advisory gate: could not read a deploy or validate result (${why}). deployment.advisories.failOn is set, so this fails${hint ? ` — ${hint}` : ''}.`,
        }
      : { readable, advisories, blocking: [], failed: false, message: `Could not read Salesforce advisories (${why}).` };
  }
  const blocking = blockingAdvisories(advisories, codes);
  return {
    readable, advisories, blocking, failed: blocking.length > 0,
    message: blocking.length
      ? `Salesforce advisories blocked by deployment.advisories.failOn: ${blocking.map((a) => `${a.code} — ${a.message}`).join('; ')}`
      : null,
  };
}

/**
 * The outcome of a smart deploy or validation with its advisory gate. `ok`
 * agrees with the exit status: false when Salesforce rejected the run or the
 * gate failed. `salesforceOk` says whether Salesforce completed the run, so a
 * reader can tell "rejected" from "completed, gate failed" (on a real deploy
 * the metadata is then in the org). `advisoryGate` is null unless the gate
 * failed.
 *
 * @param {boolean} salesforceOk
 * @param {ReturnType<typeof evaluateAdvisoryGate>|null} gate
 */
export function deployOutcome(salesforceOk, gate) {
  const advisoryGate = gate?.failed
    ? { failed: true, unread: !gate.readable, blocking: (gate.blocking ?? []).map((a) => a.code) }
    : null;
  return { ok: !!salesforceOk && !advisoryGate, salesforceOk: !!salesforceOk, advisoryGate };
}

/** Why a failed gate failed, for a sentence ('' when it did not fail). */
export function advisoryGateReason(advisoryGate) {
  if (!advisoryGate?.failed) return '';
  return advisoryGate.unread
    ? 'the deploy report could not be read'
    : `blocking advisories ${advisoryGate.blocking.join(', ')}`;
}

/** One sentence for a notification about a failed gate ('' when it did not fail). */
export function formatGateFailureText({ salesforceOk, advisoryGate }, { validation = false } = {}) {
  if (!advisoryGate?.failed) return '';
  const why = advisoryGateReason(advisoryGate);
  if (!salesforceOk) return `The advisory gate (deployment.advisories.failOn) also failed: ${why}.`;
  const done = validation
    ? 'Salesforce completed the validation (no changes applied)'
    : 'Salesforce completed the deploy and the metadata is in the org';
  return `${done}, but the advisory gate (deployment.advisories.failOn) failed: ${why}.`;
}

/**
 * The preflight gate. Reads advisories from `file` (saved deploy/validate
 * JSON) or, without one, what `sfdt deploy --smart` saved for the default org
 * (`savedDeployJob`), only when `deployment.advisories.failOn` lists something;
 * a result it cannot read, or no saved job, fails the gate. sf is asked only for
 * a saved job whose summary has no advisories in it (an older one).
 *
 * @returns {Promise<{ checked: boolean, found: boolean, advisories: object[], blocking: object[], failed: boolean, message: string|null, warning: string|null }>}
 */
export async function checkDeployAdvisories(config, { file, readFile } = {}) {
  const failOn = config?.deployment?.advisories?.failOn ?? [];
  if (!Array.isArray(failOn) || !failOn.length) {
    return {
      checked: false, found: false, advisories: [], blocking: [], failed: false, message: null,
      warning: file ? `--deploy-result ${file} not read: deployment.advisories.failOn is empty, so there is no advisory gate.` : null,
    };
  }
  let read;
  let source;
  let savedRead = '';
  if (file) {
    source = file;
    const reader = readFile ?? ((f) => fs.readFile(f, 'utf8'));
    try {
      read = readDeployResult(await reader(path.resolve(config?._projectRoot ?? process.cwd(), file)));
    } catch (err) {
      read = { advisories: null, reason: err?.code === 'ENOENT' ? 'file not found' : String(err?.message ?? err) };
    }
  } else {
    const org = config?.defaultOrg;
    const saved = await savedDeployJob(config, org);
    read = saved.read ?? (saved.jobId ? await fetchDeployResult(saved.jobId, org) : { advisories: null, reason: saved.reason });
    if (read.readAt) savedRead = ` (job ${saved.jobId}, read ${read.readAt})`;
  }
  const gate = evaluateAdvisoryGate(read, failOn, { source, hint: PREFLIGHT_HINT });
  return {
    checked: true,
    found: gate.readable,
    advisories: gate.advisories,
    blocking: gate.blocking,
    failed: gate.failed,
    message: gate.message && `${gate.message}${savedRead}`,
    warning: null,
  };
}
