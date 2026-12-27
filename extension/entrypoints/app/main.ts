import { SFDT_TOKENS_CSS } from '../../lib/tokens.js';
import { SFDT_COMPONENT_CSS } from '../../lib/ui-styles.js';
import { watchTheme, OWN_PAGE_COLOR_SCHEME_CSS } from '../../lib/theme.js';
import { isFeatureEnabled, loadSettings } from '../../lib/settings.js';
import { loadRecents, pushRecent } from '../../lib/palette-recents.js';
import { loadActivity, clearActivity } from '../../lib/activity-log.js';
import { readLastOrg } from '../../features/org-switcher.js';
import {
  bootHost,
  renderOrgPicker,
  isAllowedSfHost,
  resolveOrgFromUrl,
  HOST_STYLES,
} from '../../ui/workspace-host.js';

function reloadWithOrg(host: string): void {
  const base = chrome.runtime?.getURL
    ? chrome.runtime.getURL('app.html')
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

  const org = resolveOrgFromUrl() ?? (await readLastOrg());
  if (org && isAllowedSfHost(org)) {
    const settings = await loadSettings();
    bootHost(root, org, {
      title: 'SFDT Workspace',
      onSwitchOrg: reloadWithOrg,
      isEnabled: (id) => isFeatureEnabled(settings, id),
      loadRecents,
      onToolOpened: (id) => void pushRecent(id),
      loadActivity,
      clearActivity,
    });
  } else {
    renderOrgPicker(root, { title: 'SFDT Workspace', onSelect: reloadWithOrg });
  }
}

void main();
