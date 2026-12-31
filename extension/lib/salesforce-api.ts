import { escapeSoql } from './escape.js';
import { releaseFromVersionList } from '@sfdt/flow-core';
import { currentApiVersion, setSessionApiVersion } from './api-version.js';
import {
  buildUserFacingParts,
  guidanceForErrorCode,
  guidanceForSignIn,
  guidanceForStatus,
  type CarriesUserFacingParts,
  type SfErrorParts,
} from './sf-error-guidance.js';
import { parseRestErrorDetails, type SalesforceRestErrorDetail } from './sf-error-body.js';
import { SOAP_SID_SENTINEL, type SfApiFetchResponse } from './sf-api-proxy.js';
import { XML } from './xml.js';

// GUARD(test: extension/test/salesforce-api.test.ts::a read times out at 30s): a short limit cuts off healthy reads and reports saved writes as failed
const READ_MESSAGE_TIMEOUT_MS = 30_000;
const WRITE_MESSAGE_TIMEOUT_MS = 120_000;

// GUARD(test: extension/test/salesforce-api.test.ts::reports a timeout as a timeout): a worker timeout would be reported as a lost session
export const WORKER_TIMEOUT_ERROR_NAME = 'SfWorkerTimeoutError';

export function workerTimeoutError(timeoutMs: number): Error {
  const err = new Error(`Background worker did not respond within ${timeoutMs}ms`);
  err.name = WORKER_TIMEOUT_ERROR_NAME;
  return err;
}

function isWorkerTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === WORKER_TIMEOUT_ERROR_NAME;
}

export type SfApiErrorKind = 'timeout' | 'no-session' | 'http-error';

export type { SalesforceRestErrorDetail } from './sf-error-body.js';
export { parseRestErrorDetails } from './sf-error-body.js';

export class SalesforceRestError extends Error implements CarriesUserFacingParts {
  readonly sfdtKind: SfApiErrorKind = 'http-error';
  readonly status: number;
  readonly details: SalesforceRestErrorDetail[];
  /**
   * `.message` before it was flattened: what the ORG said, and what we appended
   * beside it. Renderers use this instead of re-splitting the string, because
   * the org's own text can be multi-line (an Apex compile error is) and there
   * is no way to tell its continuation lines from ours after the join.
   */
  readonly userFacing: SfErrorParts;

  constructor(
    message: string,
    status: number,
    details: SalesforceRestErrorDetail[],
    userFacing: SfErrorParts = { orgText: message, notes: [] },
  ) {
    super(message);
    this.name = 'SalesforceRestError';
    this.status = status;
    this.details = details;
    this.userFacing = userFacing;
  }
}

export interface SfApiError extends Error {
  readonly sfdtKind: SfApiErrorKind;
  readonly timeoutMs?: number;
  readonly mutating?: boolean;
  readonly status?: number;
}

export function sfApiErrorKind(err: unknown): SfApiErrorKind | null {
  if (!(err instanceof Error)) return null;
  const kind = (err as Partial<SfApiError>).sfdtKind;
  return kind === 'timeout' || kind === 'no-session' || kind === 'http-error' ? kind : null;
}

function tagError<T extends Record<string, unknown>>(err: Error, fields: T): Error {
  Object.assign(err, fields);
  return err;
}

/**
 * True when Chrome has swapped the extension out from under this tab. The
 * orphaned content script keeps running but every `chrome.*` handle is dead;
 * `chrome.runtime.id` going undefined is the standard tell.
 */
function contextInvalidated(): boolean {
  try {
    return typeof chrome !== 'undefined' && !!chrome.runtime && chrome.runtime.id === undefined;
  } catch {
    // GUARD(test: extension/test/api-guards.test.ts::asks to reload the tab when even the runtime handle throws): reading a dead runtime handle can throw
    return true;
  }
}

