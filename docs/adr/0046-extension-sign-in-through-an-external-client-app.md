# 0046. The extension can sign in through an External Client App of the user's own org

## Status

Accepted on 2026-12-31.

## Context

The extension works with the Salesforce session of the browser (ADR 0029). An org can refuse that session for API calls. With
API Access Control only approved apps may use the API, and every call of the extension is then answered with
`INVALID_SESSION_ID`, although the user is logged in. In such an org the extension did nothing at all, and its error told the
user to log in again.

Facts this decision rests on. They were tried on a scratch org with API 68.0, except where the line says otherwise.

- A local External Client App with PKCE required and no secret for the web server flow, scope `api` and a callback of the form
  `https://<extension id>.chromiumapp.org/…` returns an access token.
- Without the scope for it no refresh token is returned. Salesforce forces refresh-token rotation on new apps.
- The token works for REST, Tooling, the UI API, SOAP and the streaming handshake.
- A second sign-in needs no approval and no input while the browser is logged in to the org.
- Revoking the token ends it at once. The next call is answered with 401.
- The token has the form `<org id>!<rest>`, and `instance_url` is the My Domain origin.
- Chrome shows no warning for the `identity` permission.
- Not tried live: the answer of an org with API Access Control. Salesforce Help article 004637119 gives it as
  `INVALID_SESSION_ID`, "This session is not valid for use with the REST API".
- Not tried live: an incognito window, and a renewal in a browser that is logged in as another user.

## Decision

**What the user sets up**

- An admin creates an External Client App in the org. The user enters its My Domain host and consumer key on the options page,
  under "Sign-in for orgs that refuse the browser session", and clicks Sign in. Without an app nothing changes.
- The extension ships no app of its own and asks for no consumer secret. A secret inside an extension is not secret, and one app
  for all orgs would be one more thing an admin has to trust.
- There are no settings beyond the host and the consumer key.

**The flow**

- The flow is the OAuth 2.0 web server flow with PKCE (S256) and a random `state`, through `chrome.identity.launchWebAuthFlow`.
  It runs in the background worker only. The authorize and the token endpoint are those of the My Domain host the user entered.
- The answer is refused unless it comes back on the callback URL of this extension, carries the `state` that was sent, and names
  the same host in `instance_url`. The org of the token and the org of the identity URL must be the same.
- The three calls the worker makes for the sign-in (the token exchange, the query for the user name and the revoke) refuse a
  redirect, so the code, the verifier and the token reach the My Domain host and no other.
- The only scope is `api`. No refresh token is asked for, and one that comes anyway is not kept.
- One flow runs for a host at a time. A second sign-in joins the running one. A renewal waits for a running sign-in and uses its
  result.

**Where the token lives**

- The token is in `chrome.storage.session` and in the worker, and nowhere else: not in `chrome.storage.local`, not in a message to
  a page or to a page of the extension, not in a log, an error text or telemetry. Closing the browser ends the sign-in.
- What keeps the token to the worker is the code of the extension, not Chrome. Chrome gives `chrome.storage.session` to the worker
  and to every page of the extension; with the default access level, which the extension does not change, it keeps it from
  content scripts and from web pages. A page of the extension could therefore read the token. None does:
  `sid-never-leaves-worker.test.ts` scans the features, the shared UI, the Workspace, the options page, the popup, the side
  panel and the content script for the session store and the other parts of the sign-in.
- `chrome.storage.local` holds the host and the consumer key of each app. Neither is secret. A content script can write that
  store, so it could change or remove the host and the consumer key of an app without asking the worker. It never gets the token.
  A changed entry is read at the next sign-in or renewal, whose answer still has to come back on the callback URL of this
  extension and name the stored host.
- The verifier and the `state` of a running flow are in memory only. A worker that Chrome stops during a flow loses the flow, and
  the user clicks Sign in again. Nothing else that matters is in memory only.
- Only a top-level page of the extension may ask the worker for the status, to add or remove an app, to sign in or to sign out.
  A content script may not, so a Salesforce page cannot start a sign-in or a sign-out through the worker.

**When the token is used**

- The browser session stays first. The token is used when Salesforce refuses the session with `INVALID_SESSION_ID` (a REST 401
  with that code, or the SOAP fault), or when the org has no session cookie, and only for an org the user signed in to.
- The token is sent to its own My Domain origin and to no other host.
- A session that names another org than the token never falls back to the token. A refreshed sandbox keeps its host and gets a
  new org id, so the host alone does not say which org it is.
- A refused session is remembered for its host as a SHA-256 hash of the session id, in `chrome.storage.session`. Later calls go
  to the token at once. A new session id is tried again.
- A request that Salesforce answered in any other way is never sent a second time, neither with the token after the session nor
  after a renewal. A call that changes the org therefore runs once.
- REST, Tooling, SOAP and event streaming take this one path. The deploy and the retrieve in the browser use it without a change
  of their own. For an org with a sign-in, the worker sends one read through the path before a stream opens, and opens the
  stream with what was accepted.
- The path reads the token, tries the session, and reads the token again in the step in which it sends. A token that is gone
  by then, or that belongs to another org, gives the signed-out answer and nothing is sent. A token that a renewal stored in
  between is sent in place of the old one. A stream reads the token again before it opens.
- A stream that was opened with the token asks before each of its requests whether that token is still the stored one. If
  not, the request is not sent and the stream reports that its sign-in has ended or was renewed. The stream does not renew.

