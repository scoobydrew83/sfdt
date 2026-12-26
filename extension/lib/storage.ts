// GUARD(test: extension/test/storage.test.ts::resolves undefined from a read): after an update of the extension every storage call throws

/** Swallow the async error Chrome parks on `lastError` for the current callback. */
function drainLastError(): void {
  void chrome.runtime?.lastError;
}

/** Reads one key. Resolves `undefined` when unset OR when the context is dead. */
export async function storageGet<T = unknown>(key: string): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(key, (result) => {
        drainLastError();
        resolve(result?.[key] as T | undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
}

/** Writes one key. Resolves `false` when the write could not be made. */
export async function storageSet(key: string, value: unknown): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set({ [key]: value }, () => {
        // GUARD(test: extension/test/storage.test.ts::reports false when the write fails asynchronously via lastError): a full storage would look like a saved value
        const failed = !!chrome.runtime?.lastError;
        resolve(!failed);
      });
    } catch {
      resolve(false);
    }
  });
}

/** Deletes one key. Resolves `false` when the removal could not be made. */
export async function storageRemove(key: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.remove(key, () => {
        const failed = !!chrome.runtime?.lastError;
        resolve(!failed);
      });
    } catch {
      resolve(false);
    }
  });
}

/**
 * Subscribes to changes of a single key in `local`. The callback receives the
 * new raw value (`undefined` when the key was removed); validation stays with
 * the caller, which owns the schema.
 *
 * Returns an unsubscribe that is safe to call after the context has died —
 * teardown paths run during exactly the window where that happens.
 */
export function onStorageChange(
  key: string,
  callback: (newValue: unknown) => void,
): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    namespace: string,
  ): void => {
    if (namespace !== 'local') return;
    if (!changes[key]) return;
    callback(changes[key].newValue);
  };

  try {
    chrome.storage.onChanged.addListener(listener);
  } catch {
    return () => {};
  }

  return () => {
    try {
      chrome.storage.onChanged.removeListener(listener);
    } catch {
      // GUARD(test: extension/test/storage.test.ts::survives unsubscribing after the context dies mid-session): the context can be gone by then
    }
  };
}