// GUARD(test: extension/test/salesforce-api.test.ts::says RELOAD THE TAB, not "no session", when the context is invalidated): the user would look for a login problem instead of reloading
function buildNoSessionError(signIn?: unknown): Error {
  if (contextInvalidated()) {
    return tagError(
      new Error(
        'SFDT was updated while this tab was open, so the page is running an ' +
          'orphaned copy of the extension. Reload the tab — your Salesforce ' +
          'session is unaffected.',
      ),
      { sfdtKind: 'no-session' as const, status: 0, contextInvalidated: true },
    );
  }
  const advice = guidanceForSignIn(signIn);
  return tagError(new Error(withAdvice('No Salesforce session available', advice)), {
    sfdtKind: 'no-session' as const,
    status: 0,
  });
}

export interface MessageBus {
  sendMessage<T = unknown>(message: unknown, timeoutMs?: number): Promise<T | null>;
}

export interface SfApiOptions {
  apiVersion?: string;
  win?: Window;
  messageBus?: MessageBus;
  targetOrigin?: string;
}

export interface QueryEnvelope<T = unknown> {
  records: T[];
  done: boolean;
  totalSize?: number;
  size?: number;
  nextRecordsUrl?: string;
}

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

type RequestFailure = { baseUrl: string; status: number; errorText: string };

// GUARD(test: extension/test/salesforce-api.test.ts::leads with the org text unchanged, then adds the code, field and advice): the user would read raw JSON
function extractErrorDetail(errorText: string): string {
  if (!errorText) return '';
  try {
    const parsed = JSON.parse(errorText) as unknown;
    const first = Array.isArray(parsed) ? (parsed[0] as unknown) : parsed;
    if (
      first &&
      typeof first === 'object' &&
      'message' in first &&
      typeof (first as { message: unknown }).message === 'string'
    ) {
      return (first as { message: string }).message;
    }
  } catch {
  }
  return errorText.length > 200 ? `${errorText.slice(0, 200)}…` : errorText;
}

// GUARD(test: extension/test/api-guards.test.ts::never puts a session error before an error about the request): a session error of one host would hide the real error
function pickPrimary(errors: RequestFailure[]): {
  failure: RequestFailure;
  details: SalesforceRestErrorDetail[];
} {
  const parsed = errors.map((failure) => ({
    failure,
    details: parseRestErrorDetails(failure.errorText),
  }));
  return (
    parsed.find((p) => p.details.some((d) => d.errorCode && d.errorCode !== 'INVALID_SESSION_ID')) ??
    parsed.find((p) => p.failure.status >= 400 && p.failure.status !== 401) ??
    parsed[0]!
  );
}

function withAdvice(text: string, advice: string): string {
  return advice ? `${text}\n${advice}` : text;
}

function buildRequestError(
  operation: string,
  endpoint: string,
  errors: RequestFailure[],
  signIn?: unknown,
): Error {
  const { failure: primary, details } = pickPrimary(errors);
  // GUARD(test: extension/test/api-guards.test.ts::never uses an endpoint as the format string of the console): an endpoint would be read as a format string
  console.error(
    '[SFDT] Salesforce request failed:',
    `${operation} ${endpoint}`,
    errors
      .map((e) => `${e.baseUrl} -> ${e.status || 'network error'}${e.errorText ? ` (${e.errorText})` : ''}`)
      .join('; '),
  );
  const detail = extractErrorDetail(primary.errorText);
  const summary = primary.status > 0 ? `HTTP ${primary.status}` : 'network error';
  const headline = `Salesforce ${operation} failed (${summary})${detail ? `: ${detail}` : ''}`;
  const userFacing = buildUserFacingParts(headline, details, primary.status);
  const signInAdvice = guidanceForSignIn(signIn);
  if (signInAdvice) userFacing.notes.push(signInAdvice);
  return new SalesforceRestError(
    [userFacing.orgText, ...userFacing.notes].join('\n'),
    primary.status,
    details,
    userFacing,
  );
}

