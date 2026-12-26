import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { VERSION } from '../src/index.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

describe('flow-core VERSION', () => {
  it('U189: the exported VERSION is the package.json version, not a hand-kept literal', () => {
    expect(VERSION).toBe(pkg.version);
  });
});
