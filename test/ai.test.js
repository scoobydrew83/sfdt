import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

import { execa } from 'execa';
import {
  isAiAvailable,
  getConfiguredProvider,
  aiUnavailableMessage,
  runAiPrompt,
  streamAiResponse,
  providerSupportsAgenticTools,
} from '../src/lib/ai.js';

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('getConfiguredProvider', () => {
  it('defaults to claude when config has no ai section', () => {
    expect(getConfiguredProvider({})).toBe('claude');
    expect(getConfiguredProvider(null)).toBe('claude');
    expect(getConfiguredProvider(undefined)).toBe('claude');
  });

  it('returns the configured provider', () => {
    expect(getConfiguredProvider({ ai: { provider: 'gemini' } })).toBe('gemini');
    expect(getConfiguredProvider({ ai: { provider: 'openai' } })).toBe('openai');
    expect(getConfiguredProvider({ ai: { provider: 'claude' } })).toBe('claude');
  });
});

describe('aiUnavailableMessage', () => {
  it('returns Claude CLI install instructions for claude provider', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'claude' } });
    expect(msg).toMatch(/Claude/i);
    expect(msg).toMatch(/CLI/);
  });

  it('returns Gemini CLI install instructions for gemini provider', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'gemini' } });
    expect(msg).toMatch(/Gemini CLI/);
  });

  it('returns Codex CLI install instructions for openai provider', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'openai' } });
    expect(msg).toMatch(/Codex CLI/);
  });

  it('returns unknown provider message for unrecognized provider', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'unknown' } });
    expect(msg).toMatch(/Unknown AI provider/);
  });
});

describe('isAiAvailable', () => {
  it('returns false when features.ai is false', async () => {
    const result = await isAiAvailable({ features: { ai: false } });
    expect(result).toBe(false);
    expect(execa).not.toHaveBeenCalled();
  });

  it('returns false for unknown provider', async () => {
    const result = await isAiAvailable({
      features: { ai: true },
      ai: { provider: 'unknown-provider' },
    });
    expect(result).toBe(false);
  });

  it('checks codex availability for openai provider', async () => {
    execa.mockResolvedValueOnce({ exitCode: 0 });
    const result = await isAiAvailable({ features: { ai: true }, ai: { provider: 'openai' } });
    expect(typeof result).toBe('boolean');
  });
});