// GUARD(test: extension/test/salesforce-api.test.ts::does not claim the write failed — it says the outcome is unknown): a retry after a timeout can create the record twice
function buildTimeoutError(operation: string, timeoutMs: number, mutating: boolean): Error {
  const seconds = Math.round(timeoutMs / 1000);
  const err = new Error(
    mutating
      ? `Salesforce ${operation} timed out after ${seconds}s — the extension's background worker ` +
        `did not answer, so the result is unknown. This is a timeout, not a lost session: the ` +
        `change may already have been saved in Salesforce, so check before retrying to avoid ` +
        `duplicating it.`
      : `Salesforce ${operation} timed out after ${seconds}s — the extension's background worker ` +
        `did not answer. This is a timeout, not a lost session; retry the request.`,
  );
  err.name = 'SfRequestTimeoutError';
  return tagError(err, {
    sfdtKind: 'timeout' as const,
    timeoutMs,
    mutating,
    status: 0,
    detail: err.message,
  });
}

// GUARD(test: extension/test/api-guards.test.ts::reads a response whose elements have a namespace prefix): the prefix of SOAP elements varies
function findElementByLocalName(doc: Document, localName: string): Element | null {
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    if (el.localName === localName) return el;
  }
  return null;
}

function extractFaultString(text: string): string {
  try {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    return findElementByLocalName(doc, 'faultstring')?.textContent ?? '';
  } catch {
    return '';
  }
}

// GUARD(test: extension/test/api-guards.test.ts::gives the advice for a fault code that has a namespace prefix): the fault code has a namespace prefix
function extractFaultCode(text: string): string {
  try {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    const raw = findElementByLocalName(doc, 'faultcode')?.textContent ?? '';
    return raw.includes(':') ? raw.slice(raw.lastIndexOf(':') + 1) : raw;
  } catch {
    return '';
  }
}

function defaultMessageBus(): MessageBus {
  return {
    sendMessage(message, timeoutMs = READ_MESSAGE_TIMEOUT_MS) {
      return new Promise((resolve, reject) => {
        let done = false;
        const settle = (settler: () => void): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          settler();
        };
        const finish = (value: unknown): void => settle(() => resolve(value as never));
        // GUARD(test: extension/test/salesforce-api.test.ts::the bus itself rejects): a timeout would look like an empty answer
        const timer = setTimeout(() => settle(() => reject(workerTimeoutError(timeoutMs))), timeoutMs);
        try {
          chrome.runtime.sendMessage(message, (resp) => {
            if (chrome.runtime.lastError) {
              finish(null);
              return;
            }
            finish(resp ?? null);
          });
        } catch {
          finish(null);
        }
      });
    },
  };
}

export class SalesforceApiClient {
  private readonly explicitApiVersion: string | null;
  private readonly win: Window;
  private readonly bus: MessageBus;
  private readonly targetOrigin: string | null;

  constructor(options: SfApiOptions = {}) {
    this.explicitApiVersion = options.apiVersion ?? null;
    this.win = options.win ?? window;
    this.bus = options.messageBus ?? defaultMessageBus();
    this.targetOrigin = options.targetOrigin ?? null;
  }

  // GUARD(test: extension/test/api-version.test.ts::U135: the baseline): the version changes during the session
  get apiVersion(): string {
    return this.explicitApiVersion ?? currentApiVersion();
  }

  get orgOrigin(): string | null {
    return this.targetOrigin;
  }

  getFlowIdFromUrl(): string | null {
    const params = new URLSearchParams(this.win.location.search);
    return params.get('flowId');
  }

  private async sendProxied<T>(
    message: Record<string, unknown>,
    ctx: { operation: string; mutating: boolean },
  ): Promise<T | null> {
    const timeoutMs = ctx.mutating ? WRITE_MESSAGE_TIMEOUT_MS : READ_MESSAGE_TIMEOUT_MS;
    retrySessionApiVersionRead();
    try {
      return await this.bus.sendMessage<T>(message, timeoutMs);
    } catch (err) {
      if (isWorkerTimeout(err)) throw buildTimeoutError(ctx.operation, timeoutMs, ctx.mutating);
      throw err;
    }
  }

