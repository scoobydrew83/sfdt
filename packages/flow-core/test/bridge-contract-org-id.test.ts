// The browser org's id on the two mutating bridge kinds (deploy, rollback).
//
// The extension acts on whatever org the browser tab is signed in to; the
// bridge acts on whatever org `sf` resolves for the project's target alias.
// Nothing tied the two together, so a click in one org could change another.
// The request now carries the browser org's id and the validator refuses a
// deploy or rollback without one.
import { describe, it, expect } from 'vitest';
import {
  KNOWN_KINDS,
  ORG_BOUND_KINDS,
  ORG_CHECK_MIN_PROTOCOL,
  PROTOCOL_VERSION,
  bridgeChecksOrg,
  isOrgBoundKind,
  isValidOrgId,
  makeErrorResponse,
  negotiateProtocolVersion,
  sameOrgId,
  validateSfdtRequest,
} from '../src/bridge-contract.js';

// Placeholders in the shape of an org id, not real orgs.
const ORG_18 = '00D000000000001AAA';
const ORG_15 = '00D000000000001';
const OTHER_18 = '00D000000000002AAA';

const fieldsOf = (result: ReturnType<typeof validateSfdtRequest>): string[] =>
  result.ok ? [] : result.errors.map((e) => e.field);

describe('flow-core/bridge-contract — org id on deploy and rollback', () => {
  it('U151: a deploy request without orgId is invalid', () => {
    const result = validateSfdtRequest({ requestId: 'r1', kind: 'deploy', flowApiName: 'My_Flow' });
    expect(result.ok).toBe(false);
    expect(fieldsOf(result)).toContain('orgId');
  });

  it('U151: a rollback request without orgId is invalid', () => {
    const result = validateSfdtRequest({
      requestId: 'r1',
      kind: 'rollback',
      flowApiName: 'My_Flow',
      toVersion: 0,
    });
    expect(result.ok).toBe(false);
    expect(fieldsOf(result)).toContain('orgId');
  });

  it('U151: the orgId error tells an older extension what to do', () => {
    const result = validateSfdtRequest({ requestId: 'r1', kind: 'deploy', flowApiName: 'My_Flow' });
    const reason = result.ok ? '' : result.errors.find((e) => e.field === 'orgId')!.reason;
    expect(reason).toMatch(/org open in the browser/);
    expect(reason).toMatch(/update the sfdt browser extension/i);
  });

  it.each([
    ['empty', ''],
    ['not an org id', '001000000000001AAA'],
    ['too short', '00D00000000001'],
    ['16 characters', '00D0000000000011'],
    ['a flag', '--target-org'],
    ['a number', 12345],
    ['an alias', 'my-sandbox'],
  ])('U151: deploy and rollback reject an orgId that is %s', (_label, orgId) => {
    for (const request of [
      { requestId: 'r1', kind: 'deploy', flowApiName: 'My_Flow', orgId },
      { requestId: 'r1', kind: 'rollback', flowApiName: 'My_Flow', toVersion: 2, orgId },
    ]) {
      const result = validateSfdtRequest(request);
      expect(result.ok).toBe(false);
      expect(fieldsOf(result)).toContain('orgId');
    }
  });

  it.each([ORG_18, ORG_15])('U151: deploy and rollback accept the org id %s', (orgId) => {
    expect(
      validateSfdtRequest({ requestId: 'r1', kind: 'deploy', flowApiName: 'My_Flow', orgId }).ok,
    ).toBe(true);
    expect(
      validateSfdtRequest({
        requestId: 'r1',
        kind: 'rollback',
        flowApiName: 'My_Flow',
        toVersion: 0,
        orgId,
      }).ok,
    ).toBe(true);
  });

  it('read-only kinds still need no orgId', () => {
    expect(validateSfdtRequest({ requestId: 'r1', kind: 'ping' }).ok).toBe(true);
    expect(validateSfdtRequest({ requestId: 'r1', kind: 'org-health' }).ok).toBe(true);
  });

  it('U151: isValidOrgId takes 15- and 18-character org ids only', () => {
    expect(isValidOrgId(ORG_18)).toBe(true);
    expect(isValidOrgId(ORG_15)).toBe(true);
    expect(isValidOrgId('00d000000000001AAA')).toBe(false);
    expect(isValidOrgId(`${ORG_18}A`)).toBe(false);
    expect(isValidOrgId(undefined)).toBe(false);
  });

  it('U151: sameOrgId compares the 15-character id, whatever the form', () => {
    expect(sameOrgId(ORG_18, ORG_18)).toBe(true);
    expect(sameOrgId(ORG_15, ORG_18)).toBe(true);
    expect(sameOrgId(ORG_18, ORG_15)).toBe(true);
    expect(sameOrgId(ORG_18, OTHER_18)).toBe(false);
    // Ids are case-sensitive: these are two different orgs.
    expect(sameOrgId('00D00000000000a', '00D00000000000A')).toBe(false);
    // Anything that is not an org id never matches, itself included.
    expect(sameOrgId('', '')).toBe(false);
    expect(sameOrgId(undefined, undefined)).toBe(false);
    expect(sameOrgId('my-sandbox', 'my-sandbox')).toBe(false);
  });

  it('the bridge error codes for an org mismatch are part of the contract', () => {
    expect(makeErrorResponse('r1', 'wrong org', 'ORG_MISMATCH').code).toBe('ORG_MISMATCH');
    expect(makeErrorResponse('r1', 'unknown org', 'ORG_UNVERIFIED').code).toBe('ORG_UNVERIFIED');
  });
});

