import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadConfig, validateConfig } from '../../src/lib/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('U153: the Salesforce MCP client and its mcp.salesforce.* config are gone', () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-u153-'));
    fs.writeFileSync(
      path.join(dir, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }),
    );
    fs.mkdirSync(path.join(dir, '.sfdt'));
    fs.mkdirSync(path.join(dir, 'force-app'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const writeConfig = (mcp) =>
    fs.writeFileSync(
      path.join(dir, '.sfdt', 'config.json'),
      JSON.stringify({ defaultOrg: 'dev', features: {}, mcp }),
    );

  it('U153: src/lib/mcp-client.js no longer exists and nothing in src imports it', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/lib/mcp-client.js'))).toBe(false);
    const hits = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|jsx|mjs)$/.test(e.name) && /mcp-client\.js|SalesforceMcpClient/.test(fs.readFileSync(p, 'utf8'))) {
          hits.push(path.relative(ROOT, p));
        }
      }
    };
    walk(path.join(ROOT, 'src'));
    expect(hits).toEqual([]);
  });

  it('U153: the config template and schema no longer carry mcp.enabled or mcp.salesforce', () => {
    const template = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'src/templates/sfdt.config.json'), 'utf8'),
    );
    const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/lib/config-schema.json'), 'utf8'));
    expect(template.mcp.enabled).toBeUndefined();
    expect(template.mcp.salesforce).toBeUndefined();
    expect(template.mcp.parking).toBeDefined();
    expect(schema.properties.mcp.properties.enabled).toBeUndefined();
    expect(schema.properties.mcp.properties.salesforce).toBeUndefined();
    expect(schema.properties.mcp.properties.parking).toBeDefined();
  });

  it('U153: an existing config that still sets mcp.enabled and mcp.salesforce loads, drops them and says so', async () => {
    writeConfig({
      enabled: true,
      salesforce: { transport: 'stdio', command: 'sf', args: ['mcp', 'start'] },
      parking: { enabled: true },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const config = await loadConfig(dir);

    expect(config.mcp.enabled).toBeUndefined();
    expect(config.mcp.salesforce).toBeUndefined();
    expect(config.mcp.parking).toEqual({ enabled: true });
    const message = warn.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(message).toContain('mcp.enabled');
    expect(message).toContain('mcp.salesforce');
    expect(message).toMatch(/ignored|no longer/i);
  });

  it('U153: a config without the old keys loads silently', async () => {
    writeConfig({ parking: { enabled: true } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loadConfig(dir);
    expect(warn).not.toHaveBeenCalled();
  });

  it('still rejects other unknown keys under mcp (the legacy drop is only for the two removed keys)', () => {
    expect(() =>
      validateConfig({ defaultOrg: 'dev', features: {}, mcp: { bogus: 1 } }),
    ).toThrow(/"mcp" contains unknown key "bogus"/);
  });
});
