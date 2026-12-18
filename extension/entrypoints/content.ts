import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  buildContextToFeatures,
  getAvailableFeatures,
  setContextSource,
} from '../lib/context-detector.js';
import { createFeatureRegistry } from '../lib/feature-registry.js';
import { resolveSessionApiVersion } from '../lib/salesforce-api.js';
import { createSpaRouter } from '../lib/spa-router.js';
import { isFeatureEnabled, loadSettings, onSettingsChange } from '../lib/settings.js';
import { createBridgeClient } from '../lib/sfdt-bridge.js';
import { createTelemetry, type BridgeFailureCategory } from '../lib/telemetry.js';
import { readKillSwitchCache, writeKillSwitchCache } from '../lib/killswitch-cache.js';
import { mountSideButton, type MenuItem } from '../ui/side-button.js';
import { getShadowHost } from '../ui/shadow-host.js';
import { setContentRoot } from '../ui/content-root.js';
import { showToast } from '../ui/toast.js';
import { ensureTokens } from '../lib/tokens.js';
import { watchTheme } from '../lib/theme.js';
import { FEATURE_ICONS } from '../lib/feature-icons.js';
import { ICON_FOR_FEATURE } from '../lib/icons.js';
import { enabledFeatureIds } from '../lib/palette-sources.js';
import { createAiAssistantFeature } from '../features/ai-assistant.js';
import { createApiNameGeneratorFeature } from '../features/api-name-generator.js';
import { createCanvasSearchFeature } from '../features/canvas-search.js';
import { createComparisonExporterFeature } from '../features/comparison-exporter.js';
import { createFlowDeployFeature } from '../features/flow-deploy.js';
import { createFlowHealthCheckFeature } from '../features/flow-health-check.js';
import { createFlowQualityFeature } from '../features/flow-quality.js';
import { createDependencyExplorerFeature } from '../features/dependency-explorer.js';
import { createFlowListSearchFeature } from '../features/flow-list-search.js';
import { createFlowTriggerExplorerEnhancerFeature } from '../features/flow-trigger-explorer-enhancer.js';
import { createFlowVersionManagerFeature } from '../features/flow-version-manager.js';
import { createMissingDescriptionFlagsFeature } from '../features/missing-description-flags.js';
import { createOrgLimitsFeature } from '../features/org-limits.js';
import { createOrgHealthFeature } from '../features/org-health.js';
import { createCodeCoverageFeature } from '../features/code-coverage.js';
import { createRestExploreFeature } from '../features/rest-explore.js';
import { createScheduledFlowExplorerFeature } from '../features/scheduled-flow-explorer.js';
import { createSetupTabsFeature } from '../features/setup-tabs.js';
import { createSoqlRunnerFeature, writePendingQuery } from '../features/soql-runner.js';
import { createSubflowGraphFeature } from '../features/subflow-graph.js';
import { createTriggerConflictsFeature } from '../features/trigger-conflicts.js';
import { createInspectRecordFeature } from '../features/inspect-record.js';
import { isRecordDeleteEnabled } from '../features/record-delete.js';
import { createSchemaBrowserFeature } from '../features/schema-browser.js';
import { createShowApiNamesFeature } from '../features/show-api-names.js';
import { createFieldImpactFeature } from '../features/field-impact.js';
import { createDataImportFeature } from '../features/data-import.js';
import { createFieldCreatorFeature } from '../features/field-creator.js';
import { createMetadataRetrieveFeature } from '../features/metadata-retrieve.js';
import { createSoapExploreFeature } from '../features/soap-explore.js';
import { createEventMonitorFeature } from '../features/event-monitor.js';
import { createExportForPromptFeature } from '../features/export-for-prompt.js';
import { createApexAnonymousFeature } from '../features/apex-anonymous.js';
import { createDebugLogViewerFeature } from '../features/debug-log-viewer.js';
import { createTraceFlagsFeature } from '../features/trace-flags.js';
import { createSavedSoqlFeature } from '../features/saved-soql.js';
import { createOrgSwitcherFeature } from '../features/org-switcher.js';
import { createOrgReleaseBadgeFeature } from '../features/org-release-badge.js';
import { createApiVersionAuditFeature } from '../features/api-version-audit.js';
import {
  createCommandPaletteFeature,
  createPaletteOpener,
} from '../features/command-palette.js';
import { createSoqlBulkDeleteFeature } from '../features/soql-bulk-delete.js';
import { createSoqlNlGenerateFeature } from '../features/soql-nl-generate.js';

