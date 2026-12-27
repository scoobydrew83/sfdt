# 0008. Which logins and apps count as affected by the Salesforce retirements

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The audit reports logins that Salesforce is about to stop. Salesforce names only some of the affected flows, and
`LoginHistory.LoginSubType` has more values than its documentation explains. The dates and their sources are in
`src/lib/data/retirement-registry.json`.

## Decision

**SOAP login().** API versions 31.0 to 64.0 retire in Summer '27. Since 1 December 2026 every user who signs in with SOAP
login() also needs the Use Any API Auth permission, at any version.

**Connected apps.** Creating new ones is disabled by default in every org, and only Salesforce Customer Support can
re-enable it. Existing ones keep working (Winter '27 identity changes, Trailhead). Since early September 2025 uninstalled
connected apps are blocked for most users; Approve Uninstalled Connected Apps and Use Any API Client bypass that
(Salesforce Admins blog, 25 August 2025). External Client Apps are the replacement.

**OAuth login subtypes.** Every value sits in exactly one of three lists.

| Subtype | List | Reason |
|---|---|---|
| OAuth Username-Password | retiring | the username-password flow for connected apps, named in the retirement |
| OAuth User-Agent | retiring | named in the retirement |
| OAuth User-Agent for Hybrid Apps | retiring | the hybrid user-agent flow, named in the retirement |
| OAuth User-Agent with ID Token | retiring | the user-agent flow that also asks for an ID token |
| OAuth Web Server | not retiring | Salesforce's named replacement for people |
| OAuth Web Server for Hybrid Apps | not retiring | the retirement names only the hybrid user-agent flow |
| OAuth Refresh Token | not retiring | not named in the retirement |
| OAuth Refresh Token for Hybrid Apps | not retiring | not named in the retirement |
| OAuth Client Credentials | not retiring | Salesforce's named replacement for server-to-server |
| OAuth JWT Bearer | not retiring | seen on real logins; not named in the retirement |
| OAuth SAML Bearer Assertion | not retiring | not named in the retirement |
| OAuth Token Exchange | not retiring | not named in the retirement |
| OAuth Device | not retiring | restricted from 30 November 2026 (its own radar entry), not retired on 20 February 2027 |
| OAuth Token Exchange for Hybrid Apps | unsettled | not mentioned; whether it rests on the retiring hybrid user-agent flow is not documented |
| OAuth User JWT Bearer API Login Token | unsettled | not a flow that Salesforce's OAuth or retirement documentation names |
| OAuth OTP Login | unsettled | not a flow that Salesforce's OAuth or retirement documentation names |
| Enterprise-Managed Authorization Token Exchange | unsettled | on a Remote Access login; not named in the retirement |
| Internal Salesforce Authentication | unsettled | on a Remote Access login; Salesforce's own sign-in, neither covered nor excluded |

## Consequences

- An unsettled or unknown subtype makes the answer unknown, never an all-clear.
- When Salesforce documents an unsettled value, move it to one of the other lists and update this table.

## Governs

- `src/lib/audit-runner.js`
