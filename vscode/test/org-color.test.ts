import { describe, it, expect } from 'vitest';
import { classifyOrg, colorForOrg, mergeOrgTint, refreshOrgTint } from '../src/lib/org-color.js';

describe('classifyOrg', () => {
  it('prioritizes explicit scratch/sandbox flags', () => {
    expect(classifyOrg({ isScratch: true })).toBe('scratch');
    expect(classifyOrg({ isSandbox: true })).toBe('sandbox');
    expect(classifyOrg({ isDevEdition: true })).toBe('developer');
  });
  it('treats a plain my.salesforce.com URL as production', () => {
    expect(classifyOrg({ instanceUrl: 'https://acme.my.salesforce.com' })).toBe('production');
  });
  it('detects sandbox-style URLs', () => {
    expect(classifyOrg({ instanceUrl: 'https://acme--dev.sandbox.my.salesforce.com' })).toBe('sandbox');
  });
  it('returns other when nothing is known', () => {
    expect(classifyOrg({})).toBe('other');
  });
});

describe('colorForOrg', () => {
  it('returns a red-ish tint for production', () => {
    const c = colorForOrg('production')!;
    expect(c['activityBar.background']).toBe('#8b1a1a');
    expect(c['statusBar.background']).toBe('#8b1a1a');
  });
  it('returns green for scratch and developer', () => {
    expect(colorForOrg('scratch')!['activityBar.background']).toBe('#1f7a3d');
    expect(colorForOrg('developer')!['activityBar.background']).toBe('#1f7a3d');
  });
  it('returns null for an unclassified org', () => {
    expect(colorForOrg('other')).toBeNull();
  });
});

describe('mergeOrgTint', () => {
  const prodTint = colorForOrg('production')!;
  const sandboxTint = colorForOrg('sandbox')!;
  const own = { 'editor.background': '#101010', 'terminal.foreground': '#eeeeee' };

  it("U174: with the tint off and nothing applied, the user's workspace colours are not touched", () => {
    const r = mergeOrgTint(own, null, null);
    expect(r.changed).toBe(false);
    expect(r.value).toEqual(own);
  });

  it("U174: turning the tint on adds its keys and keeps the user's own", () => {
    const r = mergeOrgTint(own, null, prodTint);
    expect(r.changed).toBe(true);
    expect(r.value).toEqual({ ...own, ...prodTint });
  });

  it('U174: a refresh with the same tint changes nothing', () => {
    const r = mergeOrgTint({ ...own, ...prodTint }, prodTint, prodTint);
    expect(r.changed).toBe(false);
  });

  it('U174: switching org swaps only the tint keys', () => {
    const r = mergeOrgTint({ ...own, ...prodTint }, prodTint, sandboxTint);
    expect(r.value).toEqual({ ...own, ...sandboxTint });
  });

  it("U174: turning the tint off removes only the keys it wrote, keeping the user's", () => {
    const r = mergeOrgTint({ ...own, ...prodTint }, prodTint, null);
    expect(r.changed).toBe(true);
    expect(r.value).toEqual(own);
  });

  it('U174: a tint key the user changed after it was applied is theirs and stays', () => {
    const r = mergeOrgTint({ ...own, ...prodTint, 'statusBar.background': '#123456' }, prodTint, null);
    expect(r.value).toEqual({ ...own, 'statusBar.background': '#123456' });
  });

  it('U174: with no record (first run), the complete five-key tint an older version wrote is removed', () => {
    const r = mergeOrgTint({ ...own, ...prodTint }, undefined, null);
    expect(r.changed).toBe(true);
    expect(r.value).toEqual(own);
    const green = mergeOrgTint({ ...own, ...colorForOrg('scratch')! }, undefined, null);
    expect(green.value).toEqual(own);
  });

  it("U174: with no record (first run) and the tint off, user keys that equal tint colours are not touched", () => {
    const whites = { 'statusBar.foreground': '#ffffff', 'titleBar.activeForeground': '#ffffff', 'editor.background': '#101010' };
    expect(mergeOrgTint(whites, undefined, null)).toEqual({ value: whites, changed: false });
    const green = { 'statusBar.background': '#1f7a3d' };
    expect(mergeOrgTint(green, undefined, null)).toEqual({ value: green, changed: false });
  });

  it('U174: with no record (first run), a tint that is not complete is the user\'s and stays', () => {
    const partial = { ...own, ...prodTint, 'activityBar.background': '#abcdef' };
    expect(mergeOrgTint(partial, undefined, null)).toEqual({ value: partial, changed: false });
  });

  it('U174: with no record (first run) and the tint on, user keys are kept beside the tint', () => {
    const r = mergeOrgTint({ ...own, 'statusBar.foreground': '#ffffff' }, undefined, sandboxTint);
    expect(r.value).toEqual({ ...own, ...sandboxTint });
  });

  it('U174: removing the last key leaves no workspace value at all', () => {
    const r = mergeOrgTint({ ...prodTint }, prodTint, null);
    expect(r.value).toBeUndefined();
    expect(r.changed).toBe(true);
  });
});

describe('refreshOrgTint (the extension\'s settings wiring)', () => {
  const prodTint = colorForOrg('production')!;

  /** In-memory stand-in for the workspace setting and the extension's workspaceState. */
  function store(colors: Record<string, string> | undefined, record?: Record<string, string> | null) {
    const s = {
      colors,
      record,
      hasRecord: record !== undefined,
      writes: 0,
      current: () => s.colors,
      applied: () => (s.hasRecord ? s.record : undefined),
      writeColors: async (v: Record<string, string> | undefined) => { s.colors = v; s.writes++; },
      writeApplied: async (v: Record<string, string>) => { s.record = v; s.hasRecord = true; },
    };
    return s;
  }

  it('U174: the first refresh in a workspace (no record) with the tint off writes no colours', async () => {
    const whites = { 'statusBar.foreground': '#ffffff', 'titleBar.activeForeground': '#ffffff', 'editor.background': '#101010' };
    const s = store({ ...whites });

    await refreshOrgTint(s, null);
    await refreshOrgTint(s, null);

    expect(s.writes).toBe(0);
    expect(s.colors).toEqual(whites);
  });

  it('U174: what was applied is recorded as an object, so "applied nothing" never reads as "no record"', async () => {
    const s = store({ 'editor.background': '#101010' });

    await refreshOrgTint(s, null);
    expect(s.record).toEqual({});

    await refreshOrgTint(s, prodTint);
    expect(s.record).toEqual(prodTint);
    expect(s.colors).toEqual({ 'editor.background': '#101010', ...prodTint });

    await refreshOrgTint(s, null);
    expect(s.colors).toEqual({ 'editor.background': '#101010' });
  });
});
