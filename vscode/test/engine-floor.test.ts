import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  engines: { vscode: string };
  contributes: { configuration: { properties: Record<string, { scope?: string }> } };
  devDependencies: Record<string, string>;
};

/** The lowest version a `^x.y.z` / `~x.y.z` / `x.y.z` range admits, as [major, minor, patch]. */
function floorOf(range: string): [number, number, number] {
  const m = range.trim().match(/^[\^~]?(\d+)\.(\d+)\.(\d+)$/);
  if (!m) throw new Error(`unsupported range: ${range}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

describe('settings that name a program', () => {
  it('cannot be set by a workspace', () => {
    expect(pkg.contributes.configuration.properties['sfdt.cliPath'].scope).toBe('machine');
  });
});

describe('VS Code engine floor', () => {
  it('U170: engines.vscode is at least 1.129.0, the floor of the Salesforce Extension Pack', () => {
    expect(compare(floorOf(pkg.engines.vscode), [1, 129, 0])).toBeGreaterThanOrEqual(0);
  });

  it('U170: @types/vscode is a 2026 typing that never exceeds the engine floor (vsce refuses newer typings)', () => {
    const types = floorOf(pkg.devDependencies['@types/vscode']);
    expect(compare(types, [1, 101, 0])).toBeGreaterThanOrEqual(0);
    expect(compare(types, floorOf(pkg.engines.vscode))).toBeLessThanOrEqual(0);
    expect(pkg.devDependencies['@types/vscode'].startsWith('~')).toBe(true);
  });
});