describe('runAiPrompt', () => {
  it('returns null when aiEnabled is false', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await runAiPrompt('test prompt', { aiEnabled: false });
    expect(result).toBeNull();
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('AI features are disabled'));
    consoleSpy.mockRestore();
  });

  it('routes to claude by default and passes prompt + tools to CLI', async () => {
    execa.mockImplementation(async (_cmd, args) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: '0.74.1' };
      return { exitCode: 0, stdout: 'review output', stderr: '' };
    });

    const result = await runAiPrompt('review this code', {
      allowedTools: ['Bash', 'Read'],
      cwd: '/project',
    });

    const promptCall = execa.mock.calls.find((call) => call[1]?.includes('-p'));
    expect(promptCall).toBeDefined();
    const args = promptCall[1].join(' ');
    expect(args).toContain('-p');
    expect(args).toContain('review this code');
    expect(args).toContain('--allowedTools');
    expect(result.stdout).toBe('review output');
  });

  it('routes to claude when config.ai.provider is claude', async () => {
    execa.mockImplementation(async (_cmd, args) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: '0.74.1' };
      return { exitCode: 0, stdout: 'claude out', stderr: '' };
    });

    const result = await runAiPrompt('hello', {
      config: { ai: { provider: 'claude' } },
    });

    const promptCall = execa.mock.calls.find((call) => call[1]?.includes('-p'));
    expect(promptCall).toBeDefined();
    expect(result.stdout).toBe('claude out');
  });

  it('routes to gemini CLI when provider is gemini (read-only sandbox by default)', async () => {
    execa.mockImplementation(async (_cmd, args) => ({ exitCode: 0, stdout: args[0] === '--version' ? '0.74.1' : 'gemini result', stderr: '' }));

    const result = await runAiPrompt('test prompt', {
      config: { ai: { provider: 'gemini' } },
    });

    const promptCall = execa.mock.calls.find(
      (call) => call[0] === 'gemini' && call[1]?.includes('-p'),
    );
    expect(promptCall).toBeDefined();
    expect(promptCall[1]).toContain('--approval-mode');
    expect(promptCall[1]).toContain('plan');
    expect(promptCall[1].join(' ')).toContain('test prompt');
    expect(result.stdout).toBe('gemini result');
  });

  it('routes to codex CLI when provider is openai (read-only sandbox by default)', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: 'codex result', stderr: '' });

    const result = await runAiPrompt('test prompt', {
      config: { ai: { provider: 'openai' } },
    });

    const promptCall = execa.mock.calls.find(
      (call) => call[0] === 'codex' && call[1]?.[0] !== '--version',
    );
    expect(promptCall).toBeDefined();
    expect(promptCall[1]).toContain('-s');
    expect(promptCall[1]).toContain('read-only');
    expect(promptCall[2].input).toContain('test prompt');
    expect(result.stdout).toBe('codex result');
  });

  it('keeps gemini in plan mode when allowedTools is an EMPTY array', async () => {
    execa.mockImplementation(async (_cmd, args) => ({ exitCode: 0, stdout: args[0] === '--version' ? '0.74.1' : 'gemini result', stderr: '' }));

    await runAiPrompt('test prompt', {
      config: { ai: { provider: 'gemini' } },
      allowedTools: [],
    });

    const promptCall = execa.mock.calls.find(
      (call) => call[0] === 'gemini' && call[1]?.includes('-p'),
    );
    expect(promptCall).toBeDefined();
    expect(promptCall[1]).toContain('--approval-mode');
    expect(promptCall[1]).toContain('plan');
  });

  it('keeps codex in the read-only sandbox when allowedTools is an EMPTY array', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: 'codex result', stderr: '' });

    await runAiPrompt('test prompt', {
      config: { ai: { provider: 'openai' } },
      allowedTools: [],
    });

    const promptCall = execa.mock.calls.find(
      (call) => call[0] === 'codex' && call[1]?.[0] !== '--version',
    );
    expect(promptCall).toBeDefined();
    expect(promptCall[1]).toContain('-s');
    expect(promptCall[1]).toContain('read-only');
  });

  it('defaults the claude provider to a read-only allowedTools sandbox', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: 'claude result', stderr: '' });

    await runAiPrompt('test prompt', { config: { ai: { provider: 'claude' } } });

    const promptCall = execa.mock.calls.find(
      (call) => call[0] === 'claude' && call[1]?.includes('-p'),
    );
    expect(promptCall).toBeDefined();
    const idx = promptCall[1].indexOf('--allowedTools');
    expect(idx).toBeGreaterThan(-1);
    expect(promptCall[1][idx + 1]).toBe('Read,Grep,Glob');
  });
});

