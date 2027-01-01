import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import os from 'os';
import * as yaml from 'js-yaml';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
import { loadConfig } from '../../src/lib/config.js';
import { generateCi, runCiInit } from '../../src/commands/ci.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_DIR = path.resolve(__dirname, '..', 'fixtures', 'ci-golden');

const PROVIDERS = ['github', 'gitlab', 'azure', 'bitbucket'];
const ALL_TYPES = ['monitor', 'deploy', 'release', 'scratch', 'archive', 'backup'];

const stripComments = (s) =>
  s
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

beforeEach(() => {
  vi.resetAllMocks();
  loadConfig.mockResolvedValue({ defaultOrg: 'devhub' });
});

describe('generateCi', () => {
  it('interpolates cron, org, and node into a github monitor template', async () => {
    const r = await generateCi({ provider: 'github', type: 'monitor', cron: '15 3 * * 1', node: '22', auth: 'sfdx-url' });
    expect(r.content).toContain("cron: '15 3 * * 1'");
    expect(r.content).toContain('--org devhub');
    expect(r.content).toContain("node-version: '22'");
    expect(r.content).toContain('${{ secrets.SFDX_AUTH_URL }}');
    expect(r.content).not.toMatch(/\{\{(cron|org|nodeVersion|deltaBase)\}\}/);
  });

  it('interpolates the delta base into a deploy template', async () => {
    const r = await generateCi({ provider: 'gitlab', type: 'deploy', org: 'uat' });
    expect(r.content).toContain('--org uat');
    expect(r.type).toBe('deploy');
  });

  it('falls back to a placeholder org when none is configured', async () => {
    loadConfig.mockRejectedValueOnce(new Error('no project'));
    const r = await generateCi({ provider: 'github', type: 'monitor' });
    expect(r.orgMissing).toBe(true);
    expect(r.content).toContain('YOUR_ORG_ALIAS');
  });

  it('rejects an unknown provider', async () => {
    await expect(generateCi({ provider: 'jenkins', type: 'monitor' })).rejects.toThrow('--provider');
  });

  it('rejects an unknown type', async () => {
    await expect(generateCi({ provider: 'github', type: 'bogus' })).rejects.toThrow('--type');
  });

  it('produces valid YAML with no leftover placeholders for every provider/type/auth combination', async () => {
    for (const provider of PROVIDERS) {
      for (const type of ALL_TYPES) {
        for (const auth of ['sfdx-url', 'jwt']) {
          const r = await generateCi({ provider, type, auth, org: 'x' });
          expect(r.content.length).toBeGreaterThan(0);
          expect(r.content, `${provider}/${type}/${auth}`).not.toMatch(/\{\{\w+\}\}/);
          expect(() => yaml.load(r.content), `${provider}/${type}/${auth} must parse as YAML`).not.toThrow();
        }
      }
    }
  });
});

describe('generateCi — back-compat with pre-partials output', () => {
  it.each(PROVIDERS)('%s monitor keeps every golden line, in order', async (provider) => {
    const golden = (await fs.readFile(path.join(GOLDEN_DIR, `${provider}-monitor.yml`), 'utf-8'))
      .split('\n')
      .filter((l) => l.trim());
    const rendered = stripComments((await generateCi({ provider, type: 'monitor', org: 'golden-org', auth: 'sfdx-url' })).content).split('\n');
    let cursor = 0;
    for (const line of golden) {
      const found = rendered.indexOf(line, cursor);
      expect(found, `missing or out-of-order line in ${provider}-monitor: ${line}`).toBeGreaterThanOrEqual(cursor);
      cursor = found + 1;
    }
  });

  it.each(PROVIDERS)('%s monitor schedules the security audit', async (provider) => {
    const r = await generateCi({ provider, type: 'monitor', org: 'golden-org' });
    expect(r.content).toMatch(/audit all --org golden-org --notify --json/);
  });

  it.each(PROVIDERS)('%s deploy keeps every golden line, in order', async (provider) => {
    const golden = (await fs.readFile(path.join(GOLDEN_DIR, `${provider}-deploy.yml`), 'utf-8'))
      .split('\n')
      .filter((l) => l.trim());
    const rendered = stripComments((await generateCi({ provider, type: 'deploy', org: 'golden-org', auth: 'sfdx-url' })).content).split('\n');
    let cursor = 0;
    for (const line of golden) {
      const found = rendered.indexOf(line, cursor);
      expect(found, `missing or out-of-order line in ${provider}-deploy: ${line}`).toBeGreaterThanOrEqual(cursor);
      cursor = found + 1;
    }
  });
});

describe('generateCi — auth methods', () => {
  it.each(PROVIDERS)('%s renders the JWT login flow with --auth jwt', async (provider) => {
    const r = await generateCi({ provider, type: 'deploy', auth: 'jwt', org: 'uat' });
    expect(r.auth).toBe('jwt');
    expect(r.content).toContain('sf org login jwt');
    expect(r.content).toContain('--client-id');
    expect(r.content).toContain('SFDX_JWT_SECRET_KEY');
    expect(r.content).toContain('rm -f "$KEY_FILE"');
    expect(r.content).not.toContain('sfdx-url-stdin');
  });

  it('github JWT partial references environment secrets untouched', async () => {
    const r = await generateCi({ provider: 'github', type: 'deploy', auth: 'jwt', org: 'uat' });
    expect(r.content).toContain('${{ secrets.SFDX_CONSUMER_KEY }}');
    expect(r.content).toContain('${{ secrets.SFDX_USERNAME }}');
  });

  it('documents the JWT secrets in the header comments', async () => {
    const r = await generateCi({ provider: 'gitlab', type: 'monitor', auth: 'jwt', org: 'uat' });
    expect(r.content).toContain('SFDX_CONSUMER_KEY');
    expect(r.content).toContain('not a file path');
  });

  it('defaults to the config ci.authMethod when no flag is passed', async () => {
    loadConfig.mockResolvedValue({ defaultOrg: 'devhub', ci: { authMethod: 'jwt' } });
    const r = await generateCi({ provider: 'github', type: 'monitor' });
    expect(r.auth).toBe('jwt');
    expect(r.content).toContain('sf org login jwt');
  });

  it('rejects an unknown auth method', async () => {
    await expect(generateCi({ provider: 'github', type: 'deploy', auth: 'oauth' })).rejects.toThrow('--auth');
  });
});

