# 0009. The bridge is single-user, and its bearer token is the gate

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The Chrome extension, the native messaging host and curl smoke tests call the bridge on localhost. Only a browser sends an
Origin header, so the bridge cannot use the dashboard's same-origin rule for changing requests.

## Decision

- The bearer token is the access control. A request without an Origin is allowed; a request without a valid token is not.
- The token is in `~/.sfdt/bridge-token` with mode 0600. Any process of the same Unix user can use the bridge, by design.
- The origin allowlist is meant to match the hosts from which the extension may read a session cookie
  (`SALESFORCE_HOST_SUFFIXES` in `extension/entrypoints/background.ts`). An origin allowed only by the bridge is no leak,
  because the token is still needed. An origin allowed only by the extension cannot call the bridge. On 2026-12-24 that
  was the case for `.my.salesforce.mil`, `.lightning.force.mil`, `.sfcrmapps.cn` and `.mcas.ms`.
- `GET /api/bridge/ping` needs no token, so the extension can find the bridge before it is paired. It shows the server
  version, the protocol version and the disabled features. On a shared host other local users can read those three.
- The Authorization header is capped at 4 KB, matched with one anchored prefix and then sliced. A pattern such as
  `/^Bearer\s+(.+)$/i` is a polynomial ReDoS on attacker-controlled input, which CodeQL flags.

## Consequences

- Separate users on one host are separated only by file permissions. Stronger isolation (a bind per user, mutual TLS) needs
  a token with a narrower scope than the Unix user.
- A change to the extension's host list needs the same change here.

## Governs

- `src/lib/bridge/middleware.js`
- `src/lib/bridge/routes.js`
- `src/lib/bridge/token.js`