describe('streamAiResponse', () => {
  const claudeConfig = { ai: { provider: 'claude' }, features: { ai: true } };
  const openaiConfig = { ai: { provider: 'openai' }, features: { ai: true } };
  const geminiConfig = { ai: { provider: 'gemini' }, features: { ai: true } };

  function makeCLIProc(chunks, exitCode = 0, stderr = '') {
    async function* genChunks() {
      for (const chunk of chunks) {
        yield Buffer.from(chunk);
      }
    }
    const promise = Promise.resolve({ exitCode, stderr });
    promise.stdout = genChunks();
    return promise;
  }

  const claudeLine = (event) => JSON.stringify(event);
  const streamEvent = (event, parent = null) => ({ type: 'stream_event', event, parent_tool_use_id: parent });
  const messageStart = (id) => streamEvent({ type: 'message_start', message: { id, role: 'assistant', content: [] } });
  const blockStart = (type) => streamEvent({ type: 'content_block_start', content_block: { type } });
  const textDelta = (text, parent) =>
    streamEvent({ type: 'content_block_delta', delta: { type: 'text_delta', text } }, parent);
  const assistantText = (id, text, extra = {}) => ({
    type: 'assistant',
    message: { id, role: 'assistant', content: [{ type: 'text', text }] },
    parent_tool_use_id: null,
    ...extra,
  });
  const resultLine = (result, extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, result, ...extra });

  async function runClaudeStream(events, { exitCode = 0, stderr = '' } = {}) {
    const output = typeof events === 'string' ? events : events.map((e) => claudeLine(e) + '\n').join('');
    let args;
    let options;
    execa.mockImplementation((_cmd, a, o) => {
      if (a[0] === '--version') return Promise.resolve({ exitCode: 0, stdout: '0.74.1' });
      args = a;
      options = o;
      return makeCLIProc([output], exitCode, stderr);
    });
    const chunks = [];
    let error = null;
    try {
      await streamAiResponse([{ role: 'user', content: 'test' }], 'sys', { config: claudeConfig }, (c) => chunks.push(c));
    } catch (err) {
      error = err;
    }
    return { args, options, chunks, error };
  }

  it('Claude: starts the CLI with the options its streaming output needs, and no option it rejects', async () => {
    const { args } = await runClaudeStream([resultLine('ok')]);
    expect(args.slice(0, -1)).toEqual([
      '--setting-sources', 'user',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--allowedTools', 'Read,Grep,Glob',
      '-p',
    ]);
  });

  it('Claude: closes stdin, so the CLI does not wait for input before it answers', async () => {
    const { options } = await runClaudeStream([resultLine('ok')]);
    expect(options.stdio).toEqual(['ignore', 'pipe', 'pipe']);
  });

  it('Claude: shows the text of a captured run once', async () => {
    const captured = readFileSync(
      new URL('./fixtures/claude-code/stream-partial-messages.jsonl', import.meta.url),
      'utf8',
    );
    const { chunks, error } = await runClaudeStream(captured);
    expect(error).toBeNull();
    expect(chunks).toEqual(['one two three']);
  });

  it('Claude: shows the answer once when the run has no partial events', async () => {
    const { chunks } = await runClaudeStream([assistantText('m1', 'whole answer'), resultLine('whole answer')]);
    expect(chunks).toEqual(['whole answer']);
  });

  it('Claude: shows the result when it is the only line with the answer', async () => {
    const { chunks } = await runClaudeStream([resultLine('only here')]);
    expect(chunks).toEqual(['only here']);
  });

  it('Claude: shows a message without partial events after a streamed one', async () => {
    const { chunks } = await runClaudeStream([
      messageStart('m1'), blockStart('text'), textDelta('Let me check.'), assistantText('m1', 'Let me check.'),
      assistantText('m2', 'All good.'),
      resultLine('All good.'),
    ]);
    expect(chunks.join('')).toBe('Let me check.\n\nAll good.');
  });

  it('Claude: separates text blocks and hides thinking, tool input and subagent text', async () => {
    const { chunks } = await runClaudeStream([
      messageStart('m1'),
      blockStart('thinking'),
      streamEvent({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'secret thought' } }),
      blockStart('text'), textDelta('First '), textDelta('block.'),
      blockStart('tool_use'),
      streamEvent({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"path":' } }),
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'file text' }] } },
      textDelta('subagent text', 'tool-1'),
      assistantText('s1', 'subagent text', { parent_tool_use_id: 'tool-1' }),
      messageStart('m2'), blockStart('text'), textDelta('Second block.'),
      assistantText('m2', 'Second block.'),
      resultLine('Second block.'),
    ]);
    expect(chunks.join('')).toBe('First block.\n\nSecond block.');
  });

  it.each([0, 1])('Claude: reports a failed result as an error when the exit code is %i', async (exitCode) => {
    const { chunks, error } = await runClaudeStream(
      [
        assistantText('m1', 'Please sign in', { error: 'authentication_failed' }),
        resultLine('Please sign in', { is_error: true }),
      ],
      { exitCode },
    );
    expect(chunks).toEqual([]);
    expect(error?.message).toBe('AI stream failed [claude]: Please sign in');
  });

  it('Claude: names the kind of failure when a failed result has no text', async () => {
    const { error } = await runClaudeStream([
      { type: 'result', subtype: 'error_during_execution', is_error: true },
    ]);
    expect(error?.message).toContain('error_during_execution');
  });

  it.each([
    ['there is no output', ''],
    ['the only line is not JSON', 'not json\n'],
    ['the result is empty', [resultLine('')]],
    ['a tool-only turn ends in an empty result', [
      messageStart('m1'),
      blockStart('tool_use'),
      { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'file text' }] } },
      resultLine(''),
    ]],
  ])('Claude: reports that no answer came when %s', async (_case, events) => {
    const { chunks, error } = await runClaudeStream(events);
    expect(chunks).toEqual([]);
    expect(error?.message).toBe('AI stream failed [claude]: Claude returned no answer. Try asking again.');
  });

  it('throws on empty messages array', async () => {
    await expect(
      streamAiResponse([], 'system', { config: claudeConfig }, vi.fn()),
    ).rejects.toThrow('messages array must not be empty');
  });

  it('Claude: calls onChunk with text from stream-json output', async () => {
    const jsonLine = claudeLine(textDelta('hello'));

    execa.mockImplementation((_cmd, args) => {
      if (args[0] === '--version') return Promise.resolve({ exitCode: 0, stdout: '0.74.1' });
      return makeCLIProc([jsonLine + '\n']);
    });

    const onChunk = vi.fn();
    await streamAiResponse(
      [{ role: 'user', content: 'test question' }],
      'system prompt',
      { config: claudeConfig },
      onChunk,
    );
    expect(onChunk).toHaveBeenCalledWith('hello');
  });

  it('Claude: throws when claude CLI exits non-zero', async () => {
    execa.mockImplementation((_cmd, args) => {
      if (args[0] === '--version') return Promise.resolve({ exitCode: 0, stdout: '0.74.1' });
      return makeCLIProc([], 1, 'API error');
    });

    await expect(
      streamAiResponse(
        [{ role: 'user', content: 'test' }],
        'sys',
        { config: claudeConfig },
        vi.fn(),
      ),
    ).rejects.toThrow('claude exited with code 1');
  });

  it('OpenAI: streams stdout chunks from codex CLI to onChunk', async () => {
    execa.mockImplementation((cmd) => {
      if (cmd === 'codex') return makeCLIProc(['hello ', 'world']);
      return Promise.resolve({ exitCode: 0 });
    });

    const onChunk = vi.fn();
    await streamAiResponse(
      [{ role: 'user', content: 'test' }],
      'sys',
      { config: openaiConfig },
      onChunk,
    );
    expect(onChunk).toHaveBeenCalledWith('hello ');
    expect(onChunk).toHaveBeenCalledWith('world');
    const codexCall = execa.mock.calls.find((c) => c[0] === 'codex');
    expect(codexCall).toBeDefined();
  });

  it('Gemini: streams stdout chunks from gemini CLI to onChunk', async () => {
    execa.mockImplementation((cmd, args) => {
      if (args[0] === '--version') return Promise.resolve({ exitCode: 0, stdout: '0.74.1' });
      if (cmd === 'gemini') return makeCLIProc(['hi ', 'there']);
      return Promise.resolve({ exitCode: 0 });
    });

    const onChunk = vi.fn();
    await streamAiResponse(
      [{ role: 'user', content: 'test' }],
      'sys',
      { config: geminiConfig },
      onChunk,
    );
    expect(onChunk).toHaveBeenCalledWith('hi ');
    expect(onChunk).toHaveBeenCalledWith('there');
    const geminiCall = execa.mock.calls.find((c) => c[0] === 'gemini');
    expect(geminiCall).toBeDefined();
    expect(geminiCall[1]).toContain('--approval-mode');
    expect(geminiCall[1]).toContain('plan');
    expect(geminiCall[1]).toContain('-p');
  });

  it('OpenAI: throws when codex CLI exits non-zero', async () => {
    execa.mockImplementation((cmd) => {
      if (cmd === 'codex') return makeCLIProc([], 1, 'codex error');
      return Promise.resolve({ exitCode: 0 });
    });

    await expect(
      streamAiResponse(
        [{ role: 'user', content: 'test' }],
        'sys',
        { config: openaiConfig },
        vi.fn(),
      ),
    ).rejects.toThrow('AI stream failed [openai]');
  });

  it('Gemini: throws when gemini CLI exits non-zero', async () => {
    execa.mockImplementation((cmd, args) => {
      if (args[0] === '--version') return Promise.resolve({ exitCode: 0, stdout: '0.74.1' });
      if (cmd === 'gemini') return makeCLIProc([], 1, 'gemini error');
      return Promise.resolve({ exitCode: 0 });
    });

    await expect(
      streamAiResponse(
        [{ role: 'user', content: 'test' }],
        'sys',
        { config: geminiConfig },
        vi.fn(),
      ),
    ).rejects.toThrow('AI stream failed [gemini]');
  });

  it('Claude: throws when claude is not available', async () => {
    execa.mockImplementation((_cmd, args) => {
      if (args[0] === '--version') return Promise.reject(new Error('not found'));
      return Promise.resolve({ exitCode: 0 });
    });

    await expect(
      streamAiResponse(
        [{ role: 'user', content: 'test' }],
        'sys',
        { config: claudeConfig },
        vi.fn(),
      ),
    ).rejects.toThrow('AI stream failed [claude]');
  });

  it('Claude: processes remaining buffer content without trailing newline', async () => {
    const jsonLine = claudeLine(textDelta('buffered'));

    execa.mockImplementation((_cmd, args) => {
      if (args[0] === '--version') return Promise.resolve({ exitCode: 0, stdout: '0.74.1' });
      return makeCLIProc([jsonLine]);
    });

    const onChunk = vi.fn();
    await streamAiResponse(
      [{ role: 'user', content: 'test' }],
      'sys',
      { config: claudeConfig },
      onChunk,
    );
    expect(onChunk).toHaveBeenCalledWith('buffered');
  });

  it('includes conversation history when multiple messages are passed', async () => {
    const jsonLine = claudeLine(textDelta('ok'));

    let capturedArgs;
    execa.mockImplementation((_cmd, args) => {
      if (args[0] === '--version') return Promise.resolve({ exitCode: 0, stdout: '0.74.1' });
      capturedArgs = args;
      return makeCLIProc([jsonLine + '\n']);
    });

    await streamAiResponse(
      [
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: 'first answer' },
        { role: 'user', content: 'follow-up' },
      ],
      'sys',
      { config: claudeConfig },
      vi.fn(),
    );

    const serialized = capturedArgs?.find((a) => typeof a === 'string' && a.includes('Conversation History'));
    expect(serialized).toContain('User: first question');
    expect(serialized).toContain('Assistant: first answer');
    expect(serialized).toContain('follow-up');
  });

  it('wraps provider errors with provider name in message', async () => {
    execa.mockImplementation((cmd) => {
      if (cmd === 'codex') throw new Error('spawn error');
      return Promise.resolve({ exitCode: 0 });
    });

    await expect(
      streamAiResponse(
        [{ role: 'user', content: 'test' }],
        'sys',
        { config: openaiConfig },
        vi.fn(),
      ),
    ).rejects.toThrow('AI stream failed [openai]');
  });
});

