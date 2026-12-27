import { storageGet, storageSet } from './storage.js';

const RECENTS_KEY = 'sfdt.palette.recents';
const MAX_RECENTS = 20;

/**
 * Pure MRU merge: put `id` at the front, drop any earlier occurrence, bound the
 * list to `max`. Exported so the dedupe/bound rule is testable without storage.
 */
export function mergeRecent(list: readonly string[], id: string, max = MAX_RECENTS): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}

export async function loadRecents(): Promise<string[]> {
  const raw = await storageGet(RECENTS_KEY);
  return Array.isArray(raw) ? (raw.filter((x) => typeof x === 'string') as string[]) : [];
}

export async function pushRecent(id: string): Promise<void> {
  await storageSet(RECENTS_KEY, mergeRecent(await loadRecents(), id));
}
