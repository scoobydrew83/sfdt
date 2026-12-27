import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SFDT_COMPONENT_CSS } from '../lib/ui-styles.js';
import {
  carriesAnError,
  dynamicParts,
  errorBoundNames,
  identifiersIn,
  readExpression,
  rendersAnErrorValue,
} from './error-source-scan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
// GUARD(test: extension/test/error-render-newlines.test.ts::reaches a NESTED file, which is where the surfaces with their own sheets live): files outside features and ui would not be checked
const SCANNED_DIRS = ['features', 'ui', 'entrypoints', 'lib'];

// GUARD(test: extension/test/error-render-newlines.test.ts::every element assigned an error message declares a white-space rule): a wrapped assignment would be read only to its first line
const TEXT_CONTENT_ASSIGN = /(\w+)\.textContent\s*=\s*/g;
const HAS_WHITE_SPACE = /white-space:\s*(?:pre|pre-line|pre-wrap)\b/;

interface Exemption {
  file: string;
  name: string;
  expression: string;
  because: string;
}

const EXEMPT: Exemption[] = [
  {
    file: 'ui/panels.ts',
    name: 'el',
    expression: 'message',
    because:
      "loadingPanel()'s `el.textContent = message` — a caller-supplied 'Loading …' line, never a " +
      'thrown error; the error builder in the same file emits its parts as separate nodes and ' +
      'assigns no textContent at all. This entry only became necessary when that builder stopped ' +
      "reusing the name `el`: until then loadingPanel passed on the error panel's class, which is " +
      'the same-name blind spot the guard warns about two comments up.',
  },
];

function isExempt(
  exempt: readonly Exemption[],
  relFile: string,
  name: string,
  expression: string,
): boolean {
  return exempt.some(
    (e) => e.file === relFile && e.name === name && expression.trim() === e.expression,
  );
}

const escapeForRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every `.ts` file under the scanned directories, RECURSIVELY.
 *
 * This was `readdirSync` over each directory's own entries with no descent, so
 * the guard read only the files sitting at the top of `features/` and `ui/`.
 * Both of those happen to be flat, which is why it went six rounds looking
 * correct — but every full-page surface is a subdirectory, so widening
 * SCANNED_DIRS to `entrypoints` alone reported nothing at all. The two holes
 * concealed each other exactly.
 *
 * The sibling guards both walk recursively; this is the same walk they use.
 */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (abs: string): void => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      const p = path.join(abs, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.ts')) out.push(p);
    }
  };
  for (const dir of SCANNED_DIRS) walk(path.join(ROOT, dir));
  return out;
}

function cssTextFor(source: string, name: string): string | null {
  const pattern = new RegExp(`\\b${name}\\.style\\.cssText\\s*=\\s*([\\s\\S]*?);\\n`, 'g');
  let found: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(source)) !== null) found = (found ?? '') + m[1];
  return found;
}

function setsWhiteSpaceDirectly(source: string, name: string): boolean {
  return new RegExp(`\\b${name}\\.style\\.whiteSpace\\s*=`).test(source);
}

// GUARD(test: extension/test/error-render-newlines.test.ts::every exemption would actually be flagged without it): a class would count after its white-space rule is deleted
function whiteSpaceClasses(css: string, selector: RegExp): Set<string> {
  const out = new Set<string>();
  for (const rule of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!HAS_WHITE_SPACE.test(rule[2]!)) continue;
    for (const sel of rule[1]!.matchAll(selector)) out.add(sel[1]!);
  }
  return out;
}

const WHITE_SPACE_CLASSES: ReadonlySet<string> = whiteSpaceClasses(
  SFDT_COMPONENT_CSS,
  /\.(sfdt-[\w-]+)/g,
);

// GUARD(test: extension/test/error-render-newlines.test.ts::every element assigned an error message declares a white-space rule): pages with their own sheet could never pass
function ownWhiteSpaceClasses(source: string): Set<string> {
  return whiteSpaceClasses(source, /\.([A-Za-z_-][\w-]*)/g);
}

