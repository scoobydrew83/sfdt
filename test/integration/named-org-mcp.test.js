/**
 * MCP tools act on the org the caller named.
 *
 * Starts the real `sfdt mcp start` server over stdio in a throwaway project and
 * calls its tools with an MCP client. The Salesforce CLI's default target org
 * (`default-org`) differs from the org named in the tool arguments
 * (`named-org`); a fake `sf` on PATH records every call (test/helpers/fake-sf.js).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createFakeSfProject, flagValue, SFDT_BIN, NAMED_ORG, DEFAULT_ORG } from '../helpers/fake-sf.js';

// Each test starts the real MCP server, the CLI and `sf` processes: more than the default 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const PACKAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
  <types><members>Alpha</members><name>ApexClass</name></types>
  <version>68.0</version>
</Package>
`;

let project;
let client;

async function startMcp(extraEnv = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SFDT_BIN, 'mcp', 'start'],
    cwd: project.dir,
    env: project.env(extraEnv),
    stderr: 'ignore',
  });
  client = new Client({ name: 'named-org-test', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport);
}

async function callTool(name, args) {
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
  const text = res.content?.[0]?.text ?? '';
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* some tools answer with plain text */
  }
  return { res, text, json };
}

const calls = (id) => project.calls().filter((c) => c.command === id);
const orgsOfRetrievedFiles = (rel) => [
  ...new Set(
    project.filesUnder(rel).map((f) => JSON.parse(fs.readFileSync(path.join(project.dir, rel, f), 'utf8')).org),
  ),
];

beforeEach(async () => {
  project = createFakeSfProject();
});

afterEach(async () => {
  await client?.close().catch(() => {});
  client = null;
  project?.cleanup();
});

describe('MCP tools and the named org', () => {
  it('U115: sfdt_monitor check=backup reads the org in its arguments, not the Salesforce CLI default org', async () => {
    await startMcp();
    const { json, text } = await callTool('sfdt_monitor', { org: NAMED_ORG, check: 'backup' });
    expect(json, text).toMatchObject({ id: 'backup', status: 'ok', retrieved: 3 });

    const retrieves = calls('project:retrieve:start');
    expect(retrieves).toHaveLength(2);
    for (const call of retrieves) {
      expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
      expect(call.env.SF_TARGET_ORG).toBe(DEFAULT_ORG);
    }
    expect(orgsOfRetrievedFiles('monitoring-backup')).toEqual([NAMED_ORG]);
  });

  it('U116: sfdt_monitor check=backup writes into the backup folder, not the working source tree', async () => {
    await startMcp();
    const { json, text } = await callTool('sfdt_monitor', { org: NAMED_ORG, check: 'backup' });
    expect(json, text).toMatchObject({ id: 'backup', status: 'ok' });
    expect(json.outDir.startsWith(path.join(project.dir, 'monitoring-backup') + path.sep)).toBe(true);
    const retrieves = calls('project:retrieve:start');
    expect(retrieves.length).toBeGreaterThan(0);
    for (const call of retrieves) {
      // Neither the working directory nor the output directory of a retrieve is in the project.
      expect(path.relative(project.dir, call.cwd).startsWith('..')).toBe(true);
      expect(path.relative(project.dir, flagValue(call.argv, '--output-dir')).startsWith('..')).toBe(true);
    }
    expect(project.filesUnder(json.outDir)).toHaveLength(3);
    expect(project.filesUnder('force-app')).toEqual([]);
  });

  it('U041: sfdt_retrofit retrieves from its source org, not the Salesforce CLI default org', async () => {
    // retrofit commits what it retrieved, so the project has to be a git repository.
    project.initGit();
    await startMcp();
    await callTool('sfdt_retrofit', {
      source: NAMED_ORG,
      target: DEFAULT_ORG,
      metadata: 'ApexClass',
      confirmExecution: true,
    });

    const retrieves = calls('project:retrieve:start');
    expect(retrieves).toHaveLength(2);
    for (const call of retrieves) {
      expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
      expect(call.env.SF_TARGET_ORG).toBe(DEFAULT_ORG);
    }
    expect(orgsOfRetrievedFiles('force-app')).toEqual([NAMED_ORG]);
    // The retrofit commit holds the source org's content.
    const show = project.git('show', '--stat', '--format=%s', 'HEAD').stdout;
    expect(show).toContain(`retrofit metadata from ${NAMED_ORG}`);
    expect(show).toContain('Alpha.retrieved.json');
  });

  it('sfdt_deploy (manifest) deploys to targetOrg, not to defaultOrg of the sfdt config (guard for U003)', async () => {
    fs.mkdirSync(path.join(project.dir, 'manifest', 'release'), { recursive: true });
    fs.writeFileSync(path.join(project.dir, 'manifest', 'release', 'rl-1.0.0-package.xml'), PACKAGE_XML);
    project.initGit(); // the deploy runs preflight, which needs a clean git tree
    await startMcp();
    await callTool('sfdt_deploy', {
      targetOrg: NAMED_ORG,
      manifest: 'manifest/release/rl-1.0.0-package.xml',
      testLevel: 'NoTestRun',
      confirmExecution: true,
      confirmOrg: NAMED_ORG, // this client cannot ask a person, and the org is no confirmed sandbox
    });

    const deploys = calls('project:deploy:start');
    expect(deploys.length).toBeGreaterThan(0);
    for (const call of deploys) expect(flagValue(call.argv, '--target-org')).toBe(NAMED_ORG);
    // No sf call of the run went to the other org.
    expect(project.calls().filter((c) => c.org === DEFAULT_ORG)).toEqual([]);
  });
});
