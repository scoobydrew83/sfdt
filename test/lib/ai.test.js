import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

import { execa } from 'execa';
import {
  getConfiguredProvider,
  isAiAvailable,
  aiUnavailableMessage,
  runAiPrompt,
  streamAiResponse,
} from '../../src/lib/ai.js';

function makeConfig(overrides = {}) {
  return {
    features: { ai: true },
    ai: { provider: 'claude' },
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

function claudeAnswerProc() {
  const proc = Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
  proc.stdout = (async function* () {
    yield `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })}\n`;
  })();
  return proc;
}

describe('getConfiguredProvider', () => {
  it('returns "claude" when config is undefined', () => {
    expect(getConfiguredProvider(undefined)).toBe('claude');
  });

  it('returns "claude" when config.ai is not set', () => {
    expect(getConfiguredProvider({})).toBe('claude');
  });

  it('returns "claude" when config.ai.provider is not set', () => {
    expect(getConfiguredProvider({ ai: {} })).toBe('claude');
  });

  it('returns the configured provider when set to gemini', () => {
    expect(getConfiguredProvider({ ai: { provider: 'gemini' } })).toBe('gemini');
  });

  it('returns the configured provider when set to openai', () => {
    expect(getConfiguredProvider({ ai: { provider: 'openai' } })).toBe('openai');
  });

  it('returns the configured provider for arbitrary values', () => {
    expect(getConfiguredProvider({ ai: { provider: 'myai' } })).toBe('myai');
  });
});

describe('aiUnavailableMessage', () => {
  it('returns claude install message when provider is claude', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'claude' } });
    expect(msg).toContain('Claude CLI');
    expect(msg).toContain('docs.anthropic.com');
  });

  it('returns claude install message when no provider configured (fallback)', () => {
    const msg = aiUnavailableMessage({});
    expect(msg).toContain('Claude CLI');
  });

  it('returns gemini install message when provider is gemini', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'gemini' } });
    expect(msg).toContain('Gemini CLI');
  });

  it('returns codex install message when provider is openai', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'openai' } });
    expect(msg).toContain('Codex CLI');
  });

  it('returns unknown provider message for unrecognised provider', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'myai' } });
    expect(msg).toContain('Unknown AI provider');
    expect(msg).toContain('"myai"');
    expect(msg).toContain('claude, gemini, openai');
  });
});

describe('isAiAvailable (feature gate)', () => {
  it('returns false when features.ai is falsy (false)', async () => {
    const result = await isAiAvailable({ features: { ai: false } });
    expect(result).toBe(false);
    expect(execa).not.toHaveBeenCalled();
  });

  it('returns false when features.ai is absent', async () => {
    const result = await isAiAvailable({ features: {} });
    expect(result).toBe(false);
    expect(execa).not.toHaveBeenCalled();
  });

  it('returns false when config is undefined', async () => {
    const result = await isAiAvailable(undefined);
    expect(result).toBe(false);
    expect(execa).not.toHaveBeenCalled();
  });

  it('returns false for unknown provider even when features.ai is true', async () => {
    const result = await isAiAvailable({
      features: { ai: true },
      ai: { provider: 'unknown-provider' },
    });
    expect(result).toBe(false);
  });
});

describe('isAiAvailable (provider delegation)', () => {
  it('delegates to isClaudeAvailable when provider is claude', async () => {
    execa.mockResolvedValue({ exitCode: 0 });
    vi.resetModules();

    const { isAiAvailable: fresh } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });
    const result = await fresh(config);

    expect(result).toBe(true);
    expect(execa).toHaveBeenCalledWith('claude', ['--version'], expect.any(Object));
  });

  it('delegates to isGeminiAvailable when provider is gemini', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: '0.40.0\n' });
    vi.resetModules();

    const { isAiAvailable: fresh } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'gemini' } });
    const result = await fresh(config);

    expect(result).toBe(true);
    expect(execa).toHaveBeenCalledWith('gemini', ['--version'], expect.any(Object));
  });

  it('delegates to isCodexAvailable when provider is openai', async () => {
    execa.mockResolvedValue({ exitCode: 0 });
    vi.resetModules();

    const { isAiAvailable: fresh } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'openai' } });
    const result = await fresh(config);

    expect(result).toBe(true);
    expect(execa).toHaveBeenCalledWith('codex', ['--version'], expect.any(Object));
  });

  it('returns false when provider CLI exits with non-zero code', async () => {
    execa.mockResolvedValue({ exitCode: 1 });
    vi.resetModules();

    const { isAiAvailable: fresh } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });
    const result = await fresh(config);

    expect(result).toBe(false);
  });

  it('returns false when provider CLI check throws', async () => {
    execa.mockRejectedValue(new Error('ENOENT'));
    vi.resetModules();

    const { isAiAvailable: fresh } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });
    const result = await fresh(config);

    expect(result).toBe(false);
  });
});

