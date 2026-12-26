import { releaseFromVersionList, type OrgReleaseInfo } from '@sfdt/flow-core';
import { isFeatureEnabled, loadSettings, onSettingsChange } from '../lib/settings.js';
import type { Feature } from '../lib/feature-registry.js';
import { CONTEXTS } from '../lib/context-detector.js';
import { waitForTabBar } from '../lib/setup-tab-bar.js';
import { getSalesforceApi, type SalesforceApiClient } from '../lib/salesforce-api.js';

const BADGE_CLASS = 'sfdt-org-release-badge';
const PREVIEW_COLOUR = 'var(--sfdt-color-warning)';
const GA_COLOUR = 'var(--sfdt-color-text-muted)';

interface OrgRow {
  InstanceName?: string | null;
  IsSandbox?: boolean | null;
  OrganizationType?: string | null;
  TrialExpirationDate?: string | null;
}

export interface BadgeData {
  release: OrgReleaseInfo | null;
  org: OrgRow | null;
}

/** Fetch release + org info; returns null only when neither could be read. */
async function fetchBadgeData(api: SalesforceApiClient): Promise<BadgeData | null> {
  let org: OrgRow | null = null;
  try {
    const res = await api.query<OrgRow>(
      'SELECT InstanceName, IsSandbox, OrganizationType, TrialExpirationDate FROM Organization LIMIT 1',
    );
    org = res.records[0] ?? null;
  } catch {
    // GUARD(test: extension/test/setup-feature-guards.test.ts::release badge still shows when only the): the badge would vanish when one read fails
  }

  let release: OrgReleaseInfo | null = null;
  try {
    release = releaseFromVersionList(
      await api.apiGet('/services/data'),
      new Date(),
      org
        ? {
            isSandbox: org.IsSandbox,
            organizationType: org.OrganizationType,
            trialExpirationDate: org.TrialExpirationDate,
          }
        : null,
    );
  } catch {
    // GUARD(test: extension/test/setup-feature-guards.test.ts::release badge still shows when only the): the badge would vanish when one read fails
  }

  if (!release && !org) return null;
  return { release, org };
}

/** Compose the short pill text + a longer hover title from the fetched data. */
export function describeBadge(data: BadgeData): { text: string; title: string } {
  const { release, org } = data;
  const sandbox = org?.IsSandbox === true;
  const label = release?.release ?? (org?.OrganizationType ? String(org.OrganizationType) : 'Salesforce');
  const parts = [label];
  if (release?.preview) parts.push('Preview');
  if (sandbox) parts.push('Sandbox');
  const text = parts.join(' · ');

  const titleBits: string[] = [];
  if (org?.OrganizationType) titleBits.push(String(org.OrganizationType) + (sandbox ? ' (sandbox)' : ''));
  if (org?.InstanceName) titleBits.push(`instance ${org.InstanceName}`);
  if (release) {
    const state = release.preview
      ? 'preview instance'
      : release.aheadOfCalendar
        ? 'new release, ahead of the calendar'
        : 'GA release';
    titleBits.push(`newest API v${release.apiVersion} — ${state}`);
  }
  return { text, title: titleBits.join(' · ') || text };
}

function buildBadge(doc: Document, data: BadgeData): HTMLLIElement {
  const { text, title } = describeBadge(data);
  const li = doc.createElement('li');
  li.setAttribute('role', 'presentation');
  li.className = `oneConsoleTabItem tabItem slds-context-bar__item ${BADGE_CLASS}`;
  li.classList.add('sfdt-row', 'sfdt-snug', 'sfdt-prose');
  const pill = doc.createElement('span');
  const preview = data.release?.preview === true;
  pill.style.cssText = [
    'font-size: 10px',
    'font-weight: 700',
    'text-transform: uppercase',
    'letter-spacing: 0.02em',
    'color: var(--sfdt-color-on-accent)',
    `background: ${preview ? PREVIEW_COLOUR : GA_COLOUR}`,
    'border-radius: 3px',
    'padding: 2px 8px',
    'white-space: nowrap',
  ].join('; ');
  pill.textContent = text;
  pill.title = title;

  li.appendChild(pill);
  return li;
}

function removeBadge(doc: Document): void {
  for (const el of doc.querySelectorAll(`.${BADGE_CLASS}`)) el.remove();
}

export interface OrgReleaseBadgeOptions {
  doc?: Document;
  win?: Window;
  api?: SalesforceApiClient;
  waitTimeoutMs?: number;
}

export function createOrgReleaseBadgeFeature(options: OrgReleaseBadgeOptions = {}): Feature {
  const doc = options.doc ?? document;
  const api = options.api ?? getSalesforceApi();
  const timeoutMs = options.waitTimeoutMs ?? 10_000;
  let injecting = false;
  let unsubscribe: (() => void) | null = null;
  // GUARD(test: extension/test/setup-feature-guards.test.ts::release badge reads the org once and survives a rebuilt tab bar): each page change would read the org again
  let cached: BadgeData | null = null;

  async function injectIfEnabled(): Promise<void> {
    const settings = await loadSettings();
    if (!isFeatureEnabled(settings, 'org-release-badge')) {
      removeBadge(doc);
      return;
    }
    if (injecting) return;
    if (doc.querySelector(`.${BADGE_CLASS}`)) return;

    injecting = true;
    try {
      const tabBar = await waitForTabBar(doc, timeoutMs);
      if (!tabBar) return;
      // GUARD(test: extension/test/setup-feature-guards.test.ts::release badge is not added beside one that appeared while it waited): the badge would appear twice
      if (doc.querySelector(`.${BADGE_CLASS}`)) return;

      cached ??= await fetchBadgeData(api);
      if (!cached) return;
      tabBar.appendChild(buildBadge(doc, cached));
    } catch (err) {
      console.warn('[SFDT org-release-badge] failed to render', err);
    } finally {
      injecting = false;
    }
  }

  return {
    manifest: {
      id: 'org-release-badge',
      name: 'Org Release Badge',
      contexts: [CONTEXTS.SETUP_FLOWS, CONTEXTS.FLOW_TRIGGER_EXPLORER, CONTEXTS.SETUP_OTHER],
    },

    async init() {
      await injectIfEnabled();
      unsubscribe = onSettingsChange(async () => {
        removeBadge(doc);
        await injectIfEnabled();
      });
    },

    async refresh() {
      removeBadge(doc);
      await injectIfEnabled();
    },

    async teardown() {
      unsubscribe?.();
      unsubscribe = null;
      removeBadge(doc);
    },
  };
}

export function _orgReleaseBadgeTestApi() {
  return { BADGE_CLASS };
}
