import { describe, it, expect, vi, afterEach } from 'vitest';
import { askAi, printAiAnswer } from '../../src/lib/ai-answer.js';

const config = {
  features: { ai: true },
  ai: {
    provider: 'http',
    baseURL: 'https://ai.example.invalid/v1',
    apiKeyEnv: 'STUB_AI_KEY',
    headers: { 'X-Literal': 'literal-value-1' },
    headersEnv: { 'X-Gateway': 'STUB_GATEWAY' },
  },
};

const ask = (reply, options = {}) => {
  vi.stubEnv('STUB_AI_KEY', 'plainkey0123456789');
  vi.stubEnv('STUB_GATEWAY', 'Custom say"gateway"secret');
  vi.stubGlobal('fetch', vi.fn(reply));
  return askAi('hello', { config, interactive: true, ...options });
};
const refuses = (body) => async () => new Response(body, { status: 400, statusText: 'Bad Request' });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('askAi', () => {
  it('removes the key and every header value from the reason, also as JSON text or without the scheme', async () => {
    const echoed = JSON.stringify({ key: 'x plainkey0123456789', a: 'Custom say"gateway"secret', b: 'only say"gateway"secret', c: 'literal-value-1' });
    const { problem } = await ask(refuses(echoed));
    expect(problem).toContain('HTTP 400 Bad Request');
    expect(problem).not.toMatch(/plainkey|gateway|literal-value/);
  });

  it('removes the key from an error thrown by the request itself, and a password from the address', async () => {
    const { problem } = await ask(async () => {
      throw new Error('"Bearer plainkey0123456789" is invalid for https://user:hunter22@ai.example.invalid/v1');
    });
    expect(problem).toMatch(/^The AI provider failed: HTTP provider request failed: /);
    expect(problem).not.toMatch(/plainkey|hunter22/);
  });

  it('gives a long reason of several lines as one line that keeps its start and its end', async () => {
    const { problem } = await ask(refuses(`first line\n\n${'x'.repeat(5000)}\nlast line`));
    expect(problem).toContain('first line');
    expect(problem).toContain('last line.');
    expect(problem).not.toContain('\n');
    expect(problem.length).toBeLessThan(700);
  });
});

describe('printAiAnswer', () => {
  it('keeps tabs and line breaks and shows other control characters', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    printAiAnswer({ answer: 'if (a) {\n\treturn;\u001b[2J\n}', printed: false });
    expect(log.mock.calls).toEqual([['if (a) {\n\treturn;\\x1b[2J\n}']]);
  });
});