// GUARD(test: extension/test/error-render-newlines.test.ts::sees through the shared panel builders, but not through any call): elements made by the shared panel builders would be reported
const PANEL_BUILDERS =
  /\b(?:build)?(?:renderSfError|errorPanel|loadingPanel|emptyPanel|ErrorPanel|LoadingPanel|EmptyPanel)\s*\(/;

function fromPanelBuilder(source: string, name: string): boolean {
  const pattern = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*[^;]*`, 'g');
  for (const m of source.matchAll(pattern)) {
    if (PANEL_BUILDERS.test(m[0])) return true;
  }
  return false;
}

function setsWhiteSpaceByClass(source: string, name: string): boolean {
  // GUARD(test: extension/test/error-render-newlines.test.ts::every element assigned an error message declares a white-space rule): only the first class of an element would be read
  const pattern = new RegExp(
    `\\b${name}\\.(?:className\\s*=\\s*('[^']*')|classList\\.add\\(([^)]*)\\))`,
    'g',
  );
  const own = ownWhiteSpaceClasses(source);
  for (const m of source.matchAll(pattern)) {
    const args = m[1] ?? m[2] ?? '';
    for (const quoted of args.matchAll(/'([^']*)'/g)) {
      for (const cls of quoted[1]!.trim().split(/\s+/)) {
        if (WHITE_SPACE_CLASSES.has(cls) || own.has(cls)) return true;
      }
    }
  }
  return false;
}

/**
 * Every site the guard would report, given a candidate exemption list.
 *
 * Parameterised on the list rather than closing over `EXEMPT` so that the bite
 * check below can run the REAL scan with one entry removed. That is the only
 * way to ask the question an exemption actually claims — "this site would be
 * reported without me" — and asking anything weaker is what let a decorative
 * entry through review; see the test itself.
 */
function offendingSites(exempt: readonly Exemption[]): string[] {
  return sourceFiles().flatMap((file) =>
    offendingSitesIn(path.relative(ROOT, file), readFileSync(file, 'utf8'), exempt),
  );
}

/**
 * The same scan, on one source string.
 *
 * Split out so the guard's own wiring is reachable from a test. A rule that can
 * only be exercised by whatever happens to be in the tree is a rule whose
 * changes cannot be mutation-proved — and every widening in this guard's
 * history has been argued for rather than demonstrated.
 */
function offendingSitesIn(rel: string, source: string, exempt: readonly Exemption[]): string[] {
  const offenders: string[] = [];

  // GUARD(test: extension/test/error-render-newlines.test.ts::every element assigned an error message declares a white-space rule): assignments inside strings and comments would be scanned
  const code = dynamicParts(source);
  // GUARD(test: extension/test/error-render-newlines.test.ts::knows an error by its BINDING here too, not only by its spelling): errors under unusual names would be missed
  const { holdsError } = errorBoundNames(source);

  for (const match of code.matchAll(TEXT_CONTENT_ASSIGN)) {
    const expression = readExpression(code, match.index + match[0].length);
    if (!carriesAnError(expression, holdsError)) continue;

    const name = match[1]!;
    const line = code.slice(0, match.index).split('\n').length;
    if (isExempt(exempt, rel, name, expression)) continue;
    if (setsWhiteSpaceDirectly(source, name)) continue;
    if (setsWhiteSpaceByClass(source, name)) continue;
    if (fromPanelBuilder(source, name)) continue;

    // GUARD(test: extension/test/error-render-newlines.test.ts::every exemption would actually be flagged without it): an element without cssText would pass unchecked
    const css = cssTextFor(source, name);
    if (css !== null && HAS_WHITE_SPACE.test(css)) continue;

    offenders.push(`${rel}:${line} (${name})`);
  }
  return offenders;
}

