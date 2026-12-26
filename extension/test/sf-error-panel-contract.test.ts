import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SFDT_COMPONENT_CSS } from '../lib/ui-styles.js';
import {
  carriesAnError,
  dynamicParts,
  errorBoundNames,
  flattensAnError,
  identifiersIn,
  readExpression,
  withoutComments,
} from './error-source-scan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const SCANNED_DIRS = ['features', 'ui', 'entrypoints', 'lib'];

const DEFINING_ARTIFACTS: { file: string; because: string }[] = [
  {
    file: 'ui/panels.ts',
    because: 'the implementation — this is the one place allowed to build the block',
  },
];

const CONSOLE_CLASS = 'sfdt-console';
const ERROR_CLASS = 'sfdt-error';

/**
 * The `.sfdt-*` names an expression mentions.
 *
 * Scanning the whole expression rather than parsing out its string literals is
 * deliberate: it costs nothing in precision (this only ever runs on the
 * right-hand side of a class application, where an `sfdt-` token is a class by
 * definition) and it survives, for free, every form the first version of this
 * file was blind to — template-literal interpolation, ternaries, `+=`
 * concatenation, an inline array, and a spread.
 */
function sfdtTokens(expression: string): string[] {
  return [...expression.matchAll(/\bsfdt-[\w-]+/g)].map((m) => m[0]);
}

/**
 * `const X = 'sfdt-console'` / `const X = ['sfdt-console', 'sfdt-error']`, and
 * the `let`/`var` forms.
 *
 * Without this, hoisting the class names into a variable — the tidiest-looking
 * way to write a hand-roll, and what `ui/panels.ts` itself does — hides it.
 *
 * `let`/`var` are included because the accumulator shape is the natural one for
 * a conditional panel and would otherwise walk straight through:
 *
 *     let cls = 'sfdt-console';
 *     if (failed) cls += ' sfdt-error';
 *     pane.className = cls;
 *
 * (`error-render-newlines.test.ts` happens to catch that today, but only
 * because its class recognizer needs a quoted literal on the element itself —
 * one refactor from not catching it.)
 *
 * A reassigned variable therefore accumulates the UNION of everything ever
 * assigned to it, which is the conservative reading and the one that matches
 * how these guards treat element identifiers.
 */
function constClassTokens(source: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const declaration = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=/g;
  for (const m of source.matchAll(declaration)) {
    const tokens = sfdtTokens(readExpression(source, m.index! + m[0].length));
    if (tokens.length > 0) push(out, m[1]!, tokens);
  }
  // GUARD(test: extension/test/sf-error-panel-contract.test.ts::survives every class-application form the codebase uses): classes added to a constant later would be missed
  const reassignment = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\+?=(?!=)/g;
  for (const m of source.matchAll(reassignment)) {
    if (!out.has(m[1]!)) continue;
    const tokens = sfdtTokens(readExpression(source, m.index! + m[0].length));
    if (tokens.length > 0) push(out, m[1]!, tokens);
  }
  return out;
}

function push(map: Map<string, string[]>, key: string, tokens: string[]): void {
  map.set(key, [...(map.get(key) ?? []), ...tokens]);
}

