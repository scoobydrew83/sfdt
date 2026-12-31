// GUARD(test: extension/test/hostname.test.ts::rebuilds from the first hostname segment): other segments of the host give a name that does not exist

const KNOWN_MIDDLE_SEGMENTS = ['demo', 'develop', 'free', 'patch', 'sandbox', 'scratch', 'trailblaze'] as const;

interface HostFamily {
  api: string;
  lightning: string;
  setup?: string;
}

const FAMILIES: readonly HostFamily[] = [
  { api: '.my.salesforce.com', lightning: '.lightning.force.com', setup: '.my.salesforce-setup.com' },
  // GUARD(test: extension/test/hostname.test.ts::builds from a lightning.force.mil source): government orgs use their own domain
  { api: '.my.salesforce.mil', lightning: '.lightning.force.mil', setup: '.my.salesforce-setup.mil' },
  { api: '.my.sfcrmapps.cn', lightning: '.lightning.sfcrmapps.cn' },
];

// GUARD(test: extension/test/lib-guards.test.ts::does not accept a host that only contains a Salesforce suffix): a hostile host can contain a Salesforce suffix
function hasSuffix(hostname: string, suffix: string): boolean {
  return hostname.endsWith(suffix);
}

function orgIdentifier(hostname: string): string {
  const first = hostname.split('.')[0];
  return first ?? hostname;
}

function middleSegmentOf(hostname: string): string | null {
  for (const segment of KNOWN_MIDDLE_SEGMENTS) {
    if (hostname.includes(`.${segment}.`)) return segment;
  }
  return null;
}

function rebuild(hostname: string, suffix: string): string {
  const middle = middleSegmentOf(hostname);
  const org = orgIdentifier(hostname);
  return middle === null ? `${org}${suffix}` : `${org}.${middle}${suffix}`;
}

export function setupHostname(hostname: string): string {
  for (const fam of FAMILIES) {
    if (fam.setup && hasSuffix(hostname, fam.setup)) return hostname;
  }
  for (const fam of FAMILIES) {
    if (!fam.setup) continue;
    if (hasSuffix(hostname, fam.api) || hasSuffix(hostname, fam.lightning)) {
      // Setup hosts never carry the sandbox middle segment (historical behaviour).
      return `${orgIdentifier(hostname)}${fam.setup}`;
    }
  }
  return `${orgIdentifier(hostname)}.my.salesforce-setup.com`;
}

export function lightningHostname(hostname: string): string {
  for (const fam of FAMILIES) {
    if (hasSuffix(hostname, fam.lightning)) return hostname;
  }
  for (const fam of FAMILIES) {
    if (hasSuffix(hostname, fam.api) || (fam.setup && hasSuffix(hostname, fam.setup))) {
      return rebuild(hostname, fam.lightning);
    }
  }
  return rebuild(hostname, '.lightning.force.com');
}

// GUARD(test: extension/test/hostname.test.ts::returns null for an unrecognised host): an unknown host must not become an invented API host
export function mySalesforceHostname(hostname: string): string | null {
  for (const fam of FAMILIES) {
    if (hasSuffix(hostname, fam.api)) return hostname;
  }
  for (const fam of FAMILIES) {
    if (hasSuffix(hostname, fam.lightning) || (fam.setup && hasSuffix(hostname, fam.setup))) {
      return rebuild(hostname, fam.api);
    }
  }
  return null;
}

/**
 * The short, human-facing name for an org host — the leading subdomain with any
 * environment segment kept.
 *
 *   wise-goat-4iv2wx-dev-ed.trailblaze.lightning.force.com → wise-goat-4iv2wx-dev-ed
 *   acme.my.salesforce.com                                 → acme
 *   acme.sandbox.my.salesforce.com                         → acme.sandbox
 *
 * Purely for display. Every UI that showed the raw hostname wrapped it over
 * three or four lines in a narrow column (the side panel header rendered a
 * 50-character host as four lines of 16px text), and the suffix is the part
 * carrying no information — every org has it. Callers should keep the full host
 * available as a `title` so nothing is actually lost.
 */
export function orgDisplayName(hostname: string): string {
  const host = hostname.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0] ?? '';
  if (!host) return hostname;
  // GUARD(test: extension/test/hostname.test.ts::prefers the longest matching suffix): a shorter suffix would leave .my in the name
  const SUFFIXES = [
    '.lightning.force.com',
    '.my.salesforce.com',
    '.my.salesforce-setup.com',
    '.lightning.force.mil',
    '.my.salesforce.mil',
    '.lightning.sfcrmapps.cn',
    '.my.sfcrmapps.cn',
    '.salesforce.com',
    '.force.com',
  ].sort((a, b) => b.length - a.length);
  for (const suffix of SUFFIXES) {
    if (host.endsWith(suffix)) {
      const short = host.slice(0, -suffix.length);
      return short || host;
    }
  }
  return host;
}
