import type { SessionCache, SessionCacheEntry } from './sf-api-proxy.js';

export interface StorageAreaLike {
  get(keys: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string): Promise<void>;
}

const KEY_PREFIX = 'sfData_';

function keyFor(host: string): string {
  return `${KEY_PREFIX}${host}`;
}

function isEntry(value: unknown): value is SessionCacheEntry {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as SessionCacheEntry).baseUrl === 'string' &&
    typeof (value as SessionCacheEntry).orgId === 'string'
  );
}

export function createSessionCache(area: StorageAreaLike): SessionCache {
  return {
    async get(host: string): Promise<SessionCacheEntry | null> {
      const key = keyFor(host);
      try {
        const raw = await area.get(key);
        const value = raw?.[key];
        return isEntry(value) ? value : null;
      } catch {
        // GUARD(test: extension/test/sf-session-cache.test.ts::never throws on a storage failure — treats it as a miss): a storage failure must be a cache miss
        return null;
      }
    },
    async set(host: string, entry: SessionCacheEntry): Promise<void> {
      try {
        await area.set({ [keyFor(host)]: entry });
      } catch {
        // GUARD(test: extension/test/sf-session-cache.test.ts::never throws on a storage failure — treats it as a miss): a storage failure must not fail the request
      }
    },
    async delete(host: string): Promise<void> {
      try {
        await area.remove(keyFor(host));
      } catch {
        // GUARD(test: extension/test/sf-session-cache.test.ts::never throws on a storage failure — treats it as a miss): a storage failure must not fail the request
      }
    },
  };
}
