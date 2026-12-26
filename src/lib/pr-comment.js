import { redactSensitiveData } from './audit-logger.js';
import { postPrComment, upsertPrComment } from './github-pr.js';
import { stickyMarker } from './pr-summary.js';

/**
 * Pull-request (merge-request) comments on the four git hosts `sfdt ci init`
 * generates pipelines for. GitHub goes through the `gh` CLI (github-pr.js);
 * GitLab, Azure DevOps and Bitbucket Cloud go through their REST APIs with the
 * credential each CI job can carry:
 *
 * - GitLab: `SFDT_GITLAB_TOKEN`, a project or group access token with the `api`
 *   scope (sent as PRIVATE-TOKEN). CI_JOB_TOKEN can only *read* merge request
 *   notes, so it cannot be used to post one.
 * - Azure DevOps: the job's own `System.AccessToken`, which a pipeline must map
 *   into the step as `SYSTEM_ACCESSTOKEN`; the build service needs "Contribute
 *   to pull requests" on the repository.
 * - Bitbucket Cloud: `SFDT_BITBUCKET_TOKEN`, a repository access token with
 *   pull request write scope (Pipelines has no job token for the REST API).
 *
 * Secrets are read from the environment by name and never echoed: an error
 * carries the HTTP status and a fixed reason, not the response body.
 */

export const PR_HOSTS = ['github', 'gitlab', 'azure', 'bitbucket'];

const BITBUCKET_API = 'https://api.bitbucket.org/2.0';

/** Which git host the current CI job belongs to; GitHub (gh CLI) outside CI. */
export function detectPrHost(env = process.env) {
  if (env.GITLAB_CI === 'true') return 'gitlab';
  if (String(env.TF_BUILD || '').toLowerCase() === 'true') return 'azure';
  if (env.BITBUCKET_BUILD_NUMBER) return 'bitbucket';
  return 'github';
}

class HostError extends Error {}

function prNumber(pr, envValue, envName) {
  const raw = pr !== undefined && pr !== null && String(pr).trim() !== '' ? String(pr).trim() : envValue;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    throw new HostError(`no pull request to comment on: pass --pr <number> or run in a pull request pipeline (${envName} is not set)`);
  }
  const value = String(raw).trim();
  if (!/^[0-9]+$/.test(value)) {
    throw new HostError(`invalid PR reference "${value}": pass a PR number for the current repository`);
  }
  return value;
}

function required(env, name, hint) {
  const value = env[name];
  if (!value || !String(value).trim()) throw new HostError(`${name} is not set${hint ? `: ${hint}` : ''}`);
  return String(value).trim();
}

function httpsBase(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new HostError(`${name} is not a URL`);
  }
  if (url.protocol !== 'https:') throw new HostError(`${name} must be an https URL`);
  return value.replace(/\/+$/, '');
}

const seg = (v) => encodeURIComponent(v);