describe('providerSupportsAgenticTools', () => {
  it('is false for http and true for CLI providers', () => {
    expect(providerSupportsAgenticTools({ ai: { provider: 'http' } })).toBe(false);
    expect(providerSupportsAgenticTools({ ai: { provider: 'claude' } })).toBe(true);
    expect(providerSupportsAgenticTools({ ai: { provider: 'gemini' } })).toBe(true);
    expect(providerSupportsAgenticTools({})).toBe(true);
  });
});

describe('http provider — aiUnavailableMessage', () => {
  it('explains a missing baseURL', () => {
    const msg = aiUnavailableMessage({ ai: { provider: 'http' } });
    expect(msg).toMatch(/baseURL/);
  });

  it('explains a missing API-key env var', () => {
    vi.stubEnv('SOME_MISSING_KEY', '');
    const msg = aiUnavailableMessage({
      ai: { provider: 'http', baseURL: 'https://api.example.com/v1', apiKeyEnv: 'SOME_MISSING_KEY' },
    });
    expect(msg).toMatch(/SOME_MISSING_KEY/);
  });
});

describe('http provider — isAiAvailable', () => {
  it('is false when baseURL is unset', async () => {
    const ok = await isAiAvailable({ features: { ai: true }, ai: { provider: 'http' } });
    expect(ok).toBe(false);
  });

  it('is false when apiKeyEnv is named but the env var is empty', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', '');
    const ok = await isAiAvailable({
      features: { ai: true },
      ai: { provider: 'http', baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' },
    });
    expect(ok).toBe(false);
  });

  it('is true for a cloud endpoint with the key present (no network probe)', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-test');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const ok = await isAiAvailable({
      features: { ai: true },
      ai: { provider: 'http', baseURL: 'https://cloud-no-probe.example/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' },
    });
    expect(ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('probes localhost endpoints via the OpenAI-standard /models for reachability', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await isAiAvailable({
      features: { ai: true },
      ai: { provider: 'http', baseURL: 'http://localhost:9999/v1' },
    });
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:9999/v1/models',
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it('treats a non-200 probe response (e.g. 403/404) as reachable', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 403 });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await isAiAvailable({
      features: { ai: true },
      ai: { provider: 'http', baseURL: 'http://localhost:9998/v1' },
    });
    expect(ok).toBe(true);
  });
});

