import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { launchToken } from './api.js';

describe('launchToken', () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('reads the token from the URL, persists it, and scrubs it from the URL', () => {
    window.history.replaceState({}, '', '/?token=abc123&theme=dark');

    expect(launchToken()).toBe('abc123');
    expect(sessionStorage.getItem('sfdt_launch_token')).toBe('abc123');
    expect(window.location.search).not.toContain('token');
    expect(window.location.search).toContain('theme=dark');
  });

  it('falls back to sessionStorage on a reload (no token in the URL)', () => {
    sessionStorage.setItem('sfdt_launch_token', 'persisted');
    expect(launchToken()).toBe('persisted');
    expect(window.location.search).toBe('');
  });

  it('returns null when there is neither a URL token nor a stored one', () => {
    expect(launchToken()).toBeNull();
  });
});

describe('requests to the server', () => {
  let api;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, statusText: 'Status' });
  const handshakes = () => fetch.mock.calls.filter(([url]) => url.endsWith('/csrf-token')).length;

  beforeEach(async () => {
    sessionStorage.clear();
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async () => json({ token: 'csrf&1' })));
    api = await import('./api.js');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a refused handshake is reported, forgets the launch token and is tried again', async () => {
    sessionStorage.setItem('sfdt_launch_token', 'stale');
    fetch.mockResolvedValueOnce(json({ error: 'bad token' }, 401));
    const expired = vi.fn();
    api.onAuthExpired(expired);

    await expect(api.csrfQuery()).rejects.toThrow('bad token');
    expect(expired).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('sfdt_launch_token')).toBeNull();

    await expect(api.csrfQuery()).resolves.toBe('csrf=csrf%261');
    expect(handshakes()).toBe(2);
  });

  it('a stream the server refuses reports the reason the server gave', async () => {
    fetch.mockImplementation(async (url) =>
      url.endsWith('/csrf-token') ? json({ token: 't' }) : json({ error: 'An update is already in progress' }, 409));
    const message = await new Promise((resolve) => {
      api.ssePost('/update/stream', {}).onerror = (err) => resolve(err.message);
    });
    expect(message).toBe('An update is already in progress');
  });

  it('a chat stream that ends without a done event still finishes', async () => {
    fetch.mockImplementation(async (url) =>
      url.endsWith('/csrf-token') ? json({ token: 't' }) : new Response('data: {"type":"chunk","text":"hi"}\n'));
    const chunks = [];
    await new Promise((resolve, reject) => {
      api.streamChatMessage([], null, (text) => chunks.push(text), resolve, reject);
    });
    expect(chunks).toEqual(['hi']);
  });
});
