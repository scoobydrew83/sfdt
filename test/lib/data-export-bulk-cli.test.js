import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScriptedSf } from '../helpers/scripted-sf.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../bin/sfdt.js');
const fixture = (name) => fs.readFileSync(path.resolve(HERE, '../fixtures/sf-2.161.16', name), 'utf8');
const CSV = fixture('data-export-bulk.csv');

describe.skipIf(process.platform === 'win32')('sfdt data export as a process, with a stand-in sf', () => {
  let sf;
  let dir;
  let setDir;

  function project(rules, operations) {
    sf = createScriptedSf(rules);
    dir = path.join(sf.root, 'project');
    setDir = path.join(dir, '.sfdt', 'data', 'seed');
    fs.mkdirSync(setDir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'dev', features: {} }));
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"68.0"}');
    fs.writeFileSync(path.join(setDir, 'bulk.json'), JSON.stringify({ operations }));
  }
  const run = (args) => spawnSync(process.execPath, [CLI, 'data', 'export', ...args], { cwd: dir, env: sf.env({ HOME: sf.root }), encoding: 'utf8', timeout: 60_000 });

  afterEach(() => sf?.cleanup());

  it('U127: writes the CSV of each query and exits 0', () => {
    project(
      [{ match: ['data', 'export', 'bulk'], stdout: fixture('data-export-bulk-records.json'), writes: { flag: '--output-file', content: CSV } }],
      [{ sobject: 'Account', file: 'accounts.csv', query: 'SELECT Id, Name FROM Account' }],
    );
    const res = run(['seed', '--wait', '2', '--json']);
    expect(sf.calls()).toEqual([
      ['data', 'export', 'bulk', '--query', 'SELECT Id, Name FROM Account', '--output-file', path.join(setDir, 'accounts.csv.partial'), '--result-format', 'csv', '--wait', '2', '--target-org', 'dev', '--json'],
    ]);
    expect(res.status).toBe(0);
    const envelope = JSON.parse(res.stdout);
    expect(envelope.status).toBe(0);
    expect(envelope.result.operations).toEqual([{ sobject: 'Account', file: 'accounts.csv', status: 'ok', records: 7, outputFile: path.join(setDir, 'accounts.csv') }]);
    expect(fs.readFileSync(path.join(setDir, 'accounts.csv'), 'utf8')).toBe(CSV);
    expect(fs.readdirSync(setDir).sort()).toEqual(['accounts.csv', 'bulk.json']);
  });

  it('U127: an export that does not finish in time exits 1 and names the job, with and without --json', () => {
    project(
      [{ match: ['data', 'export', 'bulk'], exitCode: 1, stdout: fixture('data-export-bulk-wait-ended.json') }],
      [{ sobject: 'Account', file: 'accounts.csv', query: 'SELECT Id, Name FROM Account' }],
    );
    const json = run(['seed', '--json']);
    expect(json.status).toBe(1);
    const { result } = JSON.parse(json.stdout);
    expect(result.errorCount).toBe(1);
    expect(result.operations[0]).toMatchObject({ status: 'error', jobId: '750000000000039AAA' });
    expect(result.operations[0].error).toMatch(/did not finish within 10 minute\(s\): job 750000000000039AAA/);

    const text = run(['seed']);
    expect(text.status).toBe(1);
    expect(text.stdout + text.stderr).toMatch(/job 750000000000039AAA/);
    expect(fs.readdirSync(setDir)).toEqual(['bulk.json']);
  });

  it('U127: a query that sf refuses exits 1 with what sf said, and leaves no file', () => {
    project(
      [{ match: ['data', 'export', 'bulk'], exitCode: 1, stdout: fixture('data-export-bulk-bad-query.json') }],
      [{ sobject: 'Account', file: 'accounts.csv', query: 'SELECT Nope FROM Account' }],
    );
    const res = run(['seed', '--json']);
    expect(res.status).toBe(1);
    expect(JSON.parse(res.stdout).result.operations[0].error).toMatch(/No such column 'Nope' on entity 'Account'/);
    expect(fs.readdirSync(setDir)).toEqual(['bulk.json']);
  });
});