describe('Gemini CLI minimum version', () => {
  const config = makeConfig({ ai: { provider: 'gemini' } });
  const load = async (stdout) => {
    execa.mockResolvedValue({ exitCode: 0, stdout, stderr: '' });
    vi.resetModules();
    return import('../../src/lib/ai.js');
  };

  it.each(['0.39.0', '0.9.0', '0.40.0-nightly.20260422.gabc', 'unknown', '', undefined])(
    "refuses Gemini CLI %s, which runs a cloned project's hooks",
    async (stdout) => {
      const ai = await load(stdout);
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});

      expect(await ai.isAiAvailable(config)).toBe(false);
      expect(await ai.runAiPrompt('hello', { config, aiEnabled: true })).toBeNull();
      await expect(ai.streamAiResponse([{ role: 'user', content: 'hi' }], 'system', { config }, vi.fn())).rejects.toThrow('0.40.0 or later');

      expect(execa.mock.calls.map(([, args]) => args)).toEqual([['--version']]);
      expect(ai.aiUnavailableMessage(config)).toContain('npm install -g @google/gemini-cli@latest');
      expect(log).toHaveBeenCalledWith(expect.stringContaining('0.40.0 or later'));
      log.mockRestore();
    },
  );

  it.each(['0.40.0', '0.74.1\n', '1.0.0', '0.76.0-nightly.20261218.gd2cc59adf', 'a warning line\n0.74.1'])('accepts Gemini CLI %s', async (stdout) => {
    const ai = await load(stdout);
    expect(await ai.isAiAvailable(config)).toBe(true);
  });
});

describe('availability check caching', () => {
  it('isClaudeAvailable caches the result across repeated calls', async () => {
    execa.mockResolvedValue({ exitCode: 0 });
    vi.resetModules();

    const { isClaudeAvailable: fresh } = await import('../../src/lib/ai.js');

    const first = await fresh();
    const second = await fresh();

    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(execa).toHaveBeenCalledTimes(1);
  });

  it('isGeminiAvailable caches the result across repeated calls', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: '0.40.0' });
    vi.resetModules();

    const { isGeminiAvailable: fresh } = await import('../../src/lib/ai.js');

    await fresh();
    await fresh();

    expect(execa).toHaveBeenCalledTimes(1);
  });

  it('isCodexAvailable caches the result across repeated calls', async () => {
    execa.mockResolvedValue({ exitCode: 0 });
    vi.resetModules();

    const { isCodexAvailable: fresh } = await import('../../src/lib/ai.js');

    await fresh();
    await fresh();

    expect(execa).toHaveBeenCalledTimes(1);
  });
});

describe('runAiPrompt (aiEnabled: false)', () => {
  it('returns null without calling execa when aiEnabled is false', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = await runAiPrompt('do something', { aiEnabled: false });

    expect(result).toBeNull();
    expect(execa).not.toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('AI features are disabled'),
    );

    consoleSpy.mockRestore();
  });
});

