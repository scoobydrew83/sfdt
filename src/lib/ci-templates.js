import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';

// GUARD(test: test/commands/ci.test.js::finds its templates when the CWD is outside the package): a path from the CWD breaks outside the package
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PARTIALS_DIR = path.resolve(__dirname, '..', '..', 'scripts', 'ci', 'partials');

export {
  AUTH_METHODS,
  RUNNERS,
  DOCKER_RUNNER_PROVIDERS,
  ACTION_RUNNER_TYPES,
} from './ci-capabilities.js';
export const DOCKER_IMAGE = 'ghcr.io/scoobydrew83/sfdt:latest';
export const NPX_CLI = 'npx --yes @sfdt/cli@latest';
export const ACTION_REF = 'scoobydrew83/sfdt@v0';

// GUARD(test: test/commands/ci.test.js::deploy keeps every golden line, in order): the plain node image has no Java or Python for Code Analyzer
export const QUALITY_RUNTIME_SETUP =
  '- apt-get update -qq && apt-get install -y -qq --no-install-recommends default-jre-headless python3 > /dev/null ' +
  '|| echo "Could not install Java and Python, so Code Analyzer engines that need them will not run"';

const AUTH_SECRETS_DOC = {
  'sfdx-url': [
    '#   SFDX_AUTH_URL        sfdx auth URL for {{org}} (sf org auth show-sfdx-auth-url; on sf CLI < 2.136 use sf org display --verbose --json)',
    '#',
    '#   WARNING: an SFDX auth URL stores a refresh token. If it came from the',
    '#   Salesforce CLI default app, Salesforce ends it after 30 days without use.',
    '#   If it came from an app with Refresh Token Rotation (enforced for new apps',
    '#   that use refresh tokens), it works only once. JWT stores no refresh token:',
    '#   regenerate this file with `sfdt ci init --auth jwt`.',
  ].join('\n'),
  jwt: [
    '#   SFDX_CONSUMER_KEY    consumer key (client id) of the connected app used for the JWT flow',
    '#   SFDX_JWT_SECRET_KEY  contents of the JWT signing private key (server.key), not a file path',
    '#   SFDX_USERNAME        username to authenticate as',
    '#   SFDX_INSTANCE_URL    (optional) login URL; defaults to https://login.salesforce.com',
  ].join('\n'),
};

const AUTH_SECRET_NAMES = {
  'sfdx-url': 'SFDX_AUTH_URL',
  jwt: 'SFDX_CONSUMER_KEY, SFDX_JWT_SECRET_KEY, SFDX_USERNAME',
};

const AUTH_WARNINGS = {
  'sfdx-url': [
    'SFDX_AUTH_URL stores a refresh token. If it came from the Salesforce CLI default app, Salesforce ends it ' +
      'after 30 days without use. If it came from an app with Refresh Token Rotation, it works only once, and ' +
      'the pipeline then fails to sign in. JWT stores no refresh token: prefer --auth jwt for CI. ' +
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
  if (type === 'archive') return [`${ARCHIVE_WARNING} ${ARCHIVE_READERS[provider]}`];
  if (type === 'backup') {
    return ['The backup branch holds the configuration of the org, and everyone who can read the repository can read it: do not use this pipeline in a public repository.'];
  }
  return [];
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
  // GUARD(test: test/commands/ci.test.js::G06: gitlab keeps the archive in the cache also after a failed run and limits): must be the folder that sfdt audit archive writes
  const relative = path.relative(root, path.resolve(root, config?.logDir ?? 'logs'));
  const parts = relative.split(path.sep).filter(Boolean);
  // GUARD(test: test/commands/ci.test.js::is refused for a logDir outside the project, which no pipeline could restore or): loadConfig drops an unsafe logDir, but the pipeline may still use it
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

const BACKUP_DOC = {
  github: {
    place: [],
    scope: 'repository',
    allow: ['Nothing for the push: the job token gets `contents: write` below. An', 'organization can forbid that; then the push fails and so does the run.'],
    secrets: 'Required repository secrets (Settings > Secrets and variables > Actions):',
  },
  gitlab: {
    place: ['Merge this job into your .gitlab-ci.yml, then create a pipeline schedule', "(CI/CD > Schedules) with cron '{{cron}}'."],
    scope: 'project',
    allow: [
      'Settings > CI/CD > Job token permissions > "Allow Git push requests to the',
      'repository". It is off by default, and without it the push fails. The job',
      'token has the access of the user who owns the schedule, so that user must',
      'be allowed to push to the repository.',
    ],
    secrets: 'Required CI/CD variables (Settings > CI/CD > Variables, masked):',
  },
  azure: {
    place: ['A standalone Azure Pipelines definition.'],
    scope: 'project',
    allow: [
      'Project Settings > Repositories > (this repository) > Security > the user',
      '"<project name> Build Service (<organization>)": allow Contribute and Create',
      'branch. By default it can only read, and the push fails.',
    ],
    more: ['Azure can start a run while an earlier one is still busy. Neither run loses', 'anything: the later push is compared with the new state of the branch again.'],
    secrets: 'Required pipeline variables (Pipelines > Library / pipeline variables, secret):',
  },
  bitbucket: {
    place: [
      'Merge this `custom` pipeline into your bitbucket-pipelines.yml, then add a',
      "schedule (Repository settings > Pipelines > Schedules) with cron '{{cron}}'.",
    ],
    scope: 'repository',
    allow: ['Nothing for the push: a pipeline can push to its own repository.'],
    secrets: 'Required repository variables (Repository settings > Pipelines > Variables, secured):',
  },
};

export function backupDoc(provider, auth) {
  const { place, scope, allow, more = [], secrets } = BACKUP_DOC[provider];
  const item = ([first, ...rest]) => [`  - ${first}`, ...rest.map((line) => `    ${line}`)];
  const text = [
    `Generated by \`sfdt ci init --provider ${provider} --type backup\`.`,
    ...place,
    '',
    'Scheduled backup of the metadata of {{org}} as git history: a run that finds a',
    'change commits it to the branch sfdt-backup/{{org}} and pushes it, never by',
    'force. Every run can send the list of changes to the notification channels. The',
    'run fails when the backup, the commit or the push failed.',
    '',
    'WHO CAN READ IT: that branch holds the configuration of the org. Everyone who can',
    'read this repository can read it, and the job log names the changed components:',
    `do not use this in a public ${scope}.`,
    '',
    'WHAT YOU SET BY HAND:',
    ...item(allow),
    ...item(['No branch rule may stop this job from creating and pushing sfdt-backup/*.']),
    ...item([
      'A channel is told about every run, also one without changes, only when its',
      'severityThreshold in .sfdt/config.json is "ok". Without a channel, delete',
      '--notify below.',
    ]),
    ...(more.length > 0 ? ['', ...more] : []),
    '',
    secrets,
  ];
  return [
    ...text.map((line) => `# ${line}`.trimEnd()),
    authSecretsDoc(auth),
    '#   SLACK_WEBHOOK_URL    (optional) Slack incoming webhook',
    '#   TEAMS_WEBHOOK_URL    (optional) Microsoft Teams incoming webhook',
  ].join('\n');
}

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
  // GUARD(test: test/lib/ci-templates.test.js::inserts replacement patterns such as $& and $$ literally): a string replacement would interpret $ sequences in the block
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
