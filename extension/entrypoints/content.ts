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
    // GUARD(test: extension/test/entrypoint-pages.test.ts::stays out of an iframe): every iframe would get its own button
    if (window.top !== window.self) return;

    if (!SALESFORCE_HOST_PATTERN.test(window.location.href)) return;

    ensureTokens(document);
    watchTheme(document);

    // GUARD(test: extension/test/entrypoint-pages.test.ts::mounts its interface): styles of the page and of the extension would mix
    setContentRoot(getShadowHost(document).mount);

    void resolveSessionApiVersion();

    const settings = await loadSettings();
    let currentSettings = settings;
    const telemetry = createTelemetry({
      isEnabled: () => currentSettings.telemetry?.enabled ?? false,
    });
    const registry = createFeatureRegistry({ track: telemetry.track });
    const router = createSpaRouter();

    registry.register(createSetupTabsFeature());
    registry.register(createOrgReleaseBadgeFeature());
    registry.register(createApiVersionAuditFeature());
    registry.register(createCanvasSearchFeature());
    registry.register(createFlowListSearchFeature());
    registry.register(createFlowHealthCheckFeature());
    const depExplorer = createDependencyExplorerFeature();
    registry.register(depExplorer);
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
    registry.register(createTriggerConflictsFeature());
    registry.register(createSubflowGraphFeature());
    registry.register(createFlowDeployFeature());
    const soqlRunner = createSoqlRunnerFeature();
    registry.register(soqlRunner);
    registry.register(createOrgLimitsFeature());
    registry.register(createOrgHealthFeature());
    registry.register(createCodeCoverageFeature());
    registry.register(createRestExploreFeature());
    // GUARD(test: extension/test/entrypoint-pages.test.ts::mounts its interface): a const would be read before it is set
    const inspectRecord = createInspectRecordFeature({ canDelete: recordDeleteEnabled });
    registry.register(inspectRecord);
    const exportForPrompt = createExportForPromptFeature();
    const fieldImpact = createFieldImpactFeature();
    const schemaBrowser = createSchemaBrowserFeature({
      insertFieldIntoDraft: (field) => soqlRunner.insertFieldIntoDraft(field),
      exportForPrompt: (name, fields) => exportForPrompt.exportObject(name, fields),
      analyzeFieldImpact: (name, field) => void fieldImpact.openFor(name, field),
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
    registry.register(
      createDebugLogViewerFeature({
        onManageTraceFlags: () => void registry.dispatch('trace-flags', 'activate'),
      }),
    );
    registry.register(createTraceFlagsFeature());
    registry.register(createSavedSoqlFeature());
    registry.register(createOrgSwitcherFeature());
    registry.register(createCommandPaletteFeature());
    registry.register(createSoqlBulkDeleteFeature());
    registry.register(createSoqlNlGenerateFeature());

    setContextSource(buildContextToFeatures(registry.listManifests()));

    // GUARD(test: extension/test/entrypoint-pages.test.ts::keeps the last known kill switch when the bridge does not answer): switched-off features would return when the bridge is down
    let disabledRemote: ReadonlySet<string> = new Set(await readKillSwitchCache());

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

    const OPEN_WORKSPACE_ID = '__open-workspace__';
    const OPEN_PALETTE_ID = '__open-palette__';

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
      }
    };

    const menuItemsProvider = (): MenuItem[] => {
      const items: MenuItem[] = [
        { featureId: OPEN_WORKSPACE_ID, iconName: 'external', label: 'Open Workspace' },
      ];
      if (palette.isEnabled()) {
        items.push({ featureId: OPEN_PALETTE_ID, iconName: 'grid', label: 'View all features' });
      }
      const enabled = enabledFeatureIds({
        available: getAvailableFeatures(),
        isRegistered: (id) => registry.has(id),
        disabledRemote,
        isEnabled: (id) => isFeatureEnabled(currentSettings, id),
      });
      for (const featureId of enabled) {
        const entry = ICONS[featureId];
        if (!entry) continue;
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

    // GUARD(test: extension/test/entrypoint-pages.test.ts::opens the menu for the shortcut when the palette is switched off): the shortcut would do nothing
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