describe('runAiPrompt (provider routing)', () => {
  it('calls claude CLI when provider is claude and it is available', async () => {
    execa
      .mockResolvedValueOnce({ exitCode: 0 })
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'claude response', stderr: '' });

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });

    const result = await freshRun('test prompt', { config, aiEnabled: true });

    expect(result).toMatchObject({ stdout: 'claude response', exitCode: 0 });
    expect(execa.mock.calls.some(([cmd]) => cmd === 'claude')).toBe(true);
  });

  it('sends a sandbox flag for allowedTools: [] — the most restrictive request, not the least', async () => {
    execa
      .mockResolvedValueOnce({ exitCode: 0 })
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'ok', stderr: '' });

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });

    await freshRun('summarise this org data', { config, aiEnabled: true, allowedTools: [] });

    const call = execa.mock.calls.find(([cmd, a]) => cmd === 'claude' && Array.isArray(a) && a.includes('-p'));
    expect(call, 'the claude prompt invocation should exist').toBeDefined();
    const args = call[1];
    const idx = args.indexOf('--allowedTools');
    expect(idx, 'an empty allowlist must still send --allowedTools').toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe('__none__');
    expect(args[idx + 1]).not.toBe('');
  });

  it('never loads the project\'s own Claude settings', async () => {
    const proc = claudeAnswerProc();
    execa.mockImplementation((_cmd, args) =>
      args.includes('stream-json') ? proc : Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '' }));

    vi.resetModules();
    const { runAiPrompt: freshRun, streamAiResponse: freshStream } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });

    await freshRun('p', { config, aiEnabled: true });
    await freshStream([{ role: 'user', content: 'hello' }], 'system prompt', { config }, vi.fn());

    const calls = execa.mock.calls.filter(([cmd, a]) => cmd === 'claude' && a.includes('-p'));
    expect(calls).toHaveLength(2);
    for (const [, args] of calls) {
      expect(args[args.indexOf('--setting-sources') + 1]).toBe('user');
    }
  });

  it('passes a non-empty allowlist through verbatim', async () => {
    execa
      .mockResolvedValueOnce({ exitCode: 0 })
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'ok', stderr: '' });

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });

    await freshRun('p', { config, aiEnabled: true, allowedTools: ['Read', 'Grep'] });

    const call = execa.mock.calls.find(([cmd, a]) => cmd === 'claude' && Array.isArray(a) && a.includes('-p'));
    const args = call[1];
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read,Grep');
  });

  it('returns null and logs when claude is not available', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    execa.mockResolvedValue({ exitCode: 1 });

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });

    const result = await freshRun('test prompt', { config, aiEnabled: true });

    expect(result).toBeNull();
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Claude CLI'));

    consoleSpy.mockRestore();
  });

  it('calls gemini CLI when provider is gemini', async () => {
    execa.mockImplementation(async (_cmd, args) => ({ exitCode: 0, stdout: args[0] === '--version' ? '0.40.0' : 'gemini response', stderr: '' }));

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'gemini' } });

    const result = await freshRun('test prompt', { config, aiEnabled: true });

    expect(result).toMatchObject({ stdout: 'gemini response', exitCode: 0 });
    expect(execa).toHaveBeenCalledWith('gemini', expect.any(Array), expect.any(Object));
  });

  it('calls codex CLI when provider is openai', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: 'codex response', stderr: '' });

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'openai' } });

    const result = await freshRun('test prompt', { config, aiEnabled: true });

    expect(result).toMatchObject({ stdout: 'codex response', exitCode: 0 });
    expect(execa).toHaveBeenCalledWith('codex', expect.any(Array), expect.any(Object));
  });

  it('injects security guard prefix into the prompt before calling the provider', async () => {
    execa
      .mockResolvedValueOnce({ exitCode: 0 })
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'ok', stderr: '' });

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });

    await freshRun('my real prompt', { config, aiEnabled: true });

    const promptCall = execa.mock.calls[1];
    const pIdx = promptCall[1].indexOf('-p');
    const promptArg = pIdx !== -1 ? promptCall[1][pIdx + 1] : promptCall[1][0];
    expect(promptArg).toContain('SYSTEM:');
    expect(promptArg).toContain('my real prompt');
  });

  it('falls back to claude when provider is unknown', async () => {
    execa
      .mockResolvedValueOnce({ exitCode: 0 })
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'fallback', stderr: '' });

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'nonexistent' } });

    const result = await freshRun('test', { config, aiEnabled: true });

    expect(result).toMatchObject({ stdout: 'fallback', exitCode: 0 });
    expect(execa.mock.calls.some(([cmd]) => cmd === 'claude')).toBe(true);
  });
});