  private async proxyText(
    operation: string,
    endpoint: string,
    message: Record<string, unknown>,
  ): Promise<string> {
    const resp = await this.sendProxied<SfApiFetchResponse>(
      {
        action: 'sfApiFetch',
        targetOrigin: this.targetOrigin ?? undefined,
        ...message,
      },
      { operation, mutating: false },
    );
    if (!resp) throw buildNoSessionError();
    if (!resp.ok) {
      if (!resp.errors.length) throw buildNoSessionError(resp.signIn);
      throw buildRequestError(operation, endpoint, resp.errors, resp.signIn);
    }
    return resp.bodyText;
  }

  async apiGet<T = unknown>(endpoint: string, params: Record<string, string> = {}): Promise<T> {
    if (!endpoint.startsWith('/')) {
      throw new Error(`apiGet: endpoint must start with "/". Got: ${endpoint}`);
    }
    const text = await this.proxyText('GET request', endpoint, {
      kind: 'json',
      method: 'GET',
      endpoint,
      query: params,
      headers: { Accept: 'application/json' },
    });
    return JSON.parse(text) as T;
  }

  // GUARD(test: extension/test/salesforce-api.test.ts::returns the raw response body): JSON.parse fails on a plain-text log body
  async apiGetText(endpoint: string, params: Record<string, string> = {}): Promise<string> {
    if (!endpoint.startsWith('/')) {
      throw new Error(`apiGetText: endpoint must start with "/". Got: ${endpoint}`);
    }
    return this.proxyText('GET request', endpoint, {
      kind: 'text',
      method: 'GET',
      endpoint,
      query: params,
    });
  }

  async apiRequest<T = unknown>(
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    endpoint: string,
    body: unknown = null,
  ): Promise<T | null> {
    if (!endpoint.startsWith('/')) {
      throw new Error(`apiRequest: endpoint must start with "/". Got: ${endpoint}`);
    }
    const resp = await this.sendProxied<SfApiFetchResponse>(
      {
        action: 'sfApiFetch',
        kind: 'json',
        method,
        endpoint,
        body: body !== null ? JSON.stringify(body) : undefined,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        targetOrigin: this.targetOrigin ?? undefined,
      },
      { operation: `${method} request`, mutating: true },
    );
    if (!resp) throw buildNoSessionError();
    if (!resp.ok) {
      if (!resp.errors.length) throw buildNoSessionError(resp.signIn);
      throw buildRequestError(`${method} request`, endpoint, resp.errors, resp.signIn);
    }
    if (resp.status === 204) return null;
    return resp.bodyText ? (JSON.parse(resp.bodyText) as T) : null;
  }

  apiPatch<T = unknown>(endpoint: string, body: unknown): Promise<T | null> {
    return this.apiRequest<T>('PATCH', endpoint, body);
  }

