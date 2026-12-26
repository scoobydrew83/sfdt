/**
 * Bridge token storage.
 *
 * The bridge token is a USER-global secret (not per-project) that the Chrome
 * extension presents as a Bearer token on every /api/bridge/* request and on
 * every native messaging call. It is created lazily on first read, kept in
 * `~/.sfdt/bridge-token`, and chmodded 0600 so other users on the machine
 * cannot read it.
 *
 * Why not the CSRF token? CSRF protects same-origin attacks via cookies. The
 * bridge has no cookies — it accepts cross-origin requests from
 * `*.salesforce.com` and `chrome-extension://*` origins. A bearer token gives
 * us a stable, copyable secret that the user can paste into the extension's
 * options page once.
 */

import crypto from 'crypto';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

// GUARD(test: test/lib/bridge-token.test.js::returns ~/.sfdt/bridge-token relative to the current home directory): resolving at import freezes the home directory
function tokenDir() {
  return path.join(os.homedir(), '.sfdt');
}

function tokenPath() {
  return path.join(tokenDir(), 'bridge-token');
}

let _cached = null;
// GUARD(test: test/lib/bridge-token.test.js::gives concurrent first callers the same token): concurrent first callers would each write a different token
let _pending = null;

export function getBridgeTokenPath() {
  return tokenPath();
}

async function readOrCreateToken() {
  const dir = tokenDir();
  const file = tokenPath();
  await fs.ensureDir(dir);

  if (await fs.pathExists(file)) {
    const raw = await fs.readFile(file, 'utf8');
    const token = raw.trim();
    if (token.length >= 16) {
      _cached = token;
      return token;
    }
    // GUARD(test: test/lib/bridge-token.test.js::rotates the token if the existing file is too short): a truncated token file must be replaced, never used
  }

  const token = crypto.randomBytes(32).toString('base64url');
  await fs.writeFile(file, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    await fs.chmod(file, 0o600);
  } catch {
    // GUARD(test: test/lib/bridge-token.test.js::still returns a token when): some filesystems refuse chmod; the token must still be returned
  }
  _cached = token;
  return token;
}

/**
 * Read the bridge token from disk, creating it if it does not exist.
 * Returns the token string (~43 base64url characters, 32 bytes of entropy).
 *
 * Subsequent reads in the same process are served from an in-memory cache;
 * call `clearBridgeTokenCache()` to force a re-read (mostly for tests).
 *
 * Concurrent first-startup callers share a single in-flight promise so they
 * cannot generate divergent tokens.
 */
export async function getOrCreateBridgeToken() {
  if (_cached) return _cached;
  if (_pending) return _pending;
  _pending = readOrCreateToken().finally(() => {
    _pending = null;
  });
  return _pending;
}

/**
 * Force a re-read on the next getOrCreateBridgeToken() call.
 */
export function clearBridgeTokenCache() {
  _cached = null;
  _pending = null;
}

/**
 * Rotate the bridge token to a fresh random value. After this call, any
 * previously paired extension instance must be re-paired.
 */
export async function rotateBridgeToken() {
  const dir = tokenDir();
  const file = tokenPath();
  await fs.ensureDir(dir);
  const token = crypto.randomBytes(32).toString('base64url');
  await fs.writeFile(file, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    await fs.chmod(file, 0o600);
  } catch {
    // GUARD(test: test/lib/bridge-token.test.js::still returns a token when): some filesystems refuse chmod; the token must still be returned
  }
  _cached = token;
  return token;
}

/**
 * Constant-time comparison so token validation does not leak bytes — or the
 * expected token length — via timing. timingSafeEqual requires equal-length
 * buffers, and a bare length pre-check would leak which length the server
 * expects. Pad both sides to the same length first; equal-length AND
 * timingSafeEqual must both hold for the token to be accepted.
 *
 * Edge case: constantTimeEqual("", "") returns true. This is by design —
 * the empty/empty path keeps the padding logic uniform and avoids a
 * special-case branch that would itself become a timing channel. The
 * bearer token loader (getOrCreateBridgeToken) rejects tokens shorter
 * than 16 characters before they ever reach this function, so an empty
 * server-side token is impossible in practice; the empty-string accept
 * is unreachable through the auth path. Future callers that introduce a
 * new use of constantTimeEqual must enforce non-empty inputs themselves.
 */
export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  // GUARD(test: test/lib/bridge-token.test.js::runs the constant-time compare even when the lengths differ): a length pre-check leaks the expected token length through timing
  const maxLen = Math.max(ba.length, bb.length, 1);
  const paddedA = Buffer.concat([ba, Buffer.alloc(maxLen - ba.length)], maxLen);
  const paddedB = Buffer.concat([bb, Buffer.alloc(maxLen - bb.length)], maxLen);
  const eq = crypto.timingSafeEqual(paddedA, paddedB);
  return eq && ba.length === bb.length;
}
