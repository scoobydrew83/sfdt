import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

/** An app that hands out a token, and answers everything else with what it saw of the request. */
function tokenApp(answerToken = (res) => json(res, 200, { token: 'T' })) {
  const seen = { tokenCalls: 0 };
  const app = (req, res) => {
    if (req.url === '/api/csrf-token') {
      seen.tokenCalls += 1;
      return answerToken(res, seen.tokenCalls);
    }
    const { address, port } = req.socket.server.address();
    return json(res, 200, {
      address,
      port,
      connection: req.headers.connection,
      csrf: req.headers['x-sfdt-csrf'] ?? null,
    });
  };
  return { app, seen };
}

afterEach(() => vi.restoreAllMocks());

describe('setup-env', () => {
  it('removes the telemetry path of the machine before any test runs', async () => {
    process.env.SFDT_HARNESS_TELEMETRY = '/tracked/telemetry.jsonl';
    vi.resetModules();
    await import('./setup-env.js');
    expect(process.env.SFDT_HARNESS_TELEMETRY).toBeUndefined();
  });
});

describe('setup-supertest-origin', () => {
  it('serves every request of an app from one loopback socket', async () => {
    const { app } = tokenApp();
    const first = await request(app).get('/a');
    const second = await request(app).get('/b');
    expect(first.body.address).toBe('127.0.0.1');
    expect(second.body.port).toBe(first.body.port);
  });

  it('asks for a new connection with every request', async () => {
    const res = await request(tokenApp().app).get('/a');
    expect(res.body.connection).toBe('close');
  });

  it('leaves a server that already listens on its own port', async () => {
    const server = http.createServer(tokenApp().app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const res = await request(server).get('/a');
      expect(res.body.port).toBe(port);
    } finally {
      server.close();
    }
  });

  it('reports a failed bind to the request that needed it', async () => {
    vi.spyOn(http.Server.prototype, 'listen').mockImplementationOnce(function listen() {
      process.nextTick(() => this.emit('error', new Error('address in use')));
      return this;
    });
    await expect(request(tokenApp().app).get('/a')).rejects.toThrow('address in use');
  });

  it('fetches one token for two changing requests at the same time', async () => {
    const { app, seen } = tokenApp();
    const answers = await Promise.all([request(app).post('/a'), request(app).post('/b')]);
    expect(answers.map((r) => r.body.csrf)).toEqual(['T', 'T']);
    expect(seen.tokenCalls).toBe(1);
  });

  it('asks a second time when the first token request fails', async () => {
    const { app } = tokenApp((res, call) => (call === 1 ? json(res, 500, {}) : json(res, 200, { token: 'T' })));
    expect((await request(app).post('/a')).body.csrf).toBe('T');
  });

  it('names a missing token and lets a later request try again', async () => {
    const { app } = tokenApp((res, call) => (call <= 2 ? json(res, 500, {}) : json(res, 200, { token: 'T' })));
    await expect(request(app).post('/a')).rejects.toThrow('could not obtain a CSRF token');
    expect((await request(app).post('/b')).body.csrf).toBe('T');
  });
});
