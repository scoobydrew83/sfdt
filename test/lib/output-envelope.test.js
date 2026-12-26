import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { emitJson, emitJsonError } from '../../src/lib/output.js';

let printed;
let before;
beforeEach(() => {
  before = process.exitCode;
  process.exitCode = undefined;
  printed = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    printed.push(String(text));
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = before;
});
const envelope = () => JSON.parse(printed.join(''));

describe('the JSON envelope and the exit code', () => {
  it('U116: a result is printed with status 0 and the exit code is left alone', () => {
    emitJson({ ok: true }, { warnings: ['careful'] });
    expect(envelope()).toEqual({ status: 0, result: { ok: true }, warnings: ['careful'] });
    expect(process.exitCode).toBeUndefined();
  });

  it('U116: a result whose command exits non-zero carries that exit code as its status, and sets it', () => {
    emitJson({ status: 'error', summary: 'refused' }, { exitCode: 1 });
    expect(envelope()).toEqual({ status: 1, result: { status: 'error', summary: 'refused' }, warnings: [] });
    expect(process.exitCode).toBe(1);
  });

  it('U116: something that is not an exit code is not printed as one', () => {
    for (const exitCode of [undefined, null, '1', 1.5, NaN]) {
      printed = [];
      emitJson({}, { exitCode });
      expect(envelope().status).toBe(0);
      expect(process.exitCode).toBeUndefined();
    }
  });

  it('U116: an error is printed with the same number as status, exitCode and process exit code', () => {
    emitJsonError(new Error('no org'));
    expect(envelope()).toMatchObject({ status: 1, exitCode: 1, name: 'Error', message: 'no org' });
    expect(process.exitCode).toBe(1);
  });
});
