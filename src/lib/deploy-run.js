import { StringDecoder } from 'node:string_decoder';
import { execa } from './exec.js';
import { safeParse } from './org-query.js';
import { print } from './output.js';
import { resolveExitCode } from './exit-codes.js';
import { deployJobIdFrom, deployJobIdFromText } from './deploy-advisories.js';
import { readSfDeployJson, AI_DEPLOY_OUTPUT_MAX_CHARS } from './smart-deploy-result.js';
import { showControlCharsInOutput } from './control-chars.js';

/**
 * Run the `sf project deploy start|validate` of a smart deploy, and, when the
 * run's own job id is needed (to read its advisories), get that id without
 * taking the Salesforce CLI's output away. Behaviour below is from the sources
 * of @salesforce/plugin-deploy-retrieve 4.4.7 (sf 2.161.16).
 *
 * A real deploy: `start --async --json` returns `result.id` as soon as the job
 * is queued; `resume --job-id` then watches it with the terminal attached, so
 * the progress, tables, warnings and exit code are sf's own. resume waits as
 * long as start does (the 33 minutes start keeps in its deploy cache).
 *
 * A check-only run (`validate`, `start --dry-run`) runs with `--json`, always: its
 * job id and everything it reports come from that one document, and deploy.js
 * prints them. It is NOT resumed. resume.js runs the job with `'dry-run': false`,
 * which subscribes source tracking to it, and tracking does not look at
 * `checkOnly`: on an org with source tracking a validation that passes would mark
 * the validated files as deployed. When sf stops waiting (33 minutes), its JSON is
 * an error without the job id.
 *
 * A `--json` run of a real deploy asks sf for JSON as well, and starts no resume.
 */

const isCheckOnly = (args) => args.includes('validate') || args.includes('--dry-run');
const running = (args) => print.info(`Running: sf ${args.join(' ')}`);
const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);

// GUARD(test: test/lib/deploy-run.test.js::G03: of a very long output it keeps the end, with the result tables): sf prints the result tables last
const KEEP = 1_000_000;

/**
 * sf is given a pipe, not a terminal, when its output is also read. If sfdt
 * itself writes to a terminal, ask sf for the output it would otherwise only
 * give a terminal: progress as it happens (a pipe gets the final frame only,
 * unless `CI` is set, which prints it line by line), colour, and tables as wide
 * as the window. Written to a file or a pipe, sf's output is left alone.
 */
export function teeEnv(stdout = process.stdout, env = process.env) {
  if (!stdout.isTTY) return {};
  const depth = stdout.getColorDepth?.() ?? 1;
  const level = depth >= 24 ? 3 : depth >= 8 ? 2 : depth >= 4 ? 1 : 0;
  return {
    CI: 'true',
    OCLIF_TABLE_SKIP_CI_CHECK: 'true',
    ...(stdout.columns && !env.OCLIF_TABLE_COLUMN_OVERRIDE ? { OCLIF_TABLE_COLUMN_OVERRIDE: String(stdout.columns) } : {}),
    ...(level && env.NO_COLOR === undefined && env.FORCE_COLOR === undefined ? { FORCE_COLOR: String(level) } : {}),
  };
}

/** Run sf with its output shown as it arrives, and keep the text of it. */
async function runTee(args) {
  const text = { stdout: '', stderr: '' };
  const child = execa('sf', args, {
    stdin: 'inherit',
    stdout: ['inherit', 'pipe'],
    stderr: ['inherit', 'pipe'],
    buffer: false,
    env: teeEnv(),
  });
  for (const name of ['stdout', 'stderr']) {
    const decoder = new StringDecoder('utf8');
    child[name]?.on('data', (chunk) => {
      text[name] = (text[name] + (typeof chunk === 'string' ? chunk : decoder.write(chunk))).slice(-KEEP);
    });
  }
  let error = null;
  try {
    await child;
  } catch (err) {
    error = err;
  }
  return { ok: !error, error, ...text };
}

/**
 * Run sf with `--json` and read what it printed. Its stderr is passed on, and so
 * is a stdout that is not the JSON: both keep their lines and show any control
 * character in a visible form.
 */
async function runJson(args) {
  const cmd = [...args, '--json'];
  running(cmd);
  let res;
  let error = null;
  try {
    res = await execa('sf', cmd, {});
  } catch (err) {
    error = err;
    res = err;
  }
  const stdout = res?.stdout ?? '';
  const stderr = res?.stderr ?? '';
  if (stderr) process.stderr.write(showControlCharsInOutput(stderr).replace(/\n?$/, '\n'));
  const sf = readSfDeployJson(stdout);
  if (!sf && stdout) console.log(showControlCharsInOutput(stdout));
  return { ok: !error, error, jobId: sf?.jobId ?? null, stdout, stderr, sf, json: true, args: cmd };
}

