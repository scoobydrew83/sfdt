import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';
import { dynamicParts } from './error-source-scan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** Every directory that ships DOM-building code — the sibling guard's set. */
const SCANNED_DIRS = ['features', 'ui', 'entrypoints', 'lib'];

/** The shared dialog. Local wrappers around it are discovered per file. */
const DIALOG = 'confirmDialog';

/**
 * The artifacts that DEFINE the rule and therefore cannot violate it.
 *
 * Empty, and it stays empty until an entry can pass the bite-check in `every
 * exclusion would actually fail without it` — the property the sibling guard
 * learned the hard way: an exclusion for a file that trips nothing is not an
 * exclusion, it is a permanent hole bought for nothing.
 */
const DEFINING_ARTIFACTS: { file: string; because: string }[] = [];

interface Span {
  readonly start: number;
  readonly end: number;
  /**
   * The name a LOCAL CALLER would use, or null.
   *
   * Deliberately not the property name of an object-literal callback: `confirm:
   * (plan, phrase) => confirmDialog({ … })` is handed to someone else and is
   * never invoked as `confirm(…)` in this file, so treating it as a wrapper
   * would claim the bare word `confirm` for the whole file.
   */
  readonly callableAs: string | null;
}

interface Scan {
  readonly root: Span;
  readonly functions: Span[];
  /** `X.disabled = true`, with the receiver's source text. */
  readonly disables: { at: number; receiver: string }[];
  /** Every `f(…)` whose callee is a plain identifier. */
  readonly calls: { at: number; name: string }[];
  /** Every `await …`, and the body it is evaluated in. */
  readonly awaits: { start: number; end: number; inFn: Span }[];
}

const PARSED = new Map<string, Scan>();
let parsedChars = 0;
/** Bounded in BYTES, for the reason `MaskCache` is: whole files are large. */
const CACHE_BUDGET_CHARS = 4 * 1024 * 1024;

function isFunctionLike(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function callableAs(node: ts.Node): string | null {
  if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name) {
    return node.name.text;
  }
  if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) return node.name.text;
  const parent = node.parent as ts.Node | undefined;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  return null;
}

/** The smallest function body containing `at` — the file itself if none does. */
function innermost(scan: Scan, at: number): Span {
  let best = scan.root;
  for (const s of scan.functions) {
    if (s.start <= at && at < s.end && s.end - s.start < best.end - best.start) best = s;
  }
  return best;
}

const encloses = (outer: Span, inner: Span): boolean =>
  outer.start <= inner.start && inner.end <= outer.end;

const isStringLiteral = (node: ts.Node | undefined, text: string): boolean =>
  node !== undefined && ts.isStringLiteralLike(node) && node.text === text;

/**
 * The receiver of a `… = true` assignment that disables a control, or null.
 *
 * Two spellings: `btn.disabled` and `btn['disabled']`. The review of #332 named
 * the second (and `setAttribute('disabled', …)`, handled at the call site) as
 * declined and unnamed. Both are caught rather than named, because both are
 * exact AST shapes and neither costs anything: measured over the 125 scanned
 * files, there are **zero** occurrences of either, so the false-positive cost
 * is nil and the assertion below keeps that measurement honest.
 *
 * Still out, and named here: `btn.disabled = busy`. That is a state sync —
 * `flow-version-manager.ts` writes `toolbarBtn.disabled = count === 0` on every
 * toolbar repaint and it has nothing to do with a dialog — and claiming it
 * would flag correct code all over the tree.
 */
function disabledTarget(left: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(left) && left.name.text === 'disabled') {
    return left.getText();
  }
  if (ts.isElementAccessExpression(left) && isStringLiteral(left.argumentExpression, 'disabled')) {
    return left.getText();
  }
  return null;
}

/**
 * Read the file once, through the compiler.
 *
 * `dynamicParts()` runs first and is not optional: it is the fail-closed gate.
 * On an unterminated literal or block comment it throws rather than handing
 * back a blanked buffer, and a blanked buffer is one every rule reads as
 * containing no code at all — the silent-green failure this codebase has now
 * shipped three times in the sibling guard.
 */
