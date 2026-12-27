# LoginHistory at API 68.0

Captured from a Developer Edition scratch org at API 68.0 (Winter '27) and scrubbed: every user
id is the placeholder `005000000000000AAA`, record URLs are removed, and the applications the
check created are renamed `Probe App A`, `B` and `C`. Nothing else was changed.

- `picklists.json`: every `LoginType` and `LoginSubType` picklist entry from the object's describe.
  The value equals the label for every entry, and a query returns that value.
- `fields.json`: each `LoginHistory` field with whether it can be filtered, grouped and sorted.
  `ApiType`, `ApiVersion`, `Application` and `Status` can be grouped but not filtered;
  `LoginType` and `LoginSubType` can be both.
- `rows.json`: real `LoginHistory` rows: a web server login, a refused username-password attempt
  (Status `Username-Password Flow Disabled`) and JWT bearer logins (one success, two failures).
  The org refused the user-agent flow outright and wrote no row for it.
- `soap-logins-grouped.json`: the `soap-logins` query (`WHERE LoginTime >= …` only, grouped by
  `UserId, ApiType, ApiVersion, Application` with `COUNT(Id) logins, MAX(LoginTime) lastLogin`).
  The org has no SOAP login, so every group has `ApiType` null and `ApiVersion` `N/A`. The old
  query, `WHERE … AND ApiType LIKE 'SOAP%'`, was refused with `field 'ApiType' can not be
  filtered in a query call`, and so is the same test in a `HAVING` clause.
- `oauth-flows-overview.json` and `oauth-flows-detail.json`: the two `oauth-flows` queries. The
  overview counts every login in the window grouped by `LoginType, LoginSubType, Status`; the
  detail reads the clients of the retiring subtype it found (`LoginSubType IN ('OAuth
  Username-Password')`), grouped by `LoginSubType, Status, UserId, Application` with
  `MAX(LoginTime) lastLogin`.
- `soap-login-rows.json`: the field values of real SOAP `login()` attempts (partner and enterprise
  WSDL, API 31.0, a wrong password), read on 2026-12-23 in an org at API 68.0. The user id and the
  times are placeholders, and `LoginSubType` is left out because it was not recorded. The same org
  refused `login()` on API 65.0 with `INVALID_OPERATION`.