describe('flow-core/bridge-contract — which bridges check the org', () => {
  it('U151: the protocol that carries the org id is 1.5', () => {
    expect(ORG_CHECK_MIN_PROTOCOL).toBe('1.5');
    expect(bridgeChecksOrg(PROTOCOL_VERSION)).toBe(true);
  });

  it('U151: a bridge older than 1.5 does not check the org', () => {
    expect(bridgeChecksOrg('1.4')).toBe(false);
    expect(bridgeChecksOrg('1.0')).toBe(false);
    expect(bridgeChecksOrg('0.9')).toBe(false);
    expect(bridgeChecksOrg(undefined)).toBe(false);
    expect(bridgeChecksOrg('not-a-version')).toBe(false);
  });

  it('U151: 1.5 and later bridges check the org', () => {
    expect(bridgeChecksOrg('1.5')).toBe(true);
    expect(bridgeChecksOrg('1.12')).toBe(true);
    expect(bridgeChecksOrg('2.0')).toBe(true);
  });

  it('a 1.4 extension and a 1.5 bridge still talk (minor mismatch warns)', () => {
    const result = negotiateProtocolVersion('1.5', '1.4');
    expect(result.ok).toBe(true);
    expect(result.severity).toBe('warn');
  });
});

describe('flow-core/bridge-contract — which kinds are bound to the browser org', () => {
  it('U151: deploy and rollback are the org-bound kinds', () => {
    expect([...ORG_BOUND_KINDS].sort()).toEqual(['deploy', 'rollback']);
    expect(isOrgBoundKind('deploy')).toBe(true);
    expect(isOrgBoundKind('rollback')).toBe(true);
    expect(isOrgBoundKind('ping')).toBe(false);
    expect(isOrgBoundKind(undefined)).toBe(false);
    expect(isOrgBoundKind({ kind: 'deploy' })).toBe(false);
  });

  it('U151: the validator asks for orgId on exactly the org-bound kinds', () => {
    // A request with nothing but its kind: whatever else is missing, `orgId`
    // is among the complaints for an org-bound kind and for no other.
    const asksForOrgId = KNOWN_KINDS.filter((kind) =>
      fieldsOf(validateSfdtRequest({ requestId: 'r1', kind })).includes('orgId'),
    );
    expect([...asksForOrgId].sort()).toEqual([...ORG_BOUND_KINDS].sort());
  });
});