describe('generateCi — release type', () => {
  it('github release deploys for real inside the approval environment', async () => {
    const r = await generateCi({ provider: 'github', type: 'release', org: 'prod', branch: 'main', environment: 'production' });
    expect(r.content).toContain('environment: production');
    expect(r.content).toContain("branches: ['main']");
    expect(r.content).toContain('git describe --tags --abbrev=0');
    expect(r.content).toContain('--delta-base "$BASE"');
    expect(r.content).toContain('--notify');
    expect(r.content).not.toContain('--dry-run');
  });

  it('resolves branch/environment from config defaults', async () => {
    loadConfig.mockResolvedValue({ defaultOrg: 'prod', defaultBranch: 'release', ci: { environment: 'uat' } });
    const r = await generateCi({ provider: 'gitlab', type: 'release' });
    expect(r.content).toContain('$CI_COMMIT_BRANCH == "release"');
    expect(r.content).toContain('name: uat');
  });

  it('uses HEAD~1 as the no-tags fallback and honours --delta-base overrides', async () => {
    const fallback = await generateCi({ provider: 'bitbucket', type: 'release', org: 'prod' });
    expect(fallback.content).toContain('echo "HEAD~1"');
    const pinned = await generateCi({ provider: 'bitbucket', type: 'release', org: 'prod', deltaBase: 'v1.2.3' });
    expect(pinned.content).toContain('echo "v1.2.3"');
  });

  it('azure release uses a deployment job (approvals require one)', async () => {
    const r = await generateCi({ provider: 'azure', type: 'release', org: 'prod' });
    expect(r.content).toContain('- deployment: sfdt_release');
    expect(r.content).toContain('runOnce');
  });

  it('gitlab release is manual and environment-bound', async () => {
    const r = await generateCi({ provider: 'gitlab', type: 'release', org: 'prod' });
    expect(r.content).toContain('when: manual');
    expect(r.content).toMatch(/environment:\s*\n\s*name: production/);
  });
});

describe('generateCi — quality gate', () => {
  it('github deploy uploads SARIF to code scanning with the required permission', async () => {
    const r = await generateCi({ provider: 'github', type: 'deploy', org: 'uat' });
    expect(r.content).toContain('quality --output-file sfdt-quality.sarif');
    expect(r.content).toContain('github/codeql-action/upload-sarif@v3');
    expect(r.content).toContain('security-events: write');
    expect(r.content).toContain('continue-on-error: true');
  });

  it.each(['gitlab', 'azure', 'bitbucket'])('%s deploy runs an advisory quality scan', async (provider) => {
    const r = await generateCi({ provider, type: 'deploy', org: 'uat' });
    expect(r.content).toContain('quality || true');
  });

  it('monitor templates carry no quality step', async () => {
    const r = await generateCi({ provider: 'github', type: 'monitor', org: 'uat' });
    expect(r.content).not.toContain('quality');
  });
});

describe('generateCi — docker runner', () => {
  it.each(['gitlab', 'bitbucket'])('%s --runner docker uses the sfdt image and skips CLI installs', async (provider) => {
    const r = await generateCi({ provider, type: 'deploy', runner: 'docker', org: 'uat' });
    expect(r.runner).toBe('docker');
    expect(r.content).toContain('image: ghcr.io/scoobydrew83/sfdt:latest');
    expect(r.content).not.toContain('npm install --global @salesforce/cli');
    expect(r.content).not.toContain('npx --yes @sfdt/cli@latest');
    expect(r.content).toContain('sfdt deploy --smart');
  });

  it('defaults to npx: node image plus per-run installs', async () => {
    const r = await generateCi({ provider: 'gitlab', type: 'deploy', org: 'uat', node: '22' });
    expect(r.content).toContain('image: node:22');
    expect(r.content).toContain('npm install --global @salesforce/cli');
    expect(r.content).toContain('npx --yes @sfdt/cli@latest deploy --smart');
  });

  it('rejects --runner docker for providers on hosted runners', async () => {
    await expect(generateCi({ provider: 'github', type: 'deploy', runner: 'docker' })).rejects.toThrow('--runner docker');
  });

  it('rejects an unknown runner', async () => {
    await expect(generateCi({ provider: 'gitlab', type: 'deploy', runner: 'podman' })).rejects.toThrow('--runner');
  });
});

describe('generateCi — action runner (github)', () => {
  it.each(['monitor', 'deploy', 'release'])('%s renders a uses: step instead of npx installs', async (type) => {
    const r = await generateCi({ provider: 'github', type, runner: 'action', org: 'uat' });
    expect(r.runner).toBe('action');
    expect(r.content).toContain('uses: scoobydrew83/sfdt@v0');
    expect(r.content).not.toContain('npx --yes @sfdt/cli@latest');
    expect(r.content).not.toContain('npm install --global @salesforce/cli');
    expect(r.content).not.toMatch(/\{\{\w+\}\}/);
    expect(() => yaml.load(r.content)).not.toThrow();
  });

  it('passes auth via with: inputs, matched to the auth method', async () => {
    const url = await generateCi({ provider: 'github', type: 'deploy', runner: 'action', auth: 'sfdx-url', org: 'uat' });
    expect(url.content).toContain('auth-method: sfdx-url');
    expect(url.content).toContain('sfdx-auth-url: ${{ secrets.SFDX_AUTH_URL }}');
    const jwt = await generateCi({ provider: 'github', type: 'release', runner: 'action', auth: 'jwt', org: 'prod' });
    expect(jwt.content).toContain('auth-method: jwt');
    expect(jwt.content).toContain('jwt-secret-key: ${{ secrets.SFDX_JWT_SECRET_KEY }}');
    expect(jwt.content).not.toContain('sf org login');
  });

  it('is rejected for non-github providers and for the scratch type', async () => {
    await expect(generateCi({ provider: 'gitlab', type: 'deploy', runner: 'action' })).rejects.toThrow('only supported for github');
    await expect(generateCi({ provider: 'github', type: 'scratch', runner: 'action' })).rejects.toThrow('supports types');
  });
});