/** What a `start --async --json` that started no job says: error, suggested actions, source conflicts. */
export function describeStartFailure(stdout) {
  const parsed = safeParse(stdout);
  const lines = [];
  if (parsed?.name || parsed?.message) lines.push(`${parsed.name ?? 'Error'}: ${parsed.message ?? ''}`.trim());
  for (const c of Array.isArray(parsed?.data) ? parsed.data : []) {
    if (c?.fullName) lines.push(`  ${[c.state, c.type, c.fullName, c.filePath].filter(Boolean).join('  ')}`);
  }
  for (const a of list(parsed?.actions)) lines.push(`  Try this: ${a}`);
  if (parsed?.name === 'SourceConflictError') {
    // GUARD(test: test/lib/deploy-run.test.js::G03: a conflict is described with both ways to resolve it, which sf leaves out): sf leaves this advice out of its JSON
    lines.push(
      'There are changes in the org that conflict with the local changes you are trying to deploy.',
      '  To overwrite the local changes, run "sf project retrieve start" with --ignore-conflicts.',
      '  To overwrite the remote changes, run "sf project deploy start" with --ignore-conflicts.',
    );
  }
  if (!lines.length && String(stdout ?? '').trim()) lines.push(String(stdout).trim());
  return lines;
}

async function runAsyncThenResume(args, { capture }) {
  const startArgs = [...args, '--async', '--json'];
  running(startArgs);
  let res;
  let error = null;
  try {
    res = await execa('sf', startArgs, { stdin: 'inherit', stdout: 'pipe', stderr: 'inherit' });
  } catch (err) {
    error = err;
    res = err;
  }
  const out = res?.stdout ?? '';
  for (const w of list(safeParse(out)?.warnings)) print.warning(showControlCharsInOutput(w));
  const jobId = deployJobIdFrom(out);
  if (error || !jobId) {
    const lines = describeStartFailure(error ? out : '').map(showControlCharsInOutput);
    if (!error) lines.push('sf printed no deploy job id, so the deploy cannot be followed. Check Deployment Status in the org\'s Setup before you deploy again.');
    lines.forEach((l) => print.error(l));
    return { ok: false, error: error ?? new Error('no deploy job id'), jobId, stdout: '', stderr: lines.join('\n') };
  }
  print.info(`Deploy ID: ${jobId}`);
  const resumeArgs = ['project', 'deploy', 'resume', '--job-id', jobId];
  running(resumeArgs);
  if (capture) return { ...(await runTee(resumeArgs)), jobId };
  try {
    await execa('sf', resumeArgs, { stdio: 'inherit' });
    return { ok: true, error: null, jobId, stdout: '', stderr: '' };
  } catch (err) {
    return { ok: false, error: err, jobId, stdout: '', stderr: '' };
  }
}

/**
 * @param {string[]} args - from `buildSmartDeployArgs`
 * @param {{ needJobId?: boolean, capture?: boolean, json?: boolean }} [opts] -
 *   `capture` keeps the text for `--ai-fix`; `json` asks sf for JSON (a check-only
 *   run always does). Otherwise, without `needJobId`, sf runs exactly as asked.
 * @returns {Promise<{ ok: boolean, error: Error|null, jobId: string|null, stdout: string, stderr: string, sf: ReturnType<typeof readSfDeployJson>, json: boolean, args: string[] }>}
 *   `sf` is what the JSON said (null without it); `args` is the argv of the run.
 */
export async function runDeploy(args, { needJobId = false, capture = false, json = false } = {}) {
  if (json || isCheckOnly(args)) return runJson(args);
  const printed = { sf: null, json: false, args };
  if (needJobId) return { ...(await runAsyncThenResume(args, { capture })), ...printed };
  running(args);
  let res;
  let error = null;
  try {
    res = await execa('sf', args, capture ? { all: true } : { stdio: 'inherit' });
  } catch (err) {
    error = err;
    res = err;
  }
  if (capture && res?.all) console.log(showControlCharsInOutput(res.all));
  const stdout = res?.stdout ?? '';
  return { ok: !error, error, jobId: deployJobIdFromText(`${stdout}\n`), all: res?.all, stdout, stderr: res?.stderr ?? '', ...printed };
}

/**
 * The exit code of a failed run. Text sf printed about a deploy (a test failure
 * that mentions INVALID_SESSION_ID, say) must not turn a rejected deploy into
 * "org unreachable" (3), so only execa's own one-line message is looked at. A
 * run that started no job also counts its error output where sfdt has it (with
 * `capture`, or sf's JSON), so a failed sign-in still exits 3 there.
 */
export function deployExitCode({ error, jobId, stdout, stderr, json = false }, { capture = false } = {}) {
  return resolveExitCode({
    name: error?.name,
    exitCode: error?.exitCode,
    message: error?.shortMessage ?? error?.message,
    stderr: jobId ? '' : json ? `${stderr}\n${stdout}` : capture ? stderr : '',
  });
}

/**
 * The text of a failed run that sf printed for people, cleaned, for the AI
 * prompts, which keep only its first part. From the first failure table on, then
 * the error output, then the progress above the table. Without a table it is what
 * sf printed as it stands, unless the prompt would cut it: then the error output
 * comes first. The message of the failed call only when sf printed nothing.
 */
export function deployFailureText({ all, stdout, stderr, error } = {}) {
  const text = showControlCharsInOutput(all || [stdout, stderr].filter(Boolean).join('\n') || error?.message);
  const out = showControlCharsInOutput(stdout || all).trim();
  const err = showControlCharsInOutput(stderr).trim();
  const at = out.search(/^.*\b(?:Component|Test) Failures \[\d/m);
  if (at < 0 && text.length <= AI_DEPLOY_OUTPUT_MAX_CHARS) return text;
  const parts = at >= 0 ? [out.slice(at), err, out.slice(0, at)] : [err, out];
  return parts.map((p) => p.trim()).filter(Boolean).join('\n\n') || text;
}
