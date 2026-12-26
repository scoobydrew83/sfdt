import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'host', 'src', 'index.js');
const MB = 1024 * 1024;

const frame = (message) => {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
};
const frames = (buffer) => {
  const out = [];
  for (let at = 0; at + 4 <= buffer.length; ) {
    const length = buffer.readUInt32LE(at);
    if (at + 4 + length > buffer.length) break;
    out.push(JSON.parse(buffer.subarray(at + 4, at + 4 + length)));
    at += 4 + length;
  }
  return out;
};

let dir;
let child;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-host-')));
});
afterEach(() => {
  child?.kill('SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Start the host with an `sfdt` on PATH that takes a moment to answer. */
function start(args = [HOST], env = {}) {
  fs.writeFileSync(path.join(dir, 'sfdt'), '#!/bin/sh\n/bin/sleep 0.4\necho 1.2.3\n', { mode: 0o755 });
  child = spawn(process.execPath, args, { cwd: dir, env: { ...process.env, PATH: dir, SFDT_PROJECT_ROOT: dir, ...env } });
  const chunks = [];
  child.stdout.on('data', (chunk) => chunks.push(chunk));
  child.stdin.on('error', () => {});
  const closed = new Promise((resolve) => child.on('close', (code) => resolve({ code, answers: frames(Buffer.concat(chunks)) })));
  const answered = async (count) => {
    while (frames(Buffer.concat(chunks)).length < count) await new Promise((resolve) => setTimeout(resolve, 10));
    return frames(Buffer.concat(chunks));
  };
  return { closed, answered };
}

describe.skipIf(process.platform === 'win32')('native host on standard input', () => {
  it('answers requests one at a time, in the order they came', async () => {
    const { answered } = start();
    child.stdin.write(frame({ requestId: 'slow', kind: 'version' }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    child.stdin.write(frame({ requestId: 'fast', kind: 'ping' }));
    expect((await answered(2)).map((a) => a.requestId)).toEqual(['slow', 'fast']);
  });

  it('refuses a length no request has, before it reserves the memory', async () => {
    const { closed } = start();
    child.stdin.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
    child.stdin.end();
    const { code, answers } = await closed;
    expect(answers).toEqual([expect.objectContaining({ ok: false, requestId: 'oversized' })]);
    expect(code).toBe(1);
  });

  it('refuses input that piles up behind a request being answered', async () => {
    const { closed } = start();
    child.stdin.write(frame({ requestId: 'slow', kind: 'version' }));
    const big = Buffer.alloc(5 * MB);
    big.writeUInt32LE(4 * MB, 0);
    child.stdin.write(big);
    const { code, answers } = await closed;
    expect(answers.at(-1)).toMatchObject({ ok: false, requestId: 'overflow' });
    expect(code).toBe(1);
  });

  it('answers with an error that names the request when the result is too large for Chrome', async () => {
    fs.mkdirSync(path.join(dir, 'logs'));
    for (const name of ['audit-latest.json', 'monitor-latest.json']) {
      fs.writeFileSync(path.join(dir, 'logs', name), JSON.stringify({ data: { checks: ['x'.repeat(2 * MB)] } }));
    }
    const { answered } = start();
    child.stdin.write(frame({ requestId: 'big', kind: 'org-health' }));
    const [answer] = await answered(1);
    expect(answer).toMatchObject({ ok: false, requestId: 'big' });
    expect(answer.error).toMatch(/too large/);
  });

  it('gives its own version when there is no sfdt on PATH', async () => {
    const { answered } = start([HOST], { PATH: path.join(dir, 'nothing') });
    child.stdin.write(frame({ requestId: 'v', kind: 'version' }));
    expect((await answered(1))[0].data.version).toMatch(/^host-\d/);
  });

  it('does not wait for input when it is only imported', async () => {
    const { closed } = start(['--input-type=module', '-e', `await import(${JSON.stringify(HOST)})`]);
    expect((await closed).code).toBe(0);
  }, 8000);
});
