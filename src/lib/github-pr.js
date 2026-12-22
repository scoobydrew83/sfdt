import { execa } from 'execa';
import { redactSensitiveData } from './audit-logger.js';

/**
 * Thin wrapper around the GitHub CLI (`gh`) for posting PR comments. Mirrors how
 * `scripts/core/deployment-assistant.sh` already shells `gh` — no octokit
 * dependency. All functions check availability first and surface clear errors.
 */

/** True when the `gh` CLI is installed and on PATH. */
export async function isGhAvailable() {
  try {
    await execa('gh', ['--version']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Post a comment to a pull request via `gh pr comment`. With no `pr`, gh targets
 * the PR for the current branch.
 *
 * @param {string} body - Markdown comment body.
 * @param {object} [options]
 * @param {string} [options.pr] - PR number or URL (optional).
 * @param {string} [options.cwd]
 * @returns {Promise<{ ok: boolean, stdout?: string, error?: string }>}
 */
export async function postPrComment(body, { pr, cwd } = {}) {
  if (!body || !body.trim()) return { ok: false, error: 'empty comment body' };
  if (!(await isGhAvailable())) {
    return { ok: false, error: 'gh CLI not found — install GitHub CLI and authenticate (gh auth login)' };
  }
  // `gh pr comment <ref>` accepts a full URL, and a URL names a *repository* as
  // well as a PR — so a caller that can choose this value can post as the
  // operator's GitHub identity into a repo they do not own. The only thing any
  // caller here needs is a PR in the current checkout, so the ref is constrained
  // to a bare number and the repo is whatever `cwd` resolves to. This is the
  // shared sink for every caller (CLI flag, MCP tool), so the guard lives here
  // rather than at each entry point.
  let prRef = '';
  if (pr !== undefined && pr !== null && String(pr).trim() !== '') {
    prRef = String(pr).trim();
    if (!/^[0-9]+$/.test(prRef)) {
      return { ok: false, error: `invalid PR reference "${prRef}" — pass a PR number for the current repository, not a URL` };
    }
  }
  // The body is an org snapshot: org id, MFA gaps, inactive users, permissive
  // connected apps. Every other path that ships this material off the machine
  // redacts it first (notifier.js); this one is no different for being a PR.
  const safeBody = redactSensitiveData(body);
  const args = ['pr', 'comment'];
  if (prRef) args.push(prRef);
  args.push('--body', safeBody);
  try {
    const { stdout } = await execa('gh', args, { cwd });
    return { ok: true, stdout };
  } catch (err) {
    return { ok: false, error: err.stderr || err.shortMessage || err.message };
  }
}

/**
 * PR comments as `{ id, mine, body }`, read with GraphQL so `viewerDidAuthor`
 * says which ones the authenticated identity wrote. That works for the job's
 * GITHUB_TOKEN too, which cannot read its own login from `GET /user`. One
 * compact JSON object per line keeps the filtering in JS (and testable).
 */
const COMMENTS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: 100, after: $endCursor) {
        nodes { databaseId viewerDidAuthor body }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

async function listOwnComments(prRef, cwd) {
  const { stdout } = await execa(
    'gh',
    [
      'api',
      'graphql',
      '--paginate',
      // gh fills {owner}/{repo} from the current checkout, so the call cannot
      // reach another repository.
      '-F',
      'owner={owner}',
      '-F',
      'name={repo}',
      '-F',
      `number=${prRef}`,
      '-f',
      `query=${COMMENTS_QUERY}`,
      '--jq',
      '.data.repository.pullRequest.comments.nodes[] | {id: .databaseId, mine: .viewerDidAuthor, body: .body} | tojson',
    ],
    { cwd },
  );
  const out = [];
  for (const line of String(stdout).split('\n')) {
    if (!line.trim()) continue;
    try {
      const c = JSON.parse(line);
      if (c && /^[0-9]+$/.test(String(c.id))) out.push({ id: String(c.id), mine: c.mine === true, body: String(c.body ?? '') });
    } catch {
      // Not a comment line: skip it.
    }
  }
  return out;
}

/**
 * Sticky comment: edit the comment on the PR that the posting identity wrote
 * and whose body starts with `marker`, or create it (marked) when there is
 * none, so repeated runs update one comment instead of adding one per run.
 * A comment by anyone else is never edited, even one that starts with or
 * quotes the marker (maintainers can edit others' comments, so the host would
 * allow it). If the comments or their authors cannot be read, nothing is
 * edited and a new comment is posted. Same guards as postPrComment: a bare PR
 * number in the current repository, and a redacted body.
 *
 * @param {string} body - Markdown comment body (the marker is prepended).
 * @param {object} options
 * @param {string} options.marker - Hidden marker identifying the sticky comment.
 * @param {string} [options.pr] - PR number (default: the PR of the current branch).
 * @param {string} [options.cwd]
 * @returns {Promise<{ ok: boolean, action?: 'created'|'updated', stdout?: string, error?: string }>}
 */
export async function upsertPrComment(body, { pr, cwd, marker } = {}) {
  if (!body || !body.trim()) return { ok: false, error: 'empty comment body' };
  if (!(await isGhAvailable())) {
    return { ok: false, error: 'gh CLI not found — install GitHub CLI and authenticate (gh auth login)' };
  }
  let prRef = pr !== undefined && pr !== null ? String(pr).trim() : '';
  if (prRef && !/^[0-9]+$/.test(prRef)) {
    return { ok: false, error: `invalid PR reference "${prRef}" — pass a PR number for the current repository, not a URL` };
  }
  const safeBody = redactSensitiveData(`${marker}\n${body}`);
  try {
    if (!prRef) {
      const { stdout } = await execa('gh', ['pr', 'view', '--json', 'number', '--jq', '.number'], { cwd });
      prRef = String(stdout).trim();
      if (!/^[0-9]+$/.test(prRef)) return { ok: false, error: 'no pull request found for the current branch' };
    }
    let existing;
    try {
      existing = (await listOwnComments(prRef, cwd)).filter((c) => c.mine && c.body.startsWith(marker)).pop();
    } catch {
      // Authorship unknown: edit nothing, post a new comment below.
    }
    if (existing) {
      try {
        const { stdout } = await execa(
          'gh',
          ['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existing.id}`, '-f', `body=${safeBody}`],
          { cwd },
        );
        return { ok: true, action: 'updated', stdout };
      } catch {
        // Gone, or the edit was refused: fall through and post a new one.
      }
    }
    const { stdout } = await execa('gh', ['pr', 'comment', prRef, '--body', safeBody], { cwd });
    return { ok: true, action: 'created', stdout };
  } catch (err) {
    return { ok: false, error: err.stderr || err.shortMessage || err.message };
  }
}
