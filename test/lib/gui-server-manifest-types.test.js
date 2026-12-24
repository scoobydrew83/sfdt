/**
 * U014: the dashboard's type pickers and local member lists come from the
 * Salesforce metadata registry, through the same inventory `sfdt compare`
 * uses. No fs or glob mock here: the routes scan the fixture project
 * (test/fixtures/registry-project) for real.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('../../src/lib/update-checker.js', async (importActual) => ({
  ...(await importActual()),
  fetchLatestVersion: vi.fn().mockResolvedValue('1.0.0'),
}));

import request from 'supertest';
import { createGuiApp } from '../../src/lib/gui-server/index.js';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'registry-project');

const CONFIG = {
  _projectRoot: PROJECT,
  _configDir: path.join(PROJECT, '.sfdt'),
  projectName: 'Registry Project',
  defaultOrg: 'dev',
  sourceApiVersion: '68.0',
  defaultSourcePath: 'force-app/main/default',
  manifestDir: 'manifest/release',
  logDir: path.join(PROJECT, 'logs'),
  features: {},
};

let app;

beforeAll(() => {
  app = createGuiApp(CONFIG, '0.0.0-test', 7654);
});

afterAll(async () => {
  await app.cleanup?.();
});

describe('GET /api/manifest/types', () => {
  it('U014: lists the types present in the local source, resolved through the registry', async () => {
    const res = await request(app).get('/api/manifest/types');
    expect(res.status).toBe(200);
    // Not in the picker list the pages used to hard-code:
    for (const type of ['CompactLayout', 'ListView', 'RecordType', 'CustomLabel', 'Bot', 'BotVersion', 'ApexTrigger']) {
      expect(res.body.types, type).toContain(type);
    }
    // Types with nothing in the local source are not offered: their member list would be empty.
    expect(res.body.types).not.toContain('Dashboard');
    expect(res.body.types).toEqual([...res.body.types].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
  });

  it('U014: also returns every type the Salesforce registry knows, with the registry version', async () => {
    const res = await request(app).get('/api/manifest/types');
    expect(res.body.registryTypes.length).toBeGreaterThan(500);
    for (const type of ['ApexClass', 'CustomField', 'UIBundle', 'AiAgentDefinition', 'AiAgentDefinitionVersion']) {
      expect(res.body.registryTypes, type).toContain(type);
    }
    expect(res.body.registryVersion).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('GET /api/manifest/discover (registry-backed)', () => {
  it('U014: returns members for a type the old glob table had no row for', async () => {
    const compact = await request(app).get('/api/manifest/discover?type=CompactLayout');
    expect(compact.status).toBe(200);
    expect(compact.body.members).toEqual(['Invoice__c.Summary']);

    const labels = await request(app).get('/api/manifest/discover?type=CustomLabel&exclude=Farewell');
    expect(labels.body.members).toEqual(['Greeting']);
  });

  it('U014: names folder members the way package.xml does', async () => {
    const res = await request(app).get('/api/manifest/discover?type=EmailTemplate');
    expect(res.body.members).toEqual(['Support', 'Support/Welcome']);
  });

  it('every type the types route offers has at least one member', async () => {
    const { body } = await request(app).get('/api/manifest/types');
    for (const type of body.types) {
      const res = await request(app).get(`/api/manifest/discover?type=${encodeURIComponent(type)}`);
      expect(res.body.members.length, type).toBeGreaterThan(0);
    }
  });
});