const APPLICATION =
  /\b([A-Za-z_$][\w$]*)\s*\.\s*(?:className\s*\+?=|classList\s*\.\s*(?:add|toggle|replace)\s*\(|setAttribute\s*\(\s*['"]class['"]\s*,)/g;

// GUARD(test: extension/test/sf-error-panel-contract.test.ts::survives every class-application form the codebase uses): classes set through Object.assign would be missed
const OBJECT_ASSIGN = /\bObject\.assign\(\s*([A-Za-z_$][\w$]*)\s*,/g;

/**
 * Every class each element identifier accumulates anywhere in the file.
 *
 * Two limits worth naming here rather than discovering later:
 *
 * - **Identifiers, not elements.** The same name used for two different
 *   elements in one file merges into one entry. The tree has no such case
 *   today; if one appears, the failure is a prompt to rename or to route
 *   through the helper, not a reason to loosen the rule.
 *   `error-render-newlines.test.ts` has always had the same file-scoped-name
 *   model.
 * - **Left open, consciously:** an element reached other than through a plain
 *   identifier (`panels[i].className`, `(cond ? a : b).className`), an alias
 *   (`const a = el`, then splitting the two classes between `a` and `el`), and
 *   a class name computed at runtime (`'sfdt-' + kind`). Each is a deliberate
 *   evasion rather than ordinary authoring. This guard is not trying to defeat
 *   an adversary — it is trying to survive the next person writing a panel in a
 *   hurry, which is who wrote the sixteen.
 */
export function classesByElement(rawSource: string): Map<string, Set<string>> {
  // GUARD(test: extension/test/sf-error-panel-contract.test.ts::does not read a commented-out hand-roll as a live one): a commented-out panel would read as a live one
  const source = withoutComments(rawSource);
  const consts = constClassTokens(source);
  const out = new Map<string, Set<string>>();

  const record = (name: string, expression: string): void => {
    const tokens = sfdtTokens(expression);
    // GUARD(test: extension/test/sf-error-panel-contract.test.ts::survives every class-application form the codebase uses): classes applied through a constant would be missed
    for (const id of expression.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
      const resolved = consts.get(id[1]!);
      if (resolved) tokens.push(...resolved);
    }
    if (tokens.length === 0) return;
    const set = out.get(name) ?? new Set<string>();
    for (const t of tokens) set.add(t);
    out.set(name, set);
  };

  for (const m of source.matchAll(APPLICATION)) {
    record(m[1]!, readExpression(source, m.index! + m[0].length));
  }
  for (const m of source.matchAll(OBJECT_ASSIGN)) {
    record(m[1]!, readExpression(source, m.index! + m[0].length));
  }
  return out;
}

/** Rule 1: does any single element end up wearing both panel classes? */
export function buildsSfErrorPanel(source: string): boolean {
  for (const classes of classesByElement(source).values()) {
    if (classes.has(CONSOLE_CLASS) && classes.has(ERROR_CLASS)) return true;
  }
  return false;
}

// GUARD(test: extension/test/sf-error-panel-contract.test.ts::rule 2 reads the whole expression, not the first line): a wrapped assignment would be read only to its first line
const TEXT_CONTENT_ASSIGN = /\b([A-Za-z_$][\w$]*)\s*\.\s*textContent\s*=\s*/g;

/** Rule 2: console panes handed a caught error's text directly. */
export function rendersErrorIntoConsole(source: string): string[] {
  const consoles = new Set(
    [...classesByElement(source)]
      .filter(([, classes]) => classes.has(CONSOLE_CLASS))
      .map(([name]) => name),
  );
  const { holdsError } = errorBoundNames(source);
  // GUARD(test: extension/test/sf-error-panel-contract.test.ts::ignores an assignment written inside a string literal): an assignment inside a string literal would be reported
  const code = dynamicParts(source);
  const out: string[] = [];
  for (const m of code.matchAll(TEXT_CONTENT_ASSIGN)) {
    const name = m[1]!;
    if (!consoles.has(name)) continue;
    if (!carriesAnError(readExpression(code, m.index! + m[0].length), holdsError)) continue;
    out.push(name);
  }
  return out;
}

const SHARED_RENDERERS = ['renderSfError', 'setSfError'] as const;

/**
 * The functions in this file that a stringified error must not reach: the two
 * shared renderers, plus the local funnels that forward to them.
 *
 * A funnel is identified as "declared with an `unknown` parameter, in a file
 * that imports a shared renderer". That is an approximation of "forwards its
 * argument to the renderer" — but a deliberate one, and it is the exact set
 * this PR widened. Reading each function body to prove the forwarding would
 * buy precision the tree cannot currently use, and the approximation only ever
 * over-includes, which shows up as a failure to look at rather than a hole.
 *
 * It also scopes the rule correctly: `features/flow-health-check.ts` calls a
 * `showError(message: string)` on the health MODAL, which is a different
 * surface with a different contract (`.sfdt-msg`, migrated in #308). Typed
 * `string`, so it is not a sink here — deliberately out of scope rather than
 * overlooked.
 */
export function errorSinks(source: string): string[] {
  const sinks = new Set<string>();
  const importsRenderer = SHARED_RENDERERS.some((n) =>
    new RegExp(`import \\{[^}]*\\b${n}\\b[^}]*\\} from '.*ui/panels\\.js'`, 's').test(source),
  );
  for (const n of SHARED_RENDERERS) if (source.includes(`${n}(`)) sinks.add(n);
  if (importsRenderer) {
    const declaration =
      /(?:function\s+([A-Za-z_$][\w$]*)\s*\(|const\s+([A-Za-z_$][\w$]*)\s*=\s*\()([^)]*)\)/g;
    for (const m of source.matchAll(declaration)) {
      if (/:\s*unknown\b/.test(m[3]!)) sinks.add((m[1] ?? m[2])!);
    }
  }
  return [...sinks];
}

/**
 * Rule 3: calls to an error sink that pass an already-flattened error.
 *
 * `flattensAnError()` and the binding scan are the SAME ones rule 2 uses, from
 * `./error-source-scan.ts`. Round 3 shipped them as two separate definitions in
 * this one file that disagreed — rule 3's accepted `ex`/`caught`/`reason` and
 * rule 2's did not — and a reviewer walked `catch (ex) { pane.textContent =
 * String(ex); }` between them. Sharing the definition is the fix that closes
 * the generator rather than the instance.
 *
 * Scope, stated so it is not mistaken for more than it is: this catches the
 * flattening written INSIDE the call, or bound to a name this file can follow
 * (a `catch` clause, a `const`/`let`/`var`, an alias of either). It cannot see
 * a helper in another module that returns a string, or a value bound by a
 * function PARAMETER. It is a backstop for the ordinary slip, not a proof.
 *
 * The intermediate-const case IS covered, because that is the ordinary refactor
 * when the expression is needed twice:
 *
 *     const msg = err instanceof Error ? err.message : String(err);
 *     renderSfError(msg);            // ← caught
 */
export function passesStringifiedError(source: string): string[] {
  const { holdsError, flattened } = errorBoundNames(source);
  const code = dynamicParts(source);
  const out: string[] = [];
  for (const sink of errorSinks(source)) {
    const call = new RegExp(`\\b${sink}\\s*\\(`, 'g');
    for (const m of code.matchAll(call)) {
      const args = readExpression(code, m.index! + m[0].length);
      // GUARD(test: extension/test/sf-error-panel-contract.test.ts::nothing hands the renderer an already-stringified error): passing the raw error, the correct call, would be reported
      const viaName = identifiersIn(dynamicParts(args)).some((id) => flattened.has(id));
      if (flattensAnError(args, holdsError) || viaName) {
        out.push(`${sink}(${args.trim().slice(0, 60)})`);
      }
    }
  }
  return out;
}

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (abs: string): void => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      const full = path.join(abs, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) out.push(full);
    }
  };
  for (const dir of SCANNED_DIRS) walk(path.join(ROOT, dir));
  return out;
}

const isDefining = (rel: string): boolean => DEFINING_ARTIFACTS.some((a) => a.file === rel);

function scannedSources(): { rel: string; source: string }[] {
  return sourceFiles()
    .map((abs) => path.relative(ROOT, abs))
    .filter((rel) => !isDefining(rel))
    .map((rel) => ({ rel, source: readFileSync(path.join(ROOT, rel), 'utf8') }));
}

describe('only ui/panels.ts builds the Salesforce error panel', () => {
  it('no feature, entrypoint or lib module hand-rolls the error block', () => {
    const offenders = scannedSources()
      .filter(({ source }) => buildsSfErrorPanel(source))
      .map(({ rel }) => rel);

    expect(
      offenders,
      'these build the Salesforce error panel themselves instead of calling ' +
        `renderSfError()/setSfError() from ui/panels.ts:\n${offenders.join('\n')}\n\n` +
        'If the text is OUR prose rather than an org error, `.sfdt-callout` is the right ' +
        'target — see the comment at `.sfdt-callout` in lib/ui-styles.ts.',
    ).toEqual([]);
  });

  it('no console pane is handed a caught error directly', () => {
    const offenders = scannedSources().flatMap(({ rel, source }) =>
      rendersErrorIntoConsole(source).map((n) => `${rel} (${n})`),
    );

    expect(
      offenders,
      'these assign an error message straight onto a `.sfdt-console` element, so the ' +
        `failure carries no error styling and no role="alert":\n${offenders.join('\n')}\n\n` +
        'Use setSfError(pane, err, { doc }) — and clearSfError(pane) on the success path.',
    ).toEqual([]);
  });

  it('nothing hands the renderer an already-stringified error', () => {
    const offenders = scannedSources().flatMap(({ rel, source }) =>
      passesStringifiedError(source).map((c) => `${rel}: ${c}`),
    );

    expect(
      offenders,
      'these flatten the error before the renderer sees it, so the org’s text and our ' +
        `guidance arrive as one undifferentiated blob:\n${offenders.join('\n')}\n\n` +
        'Pass the error itself. If you want to add a line of your own, that is the ' +
        '`guidance` option — not string concatenation.',
    ).toEqual([]);
  });

  it('rule 3 catches the shape `unknown` cannot', () => {
    const sink = "import { setSfError, renderSfError } from '../ui/panels.js';\n";
    const bad = [
      'renderSfError(err instanceof Error ? err.message : String(err), { doc });',
      'setSfError(pane, err.message, { doc });',
      'function showError(message: unknown) { setSfError(p, message); }\nshowError(err.message);',
      'function showError(message: unknown) { setSfError(p, message); }\nshowError(e instanceof Error ? e.message : String(e));',
      'renderSfError(String(err), { doc });',
      'renderSfError(err.toString(), { doc });',
      'renderSfError(`${err}`, { doc });',
      'renderSfError((err as Error).message, { doc });',
      'renderSfError(err?.message, { doc });',
      'renderSfError(caught.message, { doc });',
      'renderSfError(ex.message, { doc });',
      'try {\n  go();\n} catch (reason) {\n  renderSfError(reason.message, { doc });\n}',
      'const msg = err instanceof Error ? err.message : String(err);\nrenderSfError(msg, { doc });',
      'const text = String(error);\nsetSfError(pane, text, { doc });',
    ];
    for (const src of bad) {
      expect(passesStringifiedError(sink + src), src).not.toEqual([]);
    }

    const good = [
      'renderSfError(err, { doc });',
      'setSfError(pane, err, { doc });',
      "renderSfError(err, { doc, guidance: 'Reload the tab and retry.' });",
      "function showError(message: unknown) { setSfError(p, message); }\nshowError('Enter a query to run.');",
      'function renderError(message: unknown) { renderSfError(message); }\nrenderError(`Bridge: ${response.error}`);',
      'const parentJobId = String(jobId);\nrenderError(r, s, `Unexpected test run id: ${parentJobId}`);',
    ];
    for (const src of good) {
      expect(passesStringifiedError(sink + src), src).toEqual([]);
    }
  });

  it('rule 3 is a backstop, and these are the holes it does not close', () => {
    const sink = "import { renderSfError } from '../ui/panels.js';\n";
    const open = [
      'renderSfError(formatFailure(err), { doc });',
      'function report(text: string) { renderSfError(text); }\nreport(err.message);',
    ];
    for (const src of open) {
      expect(passesStringifiedError(sink + src), src).toEqual([]);
    }
  });

  it('rule 3 finds the funnels this PR widened, and not the health modal', () => {
    for (const [rel, expected] of [
      ['features/soql-runner.ts', 'showError'],
      ['features/soap-explore.ts', 'showError'],
      ['features/rest-explore.ts', 'showError'],
      ['features/bridge-tools.ts', 'renderError'],
      ['features/apex-test-runner.ts', 'renderError'],
      ['features/ai-assistant.ts', 'renderResultError'],
    ] as const) {
      const sinks = errorSinks(readFileSync(path.join(ROOT, rel), 'utf8'));
      expect(sinks, `${rel} must treat ${expected} as an error sink`).toContain(expected);
    }
    expect(
      errorSinks(readFileSync(path.join(ROOT, 'features/flow-health-check.ts'), 'utf8')),
    ).not.toContain('showError');
  });

  it('scans the files it claims to', () => {
    const scanned = new Set(sourceFiles().map((abs) => path.relative(ROOT, abs)));
    for (const rel of [
      'features/soql-runner.ts',
      'features/apex-anonymous.ts',
      'features/org-limits.ts',
      'entrypoints/content.ts',
    ]) {
      expect(scanned.has(rel), `${rel} must be in the scan`).toBe(true);
    }
    expect(scanned.size).toBeGreaterThan(60);
  });

  it('detects the canonical hand-roll', () => {
    expect(buildsSfErrorPanel("panel.classList.add('sfdt-console', 'sfdt-error');")).toBe(true);
    expect(buildsSfErrorPanel("logPane.className = 'sfdt-console sfdt-error';")).toBe(true);
    expect(buildsSfErrorPanel('results.appendChild(renderSfError(err, { doc }));')).toBe(false);
  });

  it('detects a hand-roll SPLIT ACROSS STATEMENTS', () => {
    const split = [
      "const pane = doc.createElement('div');",
      "pane.classList.add('sfdt-console');",
      "if (failed) pane.classList.add('sfdt-error');",
      'pane.textContent = err.message;',
    ].join('\n');
    expect(buildsSfErrorPanel(split)).toBe(true);
  });

  it('survives every class-application form the codebase uses', () => {
    const forms: [string, string][] = [
      ['setAttribute', "p.setAttribute('class', 'sfdt-console sfdt-error');"],
      ['className +=', "p.className = 'sfdt-console';\np.className += ' sfdt-error';"],
      ['template interpolation', "p.className = `sfdt-console ${bad ? 'sfdt-error' : ''}`;"],
      [
        'const array + spread',
        "const C = ['sfdt-console', 'sfdt-error'] as const;\np.classList.add(...C);",
      ],
      [
        'const identifiers',
        "const A = 'sfdt-console';\nconst B = 'sfdt-error';\np.classList.add(A);\np.classList.add(B);",
      ],
      [
        'classList.toggle',
        "p.classList.add('sfdt-console');\np.classList.toggle('sfdt-error', bad);",
      ],
      ['Object.assign', "Object.assign(p, { className: 'sfdt-console sfdt-error' });"],
      [
        'wrapped assignment',
        "p.className =\n  bad\n    ? 'sfdt-console sfdt-error'\n    : 'sfdt-console';",
      ],
      [
        'let accumulator',
        "let cls = 'sfdt-console';\nif (failed) cls += ' sfdt-error';\np.className = cls;",
      ],
      [
        'var accumulator',
        "var cls = 'sfdt-console';\ncls = cls + ' sfdt-error';\np.setAttribute('class', cls);",
      ],
    ];
    for (const [name, src] of forms) {
      expect(buildsSfErrorPanel(src), `${name} must be caught`).toBe(true);
    }
  });

  it('does not read a commented-out hand-roll as a live one', () => {
    expect(buildsSfErrorPanel("// p.classList.add('sfdt-console', 'sfdt-error');")).toBe(false);
    expect(buildsSfErrorPanel('/* p.className = `sfdt-console sfdt-error`; */')).toBe(false);
    expect(
      buildsSfErrorPanel(
        "// p.classList.add('sfdt-console', 'sfdt-error');\np.className = 'sfdt-console sfdt-error';",
      ),
    ).toBe(true);
    expect(buildsSfErrorPanel(readFileSync(path.join(ROOT, 'ui/panels.ts'), 'utf8'))).toBe(true);
  });

  it('does not flag the class pair spread across two different elements', () => {
    const legitimate = [
      "logPane.className = 'sfdt-console';",
      "pill.className = row.ok ? 'sfdt-pill sfdt-success' : 'sfdt-pill sfdt-error';",
    ].join('\n');
    expect(buildsSfErrorPanel(legitimate)).toBe(false);
    expect(
      buildsSfErrorPanel("p.classList.add('sfdt-console');\np.classList.remove('sfdt-error');"),
    ).toBe(false);
  });

  it('rule 2 detects an error rendered into a bare console pane', () => {
    const bare = [
      "logPane.className = 'sfdt-console';",
      'logPane.textContent = err instanceof Error ? err.message : String(err);',
    ].join('\n');
    expect(rendersErrorIntoConsole(bare)).toEqual(['logPane']);

    for (const ident of ['message', 'msg', 'err', 'error', 'errorMsg', 'errors']) {
      const src = ["logPane.className = 'sfdt-console';", `logPane.textContent = ${ident};`].join(
        '\n',
      );
      expect(rendersErrorIntoConsole(src), ident).toEqual(['logPane']);
    }
    expect(
      rendersErrorIntoConsole("p.className = 'sfdt-console';\np.textContent = ErrorMsg;"),
    ).toEqual(['p']);
    expect(
      rendersErrorIntoConsole("p.className = 'sfdt-console';\np.textContent = renderedOutput;"),
    ).toEqual([]);

    expect(
      rendersErrorIntoConsole(
        "logPane.className = 'sfdt-console';\nlogPane.textContent = 'Loading log…';",
      ),
    ).toEqual([]);

    expect(
      rendersErrorIntoConsole(
        "logPane.className = 'sfdt-console';\nsetSfError(logPane, err, { doc });",
      ),
    ).toEqual([]);
    expect(
      rendersErrorIntoConsole("s.className = 'sfdt-muted';\ns.textContent = err.message;"),
    ).toEqual([]);
    expect(
      rendersErrorIntoConsole(
        "p.className = 'sfdt-console';\np.textContent = `${r.errors.length} failed`;",
      ),
    ).toEqual([]);
  });

  it('rule 2 sees an error INTERPOLATED into a template literal', () => {
    const pane = "preview.className = 'sfdt-console';\n";
    for (const assignment of [
      'preview.textContent = `Could not save: ${err instanceof Error ? err.message : String(err)}`;',
      'preview.textContent = `${err}`;',
      'preview.textContent = `${String(err)} — settings not saved`;',
      'const message = err instanceof Error ? err.message : String(err);\npreview.textContent = `${message}`;',
      'preview.textContent = `Failed to load limits: ${message}`;',
    ]) {
      expect(rendersErrorIntoConsole(pane + assignment), assignment).toEqual(['preview']);
    }
  });

  it('rule 2 reads the whole expression, not the first line', () => {
    const pane = "preview.className = 'sfdt-console';\n";
    const wrapped = [
      "preview.textContent =\n  'Could not save the naming pattern for this object type: ' +\n  (err instanceof Error ? err.message : String(err));",
      "preview.textContent = [\n  'Could not save the naming pattern.',\n  err instanceof Error ? err.message : String(err),\n].join('\\n');",
    ];
    for (const assignment of wrapped) {
      expect(rendersErrorIntoConsole(pane + assignment), assignment).toEqual(['preview']);
    }
  });

  it('rule 2 knows an error by its binding, not only by its spelling', () => {
    const pane = "preview.className = 'sfdt-console';\n";

    for (const name of ['e', 'ex', 'caught', 'reason', 'problem', 'thrown', 'oops']) {
      const src = `${pane}try {\n  save();\n} catch (${name}) {\n  preview.textContent = String(${name});\n}`;
      expect(rendersErrorIntoConsole(src), `catch (${name})`).toEqual(['preview']);
    }

    for (const name of ['detail', 'failure', 'text', 'bodyText', 'out']) {
      const src = `${pane}const ${name} = err instanceof Error ? err.message : String(err);\npreview.textContent = ${name};`;
      expect(rendersErrorIntoConsole(src), `const ${name} = …`).toEqual(['preview']);
    }

    expect(
      rendersErrorIntoConsole(
        `${pane}const detail = err.message;\nconst shown = detail;\npreview.textContent = shown;`,
      ),
    ).toEqual(['preview']);

    expect(
      rendersErrorIntoConsole(
        `${pane}let out = 'Save failed. ';\nout += err instanceof Error ? err.message : String(err);\npreview.textContent = out;`,
      ),
    ).toEqual(['preview']);

    for (const name of [
      'errMsg',
      'errMessage',
      'sfError',
      'errorText',
      'errorDetail',
      'err2',
      'error1',
      'msg2',
    ]) {
      const src = `${pane}preview.textContent = ${name};`;
      expect(rendersErrorIntoConsole(src), name).toEqual(['preview']);
    }
  });

  it('rule 2 knows a catch binding in its PROMISE form too', () => {
    const pane = "preview.className = 'sfdt-console';\n";
    for (const [label, handler] of [
      ['.catch((e) => …)', '.catch((e) => {\n  preview.textContent = String(e);\n})'],
      [
        '.catch((reason) => …)',
        '.catch((reason) => {\n  preview.textContent = String(reason);\n})',
      ],
      ['.catch(e => …)', '.catch(e => {\n  preview.textContent = String(e);\n})'],
      ['.catch(async (e) => …)', '.catch(async (e) => {\n  preview.textContent = String(e);\n})'],
      [
        '.catch(function (e) { … })',
        '.catch(function (e) {\n  preview.textContent = String(e);\n})',
      ],
      [
        '.catch((e) => …) with the text interpolated',
        '.catch((e) => {\n  preview.textContent = `Could not refresh: ${String(e)}`;\n})',
      ],
    ] as const) {
      const src = `${pane}void Promise.resolve()${handler};`;
      expect(rendersErrorIntoConsole(src), label).toEqual(['preview']);
    }
  });

  it('rule 3 knows a catch binding in its PROMISE form too', () => {
    const sink = "import { renderSfError } from '../ui/panels.js';\n";
    for (const src of [
      'void go().catch((oops) => {\n  renderSfError(oops.message, { doc });\n});',
      'void go().catch(async (oops) => {\n  renderSfError(String(oops), { doc });\n});',
    ]) {
      expect(passesStringifiedError(sink + src), src).not.toEqual([]);
    }
  });

  it("rules 2 and 3 know a rejected settlement's reason", () => {
    const pane = "sink.className = 'sfdt-console';\n";
    for (const [label, body] of [
      [
        'rejected settlement, String()',
        "const [r] = await Promise.allSettled([go()]);\nif (r.status === 'rejected') sink.textContent = String(r.reason);",
      ],
      [
        'rejected settlement, interpolated',
        "const [r] = await Promise.allSettled([go()]);\nif (r.status === 'rejected') sink.textContent = `Could not run: ${r.reason}`;",
      ],
      [
        'narrowed the other way round',
        "for (const s of settled) {\n  if (s.status !== 'fulfilled') sink.textContent = String(s.reason);\n}",
      ],
      [
        'the reason bound to a const first',
        "const [r] = await Promise.allSettled([go()]);\nconst why = r.status === 'rejected' ? String(r.reason) : '';\nsink.textContent = why;",
      ],
    ] as const) {
      expect(rendersErrorIntoConsole(pane + body), label).toEqual(['sink']);
    }

    const sink = "import { renderSfError } from '../ui/panels.js';\n";
    expect(
      passesStringifiedError(
        `${sink}const rs = await Promise.allSettled(jobs);\nfor (const r of rs) if (r.status === 'rejected') renderSfError(String(r.reason), { doc });`,
      ),
    ).not.toEqual([]);

    const simplified =
      `${pane}const [r] = await Promise.allSettled([go()]);\n` +
      "if (r.status === 'rejected') sink.textContent = String(r.reason);";
    const idiomatic =
      `${pane}const [r] = await Promise.allSettled([go()]);\n` +
      "if (r.status === 'rejected') sink.textContent = r.reason instanceof Error ? r.reason.message : String(r.reason);";
    expect(rendersErrorIntoConsole(idiomatic)).toEqual(['sink']);
    expect(rendersErrorIntoConsole(simplified)).toEqual(['sink']);
  });

  it('a line continuation in the source does not take the rules down', () => {
    const continued = "const banner = 'Could not reach the org — \\\n  try again.';\n";
    const pane = "preview.className = 'sfdt-console';\n";
    expect(() => buildsSfErrorPanel(continued)).not.toThrow();
    expect(() => rendersErrorIntoConsole(continued)).not.toThrow();
    expect(() => passesStringifiedError(continued)).not.toThrow();
    expect(
      rendersErrorIntoConsole(
        `${continued}${pane}try {\n  go();\n} catch (zq) {\n  preview.textContent = String(zq);\n}`,
      ),
    ).toEqual(['preview']);
    expect(rendersErrorIntoConsole(`${continued}${pane}preview.textContent = banner;`)).toEqual([]);
  });

  it('a stray backtick in a comment cannot blind rule 2', () => {
    const defect = 'responsePane.textContent = err instanceof Error ? err.message : String(err);';
    const pane = "responsePane.className = 'sfdt-console';\n";
    const blinders: [string, string][] = [
      ['one backtick in a line comment', '// The org returns a ` fenced block in its message.'],
      ['three backticks in a line comment', '// Wrap the reply in ```json before showing it.'],
      ['a backtick in a block comment', '/* The org sometimes sends a ` here. */'],
      ['a backtick in a regex character class', "const clean = raw.replace(/[`]/g, '');"],
      [
        'a backtick in a comment, the defect 40 lines later',
        `// The org returns a \` fenced block.\n${'const spacer = 1;\n'.repeat(40)}`,
      ],
    ];
    for (const [label, blinder] of blinders) {
      expect(rendersErrorIntoConsole(`${pane}${blinder}\n${defect}`), label).toEqual([
        'responsePane',
      ]);
    }
    expect(rendersErrorIntoConsole(pane + defect)).toEqual(['responsePane']);
  });

  it('rule 2 still declines the shapes that are not errors', () => {
    const pane = "p.className = 'sfdt-console';\n";
    for (const assignment of [
      "p.textContent = 'Loading log…';",
      'p.textContent = `Run finished in ${elapsed}ms`;',
      'p.textContent = `${r.errors.length} failed`;',
      'p.textContent = renderedOutput;',
      'p.textContent = `... and ${rows.length - 1000} more rows (errors will still download) ...`;',
      'const parentJobId = String(jobId);\np.textContent = `Run id ${parentJobId}`;',
    ]) {
      expect(rendersErrorIntoConsole(pane + assignment), assignment).toEqual([]);
    }
  });

  it('rule 2 and rule 3 agree about what an error is called', () => {
    const sink = "import { renderSfError } from '../ui/panels.js';\n";
    const pane = "p.className = 'sfdt-console';\n";
    for (const name of ['err', 'error', 'ex', 'caught', 'reason', 'problem', 'thrown', 'e']) {
      const rule2 = rendersErrorIntoConsole(
        `${pane}try {\n  go();\n} catch (${name}) {\n  p.textContent = String(${name});\n}`,
      );
      const rule3 = passesStringifiedError(
        `${sink}try {\n  go();\n} catch (${name}) {\n  renderSfError(String(${name}), { doc });\n}`,
      );
      expect(rule2.length > 0, `rule 2 must know catch (${name})`).toBe(true);
      expect(rule3.length > 0, `rule 3 must know catch (${name})`).toBe(true);
    }
  });

  it('the two-hop in-file funnel is open, and that is a decision', () => {
    const pane = "preview.className = 'sfdt-console';\n";
    expect(
      rendersErrorIntoConsole(
        `${pane}const show = (m: string): void => {\n  preview.textContent = m;\n};\nshow(err instanceof Error ? err.message : String(err));`,
      ),
    ).toEqual([]);
  });

  it('the for-of binding is CLOSED, and the contrast case still holds', () => {
    const pane = "preview.className = 'sfdt-console';\n";
    expect(
      rendersErrorIntoConsole(
        `${pane}try {\n  go();\n} catch (zq) {\n  for (const zline of String(zq).split('\\n')) {\n    preview.textContent = zline;\n  }\n}`,
      ),
    ).toEqual(['preview']);
    expect(
      rendersErrorIntoConsole(
        `${pane}try {\n  go();\n} catch (zq) {\n  const zline = String(zq);\n  preview.textContent = zline;\n}`,
      ),
    ).toEqual(['preview']);
    expect(
      rendersErrorIntoConsole(
        `${pane}try {\n  go();\n} catch (zqAgg) {\n  for (const zsub of zqAgg.errors) {\n    preview.textContent = zsub.detail;\n  }\n}`,
      ),
    ).toEqual(['preview']);
    const sink = "import { renderSfError } from '../ui/panels.js';\n";
    expect(
      passesStringifiedError(
        `${sink}try {\n  go();\n} catch (zq) {\n  for (const zline of String(zq).split('\\n')) {\n    renderSfError(zline, { doc });\n  }\n}`,
      ).length,
    ).toBeGreaterThan(0);
    expect(
      passesStringifiedError(
        `${sink}try {\n  go();\n} catch (zqAgg) {\n  for (const zsub of zqAgg.errors) {\n    renderSfError(zsub, { doc });\n  }\n}`,
      ),
    ).toEqual([]);
    expect(
      rendersErrorIntoConsole(
        `${pane}for (const zrow of zqRows) {\n  preview.textContent = zrow;\n}`,
      ),
    ).toEqual([]);
  });

  it('a for-of head over an error is caught in EVERY file in the tree', () => {
    const DEFECT = [
      "const zqPane = doc.createElement('div');",
      "zqPane.className = 'sfdt-console';",
      'try {',
      '  zqGo();',
      '} catch (zqErr) {',
      "  for (const zqLine of String(zqErr).split('\\n')) {",
      '    zqPane.textContent = zqLine;',
      '  }',
      '}',
      '',
    ].join('\n');
    const DECLINE = [
      "const zqOkPane = doc.createElement('div');",
      "zqOkPane.className = 'sfdt-console';",
      'for (const zqRow of zqRows) {',
      '  zqOkPane.textContent = zqRow;',
      '}',
      '',
    ].join('\n');

    const failures: string[] = [];
    for (const { rel, source } of scannedSources()) {
      const own = rendersErrorIntoConsole(source);
      const caught = rendersErrorIntoConsole(DEFECT + source);
      if (!caught.includes('zqPane')) failures.push(`${rel}: the for-of defect was MISSED`);
      if (!caught.every((n) => n === 'zqPane' || own.includes(n))) {
        failures.push(`${rel}: the defect splice changed the host's own verdict`);
      }
      const declined = rendersErrorIntoConsole(DECLINE + source);
      if (declined.includes('zqOkPane')) failures.push(`${rel}: a plain for-of was FLAGGED`);
      if (!declined.every((n) => own.includes(n))) {
        failures.push(`${rel}: the decline splice changed the host's own verdict`);
      }
    }
    expect(failures, failures.join('\n')).toEqual([]);
  }, 60_000);

  it('every migrated surface reaches the helper by import', () => {
    for (const rel of [
      'features/soql-runner.ts',
      'features/soap-explore.ts',
      'features/rest-explore.ts',
      'features/apex-anonymous.ts',
      'features/apex-test-runner.ts',
      'features/debug-log-viewer.ts',
      'features/trace-flags.ts',
      'features/dependency-explorer.ts',
      'features/ai-assistant.ts',
      'features/field-impact.ts',
      'features/flow-quality.ts',
      'features/trigger-conflicts.ts',
      'features/bridge-tools.ts',
      'features/code-coverage.ts',
      'features/org-limits.ts',
      'features/schema-browser.ts',
      'features/event-monitor.ts',
    ]) {
      const source = readFileSync(path.join(ROOT, rel), 'utf8');
      expect(source, `${rel} must render org errors through ui/panels.ts`).toMatch(
        /import \{[^}]*(?:renderSfError|setSfError)[^}]*\} from '\.\.\/ui\/panels\.js'/s,
      );
    }
  });

  it('every exclusion would actually fail without it', () => {
    for (const entry of DEFINING_ARTIFACTS) {
      const source = readFileSync(path.join(ROOT, entry.file), 'utf8');
      const trips = [
        buildsSfErrorPanel(source) ? 'rule 1' : null,
        rendersErrorIntoConsole(source).length > 0 ? 'rule 2' : null,
        passesStringifiedError(source).length > 0 ? 'rule 3' : null,
      ].filter(Boolean);
      expect(
        trips,
        `${entry.file} is excluded but trips no rule — that is a hole, not an exclusion. ` +
          'Delete the entry.',
      ).not.toEqual([]);
      expect(entry.because.length, `${entry.file} exclusion needs a reason`).toBeGreaterThan(30);
    }
  });

  it('the helper trips rule 1 through its own constant', () => {
    expect(buildsSfErrorPanel(readFileSync(path.join(ROOT, 'ui/panels.ts'), 'utf8'))).toBe(true);
  });

  it('the stylesheet is scanned like everything else', () => {
    const rel = 'lib/ui-styles.ts';
    expect(DEFINING_ARTIFACTS.map((a) => a.file)).not.toContain(rel);
    expect(scannedSources().map((s) => s.rel)).toContain(rel);
  });
});

