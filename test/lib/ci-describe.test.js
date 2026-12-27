import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';

import { describeCi } from '../../src/lib/ci-describe.js';
import { registerCiCommand } from '../../src/commands/ci.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'sfdt-ci-describe-'));
  const write = (rel, data) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  };
  mkdirSync(path.join(root, 'force-app'), { recursive: true });
  write('sfdx-project.json', {
    packageDirectories: [{ path: 'force-app', default: true }],
    sourceApiVersion: '66.0',
  });
  write('.sfdt/config.json', {
    projectName: 'placeholder-project',
    defaultOrg: 'dev-sandbox',
    defaultBranch: 'main',
    manifestDir: 'manifest/release',
    releaseNotesDir: 'release-notes',
    deployment: {
      coverageThreshold: 80,
      keyClasses: ['PlaceholderService'],
      preflight: { enforceTests: true, enforceGitClean: true, strict: false },
      smart: { enabled: true, deltaBase: 'main', assumeProd: false },
    },
    features: { ai: false },
    ci: { authMethod: 'jwt', environment: 'production', runner: 'npx' },
  });
  write('.sfdt/environments.json', {
    environments: {
      staging: { orgAlias: 'staging-sandbox', coverageThreshold: 75 },
      production: { orgAlias: 'prod-org', coverageThreshold: 90, parallelTests: false },
    },
  });
  write('.sfdt/quality-baseline.json', { version: 1, violations: {} });
  write('.github/workflows/sfdt-deploy.yml', 'name: sfdt deploy\n');
  write('.github/workflows/unrelated.yml', 'name: other\n');
  write('.sfdt/ci/gitlab-release.yml', 'stages: []\n');
  return root;
}

describe('sfdt ci describe', () => {
  let root;
  beforeEach(() => {
    root = makeProject();
    process.exitCode = undefined;
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('G14: describes the project, target orgs, gates and release settings from the project config', async () => {
    const d = await describeCi(root);
    expect(d.project).toMatchObject({
      name: 'placeholder-project',
      defaultOrg: 'dev-sandbox',
      defaultBranch: 'main',
      sourceApiVersion: '66.0',
      packageDirectories: [{ path: 'force-app', default: true }],
    });
    expect(d.targets).toEqual([
      { name: 'staging', orgAlias: 'staging-sandbox', coverageThreshold: 75 },
      { name: 'production', orgAlias: 'prod-org', coverageThreshold: 90, parallelTests: false },
    ]);
    expect(d.gates.coverageThreshold).toBe(80);
    expect(d.gates.keyClasses).toEqual(['PlaceholderService']);
    expect(d.gates.preflight).toMatchObject({ enforceTests: true, enforceGitClean: true, strict: false });
    expect(d.gates.smartDeploy).toMatchObject({ enabled: true, deltaBase: 'main' });
    expect(d.gates.qualityBaseline).toEqual({ path: '.sfdt/quality-baseline.json', present: true });
    expect(d.release).toMatchObject({
      manifestDir: 'manifest/release',
      manifestLayout: 'flat',
      changelogDir: 'changelogs',
      releaseNotesDir: 'release-notes',
    });
  });

  it('G14: reads an older environments.json that holds the map at the top level', async () => {
    writeFileSync(path.join(root, '.sfdt/environments.json'), JSON.stringify({ staging: { orgAlias: 'staging-sandbox' } }));
    const d = await describeCi(root);
    expect(d.targets).toEqual([{ name: 'staging', orgAlias: 'staging-sandbox' }]);
  });

  it('G14: lists the sfdt pipelines on disk and the secret names (never values) the auth method needs', async () => {
    const d = await describeCi(root);
    expect(d.ci).toMatchObject({ authMethod: 'jwt', environment: 'production', runner: 'npx' });
    expect(d.ci.secretNames).toEqual(['SFDX_CONSUMER_KEY', 'SFDX_JWT_SECRET_KEY', 'SFDX_USERNAME']);
    expect(d.pipelines).toEqual([
      { provider: 'github', type: 'deploy', file: '.github/workflows/sfdt-deploy.yml' },
      { provider: 'gitlab', type: 'release', file: '.sfdt/ci/gitlab-release.yml' },
    ]);
  });

  it('G14: sfdt ci describe --json prints the description in the JSON envelope', async () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    const program = new Command();
    program.exitOverride();
    registerCiCommand(program);
    await program.parseAsync(['node', 'sfdt', 'ci', 'describe', '--json']);
    const printed = JSON.parse(stdout.mock.calls.map((c) => c[0]).join(''));
    expect(printed.status).toBe(0);
    expect(printed.warnings).toEqual([]);
    expect(printed.result.project.name).toBe('placeholder-project');
    expect(printed.result.targets).toHaveLength(2);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('G14: sfdt ci describe --json outside an sfdt project prints an error envelope', async () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), 'sfdt-ci-describe-empty-'));
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'cwd').mockReturnValue(empty);
    try {
      const program = new Command();
      program.exitOverride();
      registerCiCommand(program);
      await program.parseAsync(['node', 'sfdt', 'ci', 'describe', '--json']);
      const printed = JSON.parse(stdout.mock.calls.map((c) => c[0]).join(''));
      expect(printed.status).not.toBe(0);
      expect(printed.message).toMatch(/sfdt init/);
      expect(process.exitCode).not.toBe(0);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