describe('a rendered Salesforce error keeps its newlines', () => {
  it('every element assigned an error message declares a white-space rule', () => {
    const offenders = offendingSites(EXEMPT);

    expect(
      offenders,
      `elements that render a Salesforce error but would collapse its guidance line:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it('holds the showError() funnels the org error actually flows through', () => {
    for (const rel of [
      'features/soql-runner.ts',
      'features/rest-explore.ts',
      'features/soap-explore.ts',
    ]) {
      const source = readFileSync(path.join(ROOT, rel), 'utf8');
      const fills = /setSfError\(errorPanel, message/.test(source);
      expect(source, `${rel}: the org error must still reach a shared panel`).toMatch(
        /errorPanel\.textContent\s*=\s*message|setSfError\(errorPanel, message/,
      );
      const css = cssTextFor(source, 'errorPanel');
      const covered =
        fills ||
        (css !== null && HAS_WHITE_SPACE.test(css)) ||
        setsWhiteSpaceDirectly(source, 'errorPanel') ||
        setsWhiteSpaceByClass(source, 'errorPanel') ||
        fromPanelBuilder(source, 'errorPanel');
      expect(covered, rel).toBe(true);
    }
  });

  it('holds the health-check modal, however it declares the rule', () => {
    const source = readFileSync(path.join(ROOT, 'ui', 'health-modal.ts'), 'utf8');
    const css = cssTextFor(source, 'msg');
    const covered =
      (css !== null && HAS_WHITE_SPACE.test(css)) ||
      setsWhiteSpaceDirectly(source, 'msg') ||
      setsWhiteSpaceByClass(source, 'msg');
    expect(covered).toBe(true);
  });

  it('every exemption still matches real source', () => {
    for (const entry of EXEMPT) {
      const abs = path.join(ROOT, entry.file);
      const source = readFileSync(abs, 'utf8');
      expect(
        new RegExp(`\\b${entry.name}\\.textContent\\s*=\\s*${entry.expression}\\s*;`).test(source),
        `stale exemption: ${entry.file} no longer assigns ${entry.name}.textContent = ${entry.expression}`,
      ).toBe(true);
      expect(entry.because.length, `${entry.file} exemption needs a reason`).toBeGreaterThan(40);
    }
  });

  it('every exemption would actually be flagged without it', () => {
    for (const entry of EXEMPT) {
      const without = offendingSites(EXEMPT.filter((e) => e !== entry));
      const site = new RegExp(
        `^${escapeForRegExp(entry.file)}:\\d+ \\(${escapeForRegExp(entry.name)}\\)$`,
      );
      expect(
        without.filter((s) => site.test(s)),
        `${entry.file} (${entry.name} = ${entry.expression}) is exempted from a check that ` +
          'would not report it anyway — that is a hole, not an exemption. Delete the entry.\n' +
          `Sites reported with the entry removed:\n${without.join('\n') || '(none)'}`,
      ).not.toEqual([]);
    }
  });

  it('knows an error by its BINDING here too, not only by its spelling', () => {
    const source = [
      "const pane = doc.createElement('div');",
      'try {',
      '  refresh();',
      '} catch (glitch) {',
      '  pane.textContent = String(glitch);',
      '}',
      '',
    ].join('\n');
    expect(offendingSitesIn('features/probe.ts', source, [])).toEqual([
      'features/probe.ts:5 (pane)',
    ]);
    expect(rendersAnErrorValue('String(glitch)')).toBe(false);

    const styled = source.replace(
      "const pane = doc.createElement('div');",
      "const pane = doc.createElement('div');\npane.className = 'sfdt-console';",
    );
    expect(offendingSitesIn('features/probe.ts', styled, [])).toEqual([]);
  });

  it('knows the name a for-of head binds, which has no `=` in it', () => {
    const source = [
      "const pane = doc.createElement('div');",
      'try {',
      '  refresh();',
      '} catch (zq) {',
      "  for (const zline of String(zq).split('\\n')) {",
      '    pane.textContent = zline;',
      '  }',
      '}',
      '',
    ].join('\n');
    expect(offendingSitesIn('features/probe.ts', source, [])).toEqual([
      'features/probe.ts:6 (pane)',
    ]);
    expect(rendersAnErrorValue('zline')).toBe(false);

    expect(
      offendingSitesIn(
        'features/probe.ts',
        source.replace(
          "const pane = doc.createElement('div');",
          "const pane = doc.createElement('div');\npane.className = 'sfdt-console';",
        ),
        [],
      ),
    ).toEqual([]);

    expect(
      offendingSitesIn(
        'features/probe.ts',
        [
          "const pane = doc.createElement('div');",
          'for (const zrow of zqRows) {',
          '  pane.textContent = zrow;',
          '}',
          '',
        ].join('\n'),
        [],
      ),
    ).toEqual([]);
  });

  it('the struct-field funnel is open, and that is a MEASURED decision', () => {
    const source = [
      'function build() {',
      '  try {',
      '    go();',
      '  } catch (err) {',
      '    return { summary: `Could not run: ${err instanceof Error ? err.message : String(err)}` };',
      '  }',
      '}',
      'function render(check: { summary: string }) {',
      "  const summaryEl = doc.createElement('span');",
      "  summaryEl.className = 'sfdt-quiet';",
      '  summaryEl.textContent = check.summary;',
      '}',
      '',
    ].join('\n');
    expect(offendingSitesIn('features/probe.ts', source, [])).toEqual([]);
    const bound = source.replace('check.summary', 'err');
    expect(offendingSitesIn('features/probe.ts', bound, [])).toEqual([
      'features/probe.ts:11 (summaryEl)',
    ]);
  });

  it('the exemption bite check rejects a decorative entry', () => {
    const decorative: Exemption = {
      file: 'ui/toast.ts',
      name: 'toast',
      expression: 'message',
      because:
        'decorative entry, kept here as a FIXTURE for the bite check above — it is not in ' +
        'EXEMPT and must never be, because the guard does not report this site.',
    };
    const toast = readFileSync(path.join(ROOT, decorative.file), 'utf8');
    const code = dynamicParts(toast);
    expect(
      [...code.matchAll(TEXT_CONTENT_ASSIGN)].some(
        (m) =>
          m[1] === decorative.name &&
          readExpression(code, m.index + m[0].length).trim() === decorative.expression,
      ),
    ).toBe(true);
    expect(rendersAnErrorValue(decorative.expression)).toBe(true);
    const site = new RegExp(
      `^${escapeForRegExp(decorative.file)}:\\d+ \\(${escapeForRegExp(decorative.name)}\\)$`,
    );
    expect(offendingSites([]).filter((s) => site.test(s))).toEqual([]);
  });

  it('the shared toast preserves them', () => {
    const toast = readFileSync(path.join(ROOT, 'ui', 'toast.ts'), 'utf8');
    expect(toast).toMatch(HAS_WHITE_SPACE);
  });

  it('the guard actually detects a missing rule', () => {
    const source = [
      "const p = doc.createElement('div');",
      "p.style.cssText = 'padding: 8px;';",
      'p.textContent = err instanceof Error ? err.message : String(err);',
      '',
    ].join('\n');
    const css = cssTextFor(source, 'p');
    expect(css).not.toBeNull();
    expect(HAS_WHITE_SPACE.test(css!)).toBe(false);

    const fixed = source.replace("'padding: 8px;'", "'padding: 8px; white-space: pre-line;'");
    expect(HAS_WHITE_SPACE.test(cssTextFor(fixed, 'p')!)).toBe(true);
  });

  it('sees through the shared panel builders, but not through any call', () => {
    expect(fromPanelBuilder('const p = errorPanel(msg, doc);\n', 'p')).toBe(true);
    expect(fromPanelBuilder('const p = renderSfError(err, { doc });\n', 'p')).toBe(true);
    expect(fromPanelBuilder('const p = loadingPanel();\n', 'p')).toBe(true);
    expect(fromPanelBuilder("const p = doc.createElement('div');\n", 'p')).toBe(false);
    expect(fromPanelBuilder('const p = renderSomething();\n', 'p')).toBe(false);
    expect(fromPanelBuilder('const q = errorPanel(msg);\n', 'p')).toBe(false);
  });

  it('accepts a shared class only while its rule actually declares the property', () => {
    expect(WHITE_SPACE_CLASSES.has('sfdt-console')).toBe(true);
    expect(WHITE_SPACE_CLASSES.has('sfdt-card')).toBe(false);
    expect(WHITE_SPACE_CLASSES.has('sfdt-btn')).toBe(false);

    const src = "p.className = 'sfdt-console sfdt-error';\np.textContent = err.message;\n";
    expect(setsWhiteSpaceByClass(src, 'p')).toBe(true);
    expect(setsWhiteSpaceByClass("p.className = 'sfdt-card';\n", 'p')).toBe(false);
    expect(setsWhiteSpaceByClass("q.className = 'sfdt-console';\n", 'p')).toBe(false);
    expect(setsWhiteSpaceByClass("p.classList.add('sfdt-my-thing', 'sfdt-msg');\n", 'p')).toBe(
      true,
    );
    expect(setsWhiteSpaceByClass("p.classList.add('sfdt-my-thing', 'sfdt-card');\n", 'p')).toBe(
      false,
    );
  });

  it('reaches a NESTED file, which is where the surfaces with their own sheets live', () => {
    const scanned = sourceFiles().map((f) => path.relative(ROOT, f));
    expect(scanned).toContain(path.join('entrypoints', 'options', 'main.ts'));
    expect(scanned).toContain(path.join('lib', 'salesforce-api.ts'));
    expect(readdirSync(path.join(ROOT, 'entrypoints')).includes('options')).toBe(true);
    expect(readdirSync(path.join(ROOT, 'entrypoints')).includes('main.ts')).toBe(false);
  });

  it("accepts a white-space rule from the file's OWN sheet, and still requires the class", () => {
    const sheet = (rule: string): string =>
      `const STYLES = \`\n  .status { padding: 2px;${rule} }\n\`;\n`;
    const site = "s.className = 'status show error';\ns.textContent = err.message;\n";

    expect(setsWhiteSpaceByClass(sheet(' white-space: pre-line;') + site, 's')).toBe(true);
    expect(setsWhiteSpaceByClass(sheet('') + site, 's')).toBe(false);
    expect(
      setsWhiteSpaceByClass(
        sheet(' white-space: pre-line;') + "s.className = 'other';\ns.textContent = err.message;\n",
        's',
      ),
    ).toBe(false);
    expect(setsWhiteSpaceByClass(sheet(' white-space: pre-line;') + site, 'q')).toBe(false);
  });

  it('ignores fixed copy, and is not fooled by an interpolating template', () => {
    const suppressed = /=\s*['"`][^'"`]*['"`]\s*;?\s*$/;

    for (const copy of [
      "toast.textContent = 'Could not copy to clipboard';",
      'status.textContent = "Navigation failed";',
      'pane.textContent = `Loading log…`;',
    ]) {
      expect(rendersAnErrorValue(copy.split('=').slice(1).join('=')), copy).toBe(false);
    }

    for (const live of [
      'p.textContent = err.message;',
      'p.textContent = `Could not save: ${err instanceof Error ? err.message : String(err)}`;',
      'p.textContent = `${err}`;',
      'p.textContent = `${String(err)} — settings not saved`;',
      'p.textContent = `Failed to load limits: ${message}`;',
    ]) {
      expect(rendersAnErrorValue(live.split('=').slice(1).join('=')), live).toBe(true);
    }

    // …and the four interpolated ones are exactly what the old suppressor
    // called fixed copy. This is the assertion that keeps it from coming back.
    for (const live of [
      'p.textContent = `Could not save: ${err instanceof Error ? err.message : String(err)}`;',
      'p.textContent = `${err}`;',
      'p.textContent = `${String(err)} — settings not saved`;',
      'p.textContent = `Failed to load limits: ${message}`;',
    ]) {
      expect(suppressed.test(live), `${live} — the shape LITERAL_ONLY got wrong`).toBe(true);
    }
  });

  it('drops the prose inside a string but keeps what it interpolates', () => {
    // `dynamicParts()` is what makes the check above structural rather than a
    // pattern that has to guess where a literal ends.
    // Length- and newline-preserving, so it can be run over a whole file
    // without moving a single offset — assert on what SURVIVES, not on shape.
    expect(identifiersIn(dynamicParts("'nothing here'"))).toEqual([]);
    expect(identifiersIn(dynamicParts('`plain words only`'))).toEqual([]);
    expect(dynamicParts("'abcd'")).toHaveLength(6);
    expect(dynamicParts('`a ${err.message} b`')).toContain('err.message');
    // A `X = …` written inside a string literal is not a binding — the Python
    // code template in features/soql-runner.ts contains `query = """`.
    expect(identifiersIn(dynamicParts('const py = `\\nquery = """\\n`;'))).toEqual(['const', 'py']);
    expect(
      rendersAnErrorValue(
        '`... and ${rows.length - 1000} more rows (errors will still download completely) ...`',
      ),
    ).toBe(false);
    expect(rendersAnErrorValue("'Error'")).toBe(false);
  });

  it('distinguishes an error VALUE from an error COUNT', () => {
    expect(rendersAnErrorValue('`${result.errors.length} flows could not be loaded.`')).toBe(false);
    expect(rendersAnErrorValue('`Failed to load objects — ${global.error}`')).toBe(true);
    expect(rendersAnErrorValue('err instanceof Error ? err.message : String(err)')).toBe(true);
  });
});
