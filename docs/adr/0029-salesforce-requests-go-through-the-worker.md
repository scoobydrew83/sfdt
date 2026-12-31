# 0029. All Salesforce requests of the extension go through the background worker

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

A Salesforce page is not a safe place for a session id. The first version of the extension read the cookie in the page and sent
requests from there. One org also answers on several hosts, and they do not all accept the same session.

## Decision

**Session**

- The browser session is the first way in. An org that refuses it can be reached through a sign-in of the user (ADR 0046), which
  takes the same path and has the same rules.
- Only the background worker reads the session cookie and adds it to a request. The page describes the call and gets the text of the
  answer. This holds for REST, Tooling, SOAP and streaming.
- For SOAP the page writes a placeholder, which the worker replaces inside the session header only.
- The worker remembers which host served an org, with the id of the org. Both are not secret. It never stores the session id; of a session that
  Salesforce refused it keeps a SHA-256 hash (ADR 0046). The store is `chrome.storage.session`, which lives in memory and cannot
  be read by content scripts.
- Pages of the extension send the org they mean. Content scripts leave it out, and the worker uses the origin of the sender. The
  caller of the library checks an origin against the list of allowed hosts before a cookie is read.

**Order of hosts**

1. The host that worked before, if its session belongs to the same org.
2. Every other host of the org that has a session for the same org.

When all hosts answer 401, the cookies are read again and the request is repeated once.

**Errors**

- Every error has `sfdtKind`. `timeout` means that the result is unknown, `no-session` that nothing was sent, and `http-error` that
  Salesforce refused. The text of a message is never used to tell them apart.
- `lib/sf-error-body.ts` holds the shape of an error body. Worker and page both need it and cannot import each other. It uses no DOM,
  because a worker has none.
- The text of the org is shown in full and first. Our advice comes after it, depends on the code that the org returned, and says
  something to do. It never guesses a cause, with the one exception that ADR 0046 names. Without a code only the meaning of the status is given.
- `buildUserFacingMessage` separates its lines with line breaks, so every place that shows it must keep them.
- The details of every host go to the console, the message names one of them.

**Shared client**

- `configureSalesforceApi` binds the shared client to an org before any feature is registered. Switching the org calls it again. The
  version of the org is read once per session.
- `lib/sf-panel.ts` and `lib/sf-tab.ts` are free of browser calls, so the worker can import them without the features.
- The protocol of the event stream is in `@sfdt/flow-core`, which `sfdt events tail` uses as well.

## Consequences

- A feature must not call `fetch` for a Salesforce host.
- The list of hosts exists in the manifest, in the worker and in `lib/sf-tab.ts`. A new host has to be added to each of them.

## Governs

- `extension/lib/salesforce-api.ts`
- `extension/lib/sf-api-proxy.ts`
- `extension/lib/sf-session-cache.ts`
- `extension/lib/sf-stream-worker.ts`
- `extension/lib/sf-error-body.ts`
- `extension/lib/sf-error-guidance.ts`