  // GUARD(test: extension/test/salesforce-api.test.ts::an undeclared SOAP caller over-warns rather than under-warns): a write that is not declared would say it is safe to retry
  async apiSoap<T = unknown>(
    apiName: 'Partner' | 'Metadata' | 'Tooling' | 'Enterprise' | 'Apex',
    method: string,
    args: unknown,
    options: { headers?: Record<string, unknown>; mutating?: boolean } = {},
  ): Promise<T> {
    const mutating = options.mutating ?? true;
    // GUARD(test: extension/test/salesforce-api.test.ts::SOAP path with a bare version, no "v"): Salesforce rejects a SOAP path with v68.0
    const soapVersion = this.apiVersion.replace(/^v/i, '');
    const wsdls = {
      Enterprise: {
        servicePortAddress: '/services/Soap/c/' + soapVersion,
        targetNamespaces:
          ' xmlns="urn:enterprise.soap.sforce.com" xmlns:sf="urn:sobject.enterprise.soap.sforce.com"',
        apiName: 'Enterprise',
      },
      Partner: {
        servicePortAddress: '/services/Soap/u/' + soapVersion,
        targetNamespaces:
          ' xmlns="urn:partner.soap.sforce.com" xmlns:sf="urn:sobject.partner.soap.sforce.com"',
        apiName: 'Partner',
      },
      Apex: {
        servicePortAddress: '/services/Soap/s/' + soapVersion,
        targetNamespaces: ' xmlns="http://soap.sforce.com/2006/08/apex"',
        apiName: 'Apex',
      },
      Metadata: {
        servicePortAddress: '/services/Soap/m/' + soapVersion,
        targetNamespaces: ' xmlns="http://soap.sforce.com/2006/04/metadata"',
        apiName: 'Metadata',
      },
      Tooling: {
        servicePortAddress: '/services/Soap/T/' + soapVersion,
        targetNamespaces:
          ' xmlns="urn:tooling.soap.sforce.com" xmlns:sf="urn:sobject.tooling.soap.sforce.com" xmlns:mns="urn:metadata.tooling.soap.sforce.com"',
        apiName: 'Tooling',
      },
    };

    const wsdl = wsdls[apiName];
    const sessionHeaderKey = wsdl.apiName === 'Metadata' ? 'met:SessionHeader' : 'SessionHeader';
    const sessionIdKey = wsdl.apiName === 'Metadata' ? 'met:sessionId' : 'sessionId';
    const requestMethod = wsdl.apiName === 'Metadata' ? `met:${method}` : method;
    const requestAttributes = [
      'xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"',
      'xmlns:xsd="http://www.w3.org/2001/XMLSchema"',
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    ];
    if (wsdl.apiName === 'Metadata') {
      requestAttributes.push('xmlns:met="http://soap.sforce.com/2006/04/metadata"');
    }

    // GUARD(test: extension/test/salesforce-api.test.ts::builds an envelope with the sid sentinel and parses the response): the page must never hold the session id
    const requestBody = XML.stringify({
      name: 'soapenv:Envelope',
      attributes: ` ${requestAttributes.join(' ')}${wsdl.targetNamespaces}`,
      value: {
        'soapenv:Header': Object.assign(
          {},
          { [sessionHeaderKey]: { [sessionIdKey]: SOAP_SID_SENTINEL } },
          options.headers,
        ),
        'soapenv:Body': { [requestMethod]: args },
      },
    });

    const resp = await this.sendProxied<SfApiFetchResponse>(
      {
        action: 'sfApiFetch',
        kind: 'soap',
        method: 'POST',
        endpoint: `${wsdl.servicePortAddress}?cache=${Math.random()}`,
        headers: {
          'Content-Type': 'text/xml',
          SOAPAction: '""',
          CallOptions: 'client:SalesforceInspectorReloaded',
        },
        body: requestBody,
        soap: { sentinel: SOAP_SID_SENTINEL },
        targetOrigin: this.targetOrigin ?? undefined,
      },
      { operation: `${apiName} ${method} SOAP call`, mutating },
    );

    const soapError = (msgText: string, status: number, kind: SfApiErrorKind): Error => {
      const err = new Error(msgText) as Error & { status?: number; detail?: string };
      err.name = 'SalesforceSoapError';
      err.status = status;
      err.detail = msgText;
      return tagError(err, { sfdtKind: kind });
    };

    if (!resp) throw soapError('No Salesforce session available', 0, 'no-session');
    if (!resp.ok) {
      const signInAdvice = guidanceForSignIn(resp.signIn);
      if (!resp.errors.length) {
        throw soapError(withAdvice('No Salesforce session available', signInAdvice), 0, 'no-session');
      }
      // GUARD(test: extension/test/api-guards.test.ts::prefers the fault of the org over a failure of the host): a failure of the host would hide the SOAP fault
      const primary =
        resp.errors.find((e) => extractFaultString(e.errorText)) ??
        resp.errors.find((e) => e.status >= 400 && e.status !== 401) ??
        resp.errors[0]!;
      const fault = extractFaultString(primary.errorText);
      const detail = fault || primary.errorText;
      const headline = detail || `SOAP error ${primary.status}`;
      const faultCode = extractFaultCode(primary.errorText);
      // GUARD(test: extension/test/api-guards.test.ts::gives the advice for the status when the fault code is unknown): an unknown fault code would give no next step
      const advice =
        (faultCode ? guidanceForErrorCode(faultCode) : '') || guidanceForStatus(primary.status);
      throw soapError(
        withAdvice(withAdvice(headline, advice), signInAdvice),
        primary.status,
        'http-error',
      );
    }

    const doc = new DOMParser().parseFromString(resp.bodyText, 'text/xml');
    const responseBody = findElementByLocalName(doc, method + 'Response');
    if (!responseBody) {
      throw new Error(`Response body missing ${method}Response`);
    }
    return XML.parse(responseBody).result as T;
  }