describe('streamAiResponse', () => {
  it('throws immediately when messages array is empty', async () => {
    await expect(
      streamAiResponse([], 'sys', { config: makeConfig() }, vi.fn()),
    ).rejects.toThrow('messages array must not be empty');
  });

  it('throws when messages is null', async () => {
    await expect(
      streamAiResponse(null, 'sys', { config: makeConfig() }, vi.fn()),
    ).rejects.toThrow('messages array must not be empty');
  });

  it('wraps provider errors with "AI stream failed" prefix for claude', async () => {
    execa
      .mockResolvedValueOnce({ exitCode: 0 })
      .mockImplementationOnce(() => ({
        stdout: {
          [Symbol.asyncIterator]() {
            return {
              next() {
                return Promise.reject(new Error('spawn error'));
              },
            };
          },
        },
      }));

    vi.resetModules();
    const { streamAiResponse: freshStream } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });
    const messages = [{ role: 'user', content: 'hello' }];

    await expect(
      freshStream(messages, 'system prompt', { config }, vi.fn()),
    ).rejects.toThrow(/AI stream failed \[claude\]/);
  });

  it('wraps gemini provider errors with the gemini provider tag', async () => {
    execa.mockImplementationOnce(() => ({
      stdout: {
        [Symbol.asyncIterator]() {
          return {
            next() {
              return Promise.reject(new Error('gemini spawn error'));
            },
          };
        },
      },
    }));

    vi.resetModules();
    const { streamAiResponse: freshStream } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'gemini' } });
    const messages = [{ role: 'user', content: 'hello' }];

    await expect(
      freshStream(messages, 'system', { config }, vi.fn()),
    ).rejects.toThrow(/AI stream failed \[gemini\]/);
  });

  it('wraps openai provider errors with the openai provider tag', async () => {
    execa.mockImplementationOnce(() => ({
      stdout: {
        [Symbol.asyncIterator]() {
          return {
            next() {
              return Promise.reject(new Error('codex spawn error'));
            },
          };
        },
      },
    }));

    vi.resetModules();
    const { streamAiResponse: freshStream } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'openai' } });
    const messages = [{ role: 'user', content: 'hello' }];

    await expect(
      freshStream(messages, 'system', { config }, vi.fn()),
    ).rejects.toThrow(/AI stream failed \[openai\]/);
  });

  it('restricts the claude streaming path to read-only tools (prompt-injection guard)', async () => {
    const proc = claudeAnswerProc();
    execa
      .mockResolvedValueOnce({ exitCode: 0 })
      .mockReturnValueOnce(proc);

    vi.resetModules();
    const { streamAiResponse: freshStream } = await import('../../src/lib/ai.js');
    const config = makeConfig({ ai: { provider: 'claude' } });
    const messages = [{ role: 'user', content: 'hello' }];

    await freshStream(messages, 'system prompt', { config }, vi.fn());

    const streamCall = execa.mock.calls.find(
      (c) => c[0] === 'claude' && Array.isArray(c[1]) && c[1].includes('-p'),
    );
    expect(streamCall).toBeDefined();
    const args = streamCall[1];
    const idx = args.indexOf('--allowedTools');
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe('Read,Grep,Glob');
  });
});

describe('http provider headers', () => {
  const httpConfig = (ai) =>
    makeConfig({ ai: { provider: 'http', baseURL: 'https://gw.example/v1', model: 'm', ...ai } });

  const okFetch = () =>
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'hi' } }] }),
    });

  afterEach(() => {
    delete process.env.SFDT_TEST_GW;
    vi.unstubAllGlobals();
  });

  it('resolves ai.headersEnv into the request headers', async () => {
    const fetchMock = okFetch();
    vi.stubGlobal('fetch', fetchMock);
    process.env.SFDT_TEST_GW = 'gateway-secret';

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const res = await freshRun('p', {
      config: httpConfig({ headersEnv: { 'X-Gw': 'SFDT_TEST_GW' } }),
      aiEnabled: true,
    });

    expect(res.exitCode).toBe(0);
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'X-Gw': 'gateway-secret' });
  });

  it('fails the request with a named error when the env var is unset', async () => {
    const fetchMock = okFetch();
    vi.stubGlobal('fetch', fetchMock);

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    const res = await freshRun('p', {
      config: httpConfig({ headersEnv: { 'X-Gw': 'SFDT_TEST_GW' } }),
      aiEnabled: true,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain('SFDT_TEST_GW');
  });

  it('still sends literal ai.headers when no headersEnv is set', async () => {
    const fetchMock = okFetch();
    vi.stubGlobal('fetch', fetchMock);

    vi.resetModules();
    const { runAiPrompt: freshRun } = await import('../../src/lib/ai.js');
    await freshRun('p', { config: httpConfig({ headers: { 'X-Plain': 'literal' } }), aiEnabled: true });

    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'X-Plain': 'literal' });
  });
});

describe('http provider: an answer that was cut off', () => {
  afterEach(() => vi.unstubAllGlobals());

  const answer = async (choice) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [choice] }) }));
    const config = makeConfig({ ai: { provider: 'http', baseURL: 'https://gw.example/v1', model: 'm' } });
    return runAiPrompt('p', { config, aiEnabled: true });
  };

  it('U061: the http provider says when finish_reason means the answer is not complete, and keeps the text', async () => {
    for (const reason of ['length', 'content_filter', 'MAX_TOKENS', 'model_length', 'error']) {
      const res = await answer({ finish_reason: reason, message: { content: 'half an ans' } });
      expect(res, reason).toMatchObject({ stdout: 'half an ans', exitCode: 0 });
      expect(res.cutOff, reason).toContain(`finish_reason: ${reason.toLowerCase()}`);
    }
    for (const reason of ['stop', null, undefined, 'eos']) {
      expect(await answer({ finish_reason: reason, message: { content: 'whole' } }), String(reason)).toEqual({ stdout: 'whole', stderr: '', exitCode: 0 });
    }
  });
});
