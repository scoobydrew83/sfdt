import { mySalesforceHostname } from './hostname.js';

export interface OrgEntry {
  /** Canonical my.salesforce.com host — the org's API identity. */
  host: string;
  /** Friendly label (the org subdomain). */
  displayName: string;
}

export interface CookieLike {
  domain: string;
}

// GUARD(test: extension/test/org-list.test.ts::collapses an org’s lightning/my/setup cookies into a single entry): one org has cookies on three hosts
export function dedupeOrgs(
  cookies: readonly CookieLike[],
  isAllowedDomain: (domain: string) => boolean,
): OrgEntry[] {
  const byHost = new Map<string, OrgEntry>();
  for (const c of cookies) {
    const domain = c.domain.replace(/^\./, '').toLowerCase();
    if (!isAllowedDomain(domain)) continue;
    const canonical = mySalesforceHostname(domain) ?? domain;
    if (!byHost.has(canonical)) {
      byHost.set(canonical, {
        host: canonical,
        displayName: canonical.split('.')[0] ?? canonical,
      });
    }
  }
  return Array.from(byHost.values()).sort((a, b) =>
    a.displayName.localeCompare(b.displayName),
  );
}
