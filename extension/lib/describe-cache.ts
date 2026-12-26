import type { SalesforceApiClient } from './salesforce-api.js';

export type ApiMode = 'rest' | 'tooling';

export interface FieldDescribe {
  name: string;
  label: string;
  type: string;
  relationshipName: string | null;
  referenceTo: string[];
  picklistValues: { value: string; label: string }[];
  nillable: boolean;
  calculated: boolean;
  length?: number;
  calculatedFormula?: string | null;
  precision?: number;
  scale?: number;
  custom?: boolean;
  compoundFieldName?: string | null;
  updateable?: boolean;
  createable?: boolean;
  autoNumber?: boolean;
  htmlFormatted?: boolean;
  encrypted?: boolean;
  restrictedPicklist?: boolean;
  dependentPicklist?: boolean;
  controllerName?: string | null;
  unique?: boolean;
  externalId?: boolean;
  inlineHelpText?: string | null;
}

export interface ChildRelationship {
  childSObject: string;
  field: string;
  relationshipName: string | null;
}

export interface SObjectDescribe {
  name: string;
  label: string;
  fields: FieldDescribe[];
  childRelationships?: ChildRelationship[];
  labelPlural?: string;
  keyPrefix?: string | null;
  custom?: boolean;
  customSetting?: boolean;
  searchable?: boolean;
  queryable?: boolean;
  createable?: boolean;
  updateable?: boolean;
  deletable?: boolean;
}

export interface GlobalDescribe {
  sobjects: { name: string; label: string; keyPrefix: string | null }[];
}

// GUARD(test: extension/test/describe-cache.test.ts::carries the org error message on a failed sobject describe): the user would only read that it failed
type CacheEntry<T> = { status: 'loading' | 'ready' | 'error'; data?: T; error?: string };

function failureMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const text = String(err);
  return text && text !== '[object Object]' ? text : 'Unknown error';
}

export class DescribeCache {
  private api: SalesforceApiClient;
  private globalCache = new Map<ApiMode, CacheEntry<GlobalDescribe>>();
  private sobjectCache = new Map<string, CacheEntry<SObjectDescribe>>();
  private listeners = new Set<() => void>();

  constructor(api: SalesforceApiClient, onUpdate?: () => void) {
    this.api = api;
    if (onUpdate) this.listeners.add(onUpdate);
  }

  // GUARD(test: extension/test/describe-cache.test.ts::notifies every subscriber when a describe resolves and unsubscribe stops it): several views share the cache
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  clear(): void {
    this.globalCache.clear();
    this.sobjectCache.clear();
  }

  getGlobal(mode: ApiMode) {
    const cached = this.globalCache.get(mode);
    if (cached) return cached;

    this.globalCache.set(mode, { status: 'loading' });
    const apiVersion = this.api.apiVersion;
    const endpoint = mode === 'tooling'
      ? `/services/data/${apiVersion}/tooling/sobjects/`
      : `/services/data/${apiVersion}/sobjects/`;

    this.api.apiGet<GlobalDescribe>(endpoint)
      .then(data => {
        const enriched = data && Array.isArray(data.sobjects) ? data : { sobjects: [] };
        this.globalCache.set(mode, { status: 'ready', data: enriched });
        this.notify();
      })
      .catch(err => {
        console.error('Failed to describe global', err);
        this.globalCache.set(mode, { status: 'error', error: failureMessage(err) });
        this.notify();
      });

    return { status: 'loading' as const };
  }

  getSObject(mode: ApiMode, name: string) {
    const key = `${mode}:${name.toLowerCase()}`;
    const cached = this.sobjectCache.get(key);
    if (cached) return cached;

    this.sobjectCache.set(key, { status: 'loading' });
    const apiVersion = this.api.apiVersion;
    const endpoint = mode === 'tooling'
      ? `/services/data/${apiVersion}/tooling/sobjects/${name}/describe`
      : `/services/data/${apiVersion}/sobjects/${name}/describe`;

    this.api.apiGet<SObjectDescribe>(endpoint)
      .then(data => {
        const enriched = data && Array.isArray(data.fields) ? data : { name, label: name, fields: [] };
        this.sobjectCache.set(key, { status: 'ready', data: enriched });
        this.notify();
      })
      .catch(err => {
        console.error('Failed to describe sobject', name, err);
        this.sobjectCache.set(key, { status: 'error', error: failureMessage(err) });
        this.notify();
      });

    return { status: 'loading' as const };
  }
}

// GUARD(test: extension/test/describe-cache.test.ts::separates caches by org origin): the objects of another org would be shown
const _caches = new Map<string, DescribeCache>();

export function getDescribeCache(api: SalesforceApiClient): DescribeCache {
  const key = api.orgOrigin ?? '';
  let cache = _caches.get(key);
  if (!cache) {
    cache = new DescribeCache(api);
    _caches.set(key, cache);
  }
  return cache;
}

export function _resetDescribeCachesForTests(): void {
  _caches.clear();
}