const SALESFORCE_HOST_PATTERN =
  /^https:\/\/[^/]+\.(salesforce\.com|salesforce-setup\.com|my\.salesforce\.com|lightning\.force\.com)\//i;

export default defineContentScript({
  matches: [
    'https://*.salesforce.com/*',
    'https://*.salesforce-setup.com/*',
    'https://*.my.salesforce.com/*',
    'https://*.lightning.force.com/*',
  ],
  runAt: 'document_idle',
  allFrames: true,
  async main() {
    // The all_frames match runs this entrypoint in iframes too, but the
    // side button must mount only in the top frame to avoid duplicates.
    if (window.top !== window.self) return;

    if (!SALESFORCE_HOST_PATTERN.test(window.location.href)) return;

    // Inject the --sfdt-* design tokens into the host page so every feature's
    // inline `var(--sfdt-*)` colours resolve. Idempotent + namespaced, so it
    // can't collide with Salesforce's own styles.
    ensureTokens(document);
    // Resolve + apply the user's theme (light/dark/auto) to our injected UI and
    // keep it live (OS scheme change + settings change). Our tokens are
    // `--sfdt-*` scoped, so this themes only the extension's overlays, never
    // the host Salesforce page.
    watchTheme(document);

    // Mount ALL injected UI (side button + menu, present-view modals, toasts)
    // inside one closed shadow root so the host page's CSS can't restyle us and
    // our styles can't leak out (P0-3, CONVENTIONS.md item 13). Tokens stay on
    // the host `:root` (above) and inherit across the boundary, so dark mode
    // keeps working. From here, the UI helpers read this root via getContentRoot().
    setContentRoot(getShadowHost(document).mount);

    // Session start: read the org's highest API version once (best-effort,
    // non-blocking) so every feature on this page uses it instead of the
    // baseline. Calls made before it answers use the baseline, which every org
    // serves; a failed read is retried on a later call.
    void resolveSessionApiVersion();

    const settings = await loadSettings();
    let currentSettings = settings;
    const telemetry = createTelemetry({
      isEnabled: () => currentSettings.telemetry?.enabled ?? false,
    });
    const registry = createFeatureRegistry({ track: telemetry.track });
    const router = createSpaRouter();

    registry.register(createSetupTabsFeature());
    // Non-interactive pill in the Setup tab strip: org release + preview flag
    // (derived via flow-core, same as CLI `monitor org-info`).
    registry.register(createOrgReleaseBadgeFeature());
    // Click-to-open pill next to the badge: org max API version + per-type
    // ApiVersion histograms, banded via flow-core's minApiVersionFloor.
    registry.register(createApiVersionAuditFeature());
    registry.register(createCanvasSearchFeature());
    registry.register(createFlowListSearchFeature());
    registry.register(createFlowHealthCheckFeature());
    // Dependency Explorer + Flow Scanner. The Scanner's dependency rows cross-link
    // into the Explorer (openFor pre-fills + searches), so both are registered
    // here — on real Setup/Flow pages — not just in the Workspace app.
    const depExplorer = createDependencyExplorerFeature();
    registry.register(depExplorer);
    // Flow Scanner: name/list-driven full quality report (issue families +
    // dependencies) across Setup/Flow contexts, not just the builder canvas.
    registry.register(
      createFlowQualityFeature({
        onExploreDependency: (dep) => void depExplorer.openFor(dep.type, dep.name),
      }),
    );
    registry.register(createMissingDescriptionFlagsFeature());
    registry.register(createFlowVersionManagerFeature());
    registry.register(createAiAssistantFeature());
    registry.register(createScheduledFlowExplorerFeature());
    registry.register(createApiNameGeneratorFeature());
    registry.register(createComparisonExporterFeature());
    registry.register(createFlowTriggerExplorerEnhancerFeature());
    registry.register(createTriggerConflictsFeature());
    registry.register(createSubflowGraphFeature());
    registry.register(createFlowDeployFeature());
    // Kept as references so the Schema Browser can drop a field into the SOQL
    // Runner draft and export a chosen field subset for a prompt (P2-1 PR-3).
    const soqlRunner = createSoqlRunnerFeature();
    registry.register(soqlRunner);
    registry.register(createOrgLimitsFeature());
    // Org Health & Apex Coverage query the org's Tooling/REST API directly (via
    // getSalesforceApi(), same as SOQL Runner) rather than reading static CLI
    // snapshots — so they show live, org-specific data on the current page.
        // Org Health (bridge): the CLI's audit/monitor snapshots via the local
    // bridge or native host (the `org-health` request kind). Distinct from the
    // live-query tool above; surfaces the governance snapshots the CLI produces.
    registry.register(createOrgHealthFeature());
    registry.register(createCodeCoverageFeature());
    registry.register(createRestExploreFeature());
    // Kept as a reference so the P1-8 context-menu message can open the
    // inspector for a specific record Id (openFor), not just the page's URL.
    // `canDelete` is a function DECLARATION below, not a closure over a `let`
    // that is initialised further down — declarations hoist, so this reference
    // is safe here regardless of where `disabledRemote` is assigned.
    const inspectRecord = createInspectRecordFeature({ canDelete: recordDeleteEnabled });
    registry.register(inspectRecord);
    // Record-page ⚡ entry dispatches onActivate (reads the sObject from the URL);
    // the reference is also kept so the command palette can drill an object into
    // the richer Schema Browser via openFor() (wired into the opener below).
    // Export for Prompt kept as a reference so the Schema Browser can export a
    // chosen field subset for an object (P2-1 PR-3).
    const exportForPrompt = createExportForPromptFeature();
    // Field Impact (P4-4) — "what writes this field?". Kept as a reference so
    // BOTH its entry points (the Schema Browser's per-field action and the Show
    // API Names panel) drive the one analysis surface rather than each growing
    // their own. Flow parsing is @sfdt/flow-core's extractFieldWrites.
    const fieldImpact = createFieldImpactFeature();
    const schemaBrowser = createSchemaBrowserFeature({
      insertFieldIntoDraft: (field) => soqlRunner.insertFieldIntoDraft(field),
      exportForPrompt: (name, fields) => exportForPrompt.exportObject(name, fields),
      analyzeFieldImpact: (name, field) => void fieldImpact.openFor(name, field),
      // "Generate SOQL" reuses the pending-query hand-off that Saved SOQL
      // already uses, rather than adding a second setter to the runner: stage
      // the query, then activate the runner, which consumes it on open.
      runQueryInRunner: async (soql) => {
        await writePendingQuery({ q: soql, api: 'rest', lang: 'soql' });
        await soqlRunner.onActivate?.();
      },
    });
    registry.register(schemaBrowser);
    registry.register(
      createShowApiNamesFeature({
        analyzeFieldImpact: (name, field) => void fieldImpact.openFor(name, field),
      }),
    );
    registry.register(fieldImpact);
    registry.register(createDataImportFeature());
    registry.register(createFieldCreatorFeature());
    registry.register(createMetadataRetrieveFeature());
    registry.register(createSoapExploreFeature());
    registry.register(createEventMonitorFeature());
    registry.register(exportForPrompt);
    registry.register(createApexAnonymousFeature());
    // Debug Logs cross-links into the Trace Flags manager (a trace flag is what
    // makes ApexLogs appear), so its header entry dispatches to it.
    registry.register(
      createDebugLogViewerFeature({
        onManageTraceFlags: () => void registry.dispatch('trace-flags', 'activate'),
      }),
    );
    registry.register(createTraceFlagsFeature());
    registry.register(createSavedSoqlFeature());
    registry.register(createOrgSwitcherFeature());
    // The command palette (P2-2): a global keyboard-first overlay listing every
    // enabled-for-context action. Metadata-only feature so it gets an options
    // toggle + kill-switch id; the overlay is opened imperatively below.
    registry.register(createCommandPaletteFeature());
    // Bulk delete from a SOQL/SOSL result set (C-P4-2): metadata-only, like the
    // palette above — features/soql-runner.ts reads its enablement when it
    // builds a result toolbar. Registered here so it has a kill-switch id and
    // an options toggle. Ships OFF (`enabledByDefault: false`), and has no
    // FEATURE_ICONS entry, so it never appears in the ⚡ menu or the palette.
    registry.register(createSoqlBulkDeleteFeature());
    // C-P4-5. Same shape as the line above: a control that lives inside the
    // SOQL runner, registered here purely so it has a kill-switch id and an
    // options toggle. Ships OFF (`enabledByDefault: false`) and has no
    // FEATURE_ICONS entry, so it never appears in the ⚡ menu or the palette.
    registry.register(createSoqlNlGenerateFeature());

    setContextSource(buildContextToFeatures(registry.listManifests()));

    // Boot awaits one ping with a 1.5s timeout; on miss, fall back to the
    // last-known cache so the side button still renders something useful.
    // Cache entries older than 24h are ignored (treated as no cache) so a
    // long-dead bridge can't pin stale kill-switch state forever.
    // Subsequent route changes refresh in the background.
    let disabledRemote: ReadonlySet<string> = new Set(await readKillSwitchCache());

    // Fire-and-forget by design — the bridge never awaits this hook, and the
    // bridge layer already skips telemetry.* kinds to avoid feedback loops.
    const onBridgeFailure = (failure: { category: BridgeFailureCategory }): void => {
      void telemetry.trackBridgeFailure(failure.category);
    };

    let bridge = createBridgeClient({
      token: settings.bridge.token,
      preferredTransport: settings.bridge.preferredTransport,
      localhostPort: settings.bridge.localhostPort,
      onBridgeFailure,
    });

    async function refreshKillSwitch(): Promise<void> {
      try {
        const info = await Promise.race([
          bridge.getServerInfo(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
        if (info) {
          disabledRemote = new Set(info.disabledFeatures);
          await writeKillSwitchCache(info.disabledFeatures);
        }
      } catch (err) {
        console.warn('[SFDT] kill-switch refresh failed:', err);
      }
    }

    /**
     * Is the opt-in `record-delete` capability live right now?
     *
     * Read per call rather than captured: both halves change while the page is
     * open — the user can tick the options row, and the kill switch refreshes
     * on a timer.
     */
    function recordDeleteEnabled(): boolean {
      return isRecordDeleteEnabled(currentSettings, disabledRemote);
    }

    function makeGate() {
      return {
        disabledRemote,
        isUserEnabled: (id: string) => isFeatureEnabled(currentSettings, id),
      };
    }

    await refreshKillSwitch();

    const ICONS = FEATURE_ICONS;

    // Synthetic menu ids — not registered features. Selecting them opens the
    // standalone Workspace tab / the command palette rather than dispatching to
    // the registry.
    const OPEN_WORKSPACE_ID = '__open-workspace__';
    const OPEN_PALETTE_ID = '__open-palette__';

    // The command palette opener. The ⚡ menu stays the dynamic, location-aware
    // shortlist; the palette is the exhaustive searchable view — both surfaces
    // are kept, bridged by the "View all features" menu entry below.
    const palette = createPaletteOpener({
      getGate: () => ({
        available: getAvailableFeatures(),
        isRegistered: (id) => registry.has(id),
        disabledRemote,
        isEnabled: (id) => isFeatureEnabled(currentSettings, id),
      }),
      getHostname: () => window.location.hostname,
      activateFeature: (id) => registry.dispatch(id, 'activate'),
      inspectRecord: (id) => inspectRecord.openFor(id),
      // Drill a palette-selected object into the richer Schema Browser (falls back
      // to the Object Manager page inside the opener if this is ever absent).
      openSchemaBrowser: (name) => schemaBrowser.openFor(name),
    });

    /**
     * Fire-and-forget message to the background worker.
     *
     * The try/catch is the point: on an INVALIDATED context (Chrome updated the
     * extension under this tab) `sendMessage` throws SYNCHRONOUSLY, so the
     * callback never runs and the `lastError` read never happens — the throw
     * escapes as an uncaught error on the Salesforce page. lib/salesforce-api.ts
     * and features/org-switcher.ts already guard their sends this way; these two
     * were the only unguarded ones left.
     *
     * Failing silently is right here: both callers are "open a tab for me", and
     * the orphaned script cannot do anything about a dead worker anyway.
     */
    const tellWorker = (message: Record<string, unknown>): void => {
      try {
        chrome.runtime.sendMessage(message, () => void chrome.runtime?.lastError);
      } catch {
        // Invalidated context — the page is about to be reloaded by the user.
      }
    };

    const menuItemsProvider = (): MenuItem[] => {
      // Always offer the Workspace first — it works on any Salesforce page.
      // The two entries below are not registry features, so their glyphs are
      // named here rather than resolved through ICON_FOR_FEATURE.
      const items: MenuItem[] = [
        { featureId: OPEN_WORKSPACE_ID, iconName: 'external', label: 'Open Workspace' },
      ];
      // Bridge to the exhaustive palette (only when it's enabled-for-context).
      if (palette.isEnabled()) {
        items.push({ featureId: OPEN_PALETTE_ID, iconName: 'grid', label: 'View all features' });
      }
      // Same enabled-for-context filter the command palette uses (AC-3), factored
      // into lib/palette-sources so the two surfaces can't drift.
      const enabled = enabledFeatureIds({
        available: getAvailableFeatures(),
        isRegistered: (id) => registry.has(id),
        disabledRemote,
        isEnabled: (id) => isFeatureEnabled(currentSettings, id),
      });
      for (const featureId of enabled) {
        const entry = ICONS[featureId];
        if (!entry) continue;
        // Label still comes from FEATURE_ICONS; the glyph comes from the line-icon
        // map, which test/icons.test.ts keeps in lockstep with it.
        items.push({
          featureId,
          iconName: ICON_FOR_FEATURE[featureId] ?? 'grid',
          label: entry.label,
        });
      }
      return items;
    };

    const sideButton = mountSideButton({
      menuItemsProvider,
      handlers: {
        onActivate: (item) => {
          if (item.featureId === OPEN_WORKSPACE_ID) {
            tellWorker({ action: 'openApp', org: window.location.hostname });
            return;
          }
          if (item.featureId === OPEN_PALETTE_ID) {
            void palette.open();
            return;
          }
          return registry.dispatch(item.featureId, item.action ?? 'activate');
        },
        onOpenSettings: () => {
          tellWorker({ action: 'openSettings' });
        },
      },
    });

    // Keyboard-command targets forwarded from the background service worker.
    // `open-palette` opens the command palette (P2-2); if it's kill-switched or
    // user-disabled we fall back to the ⚡ side menu so the shortcut still does
    // something useful. `toggle-inspector` is declared now but the LWC inspector
    // doesn't exist yet (P6-1), so it surfaces a "not available yet" toast. These
    // are separate from every feature's own in-page keydown listeners, which stay
    // untouched.
    chrome.runtime.onMessage.addListener(
      (message: { action?: string; recordId?: string; sobjectName?: string }) => {
        if (message?.action === 'openPalette') {
          if (palette.isEnabled()) void palette.open();
          else sideButton.open();
        } else if (message?.action === 'toggleInspector') {
          showToast('LWC Inspector isn’t available yet — coming in a later release.', {
            kind: 'info',
          });
        } else if (message?.action === 'inspectRecord') {
          // Forwarded by the background worker's "Inspect this record" context
          // menu. The worker already gated on the feature toggle + kill-switch
          // and extracted the Id; we just open the modal (which fetches through
          // the worker proxy — no sid touches this code).
          if (typeof message.recordId === 'string' && message.recordId.length > 0) {
            void inspectRecord.openFor(message.recordId, message.sobjectName);
          }
        }
      },
    );

    onSettingsChange((next) => {
      const bridgeChanged =
        next.bridge.token !== currentSettings.bridge.token ||
        next.bridge.preferredTransport !== currentSettings.bridge.preferredTransport ||
        next.bridge.localhostPort !== currentSettings.bridge.localhostPort;
      currentSettings = next;
      if (bridgeChanged) {
        bridge = createBridgeClient({
          token: next.bridge.token,
          preferredTransport: next.bridge.preferredTransport,
          localhostPort: next.bridge.localhostPort,
          onBridgeFailure,
        });
        void refreshKillSwitch();
      }
      void registry.initForCurrentRoute(getAvailableFeatures(), makeGate());
      sideButton.refresh();
    });

    router.onChange(({ url }) => {
      registry.resetForRouteChange(url);
      void refreshKillSwitch();
      sideButton.refresh();
      void registry.initForCurrentRoute(getAvailableFeatures(), makeGate());
    });
    router.start();

    await registry.initForCurrentRoute(getAvailableFeatures(), makeGate());

    console.log('[SFDT] Shell mounted with kill-switch enabled.');
  },
});