describe('http provider — runAiPrompt', () => {
  const httpConfig = {
    ai: { provider: 'http', baseURL: 'https://api.example.com/v1', model: 'test-model', apiKeyEnv: 'TEST_KEY' },
  };

  it('POSTs to /chat/completions with bearer auth and returns content as stdout', async () => {
    vi.stubEnv('TEST_KEY', 'sk-abc');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'http answer' } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await runAiPrompt('hello model', { config: httpConfig });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer sk-abc');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('test-model');
    expect(body.stream).toBe(false);
    expect(body.messages.at(-1).content).toContain('hello model');
    expect(execa).not.toHaveBeenCalled();
    expect(result.stdout).toBe('http answer');
    expect(result.exitCode).toBe(0);
  });

  it('maps a non-2xx response to exitCode 1 with stderr', async () => {
    vi.stubEnv('TEST_KEY', 'sk-abc');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      text: async () => 'bad key',
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await runAiPrompt('hello', { config: httpConfig });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/401/);
  });

  it('hides the API key and header values an endpoint or fetch repeats in an error', async () => {
    vi.stubEnv('SFDT_TEST_AI_KEY', 'fake-key-123456');
    vi.stubEnv('SFDT_TEST_AI_HEADER', 'fake-gateway-654321');
    const config = { ai: { provider: 'http', baseURL: 'http://localhost:1/v1', apiKeyEnv: 'SFDT_TEST_AI_KEY', headersEnv: { 'x-gw': 'SFDT_TEST_AI_HEADER' } } };
    const echo = 'bad key fake-key-123456 and fake-gateway-654321';
    vi.stubEnv('SFDT_TEST_AI_ENCODED', 'fake/way=1+2');
    config.ai.headersEnv['x-enc'] = 'SFDT_TEST_AI_ENCODED';
    try {
      const texts = [];
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, statusText: 'Unauthorized', text: async () => `${echo} ${encodeURIComponent('fake/way=1+2')}` }));
      texts.push((await runAiPrompt('p', { config })).stderr);
      texts.push(await streamAiResponse([{ role: 'user', content: 'p' }], 's', { config }, () => {}).then(() => '', (err) => err.message));
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error(`${echo} at http://me:pass@localhost`)));
      texts.push((await runAiPrompt('p', { config })).stderr);
      texts.push(await streamAiResponse([{ role: 'user', content: 'p' }], 's', { config }, () => {}).then(() => '', (err) => err.message));
      for (const text of texts) {
        expect(text).toContain('bad key [REDACTED] and [REDACTED]');
        expect(text).not.toMatch(/fake-|me:pass/);
      }
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

