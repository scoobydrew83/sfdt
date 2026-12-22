/**
 * The dated registry of Salesforce retirements (src/lib/data/retirement-registry.json).
 *
 * One place for the dates: `sfdt audit retirements` reports on every entry,
 * and the audit checks that name a date (soap-logins, oauth-flows) read it
 * from here, so a date corrected in the registry is corrected everywhere.
 * Every entry quotes its Salesforce source; an entry Salesforce has dated only
 * by release has `date: null` and the release in `window`.
 */

import fs from 'fs';
import { fileURLToPath } from 'url';

// Package-internal asset: resolved from import.meta.url, never the CWD.
const REGISTRY_PATH = fileURLToPath(new URL('./data/retirement-registry.json', import.meta.url));

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

let registry;

/** The registry, read once per process. */
export function loadRetirementRegistry() {
  if (!registry) registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
  return registry;
}

/** One entry by id. Throws on an unknown id, so a typo can't silently drop a date. */
export function retirementEntry(id) {
  const entry = loadRetirementRegistry().entries.find((e) => e.id === id);
  if (!entry) throw new Error(`Unknown retirement registry entry: ${id}`);
  return entry;
}

/** "20 February 2027" for a dated entry, its release ("Summer '27") otherwise. */
export function retirementDateText(id) {
  const entry = retirementEntry(id);
  if (!entry.date) return entry.window;
  const [y, m, d] = entry.date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
