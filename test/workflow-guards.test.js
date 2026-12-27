import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as yaml from 'js-yaml';

const load = (file) => yaml.load(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const workflow = (name) => load(`.github/workflows/${name}.yml`);
const step = (job, name) => {
  const found = job.steps.find((s) => s.name === name || s.run === name);
  if (!found) throw new Error(`no step "${name}"`);
  return found.run ? { ...found, run: found.run.replace(/^\s*#.*\n/gm, '') } : found;
};
const position = (job, name) => job.steps.findIndex((s) => s.name === step(job, name).name);

describe('Dependabot leaves out updates that cannot be installed', () => {
  const [npm] = load('.github/dependabot.yml').updates;
  it.each([
    ['vitest', ['version-update:semver-major']],
    ['@vitest/*', ['version-update:semver-major']],
    ['@testing-library/jest-dom', ['version-update:semver-major']],
    ['inquirer', ['version-update:semver-major']],
    ['@types/vscode', ['version-update:semver-minor', 'version-update:semver-major']],
  ])('holds back updates of %s', (name, types) => {
    expect(npm.ignore.find((i) => i['dependency-name'] === name)?.['update-types']).toEqual(types);
  });
});

describe('ci.yml', () => {
  const { jobs } = workflow('ci');

  it('runs for a push in one repository only', () => {
    for (const job of [jobs.test, jobs['gui-build']]) {
      expect(job.if).toContain("(github.event_name != 'push' || github.repository == 'scoobydrew83/sfdt')");
    }
  });

  it('fails only on advisories in packages that ship', () => {
    expect(step(jobs.test, 'Security audit').run).toMatch(/--omit=dev/);
  });

  it('checks the skills with a fixed version of Claude Code', () => {
    const { run } = step(jobs.test, 'Validate shipped skills (frontmatter + component structure)');
    expect(run).toMatch(/claude-code@\d+\.\d+\.\d+/);
    expect(run).toContain('--strict');
  });

  it('compiles the web app, which its tests do not', () => {
    expect(step(jobs.test, 'Typecheck @sfdt/web').run).toContain('typecheck');
    expect(step(jobs.test, 'npm run test:web').run).toBeDefined();
  });

  it('builds flow-core before the dashboard', () => {
    const gui = jobs['gui-build'];
    expect(position(gui, 'Build @sfdt/flow-core (GUI build dependency)')).toBeLessThan(position(gui, 'Build GUI'));
  });

  it('makes a scratch org at night or on request only', () => {
    expect(jobs['integration-gate'].if).toBe("github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'");
    expect(jobs.integration.if).toBe("needs.integration-gate.outputs.configured == 'true'");
    expect(jobs.integration.environment).toBe('integration');
  });

  it('installs flow-core from its own package next to the CLI', () => {
    expect(step(jobs.integration, 'Pack @sfdt/flow-core and @sfdt/cli').run).toContain('npm pack --workspace=@sfdt/flow-core');
    expect(step(jobs.integration, 'Install sfdt globally from packed tarballs').run).toBe('npm install -g sfdt-flow-core-*.tgz sfdt-cli-*.tgz');
  });

  it.each(['publish', 'publish-beta'])('%s uses a fixed npm 11 and publishes in the order of the dependencies', (name) => {
    const job = jobs[name];
    const suffix = name === 'publish-beta' ? ' beta' : '';
    expect(step(job, 'Pin npm for OIDC trusted publishing').run).toMatch(/^npm install -g npm@11\.\d+\.\d+$/);
    const order = ['@sfdt/flow-core', '@sfdt/cli', '@sfdt/plugin'].map((p) => position(job, `Publish ${p}${suffix} to npm`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(position(job, 'Pin npm for OIDC trusted publishing')).toBeLessThan(order[0]);
  });

  const { publish, docker } = jobs;

  it('never stops a release halfway', () => {
    expect(publish.concurrency).toEqual({ group: 'release-publish-main', 'cancel-in-progress': false });
    expect(docker.concurrency).toEqual({ group: 'release-docker-main', 'cancel-in-progress': false });
  });

  it('may open an issue about a missed sync', () => {
    expect(publish.permissions.issues).toBe('write');
    const issue = step(publish, 'Escalate a missed skills pack sync');
    expect(issue.if).toContain("steps.skills_sync.outputs.synced != 'true'");
    expect(issue['continue-on-error']).toBe(true);
    expect(step(publish, 'Sync skills pack repo').run.trimStart()).toMatch(/^echo "synced=false" >> "\$GITHUB_OUTPUT"/);
  });

  it('a published release, and not npm, decides whether a version is done', () => {
    const { run } = step(publish, 'Check for version bump');
    expect(run).toMatch(/== \*"-"\* \]\]; then\s+echo "ERROR: prerelease/);
    expect(run).toContain('npm view "$1@$2" version');
    expect(run).toContain('elif .draft then \\"draft\\"');
    expect(run).toContain('if [ "${REL_STATE}" = "published" ]; then');
    expect(run).toMatch(/REL_STATE=\$\(gh api .*\\\n.*end"\)\n/);
  });

  it('looks at each channel by itself and repeats the missing ones', () => {
    const { run } = step(publish, 'Check distribution channels');
    expect(run).toMatch(/\*\) echo .*DOCKER=true/);
    expect(run).toMatch(/grep -qF "\$\{EMPTY_SHA\}"; then TAP=false; else TAP=true/);
    expect(step(publish, 'Bump Homebrew tap').if).toContain("steps.distro.outputs.tap_needed == 'true'");
    expect(step(publish, 'Sync skills pack repo').if).toContain("steps.distro.outputs.skills_needed == 'true'");
    expect(step(publish, 'npm ci').if).toContain("steps.distro.outputs.skills_needed == 'true'");
    expect(docker.if).toContain("needs.publish.outputs.docker_needed == 'true'");
  });

  it('does not move a tag that a release uses', () => {
    const { run } = step(publish, 'Create git tag');
    expect(run).toContain('refs/tags/${TAG}^{}');
    expect(run).toMatch(/if \[ "\$\{USED\}" != "0" \]; then\s+echo "::error::[^\n]+\n\s*exit 1/);
    expect(run.indexOf('USED=')).toBeLessThan(run.indexOf('git push origin ":refs/tags/${TAG}"'));
  });

  it('leaves the major tag alone when it is already right', () => {
    expect(step(publish, 'Update floating major tag').run).toMatch(/if \[ "\$\{CURRENT\}" = "\$\{TARGET\}" \]; then[\s\S]*exit 0[\s\S]*git push -f/);
  });

  it.each(['flow-core', 'cli', 'plugin'])('goes on when this version of %s is already on npm', (name) => {
    expect(step(publish, `Publish @sfdt/${name} to npm`).run).toMatch(new RegExp(`if npm view @sfdt/${name}@`));
  });

  it('makes a release on the existing tag and refuses to leave a draft', () => {
    const { run } = step(publish, 'Create GitHub Release');
    expect(run).toContain('--verify-tag');
    expect(run).toMatch(/if \[ "\$\{DRAFT\}" != "false" \]; then[\s\S]*exit 1/);
  });

  it.each(['Bump Homebrew tap', 'Sync skills pack repo'])('a failed step "%s" does not fail the release', (name) => {
    expect(step(publish, name)['continue-on-error']).toBe(true);
  });

  it('never writes the checksum of an empty download into the tap', () => {
    const { run } = step(publish, 'Bump Homebrew tap');
    expect(run).toContain('DEADLINE=$((SECONDS + 900))');
    expect(run).toMatch(/\[ "\$\{SHA\}" = "\$\{EMPTY_SHA\}" \]; then[\s\S]*exit 1/);
    expect(run).toMatch(/\[ "\$\{ACTUAL\}" != "\$\{INTEGRITY\}" \]; then[\s\S]*exit 1/);
  });

  it('compares the skills without the manifest, whose time always changes', () => {
    expect(step(publish, 'Sync skills pack repo').run).toContain('git diff --quiet -- skills README.md');
  });
});

describe('docker-publish.yml', () => {
  const flow = workflow('docker-publish');
  const job = flow.jobs['docker-publish'];
  const version = step(job, 'Resolve + validate version').run;

  it('can be called by the release, whose own event starts nothing', () => {
    expect(flow.on).toHaveProperty('workflow_call');
    expect(workflow('ci').jobs.docker.uses).toBe('./.github/workflows/docker-publish.yml');
  });

  it('ignores the releases of the two extensions', () => {
    expect(job.if).toContain("startsWith(github.event.release.tag_name, 'v')");
  });

  it('rebuilds the published version every week, with the current Salesforce CLI', () => {
    expect(flow.on.schedule).toEqual([{ cron: '23 6 * * 4' }]);
    expect(version).toMatch(/"schedule" \]; then\s+VERSION="\$\(npm view @sfdt\/cli version\)"/);
    expect(version).toContain('SF_CLI_VERSION="$(npm view @salesforce/cli version)"');
    const { with: input } = step(job, 'Build and push multi-arch image');
    expect(input['build-args']).toContain('SF_CLI_VERSION=${{ steps.ver.outputs.sf_cli_version }}');
    expect(input.pull).toBe(true);
  });

  it('refuses a version that is no version', () => {
    expect(version).toMatch(/Refusing to publish: invalid version[^\n]*exit 1/);
  });

  it('waits until npm serves the package and everything it needs', () => {
    const { run } = step(job, 'Wait for the npm tarball (and its deps) to be fetchable');
    expect(run).toContain('DEADLINE=$((SECONDS + 900))');
    expect(run).toMatch(/if npm install --dry-run [^\n]*>\/dev\/null 2>&1; then/);
    expect(run).toContain('cd "$PROBE"');
    expect(run).toMatch(/npm install --dry-run [^\n]*\|\| true\nexit 1/);
    expect(job['timeout-minutes']).toBeGreaterThan(15);
  });
});

describe('workflows in which a model runs', () => {
  const tools = (args) => args.match(/--allowedTools '([^']+)'/)[1].split(/,(?![^(]*\))/);
  const improver = workflow('harness-improver');
  const improve = improver.jobs.improve;
  const run = step(improve, 'Run harness-improver');
  const review = step(workflow('claude-code-review').jobs['claude-review'], 'Run Claude Code Review');

  it.each([['reviewer', review], ['improver', run]])('the %s gets single commands, and none that merges or approves', (_name, { with: input }) => {
    const granted = tools(input.claude_args);
    expect(granted.length).toBeGreaterThan(5);
    for (const tool of granted) {
      expect(tool).not.toMatch(/^(Bash|Skill|Bash\((gh|git|gh pr|find[^)]*|gh pr (merge|review)|gh issue create):\*\))$/);
    }
  });

  it.each([['reviewer', review], ['improver', run]])('the %s has no way around its limits through the GitHub API', (_name, { with: input }) => {
    expect(tools(input.claude_args).filter((tool) => tool.startsWith('Bash(gh api'))).toEqual([]);
  });

  it('the reviewer can post its comments', () => {
    expect(tools(review.with.claude_args)).toEqual(expect.arrayContaining(['mcp__github_inline_comment__create_inline_comment', 'Bash(gh pr comment:*)']));
  });

  it('one improver runs at a time, in the public repository, with the whole history', () => {
    expect(improver.concurrency).toEqual({ group: 'harness-improver', 'cancel-in-progress': false });
    expect(improve.if).toBe("github.repository == 'scoobydrew83/sfdt'");
    expect(step(improve, 'Checkout repository').with['fetch-depth']).toBe(0);
  });

  it('keeps the temporary configuration out of the pull requests of the improver', () => {
    const config = step(improve, 'Write a minimal CLI config').run;
    expect(config).toContain("echo '.sfdt/' >> .git/info/exclude");
    expect(config).toContain('"headersEnv": { "X-Harness-Token": "HARNESS_WEBHOOK_TOKEN" }');
  });

  it('pull requests of the improver can start other workflows', () => {
    expect(run.with.github_token).toBe('${{ secrets.HARNESS_PR_TOKEN || secrets.GITHUB_TOKEN }}');
  });
});

describe('other workflows', () => {
  it('the license check reports on every pull request, because main requires it', () => {
    expect(workflow('license-check').on.pull_request).not.toHaveProperty('paths');
  });

  it('exports the names that a Node.js script reads', () => {
    expect(step(workflow('pr-publish').jobs['cleanup-pr-beta'], 'Check if dist-tag exists').run).toMatch(/^export TAG TAGS$/m);
  });

  it('the VS Code extension is released from one repository and never stopped halfway', () => {
    const flow = workflow('vscode-release');
    expect(flow.jobs.publish.if).toBe("github.repository == 'scoobydrew83/sfdt'");
    expect(flow.concurrency['cancel-in-progress']).toBe(false);
    expect(flow.on.push.paths).toEqual(['vscode/**', '.github/workflows/vscode-release.yml']);
  });

  it('the token for Open VSX is not on a command line', () => {
    const publish = step(workflow('vscode-release').jobs.publish, 'Publish to Open VSX');
    expect(publish.env.OVSX_PAT).toBe('${{ secrets.OVSX_PAT }}');
    expect(publish.run).not.toMatch(/OVSX_PAT|--pat|-p /);
  });

  it('the action tests itself with a version that is on npm', () => {
    const { steps } = workflow('action-selftest').jobs.selftest;
    const runs = steps.filter((s) => s.uses === './' && !s['continue-on-error']);
    expect(runs).toHaveLength(3);
    for (const s of runs) expect(s.with['cli-version']).toBe('latest');
  });

  it('the action writes a signing key to a private file with a name nobody can guess', () => {
    const { run } = load('action.yml').runs.steps.find((s) => s.name === 'Authenticate (JWT)');
    expect(run).toMatch(/KEY_FILE="\$\(mktemp /);
    expect(run).toContain(`trap 'rm -f "$KEY_FILE"' EXIT`);
  });
});
