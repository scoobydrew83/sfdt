/**
 * MCP `sfdt_validate` end to end: the real MCP handler starts the real `sfdt deploy` CLI, which
 * runs the real scripts/core/deployment-assistant.sh against a temporary project with a fake `sf`
 * on PATH. Only the MCP transport, the server's own config load and result parking are stubbed.
 *
 * The fake `sf project deploy validate` prints the Deploy ID and the line the installed
 * plugin-deploy-retrieve 4.4.7 prints on success (messages/deploy.metadata.validate.md,
 * info.SuccessfulValidation: "Successfully validated the deployment (%s).").
 * The job id is a placeholder; no org is involved.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const state = vi.hoisted(() => ({ root: '/nowhere', handlers: new Map() }));

vi.mock('@modelcontextprotocol/sdk/server/index.js', () => ({
  Server: class {
    setRequestHandler(schema, handler) {
      state.handlers.set(schema, handler);
    }
    async connect() {}
  },
}));
vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({ StdioServerTransport: vi.fn() }));
vi.mock('@modelcontextprotocol/sdk/types.js', () => ({
  CallToolRequestSchema: 'call-tool',
  ListToolsRequestSchema: 'list-tools',
}));
vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(async () => ({
    _projectRoot: state.root,
    _configDir: path.join(state.root, '.sfdt'),
    logDir: path.join(state.root, 'logs'),
    defaultOrg: 'target',
  })),
  findProjectRoot: vi.fn(() => state.root),
}));
vi.mock('../../src/lib/mcp-parking.js', () => ({
  parkIfNeeded: vi.fn((val) => val),
  getParkedResult: vi.fn(),
}));

import { SfdtMcpServer } from '../../src/lib/mcp-server.js';

const JOB_ID = '0Af000000000001AAA';
const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
case "$1 $2 $3" in
  "org display "*)
    echo '{"status":0,"result":{"username":"user@example.invalid","id":"00D000000000000AAA"}}'
    ;;
  "project deploy validate")
    echo "Deploy ID: ${JOB_ID}"
    echo "Successfully validated the deployment (${JOB_ID})."
    ;;
  "project deploy report")
    echo '{"status":0,"result":{"details":{"runTestResult":{"codeCoverage":[{"numLocations":10,"numLocationsNotCovered":1}]}}}}'
    ;;
esac
exit 0
`;

suite('MCP sfdt_validate', () => {
  let dir;
  const saved = {};

  beforeAll(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-mcp-validate-')));
    state.root = dir;
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'sf'), FAKE_SF, { mode: 0o755 });
    fs.mkdirSync(path.join(dir, '.sfdt'));
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'target', features: {} }));
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}]}');
    fs.mkdirSync(path.join(dir, 'manifest', 'release'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'manifest', 'release', 'rl-1.0.0-package.xml'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata"><version>66.0</version></Package>\n',
    );
    for (const k of ['PATH', 'SF_LOG']) saved[k] = process.env[k];
    process.env.PATH = `${path.join(dir, 'bin')}:${process.env.PATH}`;
    process.env.SF_LOG = path.join(dir, 'sf.log');
    await new SfdtMcpServer().start();
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U002: runs a real validation (sf project deploy validate) and returns the job id', async () => {
    const res = await state.handlers.get('call-tool')({
      params: {
        name: 'sfdt_validate',
        arguments: { targetOrg: 'target', manifest: 'manifest/release/rl-1.0.0-package.xml', testLevel: 'RunLocalTests' },
      },
    });
    const text = res.content[0].text;
    const sfCalls = fs.existsSync(process.env.SF_LOG) ? fs.readFileSync(process.env.SF_LOG, 'utf8') : '';
    expect(sfCalls).toMatch(/project deploy validate --manifest \S*rl-1\.0\.0-package\.xml --target-org target --test-level RunLocalTests/);
    expect(sfCalls).not.toMatch(/project deploy (start|quick)/);

    const body = JSON.parse(text);
    expect(body.status).toBe(0);
    expect(body.result.jobId).toBe(JOB_ID);
    expect(body.result.output).not.toMatch(/\[dry-run\]/);
    expect(body.result.output).not.toMatch(/Deployment completed successfully/);
  }, 60000);

  it('U002: a source directory or job id exported where the server runs cannot turn the validation into a deployment', async () => {
    const before = {
      SFDT_DEPLOY_SOURCE_DIR: process.env.SFDT_DEPLOY_SOURCE_DIR,
      SFDT_VALIDATION_JOB_ID: process.env.SFDT_VALIDATION_JOB_ID,
    };
    fs.mkdirSync(path.join(dir, 'force-app'), { recursive: true });
    fs.writeFileSync(process.env.SF_LOG, '');
    process.env.SFDT_DEPLOY_SOURCE_DIR = 'force-app';
    process.env.SFDT_VALIDATION_JOB_ID = '0Af000000000999AAA';
    try {
      const res = await state.handlers.get('call-tool')({
        params: { name: 'sfdt_validate', arguments: { targetOrg: 'target', manifest: 'manifest/release/rl-1.0.0-package.xml' } },
      });
      const sfCalls = fs.readFileSync(process.env.SF_LOG, 'utf8');
      expect(sfCalls).toMatch(/project deploy validate --manifest \S*rl-1\.0\.0-package\.xml --target-org target/);
      expect(sfCalls).not.toMatch(/project deploy (start|quick)/);
      expect(sfCalls).not.toMatch(/--source-dir/);
      const body = JSON.parse(res.content[0].text);
      expect(body.result.validated).toBe(true);
      expect(body.result.jobId).toBe(JOB_ID);
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 60000);
});

