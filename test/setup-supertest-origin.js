import http from 'http';
import { afterAll } from 'vitest';
import request, { Test } from 'supertest';

const DEFAULT_TEST_ORIGIN = 'http://localhost:7654';

// GUARD(test: test/setup-files.test.js::serves every request of an app from one loopback socket): another process on the same port could answer the request
const SHARED_HOST = '127.0.0.1';

const tokenCache = new WeakMap();

const originalEnd = Test.prototype.end;
const originalServerAddress = Test.prototype.serverAddress;

function getHeader(testInstance, name) {
  const headers = testInstance._header || {};
  return headers[name] || headers[name.toLowerCase()];
}

// GUARD(test: test/setup-files.test.js::serves every request of an app from one loopback socket): the token and the socket would not be found again
function appHandler(app) {
  if (typeof app === 'function') return app;
  const handler = app?._events?.request;
  return typeof handler === 'function' ? handler : null;
}

// GUARD(test: test/setup-files.test.js::serves every request of an app from one loopback socket): over a thousand sockets per run collide between workers
const serverByApp = new WeakMap();
const openedServers = new Set();

function sharedUrl(server, path) {
  return `http://${SHARED_HOST}:${server.address().port}${path}`;
}

Test.prototype.serverAddress = function patchedServerAddress(app, path) {
  // GUARD(test: test/setup-files.test.js::leaves a server that already listens on its own port): a server that the test started would be replaced
  if (typeof app?.address === 'function' && app.address()) {
    return originalServerAddress.call(this, app, path);
  }

  const handler = appHandler(app);
  if (!handler) return originalServerAddress.call(this, app, path);

  let entry = serverByApp.get(handler);
  if (!entry) {
    const server = http.createServer(handler);
    const ready = new Promise((resolve, reject) => {
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      server.once('listening', onListening);
      server.once('error', onError);
    });
    // GUARD(test: test/setup-files.test.js::reports a failed bind to the request that needed it): a failed bind would end the whole worker
    server.listen(0, SHARED_HOST);
    server.unref();
    entry = { server, ready };
    serverByApp.set(handler, entry);
    openedServers.add(server);
  }

  // GUARD(test: test/setup-files.test.js::serves every request of an app from one loopback socket): supertest would close the shared socket after one request
  this._sfdtShared = entry;
  this._sfdtSharedPath = path;
  return entry.server.listening
    ? sharedUrl(entry.server, path)
    : `http://${SHARED_HOST}${path}`;
};

// GUARD(test: test/setup-files.test.js::serves every request of an app from one loopback socket): the port is not known before the bind is complete
function resolveSharedUrl(testInstance) {
  const entry = testInstance._sfdtShared;
  if (!entry) return null;
  if (entry.server.listening) {
    testInstance.url = sharedUrl(entry.server, testInstance._sfdtSharedPath);
    return null;
  }
  return entry.ready.then(() => {
    testInstance.url = sharedUrl(entry.server, testInstance._sfdtSharedPath);
  });
}

afterAll(() => {
  for (const server of openedServers) server.close();
  openedServers.clear();
});

// GUARD(test: test/setup-files.test.js::asks a second time when the first token request fails): one failed token request would look like an unrelated 403
function fetchCsrfToken(target, launchToken) {
  return new Promise((resolve, reject) => {
    const attempt = (retriesLeft, previous) => {
      const req = request(target).get('/api/csrf-token');
      if (launchToken) req.set('Authorization', `Bearer ${launchToken}`);
      req.end((err, res) => {
        const token = res?.body?.token;
        if (!err && token) return resolve(token);

        const detail = `status=${res?.status} err=${err?.message}`;
        if (retriesLeft > 0) return attempt(retriesLeft - 1, detail);
        reject(
          new Error(
            '[setup-supertest-origin] could not obtain a CSRF token from ' +
              `/api/csrf-token. first attempt: ${previous}; retry: ${detail}`,
          ),
        );
      });
    };
    attempt(1, null);
  });
}

function dispatchWhen(testInstance, ready, tokenPromise, fn) {
  Promise.all([ready, tokenPromise]).then(
    ([, token]) => {
      if (token) testInstance.set('X-SFDT-CSRF', token);
      originalEnd.call(testInstance, fn);
    },
    (err) => {
      if (fn) return fn.call(testInstance, err);
      throw err;
    },
  );
  return testInstance;
}

Test.prototype.end = function patchedEnd(fn) {
  if (!getHeader(this, 'origin')) {
    this.set('Origin', DEFAULT_TEST_ORIGIN);
  }

  if (!getHeader(this, 'connection')) {
    this.set('Connection', 'close');
  }

  const handler = appHandler(this.app);
  const launchToken = handler?.launchToken;

  const isCsrfTokenRequest = (this.url || '').includes('/api/csrf-token');

  if (isCsrfTokenRequest && launchToken && !getHeader(this, 'authorization')) {
    this.set('Authorization', `Bearer ${launchToken}`);
  }

  const skipCsrf =
    getHeader(this, 'x-sfdt-csrf') ||
    isCsrfTokenRequest ||
    (this.url || '').includes('/api/health');

  const ready = resolveSharedUrl(this);

  if (skipCsrf) {
    if (!ready) return originalEnd.call(this, fn);
    return dispatchWhen(this, ready, null, fn);
  }

  const self = this;

  // GUARD(test: test/setup-files.test.js::fetches one token for two changing requests at the same time): two requests at once would each fetch a token
  let pending = handler ? tokenCache.get(handler) : null;
  if (!pending) {
    pending = fetchCsrfToken(handler || self.app, launchToken);
    if (handler) {
      // GUARD(test: test/setup-files.test.js::names a missing token and lets a later request try again): one failure would break every later test of the file
      pending.catch(() => {
        if (tokenCache.get(handler) === pending) tokenCache.delete(handler);
      });
      tokenCache.set(handler, pending);
    }
  }

  return dispatchWhen(self, ready, pending, fn);
};
