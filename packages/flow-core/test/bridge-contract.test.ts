import { describe, it, expect } from 'vitest';
import {
  collapseManifestItems,
  isValidOrgAlias,
  makeErrorResponse,
  makeSuccessResponse,
  validateSfdtRequest,
} from '../src/bridge-contract.js';

const orgId = '00D000000000001AAA';

describe('flow-core/bridge-contract', () => {
  describe('validateSfdtRequest — common envelope', () => {
    it('rejects non-objects', () => {
      const result = validateSfdtRequest(null);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors[0]!.field).toBe('(root)');
    });

    it('rejects missing requestId', () => {
      const result = validateSfdtRequest({ kind: 'ping' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.some((e) => e.field === 'requestId')).toBe(true);
    });

    it('rejects unknown kind', () => {
      const result = validateSfdtRequest({ requestId: 'r1', kind: 'totallymadeup' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors[0]!.field).toBe('kind');
    });
  });

  describe('validateSfdtRequest — per-kind', () => {
    it('ping needs only requestId and kind', () => {
      const result = validateSfdtRequest({ requestId: 'r1', kind: 'ping' });
      expect(result.ok).toBe(true);
    });

    it('deploy requires flowId', () => {
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'deploy' }).ok).toBe(false);
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'deploy', flowId: '301AB', orgId }).ok).toBe(true);
    });

    it('rollback requires a flow identifier and a non-negative integer toVersion', () => {
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'rollback', toVersion: 1 }).ok,
      ).toBe(false);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'rollback', flowApiName: 'My_Flow' }).ok,
      ).toBe(false);
      expect(
        validateSfdtRequest({
          requestId: 'r1',
          kind: 'rollback',
          flowApiName: 'My_Flow',
          toVersion: -1,
        }).ok,
      ).toBe(false);
      expect(
        validateSfdtRequest({
          requestId: 'r1',
          kind: 'rollback',
          flowApiName: 'My_Flow',
          toVersion: 1.5,
        }).ok,
      ).toBe(false);
      expect(
        validateSfdtRequest({
          requestId: 'r1',
          kind: 'rollback',
          flowApiName: 'My_Flow',
          toVersion: 0,
          orgId,
        }).ok,
      ).toBe(true);
      expect(
        validateSfdtRequest({
          requestId: 'r1',
          kind: 'rollback',
          flowId: '301AB',
          toVersion: 3,
          orgId,
        }).ok,
      ).toBe(true);
      expect(
        validateSfdtRequest({
          requestId: 'r1',
          kind: 'rollback',
          flowApiName: 'My_Flow',
          toVersion: 3,
          orgId,
        }).ok,
      ).toBe(true);
    });

    it('quality requires a non-empty flowXml', () => {
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'quality' }).ok).toBe(false);
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'quality', flowXml: '<Flow/>' }).ok).toBe(
        true,
      );
    });

    it('ai requires a prompt string and accepts optional context object', () => {
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'ai' }).ok).toBe(false);
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'ai', prompt: 'hi' }).ok).toBe(true);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'ai', prompt: 'hi', context: { x: 1 } }).ok,
      ).toBe(true);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'ai', prompt: 'hi', context: 'not obj' }).ok,
      ).toBe(false);
    });

    it("scan restricts scanType to 'scheduled' | 'all'", () => {
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'scan', scanType: 'scheduled' }).ok,
      ).toBe(true);
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'scan', scanType: 'all' }).ok).toBe(true);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'scan', scanType: 'anything' }).ok,
      ).toBe(false);
    });

    it('compare requires both left and right', () => {
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'compare', left: 'a' }).ok,
      ).toBe(false);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'compare', left: 'a', right: 'b' }).ok,
      ).toBe(true);
    });

    it('org-health needs only the envelope (no extra fields)', () => {
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'org-health' }).ok).toBe(true);
    });

    it('quality.results needs only the envelope (no extra fields)', () => {
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'quality.results' }).ok).toBe(true);
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'quality' }).ok).toBe(false);
    });

    it('rejects a requestId longer than 256 characters', () => {
      const result = validateSfdtRequest({
        requestId: 'a'.repeat(257),
        kind: 'ping',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.some((e) => e.field === 'requestId')).toBe(true);
    });

    it('accepts a requestId of exactly 256 characters', () => {
      const result = validateSfdtRequest({
        requestId: 'a'.repeat(256),
        kind: 'ping',
      });
      expect(result.ok).toBe(true);
    });

    it('rejects telemetry.snapshot with more than 500 counter keys', () => {
      const counters: Record<string, { activated: number; errored: number; disabled_remote: number }> = {};
      for (let i = 0; i < 501; i++) {
        counters[`feat_${i}`] = { activated: 0, errored: 0, disabled_remote: 0 };
      }
      const result = validateSfdtRequest({
        requestId: 'r1',
        kind: 'telemetry.snapshot',
        monthKey: '2026-05',
        counters,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.some((e) => e.field === 'counters')).toBe(true);
    });

    it('accepts telemetry.snapshot with at most 500 counter keys', () => {
      const counters: Record<string, { activated: number; errored: number; disabled_remote: number }> = {};
      for (let i = 0; i < 500; i++) {
        counters[`feat_${i}`] = { activated: 0, errored: 0, disabled_remote: 0 };
      }
      const result = validateSfdtRequest({
        requestId: 'r1',
        kind: 'telemetry.snapshot',
        monthKey: '2026-05',
        counters,
      });
      expect(result.ok).toBe(true);
    });

    it('aggregates multiple errors in one response', () => {
      const result = validateSfdtRequest({ requestId: '', kind: 'rollback', toVersion: -1 });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        const fields = result.errors.map((e) => e.field);
        expect(fields).toContain('requestId');
        expect(fields).toContain('flowApiName');
        expect(fields).toContain('toVersion');
      }
    });
  });

  describe('validateSfdtRequest — field-level validation', () => {
    it('deploy: accepts a valid targetOrg and rejects bad ones', () => {
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'deploy', flowApiName: 'My_Flow', targetOrg: 'my-org@example', orgId }).ok,
      ).toBe(true);
      const bad = validateSfdtRequest({
        requestId: 'r1',
        kind: 'deploy',
        flowApiName: 'My_Flow',
        targetOrg: '--inject',
      });
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.errors.some((e) => e.field === 'targetOrg')).toBe(true);
    });

    it('deploy: rejects a malformed flowApiName, a blank flowId, and a non-boolean validateOnly', () => {
      const result = validateSfdtRequest({
        requestId: 'r1',
        kind: 'deploy',
        flowApiName: '1bad',
        flowId: '',
        validateOnly: 'yes',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        const fields = result.errors.map((e) => e.field);
        expect(fields).toContain('flowApiName');
        expect(fields).toContain('flowId');
        expect(fields).toContain('validateOnly');
      }
    });

    it('rollback: rejects a malformed flowApiName and a bad targetOrg', () => {
      const result = validateSfdtRequest({
        requestId: 'r1',
        kind: 'rollback',
        flowApiName: '9nope',
        toVersion: 2,
        targetOrg: 'has space',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        const fields = result.errors.map((e) => e.field);
        expect(fields).toContain('flowApiName');
        expect(fields).toContain('targetOrg');
      }
    });

    it('drift: requires a non-empty component', () => {
      const result = validateSfdtRequest({ requestId: 'r1', kind: 'drift' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors[0]!.field).toBe('component');
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'drift', component: 'Acct_Flow' }).ok).toBe(true);
    });

    it('compare: surfaces a missing left when only right is given', () => {
      const result = validateSfdtRequest({ requestId: 'r1', kind: 'compare', right: 'b' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.some((e) => e.field === 'left')).toBe(true);
    });

    it('telemetry.snapshot: rejects a missing monthKey', () => {
      const result = validateSfdtRequest({
        requestId: 'r1',
        kind: 'telemetry.snapshot',
        counters: {},
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.some((e) => e.field === 'monthKey')).toBe(true);
    });

    it('telemetry.snapshot: rejects a monthKey in the wrong format and a non-object counters', () => {
      const result = validateSfdtRequest({
        requestId: 'r1',
        kind: 'telemetry.snapshot',
        monthKey: '2026/05',
        counters: 'nope',
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        const fields = result.errors.map((e) => e.field);
        expect(fields).toContain('monthKey');
        expect(fields).toContain('counters');
      }
    });

    it('telemetry.snapshot: rejects a non-object counter and a non-numeric counter field', () => {
      const result = validateSfdtRequest({
        requestId: 'r1',
        kind: 'telemetry.snapshot',
        monthKey: '2026-05',
        counters: {
          good: { activated: 1, errored: 0, disabled_remote: 0 },
          notObject: 5,
          badField: { activated: 'x', errored: 0, disabled_remote: 0 },
        },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        const fields = result.errors.map((e) => e.field);
        expect(fields).toContain('counters.notObject');
        expect(fields).toContain('counters.badField.activated');
      }
    });

    it('telemetry.snapshot: accepts a well-formed payload', () => {
      const result = validateSfdtRequest({
        requestId: 'r1',
        kind: 'telemetry.snapshot',
        monthKey: '2026-05',
        counters: { feat_a: { activated: 3, errored: 1, disabled_remote: 0 } },
      });
      expect(result.ok).toBe(true);
    });
  });

  describe('validateSfdtRequest — manifest kinds (protocol 1.3)', () => {
    it('manifest.discover accepts the envelope alone (org and type both optional)', () => {
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'manifest.discover' }).ok).toBe(true);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'manifest.discover', org: 'dev' }).ok,
      ).toBe(true);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'manifest.discover', org: 'dev', type: 'ApexClass' }).ok,
      ).toBe(true);
    });

    it('manifest.discover rejects a flag-injection org and a malformed type', () => {
      const badOrg = validateSfdtRequest({
        requestId: 'r1',
        kind: 'manifest.discover',
        org: '--target-org=evil',
      });
      expect(badOrg.ok).toBe(false);
      if (!badOrg.ok) expect(badOrg.errors.some((e) => e.field === 'org')).toBe(true);

      const badType = validateSfdtRequest({
        requestId: 'r1',
        kind: 'manifest.discover',
        org: 'dev',
        type: 'Apex Class; rm -rf',
      });
      expect(badType.ok).toBe(false);
      if (!badType.ok) expect(badType.errors.some((e) => e.field === 'type')).toBe(true);
    });

    it('manifest.render requires a non-empty items array of objects', () => {
      expect(validateSfdtRequest({ requestId: 'r1', kind: 'manifest.render' }).ok).toBe(false);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'manifest.render', items: [] }).ok,
      ).toBe(false);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'manifest.render', items: ['not-an-object'] }).ok,
      ).toBe(false);
      expect(
        validateSfdtRequest({
          requestId: 'r1',
          kind: 'manifest.render',
          items: [{ type: 'ApexClass', member: 'Foo' }],
        }).ok,
      ).toBe(true);
    });

    it('manifest.render caps items at 20000 entries', () => {
      const items = Array.from({ length: 20_001 }, (_, i) => ({ type: 'ApexClass', member: `C${i}` }));
      const result = validateSfdtRequest({ requestId: 'r1', kind: 'manifest.render', items });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.some((e) => e.field === 'items')).toBe(true);
    });

    it('manifest.render restricts mode and apiVersion formats', () => {
      const items = [{ type: 'Flow', member: 'My_Flow' }];
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'manifest.render', items, mode: 'destructive' }).ok,
      ).toBe(true);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'manifest.render', items, mode: 'sideways' }).ok,
      ).toBe(false);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'manifest.render', items, apiVersion: '63.0' }).ok,
      ).toBe(true);
      expect(
        validateSfdtRequest({ requestId: 'r1', kind: 'manifest.render', items, apiVersion: 'sixty three' }).ok,
      ).toBe(false);
    });
  });

  describe('collapseManifestItems', () => {
    it('groups members under their type', () => {
      expect(
        collapseManifestItems([
          { type: 'ApexClass', member: 'B' },
          { type: 'ApexClass', member: 'A' },
          { type: 'Flow', member: 'My_Flow' },
        ]),
      ).toEqual({ ApexClass: ['B', 'A'], Flow: ['My_Flow'] });
    });

    it('skips malformed types, empty members, and XML-special members', () => {
      expect(
        collapseManifestItems([
          { type: '1Bad', member: 'X' },
          { type: 'ApexClass', member: '  ' },
          { type: 'ApexClass', member: '<script>' },
          { type: 'ApexClass', member: 'ctl\u0001char' },
          { type: 'ApexClass', member: 'Good' },
        ]),
      ).toEqual({ ApexClass: ['Good'] });
    });

    it('collapses a type to the wildcard when * is present', () => {
      expect(
        collapseManifestItems([
          { type: 'ApexClass', member: 'A' },
          { type: 'ApexClass', member: '*' },
        ]),
      ).toEqual({ ApexClass: ['*'] });
    });

    it('deduplicates members after trimming', () => {
      expect(
        collapseManifestItems([
          { type: 'ApexClass', member: 'A' },
          { type: 'ApexClass', member: ' A ' },
        ]),
      ).toEqual({ ApexClass: ['A'] });
    });
  });

  describe('response helpers', () => {
    it('makeSuccessResponse echoes the requestId', () => {
      expect(makeSuccessResponse('r1', { pong: true, serverVersion: '0.8.1', transport: 'localhost' })).toEqual({
        ok: true,
        requestId: 'r1',
        data: { pong: true, serverVersion: '0.8.1', transport: 'localhost' },
      });
    });

    it('makeErrorResponse omits code when not supplied', () => {
      const resp = makeErrorResponse('r2', 'something bad');
      expect(resp).toEqual({ ok: false, requestId: 'r2', error: 'something bad' });
      expect('code' in resp).toBe(false);
    });

    it('makeErrorResponse includes code when supplied', () => {
      const resp = makeErrorResponse('r3', 'no token', 'BRIDGE_UNAUTHORIZED');
      expect(resp).toEqual({
        ok: false,
        requestId: 'r3',
        error: 'no token',
        code: 'BRIDGE_UNAUTHORIZED',
      });
    });
  });
});

describe('flow-core/bridge-contract: values that reach a command line', () => {
  it('compare refuses an org alias that would be read as an option', () => {
    const result = validateSfdtRequest({ kind: 'compare', requestId: 'r1', left: '--json', right: '-x' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.field)).toEqual(['left', 'right']);
  });

  it('an org alias longer than the limit is refused', () => {
    expect(isValidOrgAlias('a'.repeat(80))).toBe(true);
    expect(isValidOrgAlias('a'.repeat(81))).toBe(false);
  });

  it('deploy and rollback still accept the older flowId', () => {
    const base = { requestId: 'r1', flowId: '301000000000001', orgId: '00D000000000001' };
    expect(validateSfdtRequest({ ...base, kind: 'deploy' }).ok).toBe(true);
    expect(validateSfdtRequest({ ...base, kind: 'rollback', toVersion: 1 }).ok).toBe(true);
  });
});