describe('http provider — streamAiResponse', () => {
  function makeSSEResponse(lines) {
    async function* body() {
      for (const line of lines) yield new TextEncoder().encode(line);
    }
    return { ok: true, body: body() };
  }

  it('parses SSE delta chunks and stops on [DONE]', async () => {
    vi.stubEnv('TEST_KEY', 'sk-abc');
    const sse = [
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'lo' } }] }) + '\n\n',
      'data: [DONE]\n\n',
    ];
    const fetchMock = vi.fn().mockResolvedValue(makeSSEResponse(sse));
    vi.stubGlobal('fetch', fetchMock);

    const onChunk = vi.fn();
    await streamAiResponse(
      [{ role: 'user', content: 'hi' }],
      'system',
      { config: { ai: { provider: 'http', baseURL: 'https://api.example.com/v1', apiKeyEnv: 'TEST_KEY' } } },
      onChunk,
    );

    expect(onChunk).toHaveBeenCalledWith('Hel');
    expect(onChunk).toHaveBeenCalledWith('lo');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.stream).toBe(true);
  });

  it('processes a trailing event when the server closes without [DONE]', async () => {
    vi.stubEnv('TEST_KEY', 'sk-abc');
    const sse = [
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'A' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'B' } }] }),
    ];
    const fetchMock = vi.fn().mockResolvedValue(makeSSEResponse(sse));
    vi.stubGlobal('fetch', fetchMock);

    const onChunk = vi.fn();
    await streamAiResponse(
      [{ role: 'user', content: 'hi' }],
      'system',
      { config: { ai: { provider: 'http', baseURL: 'https://api.example.com/v1', apiKeyEnv: 'TEST_KEY' } } },
      onChunk,
    );

    expect(onChunk).toHaveBeenCalledWith('A');
    expect(onChunk).toHaveBeenCalledWith('B');
  });
});

