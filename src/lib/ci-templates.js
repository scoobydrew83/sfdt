import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';

// CI partials ship inside the package — resolve from the module location, never
// from the user's CWD (the package-internal path rule, golden principle #8).
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PARTIALS_DIR = path.resolve(__dirname, '..', '..', 'scripts', 'ci', 'partials');

// Capability lists live in ci-capabilities.js (the canonical registry);
// re-exported here for existing consumers.
export {
  AUTH_METHODS,
  RUNNERS,
  DOCKER_RUNNER_PROVIDERS,
  ACTION_RUNNER_TYPES,
} from './ci-capabilities.js';
export const DOCKER_IMAGE = 'ghcr.io/scoobydrew83/sfdt:latest';
export const NPX_CLI = 'npx --yes @sfdt/cli@latest';
// The published composite action (GitHub only). The floating major tag tracks
// stable releases; pinning an exact tag also pins the CLI (cli-version: auto).
export const ACTION_REF = 'scoobydrew83/sfdt@v0';

// Container jobs (GitLab, Bitbucket) on the plain node image: install the
// runtimes Code Analyzer v5 needs before `sfdt quality` (Java 11+ for pmd, cpd
// and sfge; Python 3.10+ for the flow engine). The quality step is advisory,
// so a failed install is reported and the job goes on to the validation.
export const QUALITY_RUNTIME_SETUP =
  '- apt-get update -qq && apt-get install -y -qq --no-install-recommends default-jre-headless python3 > /dev/null ' +
  '|| echo "Could not install Java and Python, so Code Analyzer engines that need them will not run"';

// Comment lines substituted into each template's "required secrets" header
// block via the {{authSecretsDoc}} placeholder. {{org}} is interpolated later.
const AUTH_SECRETS_DOC = {
  'sfdx-url': [
    '#   SFDX_AUTH_URL        sfdx auth URL for {{org}} (sf org auth show-sfdx-auth-url; on sf CLI < 2.136 use sf org display --verbose --json)',
    '#',
    '#   WARNING: an SFDX auth URL stores a refresh token. If the connected app or',
    '#   external client app that issued it uses Refresh Token Rotation (Salesforce',
    '#   enforces rotation for new apps that use refresh tokens), the stored token',
    '#   can stop working once it rotates. JWT stores no refresh token: regenerate',
    '#   this file with `sfdt ci init --auth jwt`.',
  ].join('\n'),
  jwt: [
    '#   SFDX_CONSUMER_KEY    consumer key (client id) of the connected app used for the JWT flow',
    '#   SFDX_JWT_SECRET_KEY  contents of the JWT signing private key (server.key), not a file path',
    '#   SFDX_USERNAME        username to authenticate as',
    '#   SFDX_INSTANCE_URL    (optional) login URL; defaults to https://login.salesforce.com',
  ].join('\n'),
};

// Secret names echoed in the post-generation hint, per auth method.
const AUTH_SECRET_NAMES = {
  'sfdx-url': 'SFDX_AUTH_URL',
  jwt: 'SFDX_CONSUMER_KEY, SFDX_JWT_SECRET_KEY, SFDX_USERNAME',
};

// Printed (and returned in the JSON envelope) when a pipeline is generated
// with an auth method that has a known way to break on its own.
// Whether rotation really invalidates a stored auth URL is not yet confirmed
// against an org, so this warns and never blocks generation.
const AUTH_WARNINGS = {
  'sfdx-url': [
    'SFDX_AUTH_URL stores a refresh token. If the connected app or external client app that issued it ' +
      'uses Refresh Token Rotation, the stored token can stop working once it rotates, and the pipeline ' +
      'then fails to sign in. JWT stores no refresh token: prefer --auth jwt for CI. ' +
      'Run `sfdt ci doctor` in the pipeline to check that the stored secret still signs in.',
  ],
  jwt: [],
};

/** Warnings to show for a generated pipeline that uses `auth` (never empty-checked by callers). */
export function authWarnings(auth) {
  return [...(AUTH_WARNINGS[auth] ?? [])];
}

const ARCHIVE_WARNING = 'The archive holds user ids and API client names, and your CI provider stores it.';
const ARCHIVE_READERS = {
  github: 'Everyone who can read the repository can download it: do not use this workflow in a public repository.',
  gitlab: 'Members with the Developer role and up can download it, and in a public project everyone can read the job log.',
  azure: "Everyone who can view the pipeline's runs can download it: do not use this pipeline in a public project.",
  bitbucket: 'Everyone who can read the repository can download it: do not use this pipeline in a public repository.',
};

/** Warnings about what a pipeline of `type` stores at the provider, and who can read it there. */
export function typeWarnings(type, provider) {
  return type === 'archive' ? [`${ARCHIVE_WARNING} ${ARCHIVE_READERS[provider]}`] : [];
}

/**
 * The archive folder below `logDir`. One name for `sfdt audit archive`, which
 * writes it, and for the archive pipelines, which restore and store it.
 */
export const ARCHIVE_DIR = 'evidence-archive';

