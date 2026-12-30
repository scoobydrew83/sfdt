import path from 'path';
import fs from 'fs-extra';
import { loadConfig } from '../lib/config.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { postHostComment, PR_HOSTS } from '../lib/pr-comment.js';
import { SUMMARY_TYPES, assertFromARun, loadSummary, plainText } from '../lib/pr-summary.js';
import { buildSnapshotMessage, renderMarkdown } from '../lib/notifier-formatters.js';
import { maxStatus } from '../lib/check-status.js';
import { assertOwnFile } from '../lib/safe-path.js';

async function snapshotMarkdown(type, config) {
  const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');
  const snapPath = path.join(logDir, `${type}-latest.json`);
  if (!(await fs.pathExists(snapPath))) {
    throw new Error(`No ${type} snapshot at ${snapPath} — run "sfdt ${type} all" first.`);
  }
  assertOwnFile(snapPath);
  await assertFromARun(config, snapPath);
  const snapshot = await fs.readJson(snapPath);
  const severity = maxStatus(snapshot.checks);
  const org = snapshot.org && plainText(snapshot.org);
  const titleOf = ({ title }) => (/^[\w ,()'-]*$/.test(title) ? title : plainText(title));
  const checks = snapshot.checks?.map?.((check) => ({ ...check, title: titleOf(check), summary: plainText(check.summary, { limit: 2000 }) }));
  const summary = snapshot.summary && Object.fromEntries(['ok', 'warn', 'fail', 'error'].map((status) => [status, Number(snapshot.summary[status] ?? 0)]));
  const message = buildSnapshotMessage({ ...snapshot, org, checks, summary, _severity: severity }, type);
  return renderMarkdown(message);
}

const COMMENT_TYPES = ['monitor', 'audit', ...SUMMARY_TYPES];

/** Post the comment; resolves to what postHostComment says about it. */
async function postComment(options) {
  if (options.host && !PR_HOSTS.includes(String(options.host).toLowerCase())) {
    throw new Error(`--host must be one of: ${PR_HOSTS.join(', ')}`);
  }
  const config = await loadConfig();

  let body;
  let stickyKey = options.stickyKey;
  if (options.body) {
    body = options.body;
  } else if (options.file) {
    body = await fs.readFile(path.resolve(config._projectRoot, options.file), 'utf-8');
  } else {
    const type = String(options.type || 'monitor');
    if (!COMMENT_TYPES.includes(type)) throw new Error(`--type must be one of: ${COMMENT_TYPES.join(', ')}`);
    body = SUMMARY_TYPES.includes(type) ? await loadSummary(type, config) : await snapshotMarkdown(type, config);
    stickyKey = stickyKey ?? type;
  }
  if (options.sticky === false) stickyKey = undefined;

  return postHostComment(body, { host: options.host, pr: options.pr, cwd: config._projectRoot, stickyKey });
}

async function runPrComment(options) {
  if (options.json) {
    try {
      const result = await withConsoleOnStderr(() => postComment(options));
      if (result.ok) emitJson(result);
      else emitJsonError(new Error(`Could not post PR comment: ${result.error}`), { data: result, exitCode: 1 });
    } catch (err) {
      emitJsonError(err, { data: { ok: false, error: err.message } });
    }
    return;
  }
  try {
    const result = await postComment(options);
    if (result.ok) {
      print.success(`${result.action === 'updated' ? 'Updated' : 'Posted'} PR comment (${result.host}).`);
    } else {
      print.error(`Could not post PR comment: ${result.error}`);
      process.exitCode = 1;
    }
  } catch (err) {
    print.error(`pr comment failed: ${err.message}`);
    process.exitCode = resolveExitCode(err);
  }
}

export function registerPrCommand(program) {
  const pr = program.command('pr').description('Pull-request helpers (post deploy/monitor/audit results as comments on GitHub, GitLab, Azure DevOps or Bitbucket)');

  pr
    .command('comment')
    .description('Post a comment to the current PR (snapshot summary, a file, or inline text)')
    .option('--type <type>', 'Render the latest result: monitor | audit | deploy | test | coverage | quality', 'monitor')
    .option('--body <text>', 'Post this inline text instead of a snapshot')
    .option('--file <path>', 'Post the contents of this file (relative to project root)')
    .option('--pr <id>', 'Target PR / merge request number (defaults to the current branch PR, or the CI job\'s own)')
    .option('--host <name>', `Git host: ${PR_HOSTS.join(' | ')} (default: detected from the CI job, else github via gh)`)
    .option('--sticky-key <key>', 'Keep one comment for this key: update it on the next run instead of adding one (default for --type: the type)')
    .option('--no-sticky', 'Always add a new comment')
    .option('--json', 'Emit the result as one JSON envelope on stdout')
    .action((options) => runPrComment(options));

  return pr;
}

export { runPrComment, snapshotMarkdown };