  toolingQuery<T = unknown>(soql: string): Promise<{ records: T[]; size: number; done: boolean }> {
    return this.apiGet(`/services/data/${this.apiVersion}/tooling/query`, { q: soql });
  }

  query<T = unknown>(soql: string): Promise<QueryEnvelope<T>> {
    return this.apiGet(`/services/data/${this.apiVersion}/query`, { q: soql });
  }

  queryMore<T = unknown>(nextRecordsUrl: string): Promise<QueryEnvelope<T>> {
    return this.apiGet(nextRecordsUrl);
  }

  limits(): Promise<Record<string, { Max: number; Remaining: number }>> {
    return this.apiGet(`/services/data/${this.apiVersion}/limits/`);
  }

  rawRequest(method: HttpMethod, endpoint: string, body?: unknown): Promise<unknown> {
    if (method === 'GET') return this.apiGet(endpoint);
    return this.apiRequest(method, endpoint, body ?? null);
  }

  // GUARD(test: extension/test/api-guards.test.ts::does not filter on the status, so a draft is found): an API name can have 16 letters
  async getFlowMetadata(flowId: string): Promise<Record<string, unknown>> {
    const COMMON_FIELDS =
      'Id, Definition.DeveloperName, FullName, Metadata, MasterLabel, Description, ProcessType, Status';

    if (/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(flowId)) {
      const byDefinition = await this.toolingQuery<Record<string, unknown>>(
        `SELECT ${COMMON_FIELDS} FROM Flow WHERE DefinitionId = '${flowId}' ORDER BY VersionNumber DESC LIMIT 1`,
      );
      if (byDefinition.records.length > 0) return byDefinition.records[0]!;

      const byId = await this.toolingQuery<Record<string, unknown>>(
        `SELECT ${COMMON_FIELDS} FROM Flow WHERE Id = '${flowId}' LIMIT 1`,
      );
      if (byId.records.length > 0) return byId.records[0]!;

      throw new Error(`No flow found for ID: ${flowId}`);
    }

    // GUARD(test: extension/test/api-guards.test.ts::ignores the version at the end of a managed flow name): the end of the name is not always a version
    const stripped = flowId.replace(/-\d+$/, '');
    const namespaceMatch = stripped.match(/^(.+?)__(.+)$/);
    const namespace = namespaceMatch ? namespaceMatch[1]! : '';
    const developerName = namespaceMatch ? namespaceMatch[2]! : stripped;

    const escDev = escapeSoql(developerName);
    const escNs = escapeSoql(namespace);
    const nsClause = namespace
      ? ` AND Definition.NamespacePrefix = '${escNs}'`
      : ` AND Definition.NamespacePrefix = null`;

    const result = await this.toolingQuery<Record<string, unknown>>(
      `SELECT ${COMMON_FIELDS} FROM Flow WHERE Definition.DeveloperName = '${escDev}'${nsClause} ORDER BY VersionNumber DESC LIMIT 1`,
    );
    if (result.records.length > 0) return result.records[0]!;

    // GUARD(test: extension/test/api-guards.test.ts::looks again without the namespace when the first lookup finds nothing): some managed flows are not found by namespace
    if (namespace) {
      const fallback = await this.toolingQuery<Record<string, unknown>>(
        `SELECT ${COMMON_FIELDS} FROM Flow WHERE Definition.DeveloperName = '${escDev}' ORDER BY VersionNumber DESC LIMIT 1`,
      );
      if (fallback.records.length > 0) return fallback.records[0]!;
    }

    throw new Error(
      `No flow found for: ${flowId}. ` +
        `Some managed-package or runtime flows (like the runtime_appointmentbooking_* family) ` +
        `aren't queryable via the Tooling API — try one of your own flows.`,
    );
  }
}

