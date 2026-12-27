import { CONTEXTS, extractRecordContext } from '../lib/context-detector.js';
import type { Feature } from '../lib/feature-registry.js';
import { isFeatureEnabled, type Settings } from '../lib/settings.js';

/** Settings / kill-switch id — the feature-registry key. */
export const CONTEXT_MENU_INSPECT_ID = 'context-menu-inspect';

/** chrome.contextMenus item id. */
export const INSPECT_MENU_ITEM_ID = 'sfdt-inspect-record';

export const INSPECT_MENU_TITLE = 'SFDT: Inspect this record';

// GUARD(test: extension/test/setup-feature-guards.test.ts::offers Inspect Record on exactly the pages the content script runs on): a click would find no script to answer it
export const INSPECT_MENU_URL_PATTERNS = [
  'https://*.salesforce.com/*',
  'https://*.salesforce-setup.com/*',
  'https://*.my.salesforce.com/*',
  'https://*.lightning.force.com/*',
] as const;

export interface InspectClickInfo {
  /** The right-clicked link's href, when the click was on a link. */
  linkUrl?: string;
  /** The page URL the click happened on. */
  pageUrl?: string;
}

export interface InspectTarget {
  recordId: string;
  sobjectName?: string;
}

// GUARD(test: extension/test/context-menu-inspect.test.ts::prefers the right-clicked link target over the page URL): the page record would open instead of the clicked one
export function planInspectFromClick(info: InspectClickInfo): InspectTarget | null {
  for (const url of [info.linkUrl, info.pageUrl]) {
    if (typeof url !== 'string' || url.length === 0) continue;
    const ctx = extractRecordContext(url);
    if (ctx) return { recordId: ctx.recordId, sobjectName: ctx.sobjectName };
  }
  return null;
}

/** The message the worker forwards to the content script on a menu click. */
export interface InspectRecordMessage {
  action: 'inspectRecord';
  recordId: string;
  sobjectName?: string;
}

export function buildInspectMenuMessage(info: InspectClickInfo): InspectRecordMessage | null {
  const target = planInspectFromClick(info);
  if (!target) return null;
  return { action: 'inspectRecord', recordId: target.recordId, sobjectName: target.sobjectName };
}

// GUARD(test: extension/test/context-menu-inspect.test.ts::a kill-switch cache entry disables the menu even when the toggle is on): the remote switch would not remove the menu
export function isInspectMenuEnabled(
  settings: Settings,
  disabledRemote: readonly string[],
): boolean {
  return (
    isFeatureEnabled(settings, CONTEXT_MENU_INSPECT_ID) &&
    !disabledRemote.includes(CONTEXT_MENU_INSPECT_ID)
  );
}

export function createContextMenuInspectFeature(): Feature {
  return {
    manifest: {
      id: CONTEXT_MENU_INSPECT_ID,
      name: 'Right-click "Inspect this record"',
      contexts: [CONTEXTS.RECORD_PAGE],
      permissions: ['contextMenus'],
    },
  };
}

export function _contextMenuInspectTestApi() {
  return { planInspectFromClick, buildInspectMenuMessage, isInspectMenuEnabled };
}
