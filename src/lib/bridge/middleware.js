/**
 * Bridge HTTP middleware.
 *
 * Three responsibilities, applied in order to every /api/bridge/* request:
 *
 *  1. Origin allowlist — only Chrome extensions and Salesforce domains may
 *     call the bridge. Localhost is always allowed for testing.
 *  2. CORS headers — the bridge speaks to cross-origin callers, so it must
 *     echo the Origin and advertise the Authorization header.
 *  3. Bearer token check — the request must carry `Authorization: Bearer
 *     <token>` matching ~/.sfdt/bridge-token.
 *
 * The middleware factory returns separate middlewares so individual routes
 * can opt out (e.g. the discovery ping requires CORS but not auth).
 */

import { getOrCreateBridgeToken, constantTimeEqual } from './token.js';

// GUARD(test: test/lib/bridge-middleware.test.js::allows origin %s): a Salesforce host missing here cannot call the bridge
const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/[a-z0-9-]+\.salesforce\.com$/i,
  /^https:\/\/[a-z0-9-]+\.salesforce-setup\.com$/i,
  /^https:\/\/[a-z0-9-]+\.my\.salesforce\.com$/i,
  /^https:\/\/[a-z0-9-]+\.lightning\.force\.com$/i,
  // GUARD(test: test/lib/bridge-middleware.test.js::rejects origin %s with 403 BRIDGE_FORBIDDEN): an unanchored suffix lets evil.force.com.attacker.com through
  /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.force\.com$/i,
  /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.visualforce\.com$/i,
  // GUARD(test: test/lib/bridge-middleware.test.js::rejects origin %s with 403 BRIDGE_FORBIDDEN): Chrome extension ids are exactly 32 characters from a to p
  /^chrome-extension:\/\/[a-p]{32}$/,
];

function isAllowedOrigin(origin, localhostOrigins) {
  // GUARD(test: test/lib/bridge-middleware.test.js::allows requests with no Origin header): the native host and curl send no Origin; the token is the gate
  if (!origin) return true;
  if (localhostOrigins.has(origin)) return true;
  return ALLOWED_ORIGIN_PATTERNS.some((p) => p.test(origin));
}

/**
 * Origin allowlist + CORS headers. Pre-flight OPTIONS requests are answered
 * without falling through to the route handler.
 *
 * @param {number} port - The port the gui server is listening on.
 * @returns {import('express').RequestHandler}
 */
export function createBridgeCorsMiddleware(port) {
  const localhostOrigins = new Set([
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ]);

  return (req, res, next) => {
    const origin = req.headers.origin;

    if (!isAllowedOrigin(origin, localhostOrigins)) {
      return res.status(403).json({
        ok: false,
        error: 'Origin not in bridge allowlist',
        code: 'BRIDGE_FORBIDDEN',
      });
    }

    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Credentials', 'false');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.set('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    next();
  };
}

/**
 * Bearer-token authentication. Reads the token from ~/.sfdt/bridge-token,
 * comparing in constant time.
 *
 * @returns {import('express').RequestHandler}
 */
// GUARD(test: test/lib/bridge-middleware.test.js::returns 401 for a pathologically long Authorization header): caps string work on attacker-sized headers
const MAX_AUTH_HEADER_BYTES = 4096;
const BEARER_PREFIX_RE = /^Bearer /i;

export function createBridgeAuthMiddleware() {
  return async (req, res, next) => {
    const header = req.get('Authorization') ?? '';
    // GUARD(adr: 0009): a \s+ pattern on attacker input is a polynomial ReDoS
    let provided = null;
    if (header.length <= MAX_AUTH_HEADER_BYTES && BEARER_PREFIX_RE.test(header)) {
      provided = header.slice(7).trim() || null;
    }

    if (!provided) {
      return res.status(401).json({
        ok: false,
        error: 'Bearer token required',
        code: 'BRIDGE_UNAUTHORIZED',
      });
    }

    let expected;
    try {
      expected = await getOrCreateBridgeToken();
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: `Bridge token unavailable: ${err.message}`,
        code: 'INTERNAL_ERROR',
      });
    }

    if (!constantTimeEqual(provided, expected)) {
      return res.status(403).json({
        ok: false,
        error: 'Invalid bridge token',
        code: 'BRIDGE_UNAUTHORIZED',
      });
    }
    next();
  };
}
