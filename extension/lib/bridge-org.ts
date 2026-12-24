// The path a request that CHANGES an org takes from a feature to the sfdt bridge.
//
// A deploy or a flow activation starts with a click in a browser tab, signed
// in to one org. The bridge then runs `sf` against the org its project points
// at. Nothing made those two the same org: with the tab on a sandbox and the
// project on production, Deactivate deactivated the flow in production.
//
// So a deploy or rollback request carries `orgId`, the id of the org this tab
// is signed in to, and the bridge refuses the request when its target org is a
// different org. It fails closed in two places:
//
//   here — the browser org id cannot be read → nothing is sent
//
//   in the bridge client (lib/sfdt-bridge.ts, sendOrgBound), for every caller,
//   not only this module:
//     - the request goes to the localhost bridge only, never the native host
//     - the bridge at that endpoint is asked for its protocol version just
//       before; older than 1.5 → nothing is sent, since such a bridge ignores
//       `orgId` and would act on its own target org unchecked
//     - offline, wrong token, another major version → nothing is sent
//
// The id is read page-side through the API client, which proxies through the
// worker: no session id is involved here.

import {
  isValidOrgId,
  type DeployRequest,
  type RollbackRequest,
  type SfdtErrorResponse,
  type SfdtResponse,
} from '@sfdt/flow-core/bridge-contract';
import type { SalesforceApiClient } from './salesforce-api.js';
import { loadSettings } from './settings.js';
import { createBridgeClient, LONG_RUNNING_TIMEOUT_MS, type BridgeCallOptions } from './sfdt-bridge.js';

/** A deploy or rollback request, before this module stamps the org id on it. */
export type OrgBoundRequest =
  | Omit<DeployRequest, 'requestId' | 'orgId'>
  | Omit<RollbackRequest, 'requestId' | 'orgId'>;

/**
 * The part of the bridge client this module needs. In the extension it is
 * always the real client (lib/sfdt-bridge.ts), whose `call` decides whether a
 * deploy or rollback may go out at all; tests may pass a recorder instead.
 */
export interface OrgBoundBridge {
  call(
    request: Omit<DeployRequest, 'requestId'> | Omit<RollbackRequest, 'requestId'>,
    options?: BridgeCallOptions,
  ): Promise<SfdtResponse>;
}

export type OrgBoundBridgeFactory = () => Promise<OrgBoundBridge>;

/** The bridge the user's settings point at. */
export const defaultOrgBoundBridgeFactory: OrgBoundBridgeFactory = async () => {
  const settings = await loadSettings();
  return createBridgeClient({
    token: settings.bridge.token,
    preferredTransport: settings.bridge.preferredTransport,
    localhostPort: settings.bridge.localhostPort,
    connectNativeImpl: chrome.runtime?.connectNative?.bind(chrome.runtime),
  });
};

/**
 * The id of the org this tab is signed in to, or null when it cannot be read
 * (no access to Organization, a failed call, an answer that is not an org id).
 * Null means "unknown" and callers must treat it as a stop, never as a pass.
 */
export async function readBrowserOrgId(api: Pick<SalesforceApiClient, 'query'>): Promise<string | null> {
  try {
    const res = await api.query<{ Id?: string }>('SELECT Id FROM Organization LIMIT 1');
    const id = res.records?.[0]?.Id;
    return isValidOrgId(id) ? id : null;
  } catch {
    return null;
  }
}

function refusal(error: string, code: NonNullable<SfdtErrorResponse['code']>): SfdtErrorResponse {
  // No request was made, so there is no requestId to echo.
  return { ok: false, requestId: '', error, code };
}

export interface OrgBoundDeps {
  api: Pick<SalesforceApiClient, 'query'>;
  bridgeFactory?: OrgBoundBridgeFactory;
}

/**
 * Send a deploy or rollback request for the org this tab is signed in to.
 *
 * Resolves to the bridge's response, or to an error response of the same shape
 * when nothing was sent (see the header). The bridge's own refusal — code
 * ORG_MISMATCH when its target org is another org, ORG_UNVERIFIED when it
 * could not read that org's id — comes back unchanged; its message names the
 * target alias and both org ids.
 */
export async function callForBrowserOrg(request: OrgBoundRequest, deps: OrgBoundDeps): Promise<SfdtResponse> {
  const orgId = await readBrowserOrgId(deps.api);
  if (!orgId) {
    return refusal(
      'Could not read the id of the org open in this tab, so sfdt cannot check that it would change the same org. ' +
        'Nothing was sent. Reload the page and try again.',
      'ORG_UNVERIFIED',
    );
  }

  const bridge = await (deps.bridgeFactory ?? defaultOrgBoundBridgeFactory)();
  // Deploys and rollbacks run real `sf` work server-side — far longer than the
  // default request timeout. Whether this bridge may receive the request is
  // decided inside `call` (sendOrgBound).
  return bridge.call({ ...request, orgId }, { timeoutMs: LONG_RUNNING_TIMEOUT_MS });
}