**Renewal and sign-out**

- A token that Salesforce answers with a 401, or with the `INVALID_SESSION_ID` fault of SOAP, is renewed once, with a flow that shows no window, and the call is
  sent once more. One renewal runs at a time.
- If the renewal fails, or comes back for another user or another org, the token is dropped, a token that came back is revoked,
  and the error says to sign in again.
- A request that asks for a renewal and finds a newer token in the store takes it only when that token is of the same org as
  the expired one, as the request path does before it sends. A host can come to stand for another org: the org ID of a sandbox
  changes each time it is refreshed (Salesforce Help, "Servers and IDs").
- Sign out revokes the token at Salesforce and removes it here. It is removed here also when the revoke call fails, and the page
  then says that the revoke failed. Removing an app, or giving an org another consumer key, signs out as well, and the page
  says in the same way when the revoke failed. Saving the consumer key that is already stored changes nothing.
- Salesforce answers the revoke of a token that has already ended, and of one it does not know, with HTTP 400 and the form
  body `error=unsupported_token_type` (seen against a scratch org, API 68.0). That answer counts as revoked. Any other answer
  that is not a success is a failed revoke.
- When the token cannot be removed from the session store, Sign out, Remove and a Save with another consumer key answer with
  an error, because the token is still there and would be used. The revoke is sent all the same. The error names no reason
  from the store. Remove then leaves the app in the list, so the user can try again.
- Save reads the list of apps before it changes anything. When the list cannot be read, it answers with an error, ends nothing
  and writes nothing, so the apps of other orgs are not lost. Remove ends the sign-in before it reads the list. When it then
  cannot read or write the list, the token is removed and revoked all the same, and the error says that the app is still in
  the list.
- A sign-in or a renewal that stores a token over another one then revokes the one it replaced. That revoke is sent once, is
  not waited for, and never fails the sign-in. Salesforce Help ("Revoke OAuth Tokens") says that revoking an access token ends
  that token only; this was not tried live. A token that cannot be stored is revoked, and the sign-in fails.
- **An ending is one step.** Sign out, Remove and a Save with another consumer key end the sign-in of a host. The worker counts
  these endings for each host in memory. Raising the count and sending the removal of the token to the session store happen
  together, with nothing awaited between them, for all three. Sign out and Remove take this step when they are called, before
  anything is read. Save reads the list of apps first, because it does not know the stored consumer key before that: with the
  key that is already stored it ends nothing, cancels nothing and writes to no store, and with another key it takes the step
  and sends the new list of apps with it. An ending counts from its step. A request that left with the token before it is in
  flight and is answered; nothing leaves with the token after it.
- An ending cancels a sign-in or a renewal that is running for the host. A flow notes the count when it is asked for and
  compares it once before it exchanges the code, once in the same step in which it stores the token, and once after the store.
  A flow that was cancelled stores nothing, gives a waiting call nothing and revokes a token that came back, and the page that
  waits for it is told what cancelled it. A sign-in that starts afterwards runs on its own.
- After a Save with another consumer key, a sign-in that comes later finds the new key, because the new list went out with the
  step. Remove writes the list after its step and asks Salesforce for the revoke only after that, so a sign-in that comes while
  Remove waits for Salesforce finds no app. Between the step of Remove and its write of the list the app is still listed: a
  sign-in that another options page starts in those few calls to the settings store runs with it, and its token stays until
  the browser closes or the app is added again and signed out.
- A read of the stored token that an ending overtakes gives nothing. That holds for the reads of a renewal, for the read of the
  request path in the step in which it sends, and for the reads of a stream.

**Errors**

- Without a sign-in for the org, the error of a refused session names the probable cause and the setting to open. This is the one
  place where the advice names a cause that the answer of the org does not prove (ADR 0029): the same code is returned for an
  expired session, so the text says "if you are logged in and this keeps happening".

## Consequences

- The extension has the `identity` permission. `PRIVACY.md` and the store listing give the reason.
- After a restart of the browser the user clicks Sign in again. With a live browser session this needs no input.
- The extension cannot tell which user a refused browser session belongs to. If the user signed in to the app as another user
  of the same org, calls run as that user. The options page shows who is signed in.
- A renewal that needs the user waits ten seconds before it gives up, because Chrome is told not to stop at the first page that
  loads. The redirect of Salesforce may pass through a page of its own.
- A stream that is open when its token expires ends with an error. Subscribing again renews the token.
- Orgs behind Microsoft Defender for Cloud Apps (`.mcas.ms`) have no My Domain host the extension can name, so the sign-in is
  not offered for them.
- An org without a session cookie and with a sign-in is not listed in the org picker of the Workspace, which lists session
  cookies.

## Governs

- `extension/lib/sf-oauth.ts`
- `extension/lib/sf-api-proxy.ts`
- `extension/lib/sf-stream-worker.ts`
- `extension/entrypoints/background.ts`
- `extension/entrypoints/options/sign-in-section.ts`
- `extension/test/sf-oauth.test.ts`
- `extension/test/sf-sign-in-fallback.test.ts`
- `extension/test/sign-in-worker.test.ts`
- `extension/test/sign-in-section.test.ts`
- `extension/test/sign-in-hint.test.ts`
- `extension/test/sid-never-leaves-worker.test.ts`
