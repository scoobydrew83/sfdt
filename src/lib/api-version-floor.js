/**
 * Default `audit.apiVersionWarnBehind`, shared by `sfdt audit api-versions`
 * and `sfdt versions`.
 *
 * Components MORE than this many versions behind the org's newest API version
 * are flagged: 8 flags the org max minus nine and older, about three years at
 * three releases a year. That is the same cut as Salesforce Code Analyzer's
 * Recommended rule AvoidOldSalesforceApiVersions, which flags API versions
 * three or more years old (regex engine 0.41.0, `plugin.js`: versions at or
 * below the release of three years ago, so 59.0 and older while 68.0 is GA).
 * 0 disables the relative check; the fixed floor `minApiVersion` still applies.
 */
export const DEFAULT_API_VERSION_WARN_BEHIND = 8;