describe('ai provider guards', () => {
  const http = (ai = {}) => ({ features: { ai: true }, ai: { provider: 'http', baseURL: 'https://api.example.com/v1', ...ai } });
  const hi = [{ role: 'user', content: 'hi' }];
  const sse = (text) => new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);

  it('asks an unreachable local server again instead of caching the failure', async () => {
    const config = http({ baseURL: 'http://localhost:45991/v1' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue({ ok: true }));
    expect(await isAiAvailable(config)).toBe(false);
    expect(await isAiAvailable(config)).toBe(true);
  });

  it('does not treat a lookalike host as loopback', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await isAiAvailable(http({ baseURL: 'http://127.0.0.1.example.com/v1' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a failure, not null, when the http provider has no baseURL', async () => {
    expect(await runAiPrompt('hello', { config: http({ baseURL: '' }) })).toMatchObject({ exitCode: 1 });
  });

  it('streams codex in its read-only sandbox', async () => {
    execa.mockImplementation((_cmd, args) => {
      const proc = Promise.resolve({ exitCode: 0, stderr: '' });
      if (args[0] !== '--version') proc.stdout = (async function* () {})();
      return proc;
    });
    await streamAiResponse(hi, 'system', { config: { features: { ai: true }, ai: { provider: 'openai' } } }, vi.fn());
    const [, args, options] = execa.mock.calls.at(-1);
    expect(args.slice(0, 5)).toEqual(['exec', '--color', 'never', '-s', 'read-only']);
    expect(args.at(-1)).toBe('-');
    expect(options.input).toContain('hi');
  });

  it('marks the project untrusted for codex, so its MCP servers do not start', async () => {
    const top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt "codex" \x7f')));
    const real = path.join(top, 'wt', 'sub');
    const linked = path.join(top, 'lnk', 'sub');
    const config = { features: { ai: true }, ai: { provider: 'openai' } };
    const setting = () => {
      const [, args] = execa.mock.calls.findLast(([cmd]) => cmd === 'codex');
      return args[args.indexOf('-c') + 1];
    };
    await fs.ensureDir(real);
    await fs.symlink('wt', path.join(top, 'lnk'));
    execa.mockImplementation((cmd, args) => {
      const proc = Promise.resolve({ exitCode: 0, stdout: cmd === 'git' ? `${top}/main/.git\n` : 'answer', stderr: '' });
      if (cmd === 'codex' && args[0] !== '--version') proc.stdout = (async function* () {})();
      return proc;
    });
    vi.spyOn(process, 'cwd').mockReturnValue(linked);
    try {
      await runAiPrompt('hello', { config, cwd: linked });
      const forPrompt = setting();
      await streamAiResponse(hi, 'system', { config }, vi.fn());
      expect(setting()).toBe(forPrompt);
      expect(forPrompt).toMatch(/^projects=\{.*\}$/);
      expect(forPrompt).not.toContain('\x7f');
      for (const folder of [linked, real, path.dirname(real), top, path.join(top, 'main')]) {
        expect(forPrompt).toContain(`${JSON.stringify(folder).replaceAll('\x7f', '\\u007f')}={trust_level="untrusted"}`);
      }
    } finally {
      process.cwd.mockRestore();
      await fs.remove(top);
    }
  });

  it('prints the codex answer without the prompt or raw control characters', async () => {
    const config = { ai: { provider: 'openai' } };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const codex = (result) => execa.mockImplementation(async (_cmd, args, options) => (
      args[0] === 'exec' ? { ...result, stderr: result.stderr.replace('PROMPT', () => options.input) } : { exitCode: 0, stdout: '' }
    ));
    const echoed = 'banner\nuser\nPROMPT\n';
    const prompt = 'hello\nERROR: in the diff\nsecret prompt';
    try {
      codex({ exitCode: 0, stdout: 'fine \x1b]0;title\x07', stderr: echoed });
      expect(await runAiPrompt(prompt, { config, interactive: true })).toEqual({ stdout: '', stderr: '', exitCode: 0 });
      expect(log.mock.calls.flat()).toEqual(['fine \\x1b]0;title\\x07']);
      codex({ exitCode: 1, stdout: '', stderr: `${echoed}ERROR: {\n  "model": "\x1b[2J refused"\n}\n` });
      expect(await runAiPrompt(prompt, { config, interactive: true })).toEqual({ stdout: '', stderr: '', exitCode: 1 });
      expect(error.mock.calls.flat()).toEqual(['ERROR: { "model": "\\x1b[2J refused" }']);
      expect((await runAiPrompt(prompt, { config })).stderr).toBe('ERROR: { "model": "\x1b[2J refused" }');
      codex({ exitCode: 3, stdout: '', stderr: `${echoed}stopped early\n` });
      expect((await runAiPrompt(prompt, { config })).stderr).toBe('stopped early');
      codex({ exitCode: 1, stdout: '', stderr: 'Error loading config.toml: bad value\n  |\n3 | x\n  | ^\n' });
      expect((await runAiPrompt(prompt, { config })).stderr).toBe('Error loading config.toml: bad value | 3 | x | ^');
      codex({ exitCode: undefined, timedOut: true, stdout: '', stderr: echoed });
      expect((await runAiPrompt(prompt, { config })).stderr).toBe('Codex did not answer within 300 seconds');
      codex({ exitCode: 0, stdout: '', stderr: echoed });
      expect(await runAiPrompt(prompt, { config, interactive: true })).toMatchObject({ exitCode: 1 });
      expect(error).toHaveBeenLastCalledWith('Codex returned no answer');
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it('cancelling the http process aborts the request', async () => {
    let signal;
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      signal = init.signal;
      return { ok: true, body: (async function* () {})() };
    }));
    let proc;
    await streamAiResponse(hi, 'system', { config: http() }, vi.fn(), (p) => { proc = p; });
    proc.kill();
    expect(signal.aborted).toBe(true);
  });

  it('a stream that keeps sending is not cut off by the timeout', async () => {
    vi.useFakeTimers();
    try {
      let signal;
      vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
        signal = init.signal;
        return {
          ok: true,
          body: (async function* () {
            for (const text of ['a', 'b', 'c']) {
              vi.advanceTimersByTime(60);
              yield sse(text);
            }
          })(),
        };
      }));
      await streamAiResponse(hi, 'system', { config: http({ timeoutMs: 100 }) }, vi.fn());
      expect(signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
