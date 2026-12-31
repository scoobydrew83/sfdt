import { defineBackground } from 'wxt/utils/define-background';
import { dedupeOrgs } from '../lib/org-list.js';
import { salesforceHostFromUrl } from '../lib/sf-tab.js';
import { panelEnabledForUrl } from '../lib/sf-panel.js';
import { planCommand } from '../lib/commands.js';
import { sfApiFetch } from '../lib/sf-api-proxy.js';
import { createOauth } from '../lib/sf-oauth.js';
import { createSessionCache } from '../lib/sf-session-cache.js';
import { handleStreamPort } from '../lib/sf-stream-worker.js';
import { loadSettings, onSettingsChange } from '../lib/settings.js';
import { readKillSwitchCache } from '../lib/killswitch-cache.js';
import {
  INSPECT_MENU_ITEM_ID,
  INSPECT_MENU_TITLE,
  INSPECT_MENU_URL_PATTERNS,
  buildInspectMenuMessage,
  isInspectMenuEnabled,
} from '../features/context-menu-inspect.js';

const sessionCache = createSessionCache(chrome.storage.session);

const RENEWAL_WAIT_MS = 10_000;

const oauth = createOauth({
  local: chrome.storage.local,
  session: chrome.storage.session,
  fetchImpl: (input, init) => fetch(input, init),
  launchWebAuthFlow: ({ url, interactive }) =>
    chrome.identity.launchWebAuthFlow(
      interactive
        ? { url, interactive }
        : { url, interactive, abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: RENEWAL_WAIT_MS },
    ),
  redirectUrl: () => chrome.identity.getRedirectURL('oauth2'),
  randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
  sha256: (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
});

// GUARD(test: extension/test/background.test.ts::refuses a message from another extension): another extension could call the privileged actions
function isSelfSender(sender: chrome.runtime.MessageSender): boolean {
  return typeof sender?.id === 'string' && sender.id === chrome.runtime.id;
}

// GUARD(test: extension/test/sign-in-worker.test.ts::U136: a content script may not start a sign-in): a page of Salesforce could start a sign-in or remove an app
function isOwnTopLevelPage(sender: chrome.runtime.MessageSender): boolean {
  if (!isSelfSender(sender)) return false;
  const ownRoot = chrome.runtime.getURL('');
  const ownOrigin = ownRoot.replace(/\/$/, '');
  if (typeof sender.url !== 'string' || !sender.url.startsWith(`${ownOrigin}/`)) return false;
  if (sender.origin !== undefined && sender.origin !== ownOrigin) return false;
  return (sender.frameId ?? 0) === 0;
}

const SIGN_IN_ACTIONS = new Set([
  'signInStatus',
  'signInSaveApp',
  'signInRemoveApp',
  'signInStart',
  'signInEnd',
]);

// GUARD(test: extension/test/background.test.ts::reads no cookie for a host that is not Salesforce, even when the session cache): the session cookie of another host could be read
const SALESFORCE_HOST_SUFFIXES = [
  '.salesforce.com',
  '.salesforce-setup.com',
  '.lightning.force.com',
  '.force.com',
  '.visualforce.com',
  // GUARD(test: extension/test/background.test.ts::serves the government, China and proxied host): users on these hosts would have no session
  '.my.salesforce.mil',
  '.lightning.force.mil',
  '.sfcrmapps.cn',
  '.mcas.ms',
] as const;

function isAllowedCookieUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  return isAllowedSalesforceDomain(parsed.hostname.toLowerCase());
}

function isAllowedSalesforceDomain(hostname: string): boolean {
  return SALESFORCE_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

function resolveSenderOrigin(sender: chrome.runtime.MessageSender): string | null {
  const raw = sender?.origin ?? sender?.tab?.url ?? sender?.url;
  if (typeof raw !== 'string') return null;
  try {
    const { origin } = new URL(raw);
    return isAllowedCookieUrl(origin) ? origin : null;
  } catch {
    return null;
  }
}

function readSidCookie(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!isAllowedCookieUrl(url)) {
      resolve(null);
      return;
    }
    chrome.cookies.get({ url, name: 'sid' }, (cookie) => resolve(cookie?.value ?? null));
  });
}

// GUARD(test: extension/test/background.test.ts::falls back to the default port for): a page could aim the ping at any address
function clampBridgePort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > 65535) {
    return 7654;
  }
  return value;
}

// GUARD(test: extension/test/background.test.ts::opens the Workspace without an org when the org is not a Salesforce host): the Workspace would open for a foreign host
function workspaceUrl(org: unknown): string {
  const host = typeof org === 'string' ? org : '';
  const safe = host && isAllowedCookieUrl(`https://${host}/`) ? host : '';
  return chrome.runtime.getURL('app.html') + (safe ? `?org=${encodeURIComponent(safe)}` : '');
}

