import { describe, it, expect, beforeAll } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import yaml from 'js-yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let steps;
let text;

beforeAll(async () => {
  text = await fs.readFile(path.join(ROOT, '.github', 'workflows', 'vscode-release.yml'), 'utf-8');
  steps = yaml.load(text).jobs.publish.steps;
});

const indexOf = (pred) => steps.findIndex(pred);
const runOf = (s) => String(s.run ?? '');

describe('VS Code extension release workflow', () => {
  it('U175: every release is published to Open VSX; a missing OVSX_PAT fails the job instead of skipping', () => {
    const openVsx = steps.find((s) => /ovsx publish/.test(runOf(s)));
    expect(openVsx).toBeTruthy();
    expect(openVsx.name).not.toMatch(/optional/i);
    expect(runOf(openVsx)).not.toMatch(/exit 0/);
    expect(openVsx.if).toBe(steps.find((s) => /vsce publish/.test(runOf(s))).if);
    expect(text).not.toMatch(/OPTIONAL; the Open VSX step is skipped/);
  });

  it('U175: both publish tokens are checked before anything is published, so a release never reaches only one registry', () => {
    const check = indexOf((s) => /OVSX_PAT/.test(runOf(s)) && /VSCE_PAT/.test(runOf(s)) && /exit 1/.test(runOf(s)));
    const marketplace = indexOf((s) => /vsce publish/.test(runOf(s)));
    const openVsx = indexOf((s) => /ovsx publish/.test(runOf(s)));
    const tag = indexOf((s) => /git tag/.test(runOf(s)));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(marketplace);
    expect(marketplace).toBeLessThan(openVsx);
    expect(openVsx).toBeLessThan(tag);
    // The token reaches ovsx through its OVSX_PAT environment variable, not the command line.
    expect(runOf(steps[openVsx])).not.toMatch(/-p\s|--pat/);
    expect(steps[openVsx].env.OVSX_PAT).toBe('${{ secrets.OVSX_PAT }}');
  });
});
