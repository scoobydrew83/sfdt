import fs from 'fs-extra';
import { redactSensitiveData } from './audit-logger.js';
import path from 'path';
import crypto from 'crypto';
import { assertOwnFile } from './safe-path.js';

const DEFAULT_THRESHOLD_BYTES = 50 * 1024;
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;

/**
 * Checks if a payload should be parked, and if so, writes it to the local cache.
 * Returns either the parked envelope descriptor or the original payload.
 *
 * @param {any} payload - The payload to check (string, object, or array)
 * @param {object} config - sfdt config
 * @returns {Promise<any>}
 */
export async function parkIfNeeded(payload, config) {
  // GUARD(test: test/lib/mcp-parking.test.js::returns undefined without throwing when payload is undefined): JSON.stringify(undefined) is undefined and would crash the size check
  if (payload === undefined) return undefined;
  const mcpConfig = config.mcp ?? {};
  const parkingConfig = mcpConfig.parking ?? {};
  
  const enabled = parkingConfig.enabled !== false;
  if (!enabled) return payload;

  const threshold = parkingConfig.thresholdBytes ?? DEFAULT_THRESHOLD_BYTES;
  
  let jsonString;
  let byteSize;
  
  if (typeof payload === 'string') {
    jsonString = payload;
    byteSize = Buffer.byteLength(payload, 'utf8');
  } else {
    jsonString = JSON.stringify(payload, null, 2);
    byteSize = Buffer.byteLength(jsonString, 'utf8');
  }

  if (byteSize <= threshold) {
    return payload;
  }

  const uuid = crypto.randomUUID();
  const cacheDir = path.join(config._configDir, 'cache', 'parked');
  assertOwnFile(path.join(cacheDir, 'entry.json'));
  await fs.ensureDir(cacheDir);

  const filePath = path.join(cacheDir, `${uuid}.json`);
  // GUARD(test: test/lib/mcp-parking.test.js::redacts a whole value below a sensitive key, which redacting the text would miss): redacting the text drops records and misses sensitive keys
  const safePayload = typeof payload === 'string'
    ? redactSensitiveData(jsonString)
    : redactSensitiveData(payload);
  const redacted = typeof payload === 'string' ? safePayload : JSON.stringify(safePayload, null, 2);
  await fs.writeFile(filePath, redacted, { encoding: 'utf8', mode: 0o600 });

  // GUARD(test: test/lib/mcp-parking.test.js::builds the preview from the redacted payload): the preview goes to the model client and must be redacted too
  let preview = '';
  let rowCount = undefined;

  if (Array.isArray(safePayload)) {
    rowCount = safePayload.length;
    preview = JSON.stringify(safePayload.slice(0, 5), null, 2);
  } else if (safePayload && typeof safePayload === 'object') {
    const keys = Object.keys(safePayload);
    const slicedObj = {};
    for (const key of keys.slice(0, 5)) {
      slicedObj[key] = safePayload[key];
    }
    preview = JSON.stringify(slicedObj, null, 2);
  } else {
    preview = String(safePayload).slice(0, 500);
  }

  if (preview.length > 1000) {
    preview = preview.slice(0, 1000) + '\n... (truncated preview)';
  }

  // GUARD(test: test/lib/mcp-parking.test.js::parks payload, writes to file, and returns envelope if above threshold): MCP clients read ttlMs and cacheScope
  const ttl = parkingConfig.ttlSeconds ?? DEFAULT_TTL_SECONDS;

  return {
    _parked: true,
    ref: `parked://${uuid}`,
    byteSize,
    rowCount,
    preview,
    ttlMs: ttl * 1000,
    cacheScope: parkingConfig.cacheScope ?? 'session',
  };
}

/**
 * Resolves a parked result reference.
 *
 * @param {string} ref - The parked:// reference string
 * @param {object} config - sfdt config
 * @returns {Promise<any>}
 */
export async function getParkedResult(ref, config) {
  if (!ref || !ref.startsWith('parked://')) {
    throw new Error(`Invalid parked result reference format: ${ref}`);
  }

  const uuid = ref.substring('parked://'.length);
  if (!/^[a-f0-9-]{36}$/i.test(uuid)) {
    throw new Error(`Invalid parked UUID format: ${uuid}`);
  }

  const filePath = path.join(config._configDir, 'cache', 'parked', `${uuid}.json`);
  if (!(await fs.pathExists(filePath))) {
    throw new Error(`Parked result not found or expired: ${ref}`);
  }

  assertOwnFile(filePath);
  const content = await fs.readFile(filePath, 'utf8');
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

/**
 * Cleans up expired parked results.
 *
 * @param {object} config - sfdt config
 * @returns {Promise<number>} - Number of cleaned up files
 */
export async function cleanupParkedResults(config) {
  const cacheDir = path.join(config._configDir, 'cache', 'parked');
  if (!(await fs.pathExists(cacheDir))) return 0;
  assertOwnFile(path.join(cacheDir, 'entry.json'));

  const mcpConfig = config.mcp ?? {};
  const parkingConfig = mcpConfig.parking ?? {};
  const ttl = parkingConfig.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  const cutoff = Date.now() - ttl * 1000;

  const files = await fs.readdir(cacheDir);
  let cleanedCount = 0;

  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const filePath = path.join(cacheDir, file);
    try {
      const stat = await fs.stat(filePath);
      if (stat.mtimeMs < cutoff) {
        await fs.remove(filePath);
        cleanedCount++;
      }
    } catch {
    }
  }

  return cleanedCount;
}