async function sendToActiveTab(message: { action: string }): Promise<void> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tabs[0]?.id;
  if (typeof tabId !== 'number') return;
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
  }
}

async function inspectMenuEnabled(): Promise<boolean> {
  const [settings, disabledRemote] = await Promise.all([loadSettings(), readKillSwitchCache()]);
  return isInspectMenuEnabled(settings, disabledRemote);
}

// GUARD(test: extension/test/background.test.ts::removes the old item before): a second create with the same id fails
async function runInspectMenuSync(): Promise<void> {
  if (!chrome.contextMenus?.create) return;
  const enabled = await inspectMenuEnabled();
  await new Promise<void>((resolve) => chrome.contextMenus.removeAll(() => resolve()));
  if (!enabled) return;
  chrome.contextMenus.create(
    {
      id: INSPECT_MENU_ITEM_ID,
      title: INSPECT_MENU_TITLE,
      contexts: ['page', 'link'],
      documentUrlPatterns: [...INSPECT_MENU_URL_PATTERNS],
      targetUrlPatterns: [...INSPECT_MENU_URL_PATTERNS],
    },
    // GUARD(test: extension/test/background.test.ts::removes the old item before it creates one, and reads the error of a failed): Chrome logs an unchecked error
    () => void chrome.runtime.lastError,
  );
}

// GUARD(test: extension/test/background.test.ts::runs one sync at a time and one more after overlapping triggers): overlapping syncs create the menu item twice
let syncInFlight: Promise<void> | null = null;
let syncQueued = false;
function syncInspectContextMenu(): Promise<void> {
  if (syncInFlight) {
    syncQueued = true;
    return syncInFlight;
  }
  syncInFlight = (async () => {
    try {
      do {
        syncQueued = false;
        await runInspectMenuSync();
      } while (syncQueued);
    } finally {
      syncInFlight = null;
    }
  })();
  return syncInFlight;
}

const PANEL_ACTIVE_TAB_ACTION = 'sfdtPanelActiveTab';

// GUARD(test: extension/test/background.test.ts::tells the panel nothing about a page that is not Salesforce): the panel would learn the address of other sites
function broadcastActiveTab(url: string | undefined): void {
  const isSf = salesforceHostFromUrl(url) !== null;
  chrome.runtime
    .sendMessage({ action: PANEL_ACTIVE_TAB_ACTION, url: isSf ? url : null })
    .catch(() => {
    });
}

// GUARD(test: extension/test/background.test.ts::starts in a browser that has no side panel): a Chrome without the side panel API would stop the worker
function setupSidePanelFollow(): void {
  if (!chrome.sidePanel?.setOptions || !chrome.tabs) return;

  // GUARD(test: extension/test/background.test.ts::still tells the panel when the tab refuses its options): a closed tab rejects this call and the panel must still follow
  const applyForTab = async (tabId: number, url: string | undefined): Promise<void> => {
    try {
      await chrome.sidePanel.setOptions({
        tabId,
        path: 'sidepanel.html',
        enabled: panelEnabledForUrl(url),
      });
    } catch {
    }
    broadcastActiveTab(url);
  };

  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void chrome.tabs.get(tabId).then(
      (tab) => applyForTab(tabId, tab.url),
      () => {
      },
    );
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    // GUARD(test: extension/test/background.test.ts::ignores tabs in the background and changes of title or icon): onUpdated also fires for background tabs, titles and icons
    if (!tab.active) return;
    if (changeInfo.status !== 'complete' && changeInfo.url === undefined) return;
    void applyForTab(tabId, tab.url);
  });
}

