import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SFDT_COMPONENT_CSS } from '../lib/ui-styles.js';
import { BRIDGE_REQUIRED } from '../lib/feature-defaults.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(path.resolve(HERE, '..', 'entrypoints', 'options', 'main.ts'), 'utf8');

describe('options page — layout', () => {
  it('lays out in two columns via the shared bento grid', () => {
    expect(SRC).toContain("el('div', { class: 'sfdt-bento' })");
    expect(SRC).toMatch(/const mainCol = el\('div', \{ class: 'sfdt-bento-col' \}\)/);
    expect(SRC).toMatch(/const sideCol = el\('div', \{ class: 'sfdt-bento-col' \}\)/);
  });

  it('splits the sections by weight — long ones left, short ones right', () => {
    for (const heavy of ['bridgeSection', 'featuresSection']) {
      expect(SRC, heavy).toContain(`mainCol.appendChild(${heavy})`);
    }
    for (const light of ['appearanceSection', 'activitySection', 'telemetrySection', 'shortcutsSection']) {
      expect(SRC, light).toContain(`sideCol.appendChild(${light})`);
    }
    expect(SRC).toContain('mainCol.appendChild(section)');
  });

  it('collapses to one column on a narrow window', () => {
    expect(SFDT_COMPONENT_CSS).toMatch(
      /@media \(max-width: 900px\) \{\s*\.sfdt-bento \{ grid-template-columns: minmax\(0, 1fr\)/,
    );
  });

  it('pins the save bar instead of ending the page with it', () => {
    expect(SRC).toContain("el('div', { class: 'sfdt-savebar' })");
    expect(SRC).toMatch(/root\.appendChild\(wrap\);\s*(?:\/\/[^\n]*\n\s*)*root\.appendChild\(saveBar\);/);
    expect(SFDT_COMPONENT_CSS).toMatch(/\.sfdt-savebar \{[^}]*position: sticky/);
  });

  it('uses sticky rather than fixed for the save bar', () => {
    const rule = /\.sfdt-savebar \{([^}]*)\}/.exec(SFDT_COMPONENT_CSS)?.[1] ?? '';
    expect(rule).toContain('position: sticky');
    expect(rule).not.toContain('position: fixed');
  });
});

describe('options page — bridge transport', () => {
  it('V18: offers localhost transports only, and does not mention a native host', () => {
    const values = [...SRC.matchAll(/^    \['([a-z]+)', '[^']+'\],$/gm)].map((m) => m[1]);
    expect(values).toContain('auto');
    expect(values).toContain('localhost');
    expect(values).not.toContain('native');
    expect(SRC).not.toMatch(/native[- ]?messaging/i);
  });

  it('V18: an unreachable bridge is answered with `sfdt ui`, not with a native host', () => {
    for (const rel of ['features/flow-deploy.ts', 'features/trigger-conflicts.ts']) {
      const src = readFileSync(path.resolve(HERE, '..', rel), 'utf8');
      expect(src, rel).not.toMatch(/native (messaging )?host/i);
      expect(src, rel).toMatch(/sfdt is not running\. Start `sfdt ui`/);
    }
  });
});

describe('options page — feature list', () => {
  it('offers a filter over the feature rows', () => {
    expect(SRC).toContain("placeholder: 'Filter features…'");
    expect(SRC).toContain('applyFeatureFilter');
    expect(SRC).toMatch(/haystack:\s*`\$\{manifest\.name\} \$\{manifest\.id\} \$\{manifest\.contexts\.join\(' '\)\}`/);
  });

  it('reports both numbers while filtering', () => {
    expect(SRC).toContain('${shown} of ${featureEls.length} features');
  });

  it('badges bridge-only features from the shared set, not an invented scale', () => {
    expect(SRC).toContain('BRIDGE_REQUIRED.has(manifest.id)');
    expect(SRC).toContain("b.textContent = 'Needs CLI'");
    expect(BRIDGE_REQUIRED.size).toBeGreaterThan(0);
    expect(BRIDGE_REQUIRED.has('flow-deploy')).toBe(true);
    expect(BRIDGE_REQUIRED.has('soql-runner')).toBe(false);
  });

  it('keeps BRIDGE_REQUIRED in lib, where the product can import it', () => {
    const lib = readFileSync(path.resolve(HERE, '..', 'lib', 'feature-defaults.ts'), 'utf8');
    expect(lib).toContain('export const BRIDGE_REQUIRED');
    const parity = readFileSync(path.resolve(HERE, 'feature-manifests.test.ts'), 'utf8');
    expect(parity).toContain("import { BRIDGE_REQUIRED } from '../lib/feature-defaults.js'");
    expect(parity).not.toMatch(/const BRIDGE_REQUIRED = new Set/);
  });
});
