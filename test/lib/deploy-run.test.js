import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { teeEnv, describeStartFailure, deployFailureText, deployExitCode } from '../../src/lib/deploy-run.js';

const JOB = '0Af000000000001AAA';
const MODULE = new URL('../../src/lib/deploy-run.js', import.meta.url).href;

describe('G03: runDeploy with a real child process', () => {
  const SF = `#!${process.execPath}
const w = (s) => process.stdout.write(s);
if (process.argv.includes('--async')) w('{"status":0,"result":{"id":"${JOB}"}}');
else w('Deploy ID: ${JOB}\\n');
if (!process.argv.includes('--async')) setTimeout(() => { process.stderr.write('Error: rejected\\n'); w('Component Failures [1]\\n'); process.exitCode = 1; }, 900);
`;
  it.skipIf(process.platform === 'win32')('G03: of a very long output it keeps the end, with the result tables', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-deploy-run-'));
    try {
      fs.writeFileSync(path.join(dir, 'sf'), `#!${process.execPath}\nprocess.stdout.write(process.argv.includes('--async') ? '{"status":0,"result":{"id":"${JOB}"}}' : 'p'.repeat(1_200_000) + 'RESULT TABLE');\n`, { mode: 0o755 });
      const script = `import { runDeploy } from ${JSON.stringify(MODULE)};
        const r = await runDeploy(['project', 'deploy', 'start'], { needJobId: true, capture: true });
        console.log('\\nKEPT ' + JSON.stringify({ length: r.stdout.length, end: r.stdout.slice(-12) }));`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      await new Promise((resolve) => child.on('close', resolve));
      expect(JSON.parse(out.split('\nKEPT ')[1])).toEqual({ length: 1_000_000, end: 'RESULT TABLE' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('G03: shows a watched deploy\'s output while it runs, and returns its job id and failure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-deploy-run-'));
    try {
      fs.writeFileSync(path.join(dir, 'sf'), SF, { mode: 0o755 });
      const script = `import { runDeploy } from ${JSON.stringify(MODULE)};
        const r = await runDeploy(['project', 'deploy', 'start'], { needJobId: true, capture: true });
        console.log('RESULT ' + JSON.stringify({ ok: r.ok, jobId: r.jobId, exit: r.error?.exitCode, stdout: r.stdout, stderr: r.stderr }));`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
      });
      let out = '';
      let err = '';
      let idAt = 0;
      let failureAt = 0;
      child.stdout.on('data', (d) => {
        out += d;
        if (!idAt && out.includes(`Deploy ID: ${JOB}\n`)) idAt = Date.now();
        if (!failureAt && out.includes('Component Failures')) failureAt = Date.now();
      });
      child.stderr.on('data', (d) => { err += d; });
      await new Promise((resolve) => child.on('close', resolve));
      expect(failureAt - idAt).toBeGreaterThan(200);
      expect(err).toContain('Error: rejected');
      expect(JSON.parse(out.split('RESULT ')[1])).toEqual({
        ok: false, jobId: JOB, exit: 1, stdout: `Deploy ID: ${JOB}\nComponent Failures [1]\n`, stderr: 'Error: rejected\n',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('G03: deploy-run helpers', () => {
  it('G03: sf is asked for terminal output only when sfdt writes to a terminal', () => {
    expect(teeEnv({ isTTY: false }, {})).toEqual({});
    const tty = { isTTY: true, columns: 120, getColorDepth: () => 8 };
    expect(teeEnv(tty, {})).toEqual({ CI: 'true', OCLIF_TABLE_SKIP_CI_CHECK: 'true', OCLIF_TABLE_COLUMN_OVERRIDE: '120', FORCE_COLOR: '2' });
    expect(teeEnv(tty, { NO_COLOR: '1', OCLIF_TABLE_COLUMN_OVERRIDE: '90' })).toEqual({ CI: 'true', OCLIF_TABLE_SKIP_CI_CHECK: 'true' });
  });

  it('G03: a conflict is described with both ways to resolve it, which sf leaves out of its JSON', () => {
    const text = describeStartFailure(JSON.stringify({ status: 1, name: 'SourceConflictError', message: 'Conflicts', data: [] })).join('\n');
    expect(text).toMatch(/project retrieve start" with --ignore-conflicts/);
    expect(text).toMatch(/project deploy start" with --ignore-conflicts/);
  });

  it('G03: a start that failed is described from its JSON, or as the text it printed', () => {
    expect(describeStartFailure('{"status":1,"name":"NothingToDeploy","message":"No local changes to deploy.","actions":["Run preview"]}'))
      .toEqual(['NothingToDeploy: No local changes to deploy.', '  Try this: Run preview']);
    expect(describeStartFailure('plain text\n')).toEqual(['plain text']);
    expect(describeStartFailure('')).toEqual([]);
  });

  it('G03: failure text is what sf printed; the error comes first only when the prompt would cut the text', () => {
    const run = { stderr: '\u001b[31mError: x\u001b[39m', error: { message: 'Command failed' } };
    expect(deployFailureText({ ...run, stdout: 'progress' })).toBe('progress\nError: x');
    expect(deployFailureText({ ...run, stdout: 'p'.repeat(12000) })).toBe(`Error: x\n\n${'p'.repeat(12000)}`);
    expect(deployFailureText({ error: run.error })).toBe('Command failed');
  });

  it('G03: the exit code looks at execa\'s one-line message, not at the output it carries', () => {
    const error = { name: 'ExecaError', exitCode: 1, shortMessage: 'Command failed with exit code 1: sf', message: 'Command failed with exit code 1: sf\n\nETIMEDOUT', stderr: 'INVALID_SESSION_ID' };
    expect(deployExitCode({ error, jobId: JOB, stderr: 'INVALID_SESSION_ID' }, { capture: true })).toBe(1);
    expect(deployExitCode({ error, jobId: null, stderr: 'INVALID_SESSION_ID' })).toBe(1);
    const json = { json: true, stdout: '{"name":"NamedOrgNotFoundError"}', stderr: '' };
    expect(deployExitCode({ error, jobId: null, ...json })).toBe(3);
    expect(deployExitCode({ error, jobId: JOB, ...json })).toBe(1);
    expect(deployExitCode({ error: { ...error, exitCode: 2 }, jobId: null, stderr: '' })).toBe(2);
  });
});
