/**
 * The bridge kinds that change an org are the kinds bound to the browser's org.
 *
 * `generated/bridge-contract.json` marks the kinds that change an org
 * (`mutating`). The contract lists the kinds that must carry `orgId` and that a
 * client may send only to a localhost bridge that checks it (`ORG_BOUND_KINDS`).
 * The two lists are written in different places; a kind added to one and not
 * the other would be a kind that changes an org without the check.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORG_BOUND_KINDS, validateSfdtRequest } from '@sfdt/flow-core/bridge-contract';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(
  fs.readFileSync(path.join(HERE, '..', '..', 'generated', 'bridge-contract.json'), 'utf8'),
);

describe('bridge contract — kinds that change an org', () => {
  it('U151: every mutating kind of the catalog is org-bound, and nothing else is', () => {
    const mutating = catalog.kinds.filter((k) => k.mutating).map((k) => k.kind);
    expect([...ORG_BOUND_KINDS].sort()).toEqual([...mutating].sort());
  });

  it('U151: no org-bound kind is served by the native host', () => {
    const nativeHost = catalog.kinds.filter((k) => k.nativeHost).map((k) => k.kind);
    for (const kind of ORG_BOUND_KINDS) expect(nativeHost).not.toContain(kind);
  });

  it('U151: the validator rejects every mutating kind that comes without orgId', () => {
    for (const { kind } of catalog.kinds.filter((k) => k.mutating)) {
      const result = validateSfdtRequest({ requestId: 'r1', kind, flowApiName: 'My_Flow', toVersion: 0 });
      expect(result.ok, kind).toBe(false);
      expect(result.errors.map((e) => e.field), kind).toContain('orgId');
    }
  });
});