/**
 * The folder `sfdt audit archive` writes to, as an archive pipeline names it:
 * relative to the project root, with forward slashes.
 *
 * Throws when `logDir` leads outside the project. A pipeline restores and stores
 * a folder of its checkout; with any other folder the archive is lost on every run.
 *
 * @param {object|null} config - The loaded config; null before `sfdt init`.
 */
export function archivePipelineDir(config) {
  const root = path.resolve(config?._projectRoot ?? '.');
  // The same folder as `sfdt audit archive` (src/commands/audit.js).
  const relative = path.relative(root, path.resolve(root, config?.logDir ?? 'logs'));
  const parts = relative.split(path.sep).filter(Boolean);
  // loadConfig drops a `logDir` that leads outside the project and warns; with
  // SFDT_ALLOW_UNSAFE_CONFIG=1, which the pipeline may run with, it is used.
  const dropped = config?._refusedSettings?.includes('logDir');
  if (dropped || path.isAbsolute(relative) || parts.includes('..')) {
    throw new Error(
      `\`logDir\` in .sfdt/config.json${dropped ? '' : ` (${JSON.stringify(config.logDir)})`} leads outside the project, and \`sfdt audit archive\` ` +
        'writes the archive below it. A pipeline can only restore and store a folder inside its checkout, so this one would lose ' +
        'the archive on every run. Set `logDir` to a folder inside the project, then run this again.',
    );
  }
  return [...parts, ARCHIVE_DIR].join('/');
}

// Opt-in PR comment on the validation result (`sfdt ci init --pr-comment`):
// what each provider's template needs so `sfdt deploy --smart --pr-comment`
// can post. GitHub and Azure use the job's own token; GitLab's job token can
// only read merge request notes and Bitbucket Pipelines has none for the REST
// API, so those two need a stored token, referenced here by name only.
export const PR_COMMENT_WIRING = {
  github: {
    doc: [
      '# PR comment (--pr-comment): the validation result is posted on the pull request',
      '# with the job token (GH_TOKEN below, pull-requests: write); no extra secret.',
    ].join('\n'),
    env: 'GH_TOKEN: ${{ github.token }}',
  },
  gitlab: {
    doc: [
      '# PR comment (--pr-comment): the validation result is posted as a merge request note.',
      '#   SFDT_GITLAB_TOKEN    project or group access token with the api scope, masked',
      '#                        (CI_JOB_TOKEN can only read merge request notes)',
    ].join('\n'),
  },
  azure: {
    doc: [
      '# PR comment (--pr-comment): the validation result is posted as a pull request thread',
      '# with the job token (SYSTEM_ACCESSTOKEN below). Give the project\'s build service',
      '# "Contribute to pull requests" on this repository.',
    ].join('\n'),
    env: 'SYSTEM_ACCESSTOKEN: $(System.AccessToken)',
  },
  bitbucket: {
    doc: [
      '# PR comment (--pr-comment): the validation result is posted as a pull request comment.',
      '#   SFDT_BITBUCKET_TOKEN repository access token with pull request write scope, secured',
    ].join('\n'),
  },
};

export function authSecretsDoc(auth) {
  return AUTH_SECRETS_DOC[auth];
}

export function authSecretNames(auth) {
  return AUTH_SECRET_NAMES[auth];
}

/**
 * Substitute a block placeholder (a line containing only `{{name}}`) with a
 * multi-line block, re-indenting every block line to the placeholder's
 * indentation. An empty block removes the placeholder line entirely. Scalar
 * `{{word}}` placeholders inside the block survive for the later interpolate()
 * pass; a missing placeholder leaves the template untouched.
 */
export function injectBlock(template, name, block) {
  const lineRe = new RegExp(`^([ \\t]*)\\{\\{${name}\\}\\}[ \\t]*$`, 'm');
  const match = template.match(lineRe);
  if (!match) return template;
  if (!block || !block.trim()) {
    return template.replace(new RegExp(`^[ \\t]*\\{\\{${name}\\}\\}[ \\t]*\\n?`, 'm'), '');
  }
  const indent = match[1];
  const indented = block
    .replace(/\s+$/, '')
    .split('\n')
    .map((line) => (line.trim() ? indent + line : ''))
    .join('\n');
  // Replacement via function so `$`-sequences in the block (e.g. GitHub's
  // `${{ secrets.X }}`) are inserted literally, never parsed as backreferences.
  return template.replace(lineRe, () => indented);
}

/** Load a partial from scripts/ci/partials/<name>.yml, trailing whitespace trimmed. */
export async function loadPartial(name) {
  const file = path.join(PARTIALS_DIR, `${name}.yml`);
  if (!(await fs.pathExists(file))) {
    throw new Error(`No CI partial "${name}" at ${file}`);
  }
  return (await fs.readFile(file, 'utf-8')).replace(/\s+$/, '');
}

/** Comment out every line of a block (used to emit optional steps disabled). */
export function commentBlock(block) {
  return block
    .split('\n')
    .map((line) => (line.trim() ? `# ${line}` : '#'))
    .join('\n');
}
