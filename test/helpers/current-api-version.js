import fs from 'fs';
import { fileURLToPath } from 'url';
import { expectedGaApiVersion } from '@sfdt/flow-core';

const REGISTRY = JSON.parse(
  fs.readFileSync(
    fileURLToPath(new URL('../../src/lib/data/api-version-registry.json', import.meta.url)),
    'utf8',
  ),
);

/** e.g. 68 */
export const CURRENT_API_NUMBER = Math.min(Number(REGISTRY.maxVersion), expectedGaApiVersion(new Date()));
/** e.g. "68.0" */
export const CURRENT_API_VERSION = `${CURRENT_API_NUMBER}.0`;
/** e.g. "v68.0" */
export const CURRENT_REST_API_VERSION = `v${CURRENT_API_VERSION}`;