describe('the rendered parts are styled by the shared sheet', () => {
  it('both parts are laid out as blocks', () => {
    for (const cls of ['sfdt-sf-error-text', 'sfdt-sf-error-note']) {
      const rule = new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`).exec(SFDT_COMPONENT_CSS);
      expect(rule, `${cls} must be declared in lib/ui-styles.ts`).not.toBeNull();
      expect(rule![1], `${cls} must be a block`).toMatch(/display:\s*block/);
    }
  });

  it('the org text keeps the newlines it arrived with', () => {
    const rule = /\.sfdt-sf-error-text\s*\{([^}]*)\}/.exec(SFDT_COMPONENT_CSS)![1]!;
    expect(rule).toMatch(/white-space:\s*pre-wrap/);
  });

  it('the note is body text, not more error text', () => {
    const rule = /\.sfdt-sf-error-note\s*\{([^}]*)\}/.exec(SFDT_COMPONENT_CSS)![1]!;
    expect(rule).toContain('var(--sfdt-color-text)');
    expect(rule).not.toContain('#');
  });
});

describe('rule 2 and string literals', () => {
  it('ignores an assignment written inside a string literal', () => {
    const pane = "pane.className = 'sfdt-console';\n";
    expect(rendersErrorIntoConsole(`${pane}const help = "pane.textContent = err.message";`)).toEqual([]);
    expect(rendersErrorIntoConsole(`${pane}pane.textContent = err.message;`)).toEqual(['pane']);
  });
});