let _singleton: SalesforceApiClient | null = null;
let _singletonTargetOrigin: string | null = null;

export function configureSalesforceApi(opts: { targetOrigin: string }): void {
  _singletonTargetOrigin = opts.targetOrigin;
  _singleton = new SalesforceApiClient({ targetOrigin: opts.targetOrigin });
  // GUARD(test: extension/test/api-version.test.ts::U146: a late answer for the previous org does not overwrite the new org's): the new org would get the version of the previous one
  resetSessionApiVersion();
}

export function getSalesforceApi(): SalesforceApiClient {
  if (!_singleton) {
    _singleton = new SalesforceApiClient(
      _singletonTargetOrigin ? { targetOrigin: _singletonTargetOrigin } : {},
    );
  }
  return _singleton;
}

export function _resetSalesforceApiSingletonForTests(): void {
  _singleton = null;
  _singletonTargetOrigin = null;
  resetSessionApiVersion();
}

let _sessionVersionRead: Promise<string> | null = null;

// GUARD(test: extension/test/api-version.test.ts::U146: a failed version read is retried on a later API call): a failing version list would double every call
const VERSION_READ_RETRY_MS = 30_000;
let _versionRetry: { api: SalesforceApiClient; at: number } | null = null;

function resetSessionApiVersion(): void {
  _sessionVersionRead = null;
  _versionRetry = null;
  setSessionApiVersion(null);
}

/**
 * Read the org's highest API version from `/services/data` once per session
 * and make it the version every client and feature uses from then on. Call it
 * at session start; it is safe to call again (the first read is reused).
 * Best-effort: when the list cannot be read (no session yet, network error)
 * the baseline (the release before GA, lib/api-version.ts) stays in place, and
 * the next API call made at least VERSION_READ_RETRY_MS later reads it again.
 * A read that answers after the session has ended (org switch) is dropped.
 */
export function resolveSessionApiVersion(api: SalesforceApiClient = getSalesforceApi()): Promise<string> {
  if (!_sessionVersionRead) {
    // GUARD(test: extension/test/api-version.test.ts::U146: a failed version read is retried on a later API call): the read would start itself again
    _versionRetry = null;
    const failed = (): string => {
      if (_sessionVersionRead === read) {
        _sessionVersionRead = null;
        _versionRetry = { api, at: Date.now() + VERSION_READ_RETRY_MS };
      }
      return currentApiVersion();
    };
    const read: Promise<string> = api
      .apiGet('/services/data')
      .then((versions) => {
        // GUARD(test: extension/test/api-version.test.ts::U146: a late answer for the previous org does not overwrite the new org's): a late answer of the previous org would win
        if (_sessionVersionRead !== read) return currentApiVersion();
        const info = releaseFromVersionList(versions);
        if (!info) return failed();
        setSessionApiVersion(info.apiVersion);
        return currentApiVersion();
      })
      .catch(failed);
    _sessionVersionRead = read;
  }
  return _sessionVersionRead;
}

// GUARD(test: extension/test/api-version.test.ts::U146: a failed version read is retried on a later API call): one failed read would keep the baseline for the session
function retrySessionApiVersionRead(): void {
  if (!_versionRetry || _sessionVersionRead || Date.now() < _versionRetry.at) return;
  void resolveSessionApiVersion(_versionRetry.api);
}
