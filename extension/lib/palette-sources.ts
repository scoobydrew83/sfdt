import { isRecordId } from '../features/inspect-record.js';
import { ICON_FOR_FEATURE } from './icons.js';
import type { TabDefinition } from './setup-links.js';

export type PaletteCategory = 'recent' | 'feature' | 'setup' | 'shortcut' | 'record' | 'object';

/**
 * What selecting a candidate should do. Pure data — the overlay (PR-2) turns
 * this into a registry dispatch, a navigation, or an inspector open. No behaviour
 * lives here.
 */
export type PaletteAction =
  | { kind: 'feature'; featureId: string }
  | { kind: 'url'; url: string; newTab: boolean }
  | { kind: 'inspect-record'; recordId: string }
  | { kind: 'object'; objectName: string };

export interface PaletteCandidate {
  /** Stable id, unique across the pool. Also the MRU key (see palette-recents). */
  id: string;
  category: PaletteCategory;
  label: string;
  /** Secondary matchable key (feature id / setup tab id) — fed to fuzzyScoreFields. */
  apiName?: string;
  /**
   * Name of a glyph in lib/icons.ts — NOT an emoji. Renamed from `icon` when the
   * injected UI moved to the line-icon set, so a stale caller passing a
   * character is a compile error rather than a silent fallback dot.
   */
  iconName?: string;
  action: PaletteAction;
}

export interface PaletteSection {
  category: PaletteCategory;
  label: string;
  candidates: PaletteCandidate[];
}

/** Inputs to the enabled-for-context filter shared with content.ts's side menu. */
export interface FeatureGate {
  /** getAvailableFeatures() — features whose contexts match the current page. */
  available: readonly string[];
  /** registry.has(id) */
  isRegistered: (id: string) => boolean;
  /** Remote kill-switch set. */
  disabledRemote: ReadonlySet<string>;
  /** (id) => isFeatureEnabled(settings, id) */
  isEnabled: (id: string) => boolean;
}

/**
 * The enabled-for-context feature filter, factored out of content.ts's
 * menuItemsProvider so the side menu and the palette apply the exact same
 * predicate (AC-3): available ∩ registered ∩ !kill-switched ∩ user-enabled.
 */
export function enabledFeatureIds(gate: FeatureGate): string[] {
  return gate.available.filter(
    (id) => gate.isRegistered(id) && !gate.disabledRemote.has(id) && gate.isEnabled(id),
  );
}

/** A user-defined custom shortcut (label → URL). Injected; no storage here. */
export interface CustomShortcut {
  id: string;
  label: string;
  url: string;
  openInNewTab?: boolean;
}

export interface PaletteSourceInputs {
  gate: FeatureGate;
  /**
   * FEATURE_ICONS — used for the display LABEL and as the set of known feature
   * ids. Its `icon` (an emoji) is deliberately not read: glyphs resolve through
   * ICON_FOR_FEATURE above, so the declared shape is narrowed to what is
   * actually consumed rather than implying this module renders that emoji.
   */
  featureIcons: Record<string, { label: string }>;
  /** Setup deep-link map (from lib/setup-links.ts), already assembled by the caller. */
  setupLinks: readonly TabDefinition[];
  /** Salesforce hostname used to materialise setup-link URLs. */
  hostname: string;
  customShortcuts?: readonly CustomShortcut[];
  /**
   * A candidate record Id extracted from the current page/URL by the caller.
   * Only produces a "record" candidate when it passes isRecordId (so a Setup or
   * list URL fragment never mints a bogus inspect entry).
   */
  recordIdHint?: string;
  /** Most-recently-used candidate ids, most-recent first (from palette-recents). */
  recents?: readonly string[];
  /**
   * The org's objects (name + label), loaded lazily by the overlay AFTER first
   * paint and passed back on a rebuild — empty on the initial synchronous build,
   * so open() stays network-free (AC-1). Included in the pool here so a recently
   * used object resolves into "Recent" and dedupes from the Objects section like
   * any other category.
   */
  objects?: readonly { name: string; label: string }[];
}