describe('generateCi — scratch type', () => {
  it('authenticates the Dev Hub and always deletes the scratch org', async () => {
    const r = await generateCi({ provider: 'github', type: 'scratch', org: 'devhub' });
    expect(r.content).toContain('--set-default-dev-hub');
    expect(r.content).toContain('sf org create scratch');
    expect(r.content).toContain('sf project deploy start');
    expect(r.content).toContain('sf apex run test');
    expect(r.content).toContain('sf org delete scratch --target-org sfdt-ci --no-prompt');
    expect(r.content).toContain('if: always()');
  });

  it('interpolates the scratch definition file from flag or config', async () => {
    loadConfig.mockResolvedValue({ defaultOrg: 'devhub', scratch: { definitionFile: 'config/dev.json' } });
    const fromConfig = await generateCi({ provider: 'gitlab', type: 'scratch' });
    expect(fromConfig.content).toContain('--definition-file config/dev.json');
    const fromFlag = await generateCi({ provider: 'gitlab', type: 'scratch', definitionFile: 'config/qa.json' });
    expect(fromFlag.content).toContain('--definition-file config/qa.json');
  });

  it('emits the LWC test step commented out when no Jest setup is detected', async () => {
    const r = await generateCi({ provider: 'github', type: 'scratch', org: 'devhub' });
    expect(r.content).toContain('# Uncomment when the project has LWC (Jest) unit tests:');
    expect(r.content).toMatch(/# - name: Run LWC tests/);
  });

  it.each(['gitlab', 'bitbucket'])('%s cleans up via after-script', async (provider) => {
    const r = await generateCi({ provider, type: 'scratch', org: 'devhub' });
    expect(r.content).toMatch(/after[-_]script:/);
    expect(r.content).toContain('sf org delete scratch --target-org sfdt-ci --no-prompt || true');
  });
});

describe('runCiInit (write)', () => {
  it('writes the workflow to the requested --out path', async () => {
    const { runCiInit } = await import('../../src/commands/ci.js');
    const out = path.join(os.tmpdir(), `sfdt-ci-${process.pid}-${Date.now()}.yml`);
    await runCiInit({ provider: 'github', type: 'monitor', org: 'dev', out, json: true });
    expect(await fs.pathExists(out)).toBe(true);
    const written = await fs.readFile(out, 'utf-8');
    expect(written).toContain('SFDT Org Monitoring');
    await fs.remove(out);
  });
});

describe('generateCi — agent-test type', () => {
  const agentOpts = { type: 'agent-test', org: 'uat', agent: 'Support_Agent', agentVersion: '3', spec: 'Support_Agent_Test' };

  it.each(PROVIDERS)('G11: %s renders an agent test gate: JWT login, sf agent activate, then the graded gate', async (provider) => {
    const r = await generateCi({ provider, ...agentOpts });
    expect(r.type).toBe('agent-test');
    expect(r.auth).toBe('jwt');
    const body = stripComments(r.content);
    const login = body.indexOf('sf org login jwt');
    const activate = body.indexOf('sf agent activate --api-name Support_Agent --version 3 --target-org uat --json');
    const gate = body.search(/agent-test --spec Support_Agent_Test --org uat --wait 30 --resume-attempts 2 --threshold 100 --reruns 2 --junit /);
    expect(login).toBeGreaterThan(-1);
    expect(activate).toBeGreaterThan(login);
    expect(gate).toBeGreaterThan(activate);
    expect(r.content).not.toMatch(/\{\{\w+\}\}/);
    expect(() => yaml.load(r.content)).not.toThrow();
  });

  it('G11: hands the JUnit results to each provider and serializes runs where the provider can', async () => {
    const gh = await generateCi({ provider: 'github', ...agentOpts });
    expect(gh.content).toContain('uses: actions/upload-artifact@v4');
    expect(gh.content).toContain('group: sfdt-agent-test-uat');
    expect(gh.content).toContain('--pr-comment');
    const gl = yaml.load((await generateCi({ provider: 'gitlab', ...agentOpts })).content);
    expect(gl['sfdt-agent-test'].artifacts.reports.junit).toBe('agent-test-results/*.xml');
    expect(gl['sfdt-agent-test'].resource_group).toBe('sfdt-agent-test-uat');
    const az = await generateCi({ provider: 'azure', ...agentOpts });
    expect(az.content).toContain('task: PublishTestResults@2');
    const bb = await generateCi({ provider: 'bitbucket', ...agentOpts });
    expect(bb.content).toContain('--junit test-results/agent-test');
  });

  it('G11: the GitHub pipeline keeps waiting runs in the queue instead of cancelling them', async () => {
    const gh = yaml.load((await generateCi({ provider: 'github', ...agentOpts })).content);
    expect(gh.concurrency).toEqual({ group: 'sfdt-agent-test-uat', queue: 'max', 'cancel-in-progress': false });
  });

  it('G11: honours --auth sfdx-url and config ci.authMethod over the JWT default', async () => {
    expect((await generateCi({ provider: 'github', ...agentOpts, auth: 'sfdx-url' })).content).toContain('sf org login sfdx-url');
    loadConfig.mockResolvedValue({ defaultOrg: 'uat', ci: { authMethod: 'sfdx-url' } });
    expect((await generateCi({ provider: 'gitlab', ...agentOpts })).auth).toBe('sfdx-url');
  });

  it('G11: leaves visible placeholders when the agent, version or test are not given', async () => {
    const r = await generateCi({ provider: 'github', type: 'agent-test', org: 'uat' });
    expect(r.missing).toEqual(['--agent', '--agent-version', '--spec']);
    expect(r.content).toContain('--api-name YOUR_AGENT_API_NAME --version YOUR_AGENT_VERSION');
    expect(r.content).toContain('--spec YOUR_AGENT_TEST_API_NAME');
  });

  it('G11: refuses an agent, version or test name that is not a Salesforce API name', async () => {
    await expect(generateCi({ provider: 'github', ...agentOpts, agent: 'a$(id)' })).rejects.toThrow(/"agent" is not an API name/);
    await expect(generateCi({ provider: 'github', ...agentOpts, spec: 'x y' })).rejects.toThrow(/"spec" is not an API name/);
    await expect(generateCi({ provider: 'github', ...agentOpts, agentVersion: '1;rm' })).rejects.toThrow(/"agentVersion" is not a version number/);
  });

  it('G11: is not offered with the action runner (it drives sf agent activate itself)', async () => {
    await expect(generateCi({ provider: 'github', ...agentOpts, runner: 'action' })).rejects.toThrow('supports types');
  });
});

describe('generateCi — JWT default and the auth URL rotation warning', () => {
  it('U068: defaults to JWT when neither --auth nor ci.authMethod is set', async () => {
    loadConfig.mockResolvedValue({ defaultOrg: 'devhub' });
    const r = await generateCi({ provider: 'github', type: 'deploy' });
    expect(r.auth).toBe('jwt');
    expect(r.content).toContain('sf org login jwt');
    expect(r.content).not.toContain('SFDX_AUTH_URL');
  });

  it('U068: a project created by `sfdt init` gets ci.authMethod jwt from the config template', async () => {
    const template = await fs.readJson(path.resolve(__dirname, '..', '..', 'src', 'templates', 'sfdt.config.json'));
    expect(template.ci.authMethod).toBe('jwt');
  });

  it.each(PROVIDERS)(
    'U068: %s with --auth sfdx-url warns that Refresh Token Rotation can invalidate the stored auth URL',
    async (provider) => {
      const r = await generateCi({ provider, type: 'deploy', auth: 'sfdx-url', org: 'uat' });
      expect(r.auth).toBe('sfdx-url');
      expect(r.warnings.join('\n')).toMatch(/Refresh Token Rotation/);
      expect(r.warnings.join('\n')).toMatch(/--auth jwt/);
      expect(r.content).toMatch(/^#.*Refresh Token Rotation/m);
    },
  );

  it('U068: an explicit ci.authMethod sfdx-url is still honoured, with the warning', async () => {
    loadConfig.mockResolvedValue({ defaultOrg: 'devhub', ci: { authMethod: 'sfdx-url' } });
    const r = await generateCi({ provider: 'gitlab', type: 'monitor' });
    expect(r.auth).toBe('sfdx-url');
    expect(r.content).toContain('sf org login sfdx-url');
    expect(r.warnings).toHaveLength(1);
  });

  it('U068: JWT output carries no rotation warning', async () => {
    const r = await generateCi({ provider: 'github', type: 'deploy', auth: 'jwt', org: 'uat' });
    expect(r.warnings).toEqual([]);
    expect(r.content).not.toMatch(/Refresh Token Rotation/);
  });

  it('U068: runCiInit prints the warning and returns it in the JSON envelope', async () => {
    const { runCiInit } = await import('../../src/commands/ci.js');
    const out = path.join(os.tmpdir(), `sfdt-ci-u068-${process.pid}-${Date.now()}.yml`);
    const writes = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      await runCiInit({ provider: 'github', type: 'deploy', auth: 'sfdx-url', org: 'dev', out, json: true });
    } finally {
      spy.mockRestore();
      await fs.remove(out);
    }
    const envelope = JSON.parse(writes.join(''));
    expect(envelope.ok).toBe(true);
    expect(envelope.warnings.join('\n')).toMatch(/Refresh Token Rotation/);
  });
});

describe('generateCi — scratch signup through an External Client App Dev Hub', () => {
  const WORKAROUND = {
    SF_SCRATCH_SIGNUP_CONNECTED_APP: 'PlatformCLI',
    SF_SCRATCH_SIGNUP_CALLBACK_URL: 'http://localhost:1717/OauthRedirect',
  };

  const uncomment = (content) =>
    content.replace(/^(\s*)# (env:$|(?:- export SF_SCRATCH_SIGNUP_|\s+SF_SCRATCH_SIGNUP_).*$)/gm, '$1$2');

  it.each(PROVIDERS)(
    'U069: %s scratch template with JWT documents SF_SCRATCH_SIGNUP_CONNECTED_APP and SF_SCRATCH_SIGNUP_CALLBACK_URL',
    async (provider) => {
      const r = await generateCi({ provider, type: 'scratch', auth: 'jwt', org: 'devhub' });
      expect(r.content).toMatch(/External Client App/);
      expect(r.content).toMatch(/C-1016/);
      for (const [name, value] of Object.entries(WORKAROUND)) {
        expect(r.content).toMatch(new RegExp(`^\\s*#.*${name}.*${value.replace(/[/.]/g, '\\$&')}`, 'm'));
        expect(stripComments(r.content)).not.toContain(name);
      }
    },
  );

  it.each(['github', 'azure'])('U069: %s — uncommenting sets both variables on the create step', async (provider) => {
    const r = await generateCi({ provider, type: 'scratch', auth: 'jwt', org: 'devhub' });
    const doc = yaml.load(uncomment(r.content));
    const steps = provider === 'github' ? doc.jobs.scratch.steps : doc.steps;
    const create = steps.find((s) => String(s.run ?? s.script ?? '').startsWith('SF_SKIP_NEW_VERSION_CHECK=true sf org create scratch'));
    expect(create.env).toEqual(WORKAROUND);
  });

  it.each(['gitlab', 'bitbucket'])('U069: %s — uncommenting exports both variables before the create command', async (provider) => {
    const r = await generateCi({ provider, type: 'scratch', auth: 'jwt', org: 'devhub' });
    const doc = yaml.load(uncomment(r.content));
    const script = provider === 'gitlab' ? doc['sfdt-scratch'].script : doc.pipelines['pull-requests']['**'][0].step.script;
    const createAt = script.findIndex((l) => String(l).startsWith('SF_SKIP_NEW_VERSION_CHECK=true sf org create scratch'));
    for (const [name, value] of Object.entries(WORKAROUND)) {
      const at = script.indexOf(`export ${name}=${value}`);
      expect(at, name).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(createAt);
    }
  });
});

describe('generateCi — runtimes for the quality step in container jobs', () => {
  it.each(['gitlab', 'bitbucket'])('U070: %s npx jobs install Java and Python before the quality step', async (provider) => {
    const r = await generateCi({ provider, type: 'deploy', org: 'uat' });
    const lines = r.content.split('\n');
    const install = lines.findIndex((l) => /apt-get install/.test(l) && /default-jre-headless/.test(l) && /python3/.test(l));
    const quality = lines.findIndex((l) => /quality \|\| true/.test(l));
    expect(install, 'no Java/Python install line').toBeGreaterThan(-1);
    expect(install).toBeLessThan(quality);
    expect(lines[install]).toMatch(/\|\| echo /);
    const doc = yaml.load(r.content);
    const script = provider === 'gitlab'
      ? doc['sfdt-smart-deploy'].script
      : doc.pipelines['pull-requests']['**'][0].step.script;
    expect(script.some((s) => typeof s === 'string' && s.includes('default-jre-headless'))).toBe(true);
  });

  it.each(['gitlab', 'bitbucket'])('U070: %s --runner docker relies on the sfdt image, which ships both runtimes', async (provider) => {
    const r = await generateCi({ provider, type: 'deploy', runner: 'docker', org: 'uat' });
    expect(r.content).not.toContain('apt-get');
    expect(r.content).toContain('sfdt quality || true');
  });
});

describe('generateCi — official Code Analyzer action (github)', () => {
  const findStep = (doc, uses) => doc.jobs.validate.steps.find((s) => String(s.uses || '').startsWith(uses));

  it.each(['npx', 'action'])('U071: --code-analyzer-action adds forcedotcom/run-code-analyzer@v2 beside the SARIF upload (%s runner)', async (runner) => {
    const r = await generateCi({ provider: 'github', type: 'deploy', runner, org: 'uat', codeAnalyzerAction: true });
    const doc = yaml.load(r.content);
    const official = findStep(doc, 'forcedotcom/run-code-analyzer@v2');
    expect(official, 'official action step').toBeTruthy();
    expect(official.with['github-token']).toBe('${{ github.token }}');
    expect(official.with['run-arguments']).toMatch(/--output-file/);
    expect(official['continue-on-error']).toBe(true);
    expect(doc.permissions['pull-requests']).toBe('write');
    const steps = doc.jobs.validate.steps;
    const install = steps.findIndex((s) => /sf plugins install code-analyzer/.test(s.run || ''));
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(steps.indexOf(official));
    expect(findStep(doc, 'github/codeql-action/upload-sarif@v3')).toBeTruthy();
    expect(doc.permissions['security-events']).toBe('write');
  });

  it('U071: without the flag the workflow is unchanged: no official action, no extra permission', async () => {
    const r = await generateCi({ provider: 'github', type: 'deploy', org: 'uat' });
    expect(r.content).not.toContain('run-code-analyzer');
    expect(r.content).not.toContain('pull-requests: write');
  });

  it('U071: the flag is refused where there is no quality step', async () => {
    await expect(generateCi({ provider: 'gitlab', type: 'deploy', codeAnalyzerAction: true })).rejects.toThrow('--code-analyzer-action');
    await expect(generateCi({ provider: 'github', type: 'monitor', codeAnalyzerAction: true })).rejects.toThrow('--code-analyzer-action');
  });
});

describe('generateCi — scratch snapshots and faster JWT login', () => {
  const SCRATCH_CLI = fs.readJsonSync(path.resolve(__dirname, '..', 'fixtures', 'sf-2.161.16', 'org-create-scratch.json'));

  /** The argv of the generated `sf org create scratch` line, checked against the CLI's flags. */
  function scratchArgv(content) {
    const line = content.split('\n').find((l) => l.includes('sf org create scratch'));
    const argv = line.slice(line.indexOf('sf org create scratch') + 'sf org create scratch'.length).trim().split(/\s+/);
    const flags = {};
    for (let i = 0; i < argv.length; i++) {
      expect(argv[i], `argument ${i} of "${line.trim()}"`).toMatch(/^--[a-z-]+$/);
      const name = argv[i].slice(2);
      const def = SCRATCH_CLI.flags[name];
      expect(def, `--${name} is a flag of sf org create scratch`).toBeTruthy();
      if (def.type === 'option') {
        flags[name] = argv[++i];
        expect(flags[name], `--${name} takes a value`).toBeTruthy();
        if (def.options) expect(def.options).toContain(flags[name]);
      } else {
        flags[name] = true;
      }
    }
    for (const name of Object.keys(flags)) {
      for (const other of SCRATCH_CLI.flags[name].exclusive ?? []) expect(flags[other], `--${name} with --${other}`).toBeUndefined();
    }
    for (const [name, def] of Object.entries(SCRATCH_CLI.flags)) {
      if (def.required && name !== 'target-dev-hub') expect(flags[name], `--${name} is required`).toBeDefined();
    }
    return flags;
  }

  it.each(PROVIDERS)('U072: %s scratch --snapshot creates the org from the snapshot alone, as the installed CLI accepts', async (provider) => {
    const r = await generateCi({ provider, type: 'scratch', org: 'devhub', snapshot: 'NightlyBase' });
    const flags = scratchArgv(r.content);
    expect(flags.snapshot).toBe('NightlyBase');
    expect(SCRATCH_CLI.snapshotUnsupportedDefinitionOptions).toEqual(expect.arrayContaining(['edition', 'features']));
    expect(flags['definition-file']).toBeUndefined();
    expect(flags).toMatchObject({ alias: 'sfdt-ci', 'duration-days': '1', 'set-default': true, wait: '20' });
    expect(() => yaml.load(r.content)).not.toThrow();
  });

  it.each(PROVIDERS)('U072: %s without --snapshot keeps the definition file, as the installed CLI accepts', async (provider) => {
    const r = await generateCi({ provider, type: 'scratch', org: 'devhub' });
    const flags = scratchArgv(r.content);
    expect(flags['definition-file']).toBe('config/project-scratch-def.json');
    expect(flags.snapshot).toBeUndefined();
  });

  it('U072: without --snapshot the scratch create line is unchanged', async () => {
    const r = await generateCi({ provider: 'github', type: 'scratch', org: 'devhub' });
    expect(r.content).toContain(
      'run: SF_SKIP_NEW_VERSION_CHECK=true sf org create scratch --definition-file config/project-scratch-def.json --alias sfdt-ci --duration-days 1 --set-default --wait 20\n',
    );
    expect(r.content).not.toContain('--snapshot');
  });

  it('U072: --snapshot with an explicit --definition-file is refused, since the CLI would reject the pair', async () => {
    await expect(
      generateCi({ provider: 'github', type: 'scratch', org: 'devhub', snapshot: 'NightlyBase', definitionFile: 'config/project-scratch-def.json' }),
    ).rejects.toThrow(/--snapshot.*--definition-file|--definition-file.*--snapshot/);
  });

  it('U072: --snapshot is refused outside scratch pipelines and for unsafe names', async () => {
    await expect(generateCi({ provider: 'github', type: 'deploy', snapshot: 'Base' })).rejects.toThrow('--snapshot');
    await expect(generateCi({ provider: 'github', type: 'scratch', snapshot: 'a$(id)' })).rejects.toThrow('snapshot');
  });

  it.each(PROVIDERS)('U072: %s JWT login sets SF_SKIP_SCRATCH_ORG_CHECK', async (provider) => {
    const r = await generateCi({ provider, type: 'scratch', auth: 'jwt', org: 'devhub' });
    expect(r.content).toMatch(/SF_SKIP_SCRATCH_ORG_CHECK(: 'true'|=true sf org login jwt)/);
    const url = await generateCi({ provider, type: 'scratch', auth: 'sfdx-url', org: 'devhub' });
    expect(url.content).not.toContain('SF_SKIP_SCRATCH_ORG_CHECK');
  });
});

describe('generateCi — opt-in PR comment on validation', () => {
  it('U058: github posts the validation result with the job token and pull-requests: write', async () => {
    const r = await generateCi({ provider: 'github', type: 'deploy', org: 'uat', prComment: true });
    const doc = yaml.load(r.content);
    const step = doc.jobs.validate.steps.find((s) => s.name === 'Smart delta validation');
    expect(step.run).toMatch(/deploy --smart .* --dry-run --pr-comment$/);
    expect(step.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(step.env.BASE_REF).toBe('${{ github.event.pull_request.base.ref }}');
    expect(doc.permissions['pull-requests']).toBe('write');
  });

  it('U058: the github action runner passes --pr-comment in the argument array and the token in env', async () => {
    const r = await generateCi({ provider: 'github', type: 'deploy', runner: 'action', org: 'uat', prComment: true });
    const doc = yaml.load(r.content);
    const build = doc.jobs.validate.steps.find((s) => s.id === 'sfdt-args');
    expect(build.run).toContain('"--dry-run","--pr-comment"]');
    const step = doc.jobs.validate.steps.find((s) => s.name === 'Smart delta validation');
    expect(step.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(doc.permissions['pull-requests']).toBe('write');
  });

  it('U058: azure maps the job token into the validation step', async () => {
    const r = await generateCi({ provider: 'azure', type: 'deploy', org: 'uat', prComment: true });
    const doc = yaml.load(r.content);
    const step = doc.steps.find((s) => s.displayName === 'Smart delta validation');
    expect(step.script).toMatch(/--dry-run --pr-comment$/);
    expect(step.env.SYSTEM_ACCESSTOKEN).toBe('$(System.AccessToken)');
    expect(step.env.BASE_REF).toBe('$(System.PullRequest.TargetBranch)');
  });

  it.each([
    ['gitlab', 'SFDT_GITLAB_TOKEN'],
    ['bitbucket', 'SFDT_BITBUCKET_TOKEN'],
  ])('U058: %s adds --pr-comment and documents the %s secret', async (provider, secret) => {
    const r = await generateCi({ provider, type: 'deploy', org: 'uat', prComment: true });
    expect(r.content).toMatch(/deploy --smart .* --dry-run --pr-comment\n/);
    expect(r.content).toMatch(new RegExp(`^#\\s+${secret}\\b`, 'm'));
    expect(() => yaml.load(r.content)).not.toThrow();
  });

  it('U058: off by default, and refused outside deploy pipelines', async () => {
    for (const provider of PROVIDERS) {
      const r = await generateCi({ provider, type: 'deploy', org: 'uat' });
      expect(r.content).not.toContain('--pr-comment');
      expect(r.content).not.toContain('GH_TOKEN');
      expect(r.content).not.toContain('SYSTEM_ACCESSTOKEN');
    }
    await expect(generateCi({ provider: 'github', type: 'release', prComment: true })).rejects.toThrow('--pr-comment');
  });
});

describe('generateCi — evidence archive', () => {
  const doc = async (provider, opts = {}) => yaml.load((await generateCi({ provider, type: 'archive', org: 'prod', auth: 'jwt', ...opts })).content);
  const text = async (provider, opts = {}) => stripComments((await generateCi({ provider, type: 'archive', org: 'prod', auth: 'jwt', ...opts })).content);

  it.each(PROVIDERS)('G06: %s runs the archive command once and names secrets, never values', async (provider) => {
    const t = await text(provider);
    expect(t.match(/audit archive --org prod --notify --json/g)).toHaveLength(1);
    expect(t).toContain('SFDX_CONSUMER_KEY');
    expect(t).not.toMatch(/\bcat\b|set -x|tee /);
  });

  it.each(PROVIDERS)('G06: %s says in its header that the archive is personal data and who can open it', async (provider) => {
    const { content } = await generateCi({ provider, type: 'archive', org: 'prod' });
    expect(content).toMatch(/^# PERSONAL DATA:/m);
    expect(content.replace(/\n# ?/g, ' ')).toMatch(/can (download it|open its)|limits the download/);
    expect(content).toMatch(/Keep it daily/);
  });

  it('G06: github has read-only permissions, a daily schedule, and stores the archive only when the old one was restored', async () => {
    const wf = await doc('github');
    expect(wf.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(wf.on.schedule).toEqual([{ cron: '0 6 * * *' }]);
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
    const { steps } = wf.jobs.archive;
    const at = (re) => steps.findIndex((s) => re.test(s.name ?? ''));
    expect(at(/Restore/)).toBeLessThan(at(/Archive the evidence/));
    expect(steps[at(/Upload/)].if).toBe("always() && steps.restore.outcome == 'success'");
    expect(steps[at(/Upload/)].with['retention-days']).toBe(90);
    const pins = (c) => new Set(c.match(/uses: actions\/\S+/g));
    const monitor = pins((await generateCi({ provider: 'github', type: 'monitor', org: 'prod' })).content);
    for (const p of pins((await generateCi({ provider: 'github', type: 'archive', org: 'prod' })).content)) expect(monitor).toContain(p);
  });

  it('G06: gitlab keeps the archive in the cache also after a failed run and limits the artifact to developers', async () => {
    const job = (await doc('gitlab'))['sfdt-evidence-archive'];
    expect(job.cache).toMatchObject({ when: 'always', paths: ['logs/evidence-archive/'] });
    expect(job.artifacts).toMatchObject({ when: 'always', access: 'developer', expire_in: '90 days' });
  });

  it('G06: azure takes the archive of the newest run that stored one, also a failed run', async () => {
    const { steps } = await doc('azure');
    const restore = steps.find((s) => s.task === 'DownloadPipelineArtifact@2');
    const tag = steps.findIndex((s) => /build\.addbuildtag/.test(s.script ?? ''));
    expect(restore.inputs).toMatchObject({ buildVersionToDownload: 'latestFromBranch', allowFailedBuilds: true, allowPartiallySucceededBuilds: true, tags: 'sfdt-evidence-archive-prod' });
    expect(steps[tag].script).toBe(`echo "##vso[build.addbuildtag]${restore.inputs.tags}"`);
    expect(steps.findIndex((s) => s.publish === 'logs/evidence-archive')).toBeLessThan(tag);
  });

  it('G06: azure stops when the archive cannot be restored, unless the documented first-run variable is set', async () => {
    const { content } = await generateCi({ provider: 'azure', type: 'archive', org: 'prod', auth: 'jwt' });
    const { steps } = yaml.load(content);
    const restore = steps.find((s) => s.task === 'DownloadPipelineArtifact@2');
    expect(restore.continueOnError).toBeUndefined();
    expect(restore.condition).toBe("and(succeeded(), ne(variables['SFDT_ARCHIVE_FIRST_RUN'], 'true'))");
    for (const s of steps) {
      expect(s.continueOnError).toBeUndefined();
      if (s !== restore) expect(s.condition).toBeUndefined();
    }
    expect(content).toMatch(/^# {3}SFDT_ARCHIVE_FIRST_RUN /m);
  });

  it('G06: azure publishes the archive after a failed comparison and then fails the job', async () => {
    const { steps } = await doc('azure');
    const at = (re) => steps.findIndex((s) => re.test(s.displayName ?? ''));
    const [run, publish, result] = [at(/^Archive the evidence/), at(/^Publish the archive/), at(/^Fail the job/)];
    expect(run).toBeGreaterThan(0);
    expect(publish).toBeGreaterThan(run);
    expect(result).toBe(steps.length - 1);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ci-azure-'));
    try {
      for (const code of [1, 0]) {
        await fs.writeFile(path.join(dir, 'npx'), `#!/bin/bash\nexit ${code}\n`, { mode: 0o755 });
        const sh = (script) => spawnSync('bash', ['-e', '-c', script], { cwd: dir, encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir } });
        const r = sh(steps[run].script);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toContain(`##vso[task.setvariable variable=archiveStatus]${code}\n`);
        expect(sh(steps[result].script.replace('$(archiveStatus)', String(code))).status).toBe(code);
      }
    } finally {
      await fs.remove(dir);
    }
  });

  it.each(PROVIDERS)('G06: %s warns about who can open the archive, in the result that --json prints too', async (provider) => {
    const { warnings } = await generateCi({ provider, type: 'archive', org: 'prod', auth: 'jwt' });
    expect(warnings).toEqual([expect.stringMatching(/user ids and API client names.*public (repository|project)/)]);
    expect((await generateCi({ provider, type: 'archive', org: 'prod', auth: 'sfdx-url' })).warnings).toHaveLength(2);
    expect((await generateCi({ provider, type: 'monitor', org: 'prod', auth: 'jwt' })).warnings).toEqual([]);
  });

  it('G06: `ci init` shows that warning once on the console and in --json', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ci-warn-'));
    const args = { provider: 'github', type: 'archive', org: 'prod', auth: 'jwt' };
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await runCiInit({ ...args, out: path.join(dir, 'a.yml'), json: true });
      const out = JSON.parse(write.mock.calls.map((c) => c[0]).join(''));
      expect(out.warnings).toEqual([expect.stringMatching(/public repository/)]);
      await runCiInit({ ...args, out: path.join(dir, 'b.yml') });
      expect(log.mock.calls.flat().join('\n').match(/public repository/g)).toHaveLength(1);
    } finally {
      write.mockRestore();
      log.mockRestore();
      await fs.remove(dir);
    }
  });

  it('G06: the composite action does not offer it, and says why', async () => {
    await expect(generateCi({ provider: 'github', type: 'archive', runner: 'action', org: 'prod' })).rejects.toThrow(/archive and backup pipelines have steps of their own/);
  });

  describe('the folder is the one `audit archive` writes to', () => {
    const args = { type: 'archive', org: 'prod', auth: 'jwt' };
    const configured = (logDir, more = {}) => loadConfig.mockResolvedValue({ defaultOrg: 'devhub', _projectRoot: path.resolve('/project'), logDir, ...more });

    it.each(PROVIDERS)('G06: %s restores and stores the archive below the configured logDir, in every place and in its header', async (provider) => {
      const standard = (await generateCi({ ...args, provider })).content;
      expect(standard.match(/logs\/evidence-archive/g).length).toBeGreaterThan(1);
      configured('build/out');
      const { content } = await generateCi({ ...args, provider });
      expect(content).toBe(standard.replaceAll('logs/evidence-archive', 'build/out/evidence-archive'));
      expect(content).not.toMatch(/\{\{\w+\}\}/);
    });

    it.each(PROVIDERS)('G06: %s is unchanged for the default logDir, however it is written', async (provider) => {
      const standard = (await generateCi({ ...args, provider })).content;
      for (const logDir of ['logs', './logs/', 'logs//', path.resolve('/project', 'logs')]) {
        configured(logDir);
        expect((await generateCi({ ...args, provider })).content, logDir).toBe(standard);
      }
    });

    it('G06: the folder is written relative to the project root, with forward slashes', async () => {
      const dirOf = async () => (await doc('gitlab'))['sfdt-evidence-archive'].cache.paths[0];
      configured('./build//out/');
      expect(await dirOf()).toBe('build/out/evidence-archive/');
      configured('.sfdt/logs');
      expect(await dirOf()).toBe('.sfdt/logs/evidence-archive/');
      configured(path.join('build', 'out'));
      expect(await dirOf()).toBe('build/out/evidence-archive/');
      configured('.');
      expect(await dirOf()).toBe('evidence-archive/');
    });

    it.each(PROVIDERS)('G06: %s is refused for a logDir outside the project, which no pipeline could restore or store', async (provider) => {
      for (const logDir of ['../shared-logs', path.resolve('/var/log/sfdt'), 'logs/../../elsewhere']) {
        configured(logDir);
        await expect(generateCi({ ...args, provider }), logDir).rejects.toThrow(/`logDir`.*outside the project.*Set `logDir` to a folder inside the project/s);
      }
      configured(undefined, { _refusedSettings: ['logDir'] });
      await expect(generateCi({ ...args, provider })).rejects.toThrow(/`logDir`.*outside the project/s);
    });

    it('G06: a logDir that is not safe in YAML and in a shell command is refused, like every other template value', async () => {
      for (const logDir of ['my logs', 'logs$(id)', 'logs;id', '-rf', 'logs/`id`', "logs'", 'logs\n- run: id', 'logs: x', 'logs #x']) {
        configured(logDir);
        for (const provider of PROVIDERS) {
          await expect(generateCi({ ...args, provider }), logDir).rejects.toThrow(/Refusing to generate a CI pipeline.*not a file path.*`logDir` in \.sfdt\/config\.json/s);
        }
      }
    });

    it('G06: `ci init` writes no file for such a logDir and says why; other pipeline types do not look at it', async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ci-logdir-'));
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = process.exitCode;
      try {
        configured('../shared-logs');
        await runCiInit({ ...args, provider: 'github', out: path.join(dir, 'a.yml') });
        expect(process.exitCode).not.toBe(0);
        expect(process.exitCode).toBeDefined();
        expect(await fs.pathExists(path.join(dir, 'a.yml'))).toBe(false);
        expect(error.mock.calls.flat().join('\n')).toMatch(/outside the project/);
        process.exitCode = exitCode;
        await runCiInit({ ...args, provider: 'github', out: path.join(dir, 'b.yml'), json: true });
        expect(JSON.parse(write.mock.calls.map((c) => c[0]).join(''))).toMatchObject({ ok: false, error: expect.stringMatching(/outside the project/) });
        expect(await fs.pathExists(path.join(dir, 'b.yml'))).toBe(false);
        for (const type of ALL_TYPES.filter((t) => t !== 'archive')) {
          await expect(generateCi({ provider: 'github', type, org: 'prod' })).resolves.toMatchObject({ type });
        }
      } finally {
        process.exitCode = exitCode;
        error.mockRestore();
        write.mockRestore();
        await fs.remove(dir);
      }
    });
  });
});

describe('generateCi — org backup', () => {
  const text = async (provider, opts = {}) => stripComments((await generateCi({ provider, type: 'backup', org: 'prod', auth: 'jwt', ...opts })).content);
  const doc = async (provider, opts) => yaml.load(await text(provider, opts));

  it.each(PROVIDERS)('G10: %s records, pushes and reports the backup once, and never by force', async (provider) => {
    const t = await text(provider);
    expect(t.match(/monitor backup --org prod --commit --push --notify$/gm)).toHaveLength(1);
    expect(t).not.toMatch(/--force|git push/);
  });

  it.each(PROVIDERS)('G10: %s says who can read the backup, in its header and as a warning', async (provider) => {
    const { content, warnings } = await generateCi({ provider, type: 'backup', org: 'prod', auth: 'jwt' });
    expect(content).toMatch(/can\n# read this repository can read it/);
    expect(warnings).toEqual([expect.stringMatching(/everyone who can read the repository can read .*public/i)]);
  });

  it('G10: github may write contents and nothing else, one run at a time', async () => {
    const wf = await doc('github');
    expect(wf.permissions).toEqual({ contents: 'write' });
    expect(wf.concurrency).toEqual({ group: 'sfdt-backup-prod', 'cancel-in-progress': false });
    expect(wf.on.schedule).toEqual([{ cron: '0 6 * * *' }]);
  });

  it('G10: gitlab pushes with the job token, one run at a time, and the header names the setting that allows it', async () => {
    const job = (await doc('gitlab'))['sfdt-backup'];
    expect(job.resource_group).toBe('sfdt-backup-prod');
    const setUrl = job.script.indexOf('git remote set-url origin "$CI_REPOSITORY_URL"');
    expect(setUrl).toBeGreaterThan(-1);
    expect(setUrl).toBeLessThan(job.script.findIndex((line) => /monitor backup/.test(line)));
    expect((await generateCi({ provider: 'gitlab', type: 'backup', org: 'prod' })).content).toMatch(/Allow Git push requests to the/);
  });

  it('G10: azure keeps the credentials for the push, and the header names the permission it needs', async () => {
    const pipeline = await doc('azure');
    expect(pipeline.steps[0]).toEqual({ checkout: 'self', persistCredentials: true });
    expect(pipeline.trigger).toBe('none');
    expect((await generateCi({ provider: 'azure', type: 'backup', org: 'prod' })).content).toMatch(/allow Contribute and Create/);
  });

  it('G10: bitbucket runs one backup at a time', async () => {
    expect((await doc('bitbucket')).pipelines.custom['sfdt-backup'][0].step['concurrency-group']).toBe('sfdt-backup-prod');
  });

  it('G10: the composite action does not offer it, and says why', async () => {
    await expect(generateCi({ provider: 'github', type: 'backup', runner: 'action', org: 'prod' })).rejects.toThrow(/backup pipelines have/);
  });
});

describe('evidence archive — the restore and store steps, run with stand-ins', () => {
  let dir;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ci-archive-'));
    await fs.ensureDir(path.join(dir, 'bin'));
    await fs.ensureDir(path.join(dir, 'work'));
  });
  afterEach(() => fs.remove(dir));
  const stub = (name, body) => fs.writeFile(path.join(dir, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  const bash = (script, env = {}) => spawnSync('bash', ['-e', '-c', script], {
    cwd: path.join(dir, 'work'), encoding: 'utf8',
    env: { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, HOME: dir, CALLS: path.join(dir, 'calls'), ...env },
  });
  const calls = async () => ((await fs.pathExists(path.join(dir, 'calls'))) ? fs.readFile(path.join(dir, 'calls'), 'utf8') : '');

  const restoreStep = async () => yaml.load((await generateCi({ provider: 'github', type: 'archive', org: 'prod' })).content).jobs.archive.steps.find((s) => s.id === 'restore').run;
  const env = { GITHUB_REPOSITORY: 'o/r', GITHUB_REF_NAME: 'main', ARTIFACT: 'sfdt-evidence-archive-prod' };
  const artifact = (id, created, over = {}) => ({ expired: false, created_at: created, workflow_run: { id, head_branch: 'main', repository_id: 1, head_repository_id: 1, ...over } });
  const gh = (artifacts) => stub('gh', `echo "$@" >> "$CALLS"\nif [ "$1" = api ]; then echo '${JSON.stringify({ artifacts })}'; fi`);

  it('G06: github takes the newest archive of this branch and repository, not one a fork uploaded', async () => {
    await gh([artifact(1, '2026-12-20T06:00:00Z'), artifact(2, '2026-12-21T06:00:00Z'), artifact(3, '2026-12-22T06:00:00Z', { head_repository_id: 9 }), artifact(4, '2026-12-22T07:00:00Z', { head_branch: 'x' })]);
    const r = bash(await restoreStep(), env);
    expect(r.status, r.stderr).toBe(0);
    expect(await calls()).toMatch(/^run download 2 --name sfdt-evidence-archive-prod --dir logs\/evidence-archive$/m);
  });

  it('G06: github treats no archive as a first run, and an API failure as a failure', async () => {
    await gh([]);
    let r = bash(await restoreStep(), env);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/first run/);
    await stub('gh', 'exit 1');
    r = bash(await restoreStep(), env);
    expect(r.status).not.toBe(0);
  });

  const bitbucket = async () => {
    const { script } = yaml.load((await generateCi({ provider: 'bitbucket', type: 'archive', org: 'prod' })).content).pipelines.custom['sfdt-evidence-archive'][0].step;
    return script.filter((s) => !/npm install|sf org login/.test(s)).join('\n').replaceAll('/tmp/', `${dir}/`);
  };
  const curl = (code) => stub('curl', [
    'echo "$@" >> "$CALLS"',
    `if [[ "$*" == *POST* ]]; then exit 0; fi`,
    `if [ ${code} = 200 ]; then cp "$HOME/stored.tar.gz" "$HOME/sfdt-evidence-archive-prod.tar.gz"; fi`,
    `echo -n ${code}`,
  ].join('\n'));

  it('G06: bitbucket restores, stores the archive after a failed comparison, and still fails', async () => {
    await fs.outputFile(path.join(dir, 'old', 'day.json'), '{}');
    spawnSync('tar', ['-czf', path.join(dir, 'stored.tar.gz'), '-C', path.join(dir, 'old'), '.']);
    await curl(200);
    await stub('npx', 'ls logs/evidence-archive; exit 1');
    const r = bash(await bitbucket(), { SFDT_BITBUCKET_TOKEN: 'placeholder', BITBUCKET_REPO_FULL_NAME: 'w/r' });
    expect(r.stdout).toContain('day.json');
    expect(r.status).toBe(1);
    expect(await calls()).toMatch(/-X POST .*files=@.*sfdt-evidence-archive-prod\.tar\.gz/);
  });

  it('G06: with another logDir, github downloads into that folder and bitbucket unpacks, runs and packs it', async () => {
    loadConfig.mockResolvedValue({ defaultOrg: 'devhub', _projectRoot: path.resolve('/project'), logDir: 'build/out' });
    await gh([artifact(2, '2026-12-21T06:00:00Z')]);
    let r = bash(await restoreStep(), env);
    expect(r.status, r.stderr).toBe(0);
    expect(await calls()).toMatch(/^run download 2 --name sfdt-evidence-archive-prod --dir build\/out\/evidence-archive$/m);

    await fs.outputFile(path.join(dir, 'old', 'day.json'), '{}');
    spawnSync('tar', ['-czf', path.join(dir, 'stored.tar.gz'), '-C', path.join(dir, 'old'), '.']);
    await curl(200);
    await stub('npx', 'ls build/out/evidence-archive; echo {} > build/out/evidence-archive/new.json');
    r = bash(await bitbucket(), { SFDT_BITBUCKET_TOKEN: 'placeholder', BITBUCKET_REPO_FULL_NAME: 'w/r' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('day.json');
    expect(await fs.pathExists(path.join(dir, 'work', 'logs'))).toBe(false);
    const packed = spawnSync('tar', ['-tzf', path.join(dir, 'sfdt-evidence-archive-prod.tar.gz')], { encoding: 'utf8' }).stdout;
    expect(packed).toMatch(/^\.\/day\.json$/m);
    expect(packed).toMatch(/^\.\/new\.json$/m);
  });

  it('G06: bitbucket starts fresh on 404, stops on any other answer, and works without a token', async () => {
    await stub('npx', 'echo ran');
    const run = async (code, token) => {
      await curl(code);
      return bash(await bitbucket(), { SFDT_BITBUCKET_TOKEN: token, BITBUCKET_REPO_FULL_NAME: 'w/r' });
    };
    expect((await run(404, 'placeholder'))).toMatchObject({ status: 0, stdout: expect.stringContaining('ran') });
    const bad = await run(500, 'placeholder');
    expect(bad.status).toBe(1);
    expect(bad.stdout).not.toContain('ran');
    expect((await run(500, ''))).toMatchObject({ status: 0, stdout: expect.stringContaining('not kept from run to run') });
  });
});

describe('ci guards', () => {
  it('refuses .. inside a template path value', async () => {
    await expect(
      generateCi({ provider: 'github', type: 'scratch', definitionFile: 'config/../../evil.json' }),
    ).rejects.toThrow(/"scratchDef" is not a file path/);
  });

  it('finds its templates when the CWD is outside the package', async () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(os.tmpdir());
    vi.resetModules();
    try {
      const fresh = await import('../../src/commands/ci.js');
      const r = await fresh.generateCi({ provider: 'github', type: 'monitor', org: 'dev' });
      expect(r.content).toContain('--org dev');
    } finally {
      cwd.mockRestore();
    }
  });

  it('writes a fragment under .sfdt/ci for providers with one user-owned CI file', async () => {
    const write = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
    const mkdir = vi.spyOn(fs, 'ensureDir').mockResolvedValue(undefined);
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      for (const provider of ['gitlab', 'azure', 'bitbucket']) {
        await runCiInit({ provider, type: 'monitor', org: 'dev', force: true, json: true });
      }
      expect(write.mock.calls.map(([file]) => file)).toEqual(
        ['gitlab', 'azure', 'bitbucket'].map((p) => path.join('.sfdt', 'ci', `${p}-monitor.yml`)),
      );
    } finally {
      for (const spy of [write, mkdir, out]) spy.mockRestore();
    }
  });

  it('--print puts warnings on stderr only', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await runCiInit({ provider: 'github', type: 'deploy', auth: 'sfdx-url', org: 'dev', print: true });
      expect(err.mock.calls.flat().join('')).toMatch(/^Warning: .*Refresh Token Rotation/m);
      expect(out.mock.calls.flat().join('')).not.toMatch(/^Warning: /m);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });
});
