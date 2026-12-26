import { CONTEXTS, extractRecordContext } from '../lib/context-detector.js';
import type { Feature } from '../lib/feature-registry.js';
import { getSalesforceApi } from '../lib/salesforce-api.js';
import {
  getDescribeCache,
  type DescribeCache,
  type GlobalDescribe,
} from '../lib/describe-cache.js';
import { AUTOMATION_HOME_TAB, BASE_TABS } from '../lib/setup-links.js';
import { setupHostname } from '../lib/hostname.js';
import { FEATURE_ICONS } from '../lib/feature-icons.js';
import { loadRecents, pushRecent } from '../lib/palette-recents.js';
import { loadSettings } from '../lib/settings.js';
import {
  enabledFeatureIds,
  type CustomShortcut,
  type FeatureGate,
} from '../lib/palette-sources.js';
import { openCommandPalette, type PaletteObject } from '../ui/command-palette.js';

/** Settings / kill-switch id — the feature-registry key. */
export const COMMAND_PALETTE_ID = 'command-palette';

// GUARD(test: extension/test/command-palette.test.ts::is available in the NONE context): the palette would not open on plain pages
export function createCommandPaletteFeature(): Feature {
  return {
    manifest: {
      id: COMMAND_PALETTE_ID,
      name: 'Command Palette',
      contexts: [
        CONTEXTS.SETUP_FLOWS,
        CONTEXTS.FLOW_DETAILS,
        CONTEXTS.FLOW_BUILDER,
        CONTEXTS.COMPARE_FLOWS,
        CONTEXTS.FLOW_TRIGGER_EXPLORER,
        CONTEXTS.SETUP_OTHER,
        CONTEXTS.RECORD_PAGE,
        CONTEXTS.NONE,
      ],
    },
  };
}

export interface PaletteOpenerDeps {
  /** Live enabled-for-context gate — the same predicate the ⚡ menu applies. */
  getGate: () => FeatureGate;
  /** Current Salesforce hostname (window.location.hostname). */
  getHostname: () => string;
  /** Dispatch a registry feature's activate action. */
  activateFeature: (featureId: string) => void | Promise<void>;
  /** Open the record inspector for an Id (inspect-record.openFor). */
  inspectRecord: (recordId: string) => void | Promise<void>;
  /**
   * Open the schema browser for an object, when that feature is registered
   * (a concurrent PR is adding it). GUARDED on presence — when absent, an object
   * selection falls back to the Object Manager page instead. Do not hard-import.
   */
  openSchemaBrowser?: (objectName: string) => void | Promise<void>;
  doc?: Document;
  win?: Window;
}

export interface PaletteOpener {
  /** True when the palette is enabled-for-context (registered ∩ !kill-switched ∩ user-enabled). */
  isEnabled: () => boolean;
  /** Open the palette. Async only because recents load from chrome.storage.local
   *  (a local read, not a Salesforce api call — AC-1 stays satisfied). */
  open: () => Promise<void>;
}

// GUARD(test: extension/test/setup-feature-guards.test.ts::leaves the objects out when the org describe fails): a failed describe would break the palette
function describeGlobal(cache: DescribeCache): Promise<GlobalDescribe['sobjects']> {
  const read = () => cache.getGlobal('rest');
  const first = read();
  if (first.status === 'ready') return Promise.resolve(first.data?.sobjects ?? []);
  if (first.status === 'error') return Promise.resolve([]);
  return new Promise((resolve) => {
    const unsub = cache.subscribe(() => {
      const entry = read();
      if (entry.status === 'ready') {
        unsub();
        resolve(entry.data?.sobjects ?? []);
      } else if (entry.status === 'error') {
        unsub();
        resolve([]);
      }
    });
  });
}

export function createPaletteOpener(deps: PaletteOpenerDeps): PaletteOpener {
  const win = deps.win ?? window;

  const isEnabled = (): boolean =>
    enabledFeatureIds(deps.getGate()).includes(COMMAND_PALETTE_ID);

  const navigate = (url: string, newTab: boolean): void => {
    if (newTab) win.open(url, '_blank', 'noopener');
    else win.location.assign(url);
  };

  const openObject = (objectName: string): void => {
    if (deps.openSchemaBrowser) {
      void deps.openSchemaBrowser(objectName);
      return;
    }
    const host = setupHostname(deps.getHostname());
    navigate(
      `https://${host}/lightning/setup/ObjectManager/${encodeURIComponent(objectName)}/Details/view`,
      false,
    );
  };

  const loadObjects = async (): Promise<PaletteObject[]> => {
    const sobjects = await describeGlobal(getDescribeCache(getSalesforceApi()));
    return sobjects
      .filter((s) => Boolean(s.name))
      .map((s) => ({ name: s.name, label: s.label || s.name }));
  };

  const open = async (): Promise<void> => {
    const [recents, settings] = await Promise.all([loadRecents(), loadSettings()]);
    // GUARD(test: extension/test/palette-opener.test.ts::maps stored {name,url} shortcuts into sourceInputs.customShortcuts): a shortcut would replace the Salesforce page
    const customShortcuts: CustomShortcut[] = (settings.customShortcuts ?? []).map((s) => ({
      id: s.name,
      label: s.name,
      url: s.url,
      openInNewTab: true,
    }));
    const recordIdHint = extractRecordContext(win.location.href)?.recordId;
    openCommandPalette({
      sourceInputs: {
        gate: deps.getGate(),
        featureIcons: FEATURE_ICONS,
        setupLinks: [...BASE_TABS, AUTOMATION_HOME_TAB],
        hostname: deps.getHostname(),
        customShortcuts,
        recordIdHint,
        recents,
      },
      loadObjects,
      executors: {
        activateFeature: deps.activateFeature,
        navigate,
        inspectRecord: deps.inspectRecord,
        openObject,
      },
      onExecute: (id) => pushRecent(id),
      doc: deps.doc,
      win,
    });
  };

  return { isEnabled, open };
}