export function scanSource(source: string): Scan {
  const cached = PARSED.get(source);
  if (cached !== undefined) return cached;
  dynamicParts(source);
  const file = ts.createSourceFile(
    'scan.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const root: Span = { start: 0, end: source.length, callableAs: null };
  const scan: Scan = { root, functions: [], disables: [], calls: [], awaits: [] };
  const pendingAwaits: { start: number; end: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (isFunctionLike(node)) {
      scan.functions.push({
        start: node.getStart(file),
        end: node.end,
        callableAs: callableAs(node),
      });
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      node.right.kind === ts.SyntaxKind.TrueKeyword &&
      disabledTarget(node.left) !== null
    ) {
      scan.disables.push({ at: node.getStart(file), receiver: disabledTarget(node.left)! });
    } else if (
      // GUARD(test: extension/test/confirm-dialog-trigger-contract.test.ts::the two rarer disable spellings cost nothing, and that is measured): a control disabled through its attribute would be missed
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'setAttribute' &&
      isStringLiteral(node.arguments[0], 'disabled')
    ) {
      scan.disables.push({
        at: node.getStart(file),
        receiver: node.expression.expression.getText(file),
      });
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      scan.calls.push({ at: node.getStart(file), name: node.expression.text });
    } else if (ts.isAwaitExpression(node)) {
      pendingAwaits.push({ start: node.getStart(file), end: node.end });
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(file, visit);
  // GUARD(test: extension/test/confirm-dialog-trigger-contract.test.ts::declines a listener registered in the same body): an await would be credited to the wrong function
  for (const a of pendingAwaits) scan.awaits.push({ ...a, inFn: innermost(scan, a.start) });
  if (parsedChars + source.length > CACHE_BUDGET_CHARS) {
    PARSED.clear();
    parsedChars = 0;
  }
  PARSED.set(source, scan);
  parsedChars += source.length;
  return scan;
}

/**
 * `confirmDialog`, plus the local functions that forward to it.
 *
 * `features/flow-version-manager.ts` reaches the dialog through a one-line
 * `confirmModal(doc, selected)` whose whole job is to describe what is being
 * deleted. A rule keyed on the literal word `confirmDialog` would watch the
 * wrapper's body and not the caller that invokes it — which is where a disable
 * would go. Taken to a fixed point, so a second hop is covered too.
 *
 * It over-includes rather than under-includes: a function that merely CONTAINS
 * a dialog call is treated as one, which produces a site to look at rather than
 * a rule that goes quiet. The declaration `export function confirmDialog(…)` is
 * not a call and never reaches here — the scan reads CallExpressions only, so
 * the module that defines the dialog does not name itself a caller of it.
 */
export function dialogFunctionNames(source: string): Set<string> {
  const scan = scanSource(source);
  const names = new Set<string>([DIALOG]);
  for (let pass = 0; pass < 5; pass++) {
    const before = names.size;
    for (const call of scan.calls) {
      if (!names.has(call.name)) continue;
      const fn = innermost(scan, call.at);
      if (fn.callableAs) names.add(fn.callableAs);
    }
    if (names.size === before) break;
  }
  return names;
}

/** Where the dialog is opened, directly or through a local wrapper. */
export function dialogCallSites(source: string): { at: number; name: string }[] {
  const names = dialogFunctionNames(source);
  return scanSource(source).calls.filter((c) => names.has(c.name));
}

/** The rule: a trigger disabled on the way IN to the dialog. */
export function disablesTriggerBeforeDialog(source: string): string[] {
  const scan = scanSource(source);
  const calls = dialogCallSites(source);
  if (calls.length === 0) return [];
  const out: string[] = [];
  for (const disable of scan.disables) {
    const from = innermost(scan, disable.at);
    const hit = calls.find((call) => {
      if (disable.at >= call.at) return false;
      const opened = innermost(scan, call.at);
      if (from === opened) return true;
      if (!encloses(from, opened)) return false;
      // GUARD(test: extension/test/confirm-dialog-trigger-contract.test.ts::declines a listener registered in the same body): a dialog opened by a listener would be reported wrongly
      return scan.awaits.some((a) => a.inFn === from && a.start > disable.at);
    });
    if (!hit) continue;
    const line = source.slice(0, disable.at).split('\n').length;
    out.push(`${disable.receiver} = true (line ${line}) before ${hit.name}(`);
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

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

describe('nothing disables the control that opens the confirm dialog', () => {
  it('no caller disables its trigger on the way into the dialog', () => {
    const offenders = scannedSources().flatMap(({ rel, source }) =>
      disablesTriggerBeforeDialog(source).map((v) => `${rel}: ${v}`),
    );

    expect(
      offenders,
      'these disable a control before opening the confirm dialog, so the dialog cannot ' +
        `restore focus to it and a cancelled destructive action strands the user on <body>:\n${offenders.join(
          '\n',
        )}\n\n` +
        'Disable AFTER the dialog resolves — or hand the destructive runner an onConfirmed ' +
        'hook and disable there, which is what features/soql-runner.ts does. Guarding ' +
        're-entrancy with `disabled` while a MODAL dialog is up is redundant anyway: it ' +
        'mounts a full-viewport scrim over the trigger and traps Tab inside itself.',
    ).toEqual([]);
  });

  it('scans the files it claims to', () => {
    const scanned = new Set(sourceFiles().map((abs) => path.relative(ROOT, abs)));
    for (const rel of [
      'features/debug-log-viewer.ts',
      'features/flow-version-manager.ts',
      'features/soql-runner.ts',
      'ui/confirm-dialog.ts',
    ]) {
      expect(scanned.has(rel), `${rel} must be in the scan`).toBe(true);
    }
    expect(scanned.size).toBeGreaterThan(60);
  });

  it('finds every caller of the dialog, and only those', () => {
    const callers = scannedSources()
      .filter(({ source }) => dialogCallSites(source).length > 0)
      .map(({ rel }) => rel)
      .sort();
    expect(callers).toEqual([
      'features/debug-log-viewer.ts',
      'features/flow-version-manager.ts',
      'features/inspect-record.ts',
      'features/metadata-retrieve.ts',
      'features/soql-runner.ts',
      'features/trigger-conflicts.ts',
    ]);
    expect(dialogFunctionNames(read('features/flow-version-manager.ts'))).toContain('confirmModal');
    expect(read('features/flow-version-manager.ts')).not.toMatch(
      /=\s*confirmDialog\(|await confirmDialog\(/,
    );
  });

  it('detects the canonical violation', () => {
    const bad = [
      'async function onClick() {',
      '  btn.disabled = true;',
      '  const ok = await confirmDialog({ doc, title: t, message: m, confirmLabel: l });',
      '  if (ok) await destroy();',
      '}',
    ].join('\n');
    expect(disablesTriggerBeforeDialog(bad)).toHaveLength(1);
    expect(disablesTriggerBeforeDialog(bad)[0]).toContain('btn.disabled = true (line 2)');
  });

  it('detects the B1 shape — disabled in the body, dialog down in a callback', () => {
    const inline = [
      'async function start(btn) {',
      '  btn.disabled = true;',
      '  await runBulkDelete(rows, {',
      '    confirm: (plan, phrase) => confirmDialog({ doc, requireTyped: phrase }),',
      '  });',
      '}',
    ].join('\n');
    const hoisted = [
      'async function start(btn) {',
      '  btn.disabled = true;',
      '  const deps = {',
      '    confirm: (plan, phrase) => confirmDialog({ doc, requireTyped: phrase }),',
      '  };',
      '  await runBulkDelete(rows, deps);',
      '}',
    ].join('\n');
    const hoistedCallback = [
      'async function start(btn) {',
      '  btn.disabled = true;',
      '  const ask = (plan, phrase) => confirmDialog({ doc, requireTyped: phrase });',
      '  await runBulkDelete(rows, { confirm: ask });',
      '}',
    ].join('\n');
    for (const [label, src] of [
      ['callback inline', inline],
      ['deps object hoisted to a const', hoisted],
      ['the callback itself hoisted to a const', hoistedCallback],
    ] as const) {
      expect(disablesTriggerBeforeDialog(src), label).toHaveLength(1);
    }
  });

  it('declines the correct order — disabled AFTER the dialog answers', () => {
    const good = [
      'async function onClick() {',
      '  const ok = await confirmDialog({ doc, title: t, message: m, confirmLabel: l });',
      '  if (!ok) return;',
      '  btn.disabled = true;',
      '  try { await destroy(); } finally { btn.disabled = false; }',
      '}',
    ].join('\n');
    expect(disablesTriggerBeforeDialog(good)).toEqual([]);
  });

  it('declines sibling callbacks, in either order', () => {
    const confirmFirst = [
      'async function start(btn) {',
      '  await runBulkDelete(rows, {',
      '    confirm: (plan, phrase) => confirmDialog({ doc, requireTyped: phrase }),',
      '    onConfirmed: () => { btn.disabled = true; },',
      '  });',
      '}',
    ].join('\n');
    const onConfirmedFirst = [
      'async function start(btn) {',
      '  await runBulkDelete(rows, {',
      '    onConfirmed: () => { btn.disabled = true; },',
      '    confirm: (plan, phrase) => confirmDialog({ doc, requireTyped: phrase }),',
      '  });',
      '}',
    ].join('\n');
    expect(disablesTriggerBeforeDialog(confirmFirst)).toEqual([]);
    expect(disablesTriggerBeforeDialog(onConfirmedFirst)).toEqual([]);
  });

  it('declines a listener registered in the same body', () => {
    const good = [
      'function ensureToolbarButton() {',
      '  const btn = doc.createElement("input");',
      '  btn.disabled = true;',
      '  btn.addEventListener("click", () => void handleBulkDelete());',
      '}',
      'async function handleBulkDelete() {',
      '  const ok = await confirmModal(doc, items);',
      '}',
      'async function confirmModal(d, items) {',
      '  return confirmDialog({ doc: d, requireTyped: "DELETE" });',
      '}',
    ].join('\n');
    expect(disablesTriggerBeforeDialog(good)).toEqual([]);
    expect(disablesTriggerBeforeDialog(read('features/flow-version-manager.ts'))).toEqual([]);

    const asyncRender = [
      'async function render() {',
      '  await loadRows();',
      '  btn.disabled = true;',
      '  btn.addEventListener("click", () => void handleBulkDelete());',
      '}',
      'async function handleBulkDelete() {',
      '  await confirmDialog({ doc });',
      '}',
    ].join('\n');
    expect(disablesTriggerBeforeDialog(asyncRender)).toEqual([]);
    const asyncRenderAwaitAfter = [
      'async function render() {',
      '  btn.disabled = true;',
      '  await loadRows();',
      '  btn.addEventListener("click", () => void handleBulkDelete());',
      '}',
      'async function handleBulkDelete() {',
      '  await confirmDialog({ doc });',
      '}',
    ].join('\n');
    expect(disablesTriggerBeforeDialog(asyncRenderAwaitAfter)).toHaveLength(1);
  });

  it('follows a local wrapper around the dialog', () => {
    const oneHop = [
      'async function onClick() {',
      '  btn.disabled = true;',
      '  const ok = await confirmModal(doc, items);',
      '}',
      'async function confirmModal(d, items) {',
      '  return confirmDialog({ doc: d, requireTyped: "DELETE" });',
      '}',
    ].join('\n');
    const twoHops = [
      'async function onClick() {',
      '  btn.disabled = true;',
      '  const ok = await askFirst();',
      '}',
      'async function askFirst() {',
      '  return confirmModal(doc, items);',
      '}',
      'async function confirmModal(d, items) {',
      '  return confirmDialog({ doc: d, requireTyped: "DELETE" });',
      '}',
    ].join('\n');
    expect(disablesTriggerBeforeDialog(oneHop)).toHaveLength(1);
    expect(disablesTriggerBeforeDialog(twoHops)).toHaveLength(1);
  });

  it("the dialog's own caller contract is prose, not a violation", () => {
    const source = read('ui/confirm-dialog.ts');
    expect(source).toMatch(/btn\.disabled = true;\n \* {5}await confirmDialog\(/);
    expect(disablesTriggerBeforeDialog(source)).toEqual([]);
    const inComment = '// btn.disabled = true;\n// await confirmDialog({ doc });';
    const inBlock = '/*\nbtn.disabled = true;\nawait confirmDialog({ doc });\n*/';
    const inString = "const doc1 = 'btn.disabled = true; await confirmDialog({});';";
    const inTemplate = 'const doc2 = `btn.disabled = true;\nawait confirmDialog({});`;';
    for (const [label, src] of [
      ['line comment', inComment],
      ['block comment', inBlock],
      ['string literal', inString],
      ['template literal', inTemplate],
    ] as const) {
      expect(disablesTriggerBeforeDialog(src), label).toEqual([]);
    }
  });

  it('a stray backtick in a comment cannot blind the rule', () => {
    const defect = [
      'async function onClick() {',
      '  btn.disabled = true;',
      '  const ok = await confirmDialog({ doc });',
      '}',
    ].join('\n');
    const blinders: [string, string][] = [
      ['one backtick in a line comment', '// The org returns a ` fenced block.'],
      ['three backticks in a line comment', '// Wrap the reply in ```json first.'],
      ['a backtick in a block comment', '/* The org sometimes sends a ` here. */'],
      ['a backtick in a regex character class', "const clean = raw.replace(/[`]/g, '');"],
      [
        'a backtick in a comment, the defect 40 lines later',
        `// The org returns a \` fenced block.\n${'const spacer = 1;\n'.repeat(40)}`,
      ],
    ];
    for (const [label, blinder] of blinders) {
      expect(disablesTriggerBeforeDialog(`${blinder}\n${defect}`), label).toHaveLength(1);
    }
    expect(disablesTriggerBeforeDialog(defect)).toHaveLength(1);
  });

  it('refuses to answer on source no scanner can read', () => {
    for (const src of [
      '/* never closed\nbtn.disabled = true;\nawait confirmDialog({ doc });',
      "const s = 'never closed;\nbtn.disabled = true;\nawait confirmDialog({ doc });",
    ]) {
      expect(() => disablesTriggerBeforeDialog(src)).toThrow(/refusing to mask/);
    }
    const continued = "const banner = 'Could not reach the org — \\\n  try again.';\n";
    const defect = 'async function f() {\n  b.disabled = true;\n  await confirmDialog({ doc });\n}';
    expect(() => disablesTriggerBeforeDialog(continued)).not.toThrow();
    expect(disablesTriggerBeforeDialog(continued + defect)).toHaveLength(1);
  });

  it('the AST and the mask agree about where the disables are', () => {
    const TEXTUAL = [
      /\.\s*disabled\s*=\s*true\b/g,
      /\[\s*['"]disabled['"]\s*\]\s*=\s*true\b/g,
      /\.\s*setAttribute\s*\(\s*['"]disabled['"]/g,
    ];
    const disagreements: string[] = [];
    for (const { rel, source } of scannedSources()) {
      const viaAst = scanSource(source).disables.length;
      const masked = dynamicParts(source);
      const viaMask = TEXTUAL.reduce((n, re) => n + [...masked.matchAll(re)].length, 0);
      if (viaAst !== viaMask) disagreements.push(`${rel}: ast=${viaAst} mask=${viaMask}`);
    }
    expect(disagreements).toEqual([]);
    const total = scannedSources().reduce((n, f) => n + scanSource(f.source).disables.length, 0);
    expect(total).toBeGreaterThan(30);
  });

  it('the two rarer disable spellings cost nothing, and that is measured', () => {
    const rarer = [
      /\[\s*['"]disabled['"]\s*\]\s*=\s*true\b/g,
      /setAttribute\s*\(\s*['"]disabled['"]/g,
    ];
    const found = scannedSources().flatMap(({ rel, source }) => {
      const masked = dynamicParts(source);
      return rarer.flatMap((re) => [...masked.matchAll(re)].map(() => rel));
    });
    expect(found).toEqual([]);
    for (const src of [
      "async function f() { btn['disabled'] = true; await confirmDialog({ doc }); }",
      "async function f() { btn.setAttribute('disabled', 'true'); await confirmDialog({ doc }); }",
    ]) {
      expect(disablesTriggerBeforeDialog(src), src).toHaveLength(1);
    }
  });

  it('there is nothing to exempt', () => {
    expect(DEFINING_ARTIFACTS).toEqual([]);
    expect(scannedSources().map((s) => s.rel)).toContain('ui/confirm-dialog.ts');
  });

  it('every exclusion would actually fail without it', () => {
    for (const entry of DEFINING_ARTIFACTS) {
      expect(
        disablesTriggerBeforeDialog(read(entry.file)),
        `${entry.file} is excluded but trips nothing — that is a hole, not an exclusion.`,
      ).not.toEqual([]);
      expect(entry.because.length, `${entry.file} exclusion needs a reason`).toBeGreaterThan(30);
    }
  });

  it('these are the shapes it does not close, and that is a decision', () => {
    const open: [string, string][] = [
      [
        'the disable hidden behind a helper',
        'function busy() { btn.disabled = true; }\nasync function f() { busy(); await confirmDialog({ doc }); }',
      ],
      [
        'a computed value rather than the literal true',
        'async function f() { btn.disabled = busy; await confirmDialog({ doc }); }',
      ],
      [
        'a callback the enclosing body does not await',
        'function f() { btn.disabled = true; void run({ confirm: () => confirmDialog({ doc }) }); }',
      ],
      [
        'the dialog reached through an imported wrapper',
        "import { askToDelete } from './ask.js';\nasync function f() { btn.disabled = true; await askToDelete(); }",
      ],
    ];
    for (const [label, src] of open) {
      expect(disablesTriggerBeforeDialog(src), label).toEqual([]);
    }
    expect(
      disablesTriggerBeforeDialog(
        'async function f() { btn.disabled = true; await confirmDialog({ doc }); }',
      ),
    ).toHaveLength(1);
  });
});
