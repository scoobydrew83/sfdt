import { SFDT_TOKENS_CSS } from '../../lib/tokens.js';
import { SFDT_COMPONENT_CSS } from '../../lib/ui-styles.js';
import { watchTheme, OWN_PAGE_COLOR_SCHEME_CSS } from '../../lib/theme.js';
import { isFeatureEnabled, loadSettings } from '../../lib/settings.js';
import { loadRecents, pushRecent } from '../../lib/palette-recents.js';
import { loadActivity, clearActivity } from '../../lib/activity-log.js';
import { readLastOrg } from '../../features/org-switcher.js';
import { salesforceHostFromUrl } from '../../lib/sf-tab.js';
import { shouldRebindPanel, panelOrgForUrl } from '../../lib/sf-panel.js';
import {
  bootHost,
  renderOrgPicker,
  isAllowedSfHost,
  resolveOrgFromUrl,
  HOST_STYLES,
} from '../../ui/workspace-host.js';

const PANEL_TITLE = 'SFDT Panel';

async function resolveOrgFromActiveTab(): Promise<string | null> {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const host = salesforceHostFromUrl(tabs[0]?.url);
    return host && isAllowedSfHost(host) ? host : null;
  } catch {
    return null;
  }
}

function reloadWithOrg(host: string): void {
  const base = chrome.runtime?.getURL
    ? chrome.runtime.getURL('sidepanel.html')
    : window.location.pathname;
  window.location.href = `${base}?org=${encodeURIComponent(host)}`;
}

async function main(): Promise<void> {
  const styleTag = document.createElement('style');
  styleTag.textContent = `${SFDT_TOKENS_CSS}\n${OWN_PAGE_COLOR_SCHEME_CSS}\n${SFDT_COMPONENT_CSS}\n${HOST_STYLES}`;
  document.head.appendChild(styleTag);
  watchTheme(document);

  const root = document.getElementById('sfdt-app-root');
  if (!root) return;

  const org =
    resolveOrgFromUrl() ?? (await resolveOrgFromActiveTab()) ?? (await readLastOrg());

  let boundOrg: string | null = null;

  const settings = await loadSettings();

  function bindTo(host: string): void {
    boundOrg = host;
    bootHost(root!, host, {
      title: PANEL_TITLE,
      variant: 'panel',
      onSwitchOrg: reloadWithOrg,
      isEnabled: (id) => isFeatureEnabled(settings, id),
      loadRecents,
      onToolOpened: (id) => void pushRecent(id),
      loadActivity,
      clearActivity,
    });
  }

  if (org && isAllowedSfHost(org)) {
    bindTo(org);
  } else {
    renderOrgPicker(root, { title: PANEL_TITLE, onSelect: reloadWithOrg });
  }

  // GUARD(test: extension/test/entrypoint-pages.test.ts::binds to the active tab and follows it to another org only): the panel must keep its org on other tabs
  chrome.runtime?.onMessage?.addListener((message: unknown) => {
    const msg = message as { action?: string; url?: string | null } | null;
    if (msg?.action !== 'sfdtPanelActiveTab') return;
    const next = boundOrg
      ? shouldRebindPanel(boundOrg, msg.url)
      : panelOrgForUrl(msg.url);
    if (next) bindTo(next);
  });
}

void main();
