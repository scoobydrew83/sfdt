import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { constantTimeEqual } from '../bridge/token.js';

export function createRateLimiter(maxRequests = 60, windowMs = 60_000) {
  return rateLimit({ windowMs, limit: maxRequests, standardHeaders: true, legacyHeaders: false });
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createOriginGuard(port) {
  const allowed = new Set([
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ]);

  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!allowed.has(origin)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
    } else if (!SAFE_METHODS.has(req.method)) {
      // GUARD(test: test/lib/gui-server-security.test.js::rejects POST requests with no Origin header): a mutating request without an Origin header must be refused
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

export function createCsrfToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function requireCsrfToken(req, res, token) {
  const provided = req.get('x-sfdt-csrf');
  // GUARD(test: test/lib/gui-server-security.test.js::requireCsrfToken compares a missing token like a wrong one): an early return for a missing token would leak through timing
  if (!constantTimeEqual(provided, token)) {
    res.status(403).json({ error: 'Forbidden' });
    return false;
  }
  return true;
}

/**
 * CSRF check variant for endpoints that cannot send custom headers — notably
 * EventSource (SSE), which only supports query strings. Accepts the token
 * from `?csrf=...` or the `x-sfdt-csrf` header. Constant-time comparison
 * via constantTimeEqual so a partial match cannot be timed.
 *
 * Tradeoff (intentional, do not remove): the query-string path causes the
 * CSRF token to appear in any Express access log (default morgan format,
 * or any reverse-proxy/access log in front of the server). The token is
 * per-session, regenerated on each `sfdt ui` start, and the server only
 * binds to localhost — so the practical risk is low. Future reviewers:
 * the `?csrf=` branch exists because EventSource has no header API, NOT
 * because a header-only flow was overlooked.
 */
export function requireCsrfTokenFromQueryOrHeader(req, res, token) {
  const provided = req.get('x-sfdt-csrf') || (typeof req.query?.csrf === 'string' ? req.query.csrf : '');
  if (!constantTimeEqual(provided, token)) {
    res.status(403).json({ error: 'Forbidden' });
    return false;
  }
  return true;
}
