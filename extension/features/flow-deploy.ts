import type { SfdtResponse } from '@sfdt/flow-core/bridge-contract';
import { detectContext, CONTEXTS } from '../lib/context-detector.js';
import type { Feature } from '../lib/feature-registry.js';
import { getSalesforceApi, type SalesforceApiClient } from '../lib/salesforce-api.js';
import { callForBrowserOrg, type OrgBoundBridgeFactory } from '../lib/bridge-org.js';
import { getBridgeData } from '../lib/sfdt-bridge.js';
import { showToast } from '../ui/toast.js';
import { presentView } from '../ui/present-view.js';
import { button } from '../lib/ui-controls.js';

function describeBridgeError(response: SfdtResponse): string {
  if (response.ok) return 'OK';
  const code = response.code ?? 'BRIDGE_OFFLINE';
  switch (code) {
    case 'BRIDGE_UNAUTHORIZED':
      return 'Bridge bearer token is missing or invalid — open extension settings to pair with sfdt.';
    case 'BRIDGE_FORBIDDEN':
      return 'sfdt bridge rejected this origin. Make sure the extension is paired with the right machine.';
    case 'NOT_IMPLEMENTED':
      return 'That bridge action is not available on this version of sfdt — update the CLI and retry.';
    case 'BRIDGE_OFFLINE':
      // GUARD(test: extension/test/bridge-org-transport.test.ts::a bridge on another major version is named as that, not as "not running"): a version mismatch would read as not running
      if (/protocol negotiation failed/i.test(response.error)) return response.error;
      return 'sfdt is not running. Start `sfdt ui` in your Salesforce project and try again.';
    case 'ORG_MISMATCH':
    case 'ORG_UNVERIFIED':
      return response.error;
    default:
      return response.error;
  }
}

export interface FlowDeployFeatureOptions {
  doc?: Document;
  win?: Window;
  api?: SalesforceApiClient;
  /** Injected in tests; defaults to the bridge the user's settings point at. */
  bridgeFactory?: OrgBoundBridgeFactory;
}

async function resolveFlowApiName(api: SalesforceApiClient, flowId: string): Promise<string> {
  const record = (await api.getFlowMetadata(flowId)) as {
    Definition?: { DeveloperName?: string };
    FullName?: string;
    Metadata?: { label?: string };
  };
  const candidates = [
    record.Definition?.DeveloperName,
    record.FullName,
    record.Metadata?.label,
  ];
  const valid = candidates.find(
    (v): v is string => typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(v),
  );
  if (!valid) {
    throw new Error(`Could not resolve a deployable developer name from flowId=${flowId}`);
  }
  return valid;
}

export function createFlowDeployFeature(options: FlowDeployFeatureOptions = {}): Feature {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const api = options.api ?? getSalesforceApi();
  const orgBound = { api, bridgeFactory: options.bridgeFactory };

  return {
    manifest: {
      id: 'flow-deploy',
      name: 'Deploy or Deactivate…',
      contexts: [CONTEXTS.FLOW_BUILDER],
    },

    async onActivate() {
      if (detectContext({ location: { href: win.location.href } }, doc) !== CONTEXTS.FLOW_BUILDER) {
        showToast('Open the Flow Builder canvas to deploy or deactivate.', { kind: 'warning', doc });
        return;
      }
      const flowId = new URL(win.location.href).searchParams.get('flowId');
      if (!flowId) {
        showToast('Could not determine the current Flow ID from the URL.', { kind: 'error', doc });
        return;
      }

      showDeployModal(doc, async (action) => {
        showToast('Resolving Flow metadata…', { doc });
        let flowApiName: string;
        try {
          flowApiName = await resolveFlowApiName(api, flowId);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), { kind: 'error', doc });
          return;
        }

        if (action === 'deactivate') {
          showToast(`Deactivating ${flowApiName}…`, { doc });
          const response = await callForBrowserOrg({ kind: 'rollback', flowApiName, flowId, toVersion: 0 }, orgBound);
          if (response.ok) {
            const data = getBridgeData<{ status?: string; summary?: string }>(response);
            showToast(data.summary ?? `Flow "${flowApiName}" deactivated`, { kind: 'success', doc });
          } else {
            showToast(describeBridgeError(response), { kind: 'error', doc });
          }
          return;
        }

        showToast(`Deploying ${flowApiName}…`, { doc });
        const response = await callForBrowserOrg({ kind: 'deploy', flowApiName, flowId }, orgBound);
        if (response.ok) {
          const data = getBridgeData<{ status: string; summary: string }>(response);
          showToast(data.summary ?? `Deploy ${data.status ?? 'completed'}`, {
            kind: data.status === 'Succeeded' ? 'success' : 'warning',
            doc,
          });
        } else {
          showToast(describeBridgeError(response), { kind: 'error', doc });
        }
      });
    },
  };
}

function showDeployModal(
  doc: Document,
  onChoice: (action: 'deploy' | 'deactivate') => void | Promise<void>,
): void {
  const body = doc.createElement('div');
  body.classList.add('sfdt-prose', 'sfdt-flush-x');
  const intro = doc.createElement('p');
  intro.classList.add('sfdt-muted');
  intro.textContent = 'sfdt re-validates against the target org before pushing.';
  body.appendChild(intro);

  const buttons = doc.createElement('div');
  buttons.classList.add('sfdt-row');
  const deployBtn = button({ label: 'Deploy', iconName: 'rocket', variant: 'primary', doc });
  deployBtn.addEventListener('click', async () => {
    view.close();
    await onChoice('deploy');
  });
  const deactivateBtn = button({ label: 'Deactivate', iconName: 'history', variant: 'danger', doc });
  deactivateBtn.addEventListener('click', async () => {
    view.close();
    await onChoice('deactivate');
  });
  const cancelBtn = doc.createElement('button');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.classList.add('sfdt-prose', 'sfdt-flush-x');
  cancelBtn.addEventListener('click', () => view.close());

  buttons.appendChild(cancelBtn);
  buttons.appendChild(deactivateBtn);
  buttons.appendChild(deployBtn);
  body.appendChild(buttons);

  const view = presentView({ title: 'Deploy / Deactivate this Flow', body, doc, width: '380px' });
}

export function _flowDeployTestApi() {
  return { describeBridgeError };
}