export default defineBackground(() => {
  setupSidePanelFollow();

  // GUARD(test: extension/test/background.test.ts::follows the feature toggle without a restart of the worker): the worker would use old settings until it restarts
  void syncInspectContextMenu();
  chrome.runtime.onInstalled.addListener(() => void syncInspectContextMenu());
  onSettingsChange(() => void syncInspectContextMenu());
  chrome.storage.onChanged.addListener((_changes, namespace) => {
    if (namespace === 'local') void syncInspectContextMenu();
  });

  chrome.contextMenus?.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== INSPECT_MENU_ITEM_ID) return;
    void (async () => {
      // GUARD(test: extension/test/background.test.ts::follows the feature toggle without a restart of the worker): the menu can be out of date when it is clicked
      if (!(await inspectMenuEnabled())) return;
      const inspectMessage = buildInspectMenuMessage({
        linkUrl: info.linkUrl,
        pageUrl: info.pageUrl,
      });
      if (!inspectMessage) return;
      const tabId = tab?.id;
      if (typeof tabId !== 'number') return;
      try {
        await chrome.tabs.sendMessage(tabId, inspectMessage);
      } catch {
      }
    })();
  });

  // GUARD(test: extension/test/background.test.ts::disconnects a stream port opened by another extension): another extension could open an event stream
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'sfApiStream') return;
    if (!port.sender || !isSelfSender(port.sender)) {
      port.disconnect();
      return;
    }
    handleStreamPort(port, {
      fetchImpl: fetch,
      cookieGet: readSidCookie,
      senderOrigin: resolveSenderOrigin(port.sender),
      isAllowedOrigin: isAllowedCookieUrl,
      cache: sessionCache,
      signIn: oauth,
    });
  });

  chrome.commands?.onCommand.addListener((command) => {
    void (async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const plan = planCommand(command, tabs[0]);
      switch (plan.kind) {
        case 'open-workspace':
          await chrome.tabs.create({ url: workspaceUrl(plan.org) });
          break;
        case 'message-tab':
          try {
            await chrome.tabs.sendMessage(plan.tabId, plan.message);
          } catch {
          }
          break;
        case 'noop':
          break;
      }
    })();
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => {
      if (!isSelfSender(sender)) {
        return { ok: false, error: 'Forbidden: sender is not this extension' };
      }
      if (SIGN_IN_ACTIONS.has(message?.action) && !isOwnTopLevelPage(sender)) {
        return { ok: false, error: 'Forbidden: only a page of this extension may manage the sign-in' };
      }
      try {
        switch (message?.action) {
          case 'signInStatus':
            return { ok: true, redirectUrl: oauth.redirectUrl(), apps: await oauth.status() };

          case 'signInSaveApp':
            return oauth.saveApp(message.host, message.clientId);

          case 'signInRemoveApp':
            return oauth.removeApp(message.host);

          case 'signInStart':
            return oauth.signIn(message.host);

          case 'signInEnd':
            return oauth.signOut(message.host);

          case 'openSettings':
            await chrome.runtime.openOptionsPage();
            return { ok: true };

          case 'sfApiFetch': {
            // GUARD(test: extension/test/background.test.ts::ignores a target origin that is not Salesforce and uses the page it was sent): a foreign target would replace the page the call came from
            const targetOrigin =
              typeof message.targetOrigin === 'string' && isAllowedCookieUrl(message.targetOrigin)
                ? message.targetOrigin
                : undefined;
            return sfApiFetch(
              {
                kind: message.kind,
                method: typeof message.method === 'string' ? message.method : 'GET',
                endpoint: message.endpoint,
                query: message.query,
                body: message.body,
                headers: message.headers,
                soap: message.soap,
                targetOrigin,
              },
              {
                fetchImpl: fetch,
                cookieGet: readSidCookie,
                senderOrigin: resolveSenderOrigin(sender),
                cache: sessionCache,
                signIn: oauth,
              },
            );
          }

          case 'listSalesforceOrgs': {
            // GUARD(test: extension/test/background.test.ts::lists the hosts of Salesforce orgs only, without cookie values): cookies of other sites would be listed
            const cookies = await new Promise<chrome.cookies.Cookie[]>((resolve) => {
              chrome.cookies.getAll({ name: 'sid' }, (c) => resolve(c ?? []));
            });
            const orgs = dedupeOrgs(cookies, isAllowedSalesforceDomain);
            return { ok: true, orgs };
          }

          case 'openApp': {
            await chrome.tabs.create({ url: workspaceUrl(message.org) });
            return { ok: true };
          }

          case 'openPaletteOnActiveTab': {
            await sendToActiveTab({ action: 'openPalette' });
            return { ok: true };
          }

          case 'bridgePing': {
            const port = clampBridgePort(message.port);
            const url = `http://127.0.0.1:${port}/api/bridge/ping`;
            const attempt = async (): Promise<{ ok: boolean; body?: unknown; error?: string }> => {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 1500);
              try {
                const res = await fetch(url, { method: 'GET', signal: controller.signal });
                const body = (await res.json().catch(() => null)) as unknown;
                return { ok: true, body };
              } catch (err) {
                return {
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                };
              } finally {
                clearTimeout(timer);
              }
            };
            // GUARD(test: extension/test/background.test.ts::asks a second time when the first ping fails): one slow ping would change which features are on
            const first = await attempt();
            if (first.ok) return first;
            await new Promise((resolve) => setTimeout(resolve, 300));
            return attempt();
          }

          default:
            return { ok: false, error: `Unknown action: ${message?.action}` };
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err?.message ?? err) }));

    // GUARD(test: extension/test/background.test.ts::keeps the message channel open for the asynchronous reply): Chrome closes the channel before the reply is ready
    return true;
  });
});
