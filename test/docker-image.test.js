import { describe, it, expect, beforeAll } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import * as yaml from 'js-yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let dockerfile;
let workflow;
let workflowText;

beforeAll(async () => {
  dockerfile = await fs.readFile(path.join(ROOT, 'Dockerfile'), 'utf-8');
  workflowText = await fs.readFile(path.join(ROOT, '.github', 'workflows', 'docker-publish.yml'), 'utf-8');
  workflow = yaml.load(workflowText);
});

/** The packages named by every `apt-get install` in the Dockerfile. */
function aptPackages(text) {
  const joined = text.replace(/\\\n/g, ' ');
  const pkgs = [];
  for (const m of joined.matchAll(/apt-get install([^&\n]*)/g)) {
    pkgs.push(...m[1].split(/\s+/).filter((w) => w && !w.startsWith('-')));
  }
  return pkgs;
}

describe('sfdt image runtimes for Code Analyzer', () => {
  it('U073: installs a Java runtime (pmd, cpd, sfge engines) and Python (flow engine)', () => {
    const pkgs = aptPackages(dockerfile);
    expect(pkgs.some((p) => /^(default-jre-headless|openjdk-\d+-jre-headless)$/.test(p))).toBe(true);
    expect(pkgs).toContain('python3');
    for (const p of ['git', 'bash', 'jq', 'curl']) expect(pkgs).toContain(p);
  });
});

describe('weekly image rebuild', () => {
  it('U074: the publish workflow runs on a weekly schedule', () => {
    const schedule = workflow.on.schedule;
    expect(Array.isArray(schedule) && schedule.length).toBeTruthy();
    const [min, hour, dom, month, dow] = schedule[0].cron.trim().split(/\s+/);
    expect(min).toMatch(/^\d+$/);
    expect(hour).toMatch(/^\d+$/);
    expect(dom).toBe('*');
    expect(month).toBe('*');
    expect(dow).toMatch(/^[0-6]$/);
    expect(workflow.on.release).toBeTruthy();
    expect(workflow.on.workflow_dispatch).toBeTruthy();
    expect(workflow.on.workflow_call).toBeTruthy();
  });

  it('U074: a scheduled run rebuilds the latest published sfdt, not the branch version', () => {
    const steps = workflow.jobs['docker-publish'].steps;
    const resolve = steps.find((s) => s.id === 'ver');
    expect(resolve.run).toMatch(/schedule/);
    expect(resolve.run).toMatch(/npm view @sfdt\/cli(@latest)? version/);
  });

  it('U074: the Salesforce CLI version is a build argument, so a new CLI release busts the layer cache', () => {
    expect(dockerfile).toMatch(/^ARG SF_CLI_VERSION=latest$/m);
    expect(dockerfile).toMatch(/npm install -g "?@salesforce\/cli@\$\{SF_CLI_VERSION\}"?/);
    const steps = workflow.jobs['docker-publish'].steps;
    const build = steps.find((s) => String(s.uses || '').startsWith('docker/build-push-action'));
    expect(build.with['build-args']).toMatch(/SF_CLI_VERSION=\$\{\{ steps\.\w+\.outputs\.sf_cli_version \}\}/);
    expect(build.with.pull).toBe(true);
  });
});
