// GUARD(test: extension/test/killswitch-cache.test.ts::treats a cache older than 24h as stale and falls back to the default): an old cache would keep features switched off

import { expandFeatureAliases } from './feature-aliases.js';
import { storageGet, storageSet } from './storage.js';

const STORAGE_KEY = 'sfdt.killswitch.cache';

/** Cache entries older than this are ignored on read. */
export const KILL_SWITCH_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface CacheRecord {
  disabled: string[];
  ts: number;
}

export async function readKillSwitchCache(now: number = Date.now()): Promise<readonly string[]> {
  const raw = await storageGet<CacheRecord>(STORAGE_KEY);
  if (!raw || !Array.isArray(raw.disabled)) return [];
  if (typeof raw.ts !== 'number' || now - raw.ts > KILL_SWITCH_CACHE_MAX_AGE_MS) return [];
  return expandFeatureAliases(raw.disabled.filter((v) => typeof v === 'string' && v.length > 0));
}

export async function writeKillSwitchCache(disabled: readonly string[]): Promise<void> {
  const record: CacheRecord = { disabled: [...disabled], ts: Date.now() };
  await storageSet(STORAGE_KEY, record);
}