const CATEGORY_LABELS: Record<PaletteCategory, string> = {
  recent: 'Recent',
  feature: 'Features',
  setup: 'Setup',
  shortcut: 'Shortcuts',
  record: 'This record',
  object: 'Objects',
};

const SECTION_ORDER: PaletteCategory[] = ['record', 'feature', 'setup', 'shortcut', 'object'];

/**
 * Assemble the categorized palette candidates. Returns sections in display
 * order, with a "Recent" section first (recent-first ordering) resolved from the
 * `recents` id list against the full candidate pool. Objects (when provided via
 * `inputs.objects`) are part of that pool, so a recently-used object surfaces in
 * "Recent" like any other category. This module stays dependency-free — the caller
 * loads objects from the describe cache and passes them in on a rebuild.
 */
export function buildPaletteSources(inputs: PaletteSourceInputs): PaletteSection[] {
  const pool: PaletteCandidate[] = [];
  const enabledIds = enabledFeatureIds(inputs.gate);

  // GUARD(test: extension/test/palette-sources.test.ts::suppresses the record candidate when inspect-record is kill-switched/disabled): the palette would open a feature that is switched off
  if (
    inputs.recordIdHint &&
    isRecordId(inputs.recordIdHint) &&
    enabledIds.includes('inspect-record')
  ) {
    pool.push({
      id: `record:${inputs.recordIdHint}`,
      category: 'record',
      label: `Inspect record ${inputs.recordIdHint}`,
      apiName: inputs.recordIdHint,
      iconName: 'record',
      action: { kind: 'inspect-record', recordId: inputs.recordIdHint },
    });
  }

  for (const featureId of enabledIds) {
    const meta = inputs.featureIcons[featureId];
    if (!meta) continue;
    pool.push({
      id: `feature:${featureId}`,
      category: 'feature',
      label: meta.label,
      apiName: featureId,
      iconName: ICON_FOR_FEATURE[featureId] ?? 'grid',
      action: { kind: 'feature', featureId },
    });
  }

  for (const tab of inputs.setupLinks) {
    pool.push({
      id: `setup:${tab.id}`,
      category: 'setup',
      label: tab.label,
      apiName: tab.id,
      iconName: 'panel',
      action: { kind: 'url', url: tab.buildUrl(inputs.hostname), newTab: tab.openInNewTab },
    });
  }

  for (const sc of inputs.customShortcuts ?? []) {
    pool.push({
      id: `shortcut:${sc.id}`,
      category: 'shortcut',
      label: sc.label,
      iconName: 'star',
      action: { kind: 'url', url: sc.url, newTab: sc.openInNewTab ?? false },
    });
  }

  for (const obj of inputs.objects ?? []) {
    pool.push({
      id: `object:${obj.name}`,
      category: 'object',
      label: obj.label || obj.name,
      apiName: obj.name,
      iconName: 'table',
      action: { kind: 'object', objectName: obj.name },
    });
  }

  const byId = new Map(pool.map((c) => [c.id, c]));
  const sections: PaletteSection[] = [];

  const recentCandidates: PaletteCandidate[] = [];
  const seen = new Set<string>();
  for (const id of inputs.recents ?? []) {
    const c = byId.get(id);
    if (c && !seen.has(id)) {
      recentCandidates.push(c);
      seen.add(id);
    }
  }
  if (recentCandidates.length > 0) {
    sections.push({ category: 'recent', label: CATEGORY_LABELS.recent, candidates: recentCandidates });
  }

  // GUARD(test: extension/test/palette-sources.test.ts::orders recents first, resolved against the pool and de-duped from home sections): an entry would appear twice
  for (const category of SECTION_ORDER) {
    const candidates = pool.filter((c) => c.category === category && !seen.has(c.id));
    if (candidates.length > 0) {
      sections.push({ category, label: CATEGORY_LABELS[category], candidates });
    }
  }

  return sections;
}