/** One HTTP call. Refuses redirects (the token would follow the body). */
async function request(method, url, headers, body) {
  const res = await fetch(url, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  if (res.status >= 300 && res.status < 400) {
    throw new HostError(`http ${res.status} redirect refused: configure the API URL directly`);
  }
  if (!res.ok) {
    // GUARD(test: test/lib/pr-comment.test.js::U056: redacts the body and never echoes the token in an error): the body of the reply may repeat the token
    throw new HostError(`http ${res.status} from the ${method} request`);
  }
  try {
    return await res.json();
  } catch {
    return {};
  }
}

/**
 * Per-host REST back ends. Each resolves its context from the CI environment
 * and offers create (and, for sticky comments, whoami, list and update).
 */
const BACKENDS = {
  gitlab: {
    context(env, pr) {
      const base = httpsBase(required(env, 'CI_API_V4_URL', 'run inside a GitLab CI job'), 'CI_API_V4_URL');
      const project = required(env, 'CI_PROJECT_ID', 'run inside a GitLab CI job');
      const iid = prNumber(pr, env.CI_MERGE_REQUEST_IID, 'CI_MERGE_REQUEST_IID');
      const token = required(
        env,
        'SFDT_GITLAB_TOKEN',
        'set it to a project or group access token with the api scope (CI_JOB_TOKEN can only read merge request notes, not write them)',
      );
      return {
        user: `${base}/user`,
        notes: `${base}/projects/${seg(project)}/merge_requests/${iid}/notes`,
        headers: { 'PRIVATE-TOKEN': token },
      };
    },
    /** The token's own user (a project or group access token has a bot user). */
    async whoami(ctx) {
      const me = await request('GET', ctx.user, ctx.headers);
      return me?.id;
    },
    async create(ctx, body) {
      const note = await request('POST', ctx.notes, ctx.headers, { body });
      return { id: note.id };
    },
    async list(ctx) {
      const out = [];
      for (let page = 1; page <= 10; page++) {
        const notes = await request('GET', `${ctx.notes}?per_page=100&page=${page}`, ctx.headers);
        if (!Array.isArray(notes)) break;
        for (const n of notes) out.push({ id: n.id, author: n.author?.id, body: n.body ?? '' });
        if (notes.length < 100) break;
      }
      return out;
    },
    async update(ctx, comment, body) {
      await request('PUT', `${ctx.notes}/${seg(comment.id)}`, ctx.headers, { body });
    },
  },

  azure: {
    context(env, pr) {
      const collection = httpsBase(required(env, 'SYSTEM_COLLECTIONURI', 'run inside an Azure Pipelines job'), 'SYSTEM_COLLECTIONURI');
      const project = required(env, 'SYSTEM_TEAMPROJECTID', 'run inside an Azure Pipelines job');
      const repo = required(env, 'BUILD_REPOSITORY_ID', 'run inside an Azure Pipelines job');
      const id = prNumber(pr, env.SYSTEM_PULLREQUEST_PULLREQUESTID, 'SYSTEM_PULLREQUEST_PULLREQUESTID');
      const token = required(
        env,
        'SYSTEM_ACCESSTOKEN',
        'map the job token into the step with `env: SYSTEM_ACCESSTOKEN: $(System.AccessToken)` and give the build service "Contribute to pull requests"',
      );
      return {
        connection: `${collection}/_apis/connectionData`,
        threads: `${collection}/${seg(project)}/_apis/git/repositories/${seg(repo)}/pullRequests/${id}/threads`,
        headers: { Authorization: `Bearer ${token}` },
      };
    },
    /** The identity behind the job token (the project's build service). */
    async whoami(ctx) {
      const data = await request('GET', ctx.connection, ctx.headers);
      return data?.authenticatedUser?.id;
    },
    async create(ctx, body) {
      const thread = await request('POST', `${ctx.threads}?api-version=7.1`, ctx.headers, {
        comments: [{ parentCommentId: 0, content: body, commentType: 1 }],
        status: 1,
      });
      return { id: thread.id };
    },
    async list(ctx) {
      const res = await request('GET', `${ctx.threads}?api-version=7.1`, ctx.headers);
      const out = [];
      for (const t of res.value ?? []) {
        const first = (t.comments ?? [])[0];
        if (first) out.push({ id: first.id, threadId: t.id, author: first.author?.id, body: first.content ?? '' });
      }
      return out;
    },
    async update(ctx, comment, body) {
      await request(
        'PATCH',
        `${ctx.threads}/${seg(comment.threadId)}/comments/${seg(comment.id)}?api-version=7.1`,
        ctx.headers,
        { content: body },
      );
    },
  },

  bitbucket: {
    context(env, pr) {
      const workspace = required(env, 'BITBUCKET_WORKSPACE', 'run inside a Bitbucket Pipelines step');
      const repo = required(env, 'BITBUCKET_REPO_SLUG', 'run inside a Bitbucket Pipelines step');
      const id = prNumber(pr, env.BITBUCKET_PR_ID, 'BITBUCKET_PR_ID');
      const token = required(
        env,
        'SFDT_BITBUCKET_TOKEN',
        'set it to a repository access token with pull request write scope (Bitbucket Pipelines has no job token for the REST API)',
      );
      return {
        comments: `${BITBUCKET_API}/repositories/${seg(workspace)}/${seg(repo)}/pullrequests/${id}/comments`,
        headers: { Authorization: `Bearer ${token}` },
      };
    },
    /** The user the access token acts as. */
    async whoami(ctx) {
      const me = await request('GET', `${BITBUCKET_API}/user`, ctx.headers);
      return me?.uuid;
    },
    async create(ctx, body) {
      const c = await request('POST', ctx.comments, ctx.headers, { content: { raw: body } });
      return { id: c.id };
    },
    async list(ctx) {
      const out = [];
      let url = `${ctx.comments}?pagelen=100`;
      for (let page = 0; url && page < 10; page++) {
        const res = await request('GET', url, ctx.headers);
        for (const c of res.values ?? []) out.push({ id: c.id, author: c.user?.uuid, body: c.content?.raw ?? '' });
        // GUARD(test: test/lib/pr-comment.test.js::Bitbucket never follows a next page on another host, because the token goes): the token is sent with every page
        url = typeof res.next === 'string' && res.next.startsWith(`${BITBUCKET_API}/`) ? res.next : null;
      }
      return out;
    },
    async update(ctx, comment, body) {
      await request('PUT', `${ctx.comments}/${seg(comment.id)}`, ctx.headers, { content: { raw: body } });
    },
  },
};

/**
 * The sticky comment to update: written by the identity that is posting, with
 * a body that starts with the marker. A comment by anyone else is never
 * picked, even one that starts with or quotes the marker: maintainers may
 * edit other people's comments, so the host would allow the edit. When the
 * posting identity (or the comment list) cannot be read, nothing is picked
 * and the caller posts a new comment.
 */
async function findOwnSticky(backend, ctx, marker) {
  try {
    const me = await backend.whoami(ctx);
    if (me === undefined || me === null || String(me) === '') return undefined;
    return (await backend.list(ctx))
      .filter((c) => c.author !== undefined && c.author !== null && String(c.author) === String(me))
      .filter((c) => String(c.body).startsWith(marker))
      .pop();
  } catch {
    return undefined;
  }
}

/**
 * Post a comment on the current pull request of whichever git host this runs
 * under. Never throws: returns `{ ok, host, action?, error? }`.
 *
 * @param {string} body Markdown body (redacted before it leaves the machine).
 * @param {object} [options]
 * @param {string} [options.host] github | gitlab | azure | bitbucket (default: detected from the CI env).
 * @param {string} [options.pr] PR / MR number (default: the CI's own variable).
 * @param {string} [options.cwd] Checkout (gh only).
 * @param {object} [options.env] Environment to read (default: process.env).
 * @param {string} [options.stickyKey] Keep one comment per key: update the
 *   comment carrying this key's hidden marker instead of adding a new one.
 */
export async function postHostComment(body, { host, pr, cwd, env = process.env, stickyKey } = {}) {
  const target = host ? String(host).toLowerCase() : detectPrHost(env);
  if (!PR_HOSTS.includes(target)) {
    return { ok: false, host: target, error: `unknown git host "${host}": use one of ${PR_HOSTS.join(', ')}` };
  }
  if (!body || !String(body).trim()) return { ok: false, host: target, error: 'empty comment body' };
  let marker = null;
  if (stickyKey) {
    try {
      marker = stickyMarker(stickyKey);
    } catch (err) {
      return { ok: false, host: target, error: err.message };
    }
  }

  if (target === 'github') {
    // GUARD(test: test/lib/pr-comment.test.js::U058: takes the PR number from GITHUB_REF, since the checkout is a detached): a pull request checkout has no branch for gh to look up
    if (pr === undefined || pr === null || String(pr).trim() === '') {
      const m = /^refs\/pull\/([0-9]+)\/(merge|head)$/.exec(String(env.GITHUB_REF || ''));
      if (m) pr = m[1];
    }
    if (marker) return { ...(await upsertPrComment(body, { pr, cwd, marker })), host: 'github' };
    const res = await postPrComment(body, { pr, cwd });
    return { ...res, host: 'github', ...(res.ok ? { action: 'created' } : {}) };
  }

  // GUARD(test: test/lib/pr-comment.test.js::U056: redacts the body and never echoes the token in an error): org data must not leave unredacted
  const safeBody = redactSensitiveData(marker ? `${marker}\n${body}` : String(body));
  const backend = BACKENDS[target];
  try {
    const ctx = backend.context(env, pr);
    if (marker) {
      const existing = await findOwnSticky(backend, ctx, marker);
      if (existing) {
        try {
          await backend.update(ctx, existing, safeBody);
          return { ok: true, host: target, action: 'updated', id: existing.id };
        } catch {
        }
      }
    }
    const created = await backend.create(ctx, safeBody);
    return { ok: true, host: target, action: 'created', id: created.id };
  } catch (err) {
    const reason = err instanceof HostError ? err.message : `request failed (${err?.code || err?.name || 'error'})`;
    return { ok: false, host: target, error: reason };
  }
}
