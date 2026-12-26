import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach } from 'vitest';
import { SFDT_COMPONENT_CSS, ensureComponentStyles } from '../lib/ui-styles.js';

const EXT_ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..');

/**
 * Pull the selector list out of every rule in the sheet. Crude but sufficient:
 * the sheet is flat (no @media / nesting), so everything before a `{` that
 * isn't inside a declaration block is a selector list.
 */
function selectors(css: string): string[] {
  // GUARD(test: extension/test/ui-styles.test.ts::scopes every selector under .sfdt-): a comma inside a comment would read as a selector
  let stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  // GUARD(test: extension/test/ui-styles.test.ts::keyframe steps are not treated as page selectors, but @media rules are): animation steps would be reported as page selectors
  stripped = stripped.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const out: string[] = [];
  // GUARD(test: extension/test/ui-styles.test.ts::keyframe steps are not treated as page selectors, but @media rules are): the first rule inside an at-rule would be skipped
  for (const match of stripped.matchAll(/(?:^|(?<=[{}]))([^{}]+)\{/g)) {
    for (const sel of (match[1] ?? '').split(',')) {
      const trimmed = sel.trim();
      // GUARD(test: extension/test/ui-styles.test.ts::scopes every selector under .sfdt-): a media condition would be reported as a selector
      if (trimmed && !trimmed.startsWith('@')) out.push(trimmed);
    }
  }
  return out;
}

describe('lib/ui-styles', () => {
  beforeEach(() => {
    document.getElementById('sfdt-component-styles')?.remove();
  });

  it('injects the sheet once and is safe to call repeatedly', () => {
    ensureComponentStyles(document);
    ensureComponentStyles(document);
    ensureComponentStyles(document);
    expect(document.querySelectorAll('#sfdt-component-styles').length).toBe(1);
    expect(document.getElementById('sfdt-component-styles')?.textContent).toBe(
      SFDT_COMPONENT_CSS,
    );
  });

  it('keyframe steps are not treated as page selectors, but @media rules are', () => {
    expect(selectors('@keyframes sfdt-spin { to { transform: rotate(360deg); } }')).toEqual([]);
    expect(
      selectors('@media (prefers-reduced-motion: reduce) { .sfdt-spinner { animation: none; } }'),
    ).toContain('.sfdt-spinner');
    expect(selectors('@media print { button { color: red; } }')).toContain('button');
  });

  it('scopes every selector under .sfdt-', () => {
    const leaks = selectors(SFDT_COMPONENT_CSS).filter((sel) => !sel.startsWith('.sfdt-'));
    expect(leaks).toEqual([]);
  });

  it('has selectors at all (the scoping guard must not pass vacuously)', () => {
    const all = selectors(SFDT_COMPONENT_CSS);
    expect(all.length).toBeGreaterThan(20);
    expect(all).toContain('.sfdt-card');
    expect(all).toContain('.sfdt-btn.sfdt-primary');
  });

  it('catches a leaking selector if one is ever added', () => {
    expect(selectors('button { color: red; }')).toEqual(['button']);
    expect(selectors('.sfdt-card { color: red; }\ntable { color: red; }')).toContain('table');
  });

  it('holds no raw colour values — every colour goes through a token', () => {
    // GUARD(test: extension/test/ui-styles.test.ts::holds no raw colour values — every colour goes through a token): colors named in comments would be reported
    const declarations = SFDT_COMPONENT_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(declarations.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
    expect(declarations.match(/\b(rgb|rgba|hsl|hsla)\(/g) ?? []).toEqual([]);
  });

  it('the raw-colour guard still fires on an actual declaration', () => {
    const offending = '.sfdt-card { background: #ffffff; border-color: rgb(0,0,0); }';
    const declarations = offending.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(declarations.match(/#[0-9a-fA-F]{3,8}\b/g)).toEqual(['#ffffff']);
    expect(declarations.match(/\b(rgb|rgba|hsl|hsla)\(/g)).toEqual(['rgb(']);
  });

  it('never uses a fill token as a foreground', () => {
    const fills = ['surface', 'brand-deep', 'brand', 'error', 'success', 'warning'];
    const pattern = new RegExp(
      String.raw`(^|[^-])color:\s*var\(--sfdt-color-(?:${fills.join('|')})\)`,
      'gm',
    );
    expect(SFDT_COMPONENT_CSS.match(pattern) ?? []).toEqual([]);
  });

  it('keeps a visible focus ring on every interactive component', () => {
    for (const base of ['.sfdt-btn', '.sfdt-nav-item', '.sfdt-field', '.sfdt-segment > button']) {
      expect(SFDT_COMPONENT_CSS).toContain(`${base}:focus-visible`);
    }
  });

  it('states the segmented toggle in ARIA, not colour alone', () => {
    expect(SFDT_COMPONENT_CSS).toContain('.sfdt-segment > button[aria-pressed="true"]');
  });

  it('gives inputs an explicit colour, like buttons', () => {
    const field = SFDT_COMPONENT_CSS.slice(SFDT_COMPONENT_CSS.indexOf('.sfdt-field {'));
    expect(field.slice(0, field.indexOf('}'))).toContain('color: var(--sfdt-color-text)');
  });
});

describe('every UI surface consumes the shared component sheet', () => {
  const SURFACES = [
    'entrypoints/app/main.ts',
    'entrypoints/sidepanel/main.ts',
    'entrypoints/popup/main.ts',
    'entrypoints/options/main.ts',
    'ui/shadow-host.ts',
  ];

  it.each(SURFACES)('%s pulls in SFDT_COMPONENT_CSS', (surface) => {
    const source = fs.readFileSync(path.join(EXT_ROOT, surface), 'utf8');
    expect(source).toContain('SFDT_COMPONENT_CSS');
  });

  it('no surface re-declares a component the shared sheet owns', () => {
    const RESTATEMENTS = [
      /(^|\n)\s*button\s*\{[^}]*\bbackground:[^}]*\bborder-radius:/,
      /(^|\n)\s*button\s*\{[^}]*\bborder-radius:[^}]*\bbackground:/,
    ];
    const offenders: string[] = [];
    for (const surface of SURFACES) {
      const source = fs.readFileSync(path.join(EXT_ROOT, surface), 'utf8');
      for (const pattern of RESTATEMENTS) {
        if (pattern.test(source)) offenders.push(`${surface} restates a shared component`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('compact surfaces use the shared header row, not their own', () => {
    expect(SFDT_COMPONENT_CSS).toContain('.sfdt-panel-head');
    expect(SFDT_COMPONENT_CSS).toContain('.sfdt-panel-head .sfdt-panel-title');

    for (const surface of ['lib/popup.ts', 'ui/side-button.ts']) {
      const source = fs.readFileSync(path.join(EXT_ROOT, surface), 'utf8');
      expect(source, `${surface} must use the shared header row`).toContain('sfdt-panel-head');
    }

    const LOCAL_HEADER_RULE = /\.sfdt-(popup-head|menu-header)\s*\{|border-bottom: 1px solid var\(--sfdt-color-border\);\s*display: flex/;
    for (const surface of ['entrypoints/popup/main.ts', 'ui/side-button.ts']) {
      const source = fs.readFileSync(path.join(EXT_ROOT, surface), 'utf8');
      const declarations = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(LOCAL_HEADER_RULE.test(declarations), `${surface} re-declares the header row`).toBe(
        false,
      );
    }
  });

  it('the header guard fires on a re-declared row', () => {
    const LOCAL_HEADER_RULE = /\.sfdt-(popup-head|menu-header)\s*\{|border-bottom: 1px solid var\(--sfdt-color-border\);\s*display: flex/;
    expect(LOCAL_HEADER_RULE.test('.sfdt-popup-head { display: flex; }')).toBe(true);
    expect(
      LOCAL_HEADER_RULE.test(
        "'padding: var(--sfdt-space-4); border-bottom: 1px solid var(--sfdt-color-border); display: flex;'",
      ),
    ).toBe(true);
    expect(LOCAL_HEADER_RULE.test('.sfdt-popup-foot { display: flex; }')).toBe(false);
  });

  const BUTTON_MIGRATED = [
    'entrypoints/app/main.ts',
    'entrypoints/options/main.ts',
    'entrypoints/popup/main.ts',
    'entrypoints/sidepanel/main.ts',
    'features/ai-assistant.ts',
    'features/apex-anonymous.ts',
    'features/apex-test-runner.ts',
    'features/api-name-generator.ts',
    'features/api-version-audit.ts',
    'features/bridge-tools.ts',
    'features/canvas-search.ts',
    'features/code-coverage.ts',
    'features/comparison-exporter.ts',
    'features/data-import.ts',
    'features/debug-log-viewer.ts',
    'features/dependency-explorer.ts',
    'features/event-monitor.ts',
    'features/field-creator.ts',
    'features/field-impact.ts',
    'features/flow-deploy.ts',
    'features/flow-list-search.ts',
    'features/flow-quality.ts',
    'features/flow-version-manager.ts',
    'features/inspect-record.ts',
    'features/metadata-retrieve.ts',
    'features/missing-description-flags.ts',
    'features/org-health-checks.ts',
    'features/org-health.ts',
    'features/org-limits.ts',
    'features/org-release-badge.ts',
    'features/org-switcher.ts',
    'features/rest-explore.ts',
    'features/saved-soql.ts',
    'features/scheduled-flow-explorer.ts',
    'features/schema-browser.ts',
    'features/setup-tabs.ts',
    'features/show-api-names.ts',
    'features/soap-explore.ts',
    'features/soql-runner.ts',
    'features/subflow-graph.ts',
    'features/trace-flags.ts',
    'features/trigger-conflicts.ts',
    'lib/code-editor.ts',
    'lib/download.ts',
    'lib/trace-flag.ts',
    'lib/history.ts',
    'lib/popup.ts',
    'lib/xml.ts',
    'lib/zod-to-dom.ts',
    'ui/apex-limit-tiles.ts',
    'ui/apex-log-analyzer.ts',
    'ui/apex-log-console.ts',
    'ui/apex-log-flame-chart.ts',
    'ui/command-palette.ts',
    'ui/confirm-dialog.ts',
    'ui/health-modal.ts',
    'ui/menu.ts',
    'ui/clipboard.ts',
    'ui/meter-card.ts',
    'ui/node-graph.ts',
    'ui/panels.ts',
    'ui/present-view.ts',
    'ui/shadow-host.ts',
    'ui/side-button.ts',
    'ui/toast.ts',
    'ui/workspace-host.ts',
    'ui/workspace-tabs.ts',
  ];
  const DYNAMIC_STYLE_PROPS = new Set([
    'display', 'width', 'height', 'left', 'top', 'right', 'bottom',
    'transform', 'opacity', 'zIndex', 'visibility', 'maxHeight', 'scrollTop',
    // GUARD(test: extension/test/ui-styles.test.ts::migrated surfaces style through classes, not one property at a time): shapes could not be themed at all
    'fill', 'stroke',
  ]);
  // GUARD(test: extension/test/ui-styles.test.ts::migrated surfaces style through classes, not one property at a time): our class would override the style of the host page
  const INLINE_STYLE_EXEMPT = [
    /canvasHost\.style\.position = canvasHost\.style\.position \|\|/,
    /if \(!view\.body\.style\.flex\) view\.body\.style\.flex/,
  ];

  it('migrated surfaces style through classes, not one property at a time', () => {
    const offenders: string[] = [];
    for (const file of BUTTON_MIGRATED) {
      const source = fs.readFileSync(path.join(EXT_ROOT, file), 'utf8');
      source.split('\n').forEach((line, i) => {
        if (line.trim().startsWith('*') || line.trim().startsWith('//')) return;
        if (INLINE_STYLE_EXEMPT.some((re) => re.test(line))) return;
        for (const m of line.matchAll(/\.style\.([a-zA-Z]+)\s*=/g)) {
          const prop = m[1]!;
          if (prop === 'cssText' || DYNAMIC_STYLE_PROPS.has(prop)) continue;
          offenders.push(`${file}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('a FILL token is never used as a foreground', () => {
    const FILL_ONLY = [
      'brand', 'brand-deep', 'brand-active', 'error', 'success', 'success-2',
      'warning', 'info', 'surface', 'surface-alt', 'bg', 'code-bg',
    ];
    const TEXT_SINKS = /\b(\w*[Tt]ext\w*)\.style\.fill\s*=|\.style\.color\s*=/;
    const offenders: string[] = [];

    for (const file of BUTTON_MIGRATED) {
      const src = fs.readFileSync(path.join(EXT_ROOT, file), 'utf8');
      const lines = src.split('\n');
      lines.forEach((line, i) => {
        if (line.trim().startsWith('*') || line.trim().startsWith('//')) return;
        if (!TEXT_SINKS.test(line)) return;
        const expr = lines.slice(i, i + 4).join(' ');
        for (const m of expr.matchAll(/var\(--sfdt-color-([a-z0-9-]+)\)/g)) {
          if (FILL_ONLY.includes(m[1]!)) {
            offenders.push(`${file}:${i + 1}: reads as text but uses the fill token '${m[1]}'`);
          }
        }
      });
    }
    expect(
      offenders,
      `fill tokens used as foregrounds — use the '-text' / '-strong' alias:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it('the fill-as-foreground guard actually fires (not a vacuous pass)', () => {
    const TEXT_SINKS = /\b(\w*[Tt]ext\w*)\.style\.fill\s*=|\.style\.color\s*=/;
    expect(TEXT_SINKS.test("    text.style.fill = 'var(--sfdt-color-brand-deep)';")).toBe(true);
    expect(TEXT_SINKS.test("    label.style.color = 'var(--sfdt-color-error)';")).toBe(true);
    expect(TEXT_SINKS.test("    rect.style.fill = 'var(--sfdt-color-surface-shade)';")).toBe(false);
    expect(TEXT_SINKS.test("    path.style.fill = fill;")).toBe(false);
  });

  it('every text-entry control carries .sfdt-field or sets its own colour', () => {
    // GUARD(test: extension/test/ui-styles.test.ts::every text-entry control carries .sfdt-field or sets its own colour): checkboxes and buttons would need a text field style
    const UA_DRAWN = /\.type = '(checkbox|radio|file|range|color|button|submit|reset|hidden)'/;
    const COLOURED_CLASSES = new Set<string>();
    for (const rule of SFDT_COMPONENT_CSS.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!/(?:^|[;\s])color:/.test(rule[2]!)) continue;
      for (const sel of rule[1]!.matchAll(/\.(sfdt-[\w-]+)/g)) COLOURED_CLASSES.add(sel[1]!);
    }
    const offenders: string[] = [];

    for (const file of BUTTON_MIGRATED) {
      const src = fs.readFileSync(path.join(EXT_ROOT, file), 'utf8');
      const lines = src.split('\n');
      lines.forEach((line, i) => {
        const m = /const (\w+) = (?:doc|document)\.createElement\('(input|select|textarea)'\)/.exec(line);
        if (!m) return;
        const name = m[1]!;
        const block = lines.slice(i, i + 14).join('\n');
        if (UA_DRAWN.test(block)) return;
        const applied = [
          ...block.matchAll(new RegExp(`\\b${name}\\.(?:className\\s*=\\s*'([^']*)'|classList\\.add\\('([^']*)')`, 'g')),
        ].flatMap((mm) => (mm[1] ?? mm[2] ?? '').split(/\s+/));
        const wearsColouredClass = applied.some((c) => c && COLOURED_CLASSES.has(c));
        const viaConst = new RegExp(`\\b${name}\\.style\\.cssText\\s*=\\s*(\\w+)`).exec(block);
        const constDeclares =
          viaConst !== null &&
          new RegExp(`${viaConst[1]}\\s*=[\\s\\S]{0,600}?[^-\\w]color:`).test(src);
        const setsOwnColour =
          new RegExp(`\\b${name}\\.style\\.color\\s*=`).test(block) ||
          new RegExp(`\\b${name}\\.style\\.cssText[^;]*[^-]color:`).test(block) ||
          constDeclares;
        if (!wearsColouredClass && !setsOwnColour) {
          offenders.push(`${file}:${i + 1}: ${name} (<${m[2]}>)`);
        }
      });
    }

    expect(
      offenders,
      `form controls that will render dark-on-dark — give them '.sfdt-field':\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it('the bare-control guard actually fires (not a vacuous pass)', () => {
    const bare = "const x = doc.createElement('input');\nx.type = 'text';";
    const dressed = "const x = doc.createElement('input');\nx.className = 'sfdt-field';";
    const uaDrawn = "const x = doc.createElement('input');\nx.type = 'checkbox';";
    const wears = (b: string) => /\bx\.(?:className\s*=\s*'[^']*sfdt-field|classList\.add\('sfdt-field)/.test(b);
    expect(wears("const x = doc.createElement('input');\nx.className = 'sfdt-canvas-search-bar-input';")).toBe(false);
    const ua = (b: string) => /\.type = '(checkbox|radio|file|range|color)'/.test(b);
    expect(wears(bare) || ua(bare)).toBe(false);
    expect(wears(dressed)).toBe(true);
    expect(ua(uaDrawn)).toBe(true);
    expect(/[^-]color:/.test('border-color: red;')).toBe(false);
    expect(/[^-]color:/.test('padding: 0; color: red;')).toBe(true);
  });

  it('never assigns className twice to the same element', () => {
    const offenders: string[] = [];
    for (const file of BUTTON_MIGRATED) {
      const lines = fs.readFileSync(path.join(EXT_ROOT, file), 'utf8').split('\n');
      lines.forEach((line, i) => {
        const a = /^\s*(\w+)\.className = /.exec(line);
        const b = /^\s*(\w+)\.className = /.exec(lines[i + 1] ?? '');
        if (a && b && a[1] === b[1]) {
          offenders.push(`${file}:${i + 2}: ${b[1]} — the assignment above it is dead`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('the double-className guard actually fires (not a vacuous pass)', () => {
    const doubled = ["  x.className = 'a';", "  x.className = 'b';"];
    const a = /^\s*(\w+)\.className = /.exec(doubled[0]!);
    const b = /^\s*(\w+)\.className = /.exec(doubled[1]!);
    expect(a?.[1] === b?.[1]).toBe(true);
    const other = /^\s*(\w+)\.className = /.exec("  y.className = 'b';");
    expect(a?.[1] === other?.[1]).toBe(false);
  });

  it('the inline-style guard actually fires (not a vacuous pass)', () => {
    const flag = (line: string): boolean => {
      for (const m of line.matchAll(/\.style\.([a-zA-Z]+)\s*=/g)) {
        const prop = m[1]!;
        if (prop === 'cssText' || DYNAMIC_STYLE_PROPS.has(prop)) continue;
        return true;
      }
      return false;
    };
    expect(flag("el.style.padding = '8px';")).toBe(true);
    expect(flag("el.style.color = 'var(--sfdt-color-error-text)';")).toBe(true);
    expect(flag("el.style.borderRadius = '4px';")).toBe(true);
    expect(flag("el.style.display = 'none';")).toBe(false);
    expect(flag("fill.style.width = `${pct}%`;")).toBe(false);
    expect(flag("path.style.fill = token;")).toBe(false);
  });

  const handRolledButton = (css: string): boolean =>
    /padding:/.test(css) && /border-radius:/.test(css) && /cursor:\s*pointer/.test(css);

  it('migrated surfaces build buttons with the factory, not a cssText string', () => {
    const offenders: string[] = [];
    for (const file of BUTTON_MIGRATED) {
      const source = fs.readFileSync(path.join(EXT_ROOT, file), 'utf8');
      source.split('\n').forEach((line, i) => {
        if (handRolledButton(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('the hand-rolled-button guard actually fires (not a vacuous pass)', () => {
    expect(handRolledButton(
      "runBtn.style.cssText = 'padding: 6px 14px; background: var(--sfdt-color-brand); " +
      "border: 0; border-radius: 4px; cursor: pointer; font-size: 13px;';",
    )).toBe(true);
    expect(handRolledButton(
      "'padding: 8px 10px; cursor: pointer; border-bottom: 1px solid var(--sfdt-color-bg);'",
    )).toBe(false);
    expect(handRolledButton("'border: 0; background: none; padding: 0; cursor: pointer;'")).toBe(false);
  });

  it('the restatement guard actually fires on a restatement', () => {
    const restated = `
  button {
    padding: 6px 14px;
    border-radius: 3px;
    background: var(--sfdt-color-surface);
  }`;
    expect(/(^|\n)\s*button\s*\{[^}]*\bborder-radius:[^}]*\bbackground:/.test(restated)).toBe(true);
    const layoutOnly = '\n  button { padding: 6px 14px; }';
    expect(/(^|\n)\s*button\s*\{[^}]*\bborder-radius:[^}]*\bbackground:/.test(layoutOnly)).toBe(
      false,
    );
  });
});
