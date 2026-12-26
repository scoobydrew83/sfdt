import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';
import {
  carriesAnError,
  dynamicParts,
  errorBoundNames,
  identifiersIn,
} from './error-source-scan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const SCANNED_DIRS = ['features', 'ui', 'entrypoints', 'lib'];

function scannedSources(): { rel: string; source: string }[] {
  const out: { rel: string; source: string }[] = [];
  const walk = (abs: string): void => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      const full = path.join(abs, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) {
        out.push({ rel: path.relative(ROOT, full), source: readFileSync(full, 'utf8') });
      }
    }
  };
  for (const dir of SCANNED_DIRS) walk(path.join(ROOT, dir));
  return out;
}

describe('the mask every rule reads the tree through', () => {
  it('scans a tree worth scanning', () => {
    expect(scannedSources().length).toBeGreaterThan(100);
  });

  it('preserves every offset and every line number, in every file', () => {
    const drifted: string[] = [];
    for (const { rel, source } of scannedSources()) {
      const masked = dynamicParts(source);
      if (masked.length !== source.length) drifted.push(`${rel}: length`);
      if (masked.split('\n').length !== source.split('\n').length) drifted.push(`${rel}: lines`);
    }
    expect(drifted).toEqual([]);
  });

  it('is idempotent, in every file', () => {
    const unstable: string[] = [];
    for (const { rel, source } of scannedSources()) {
      const once = dynamicParts(source);
      if (dynamicParts(once) !== once) unstable.push(rel);
    }
    expect(unstable).toEqual([]);
  });

  it('masking its own output is always accepted, and always a no-op', () => {
    const failures: string[] = [];
    const check = (label: string, source: string): void => {
      let once: string;
      try {
        once = dynamicParts(source);
      } catch (e) {
        failures.push(`${label}: refused its INPUT — ${(e as Error).message.split('\n')[0]}`);
        return;
      }
      if (once.length !== source.length) failures.push(`${label}: length drifted`);
      if (once.split('\n').length !== source.split('\n').length) {
        failures.push(`${label}: line count drifted`);
      }
      try {
        if (dynamicParts(once) !== once) failures.push(`${label}: not a no-op on its own output`);
      } catch (e) {
        failures.push(
          `${label}: refused its own OUTPUT — ${(e as Error).message.split('\n')[0]}\n  ` +
            `in:  ${JSON.stringify(source.slice(0, 90))}\n  out: ${JSON.stringify(once.slice(0, 90))}`,
        );
      }
    };

    for (const [label, source] of LEGAL_BUT_HOSTILE) {
      const parsed = ts.createSourceFile(
        'corpus.ts',
        source,
        ts.ScriptTarget.Latest,
        false,
        ts.ScriptKind.TS,
      );
      const diagnostics = (parsed as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] })
        .parseDiagnostics;
      expect(
        (diagnostics ?? []).length,
        `corpus member "${label}" is not legal source, so it proves nothing`,
      ).toBe(0);
      check(label, source);
    }

    for (const { rel, source } of scannedSources()) {
      check(rel, source);
      check(`${rel} + continuation`, `const zc = 'a\\\n b';\n${source}`);
    }

    expect(failures, failures.join('\n')).toEqual([]);
  }, 60_000);

  it('parses every file it masks, with no diagnostics at all', () => {
    const unreadable: string[] = [];
    for (const { rel, source } of scannedSources()) {
      const file = ts.createSourceFile(
        rel,
        source,
        ts.ScriptTarget.Latest,
        false,
        ts.ScriptKind.TS,
      );
      const diagnostics = (file as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] })
        .parseDiagnostics;
      for (const d of diagnostics ?? []) {
        unreadable.push(`${rel}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
      }
    }
    expect(unreadable).toEqual([]);
  });

  it('refuses to answer rather than blanking a file it could not read', () => {
    expect(() => dynamicParts('/* never closed\npane.textContent = err.message;')).toThrow(
      /unterminated block comment/,
    );
    expect(() => dynamicParts("const s = 'never closed\npane.textContent = err.message;")).toThrow(
      /unterminated/,
    );
    expect(() => dynamicParts('const s = `never closed;')).toThrow(/unterminated/);
    expect(() => dynamicParts('const r = /never-closed\npane.textContent = err.message;')).toThrow(
      /unterminated/,
    );
    let masked = '';
    try {
      masked = dynamicParts('/* never closed\npane.textContent = err.message;');
    } catch {
      masked = '(refused)';
    }
    expect(masked).toBe('(refused)');
  });

  it('still answers for the FRAGMENTS the guards legitimately hand it', () => {
    for (const fragment of [
      '(): boolean =>',
      '> void',
      "raw.replace( , ' ')",
      'errorPanel, message, { doc }',
      ' unknown>(key: string): Promise<T | null> {',
      "const s = ' \\\n  ';\nconst t = 1;\n",
    ]) {
      expect(() => dynamicParts(fragment), fragment).not.toThrow();
    }
  });

  it('cannot be blinded by one stray backtick, in any file in the tree', () => {
    const blinded: string[] = [];
    const sampled: Record<string, number> = {};
    const missedKind: string[] = [];
    let probed = 0;
    for (const { rel, source } of scannedSources()) {
      const masked = dynamicParts(source);
      const present = new Set(commentKindsIn(source, masked));
      const inSample = new Set<string>();
      for (const { at, kind } of probePositions(source, masked)) {
        probed++;
        sampled[kind] = (sampled[kind] ?? 0) + 1;
        inSample.add(kind);
        const strayed = `${source.slice(0, at)}\`${source.slice(at)}`;
        const after = dynamicParts(strayed);
        if (
          after.slice(0, at) !== masked.slice(0, at) ||
          after.slice(at + 1) !== masked.slice(at)
        ) {
          blinded.push(`${rel}@${at}`);
        }
      }
      for (const kind of present) {
        if (!inSample.has(kind)) {
          missedKind.push(`${rel}: contains ${kind} comments, none of them sampled`);
        }
      }
    }
    expect(probed).toBeGreaterThan(600);
    expect(missedKind, missedKind.join('\n')).toEqual([]);
    expect(Object.keys(sampled).sort()).toEqual(['jsdoc', 'line']);
    expect(
      blinded,
      'one backtick inside a comment changed what these files look like to every rule:\n' +
        blinded.join('\n'),
    ).toEqual([]);
  }, 60_000);

  it('drops a comment rather than reading it as code', () => {
    expect(identifiersIn(dynamicParts('// pane.textContent = err.message;'))).toEqual([]);
    expect(identifiersIn(dynamicParts('/* pane.textContent = err.message; */'))).toEqual([]);
    expect(dynamicParts('const a = 1; // note\nconst b = 2;')).toContain('const b = 2;');
    expect(dynamicParts('/* note */ const b = 2;')).toContain('const b = 2;');
  });

  it('keeps the code that follows an unbalanced backtick', () => {
    for (const [label, prefix] of [
      ['line comment', '// a ` here\n'],
      ['block comment', '/* a ` here */\n'],
      ['regex character class', "const clean = raw.replace(/[`]/g, '');\n"],
      ['three backticks in a comment', '// wrap it in ```json\n'],
    ] as const) {
      const masked = dynamicParts(`${prefix}pane.textContent = err.message;`);
      expect(masked, label).toContain('pane.textContent = err.message;');
    }
  });

  it('still tells a template literal from a division', () => {
    expect(dynamicParts('const ratio = done / total / 2;')).toBe('const ratio = done / total / 2;');
    expect(dynamicParts('const half = width / 2; // px')).toContain('const half = width / 2;');
  });

  it('still keeps what a template interpolates and drops its prose', () => {
    expect(identifiersIn(dynamicParts("'nothing here'"))).toEqual([]);
    expect(identifiersIn(dynamicParts('`plain words only`'))).toEqual([]);
    expect(dynamicParts("'abcd'")).toHaveLength(6);
    expect(dynamicParts('`a ${err.message} b`')).toContain('err.message');
    expect(identifiersIn(dynamicParts('`outer ${`inner ${x} prose`} tail`'))).toEqual(['x']);
    expect(identifiersIn(dynamicParts('`escaped \\n and \\` done`'))).toEqual([]);
    expect(identifiersIn(dynamicParts('const py = `\nquery = """\n`;'))).toEqual(['const', 'py']);
  });

  it("knows a rejected settlement's reason, which no catch clause binds", () => {
    const settled = [
      'const [r] = await Promise.allSettled([go()]);',
      "if (r.status === 'rejected') pane.textContent = String(r.reason);",
      '',
    ].join('\n');
    expect(errorBoundNames(settled).holdsError.has('reason')).toBe(true);
    expect(carriesAnError('String(r.reason)', errorBoundNames(settled).holdsError)).toBe(true);

    expect(
      errorBoundNames('const rs = await Promise.allSettled(jobs);').holdsError.has('reason'),
    ).toBe(true);
    expect(
      errorBoundNames("if (s.status !== 'fulfilled') note(s.reason);").holdsError.has('reason'),
    ).toBe(true);

    expect(
      errorBoundNames("if (s.status === 'rejectedByAdmin') note(s.reason);").holdsError.has(
        'reason',
      ),
    ).toBe(false);
    expect(
      errorBoundNames("if (s.status === 'fulfilledAtStore') note(s.reason);").holdsError.has(
        'reason',
      ),
    ).toBe(false);
    expect(
      errorBoundNames('if (s.status === "rejected") note(s.reason);').holdsError.has('reason'),
    ).toBe(true);
  });

  it('leaves the word `reason` alone in a file that settles nothing', () => {
    const truncation = [
      "const reason = 'log truncated at 2 MB';",
      'banner.textContent = `Partial log — ${reason}`;',
      '',
    ].join('\n');
    expect(errorBoundNames(truncation).holdsError.has('reason')).toBe(false);
    expect(
      carriesAnError('`Partial log — ${reason}`', errorBoundNames(truncation).holdsError),
    ).toBe(false);

    const mentioned = [
      "// we could Promise.allSettled(these) and read r.status === 'rejected'",
      "const sql = `SELECT x WHERE s.status === 'rejected'`;",
      "const reason = 'log truncated';",
      '',
    ].join('\n');
    expect(errorBoundNames(mentioned).holdsError.has('reason')).toBe(false);
  });

  it('binds a bare callback reference too, and that is a decision', () => {
    expect([...errorBoundNames('go().catch(handleError);').holdsError]).toEqual(['handleError']);
    expect([...errorBoundNames('go().catch(reject);').holdsError]).toEqual(['reject']);
    expect([...errorBoundNames('go().catch(console.error);').holdsError]).toEqual(['console']);
    expect([...errorBoundNames('try { go(); } catch (zz) {}').holdsError]).toEqual(['zz']);
    expect([...errorBoundNames('go().catch((zz) => report(zz));').holdsError]).toEqual(['zz']);
  });

  it('binds the name a `for-of` head declares, which has no `=` in it', () => {
    const inCatch = (body: string): ReturnType<typeof errorBoundNames> =>
      errorBoundNames(`try {\n  go();\n} catch (zq) {\n${body}\n}\n`);

    const flat = inCatch("  for (const zline of String(zq).split('\\n')) note(zline);");
    expect(flat.holdsError.has('zline')).toBe(true);
    expect(flat.flattened.has('zline')).toBe(true);
    expect(inCatch("  for (const zl of zq.stack.split('\\n')) note(zl);").flattened.has('zl')).toBe(
      true,
    );

    const held = inCatch('  for (const zsub of zq.errors) note(zsub);');
    expect(held.holdsError.has('zsub')).toBe(true);
    expect(held.flattened.has('zsub')).toBe(false);
    const filtered = inCatch(
      "  for (const zsub of zq.errors.filter((err) => err.message !== '')) f(zsub);",
    );
    expect(filtered.holdsError.has('zsub')).toBe(true);
    expect(filtered.flattened.has('zsub')).toBe(false);
    expect(
      inCatch('  for (const zsub of zq.errors.filter(Boolean)) f(zsub);').holdsError.has('zsub'),
    ).toBe(true);
    expect(
      inCatch(
        "  for (const zf of zq.fields.filter((err) => err.message !== '')) f(zf);",
      ).holdsError.has('zf'),
    ).toBe(false);

    for (const head of [
      'for (const zsub of zq instanceof Error ? [zq] : zq.errors)',
      "for (const zsub of zq.errors.filter((err) => err.message !== ''))",
      'for (const zsub of zq.errors.map((err) => err))',
      'for (const zsub of zq.message ? zq.errors : [])',
      "for (const zsub of zq.errors.filter((err) => err.message.split(',').length > 1))",
    ]) {
      expect(inCatch(`  ${head} f(zsub);`).flattened.has('zsub'), head).toBe(false);
    }
    const viaConst = errorBoundNames(
      [
        'try {',
        '  go();',
        '} catch (zq) {',
        '  const zsubs = zq instanceof Error ? [zq] : zq.errors;',
        '  for (const zsub of zsubs) f(zsub);',
        '}',
        '',
      ].join('\n'),
    );
    expect(viaConst.flattened.has('zsub')).toBe(false);
    expect(viaConst.holdsError.has('zsub')).toBe(true);

    for (const head of [
      "for (const zsub of (zq.stack ?? '').split('\\n').map((zl) => new Error(zl)))",
      "for (const zsub of String(zq).split('\\n').map(toError))",
      "for (const zsub of zq.stack.split('\\n').flatMap(parseFrame))",
      "for (const zsub of String(zq).split('\\n').filter(Boolean).map(toError))",
    ]) {
      expect(inCatch(`  ${head} f(zsub);`).flattened.has('zsub'), head).toBe(false);
    }
    for (const head of [
      "for (const zt of String(zq).split('\\n').filter(Boolean))",
      "for (const zt of String(zq).split('\\n').slice(1))",
      "for (const zt of String(zq).split('\\n').reverse())",
      "for (const zt of String(zq).split('\\n').filter(Boolean).slice(0, 5))",
    ]) {
      expect(inCatch(`  ${head} note(zt);`).flattened.has('zt'), head).toBe(true);
    }
    const arm = inCatch("  for (const zx of zparsed ? zqText.split('\\n') : zq.errors) f(zx);");
    expect(arm.flattened.has('zx')).toBe(false);
    expect(arm.holdsError.has('zx')).toBe(false);

    expect(inCatch('  for (const zm of String(zq).match(zre)) note(zm);').flattened.has('zm')).toBe(
      true,
    );
    expect(
      inCatch('  for (const zm of String(zq).match(zre).map(toNode)) f(zm);').flattened.has('zm'),
    ).toBe(false);

    for (const head of [
      'for (const zb of String(zq).split(sep))',
      'for (let zb of String(zq).split(sep))',
      'for (var zb of String(zq).split(sep))',
      'for await (const zb of String(zq).split(sep))',
      'for(const zb of String(zq).split(sep))',
    ]) {
      expect(inCatch(`  ${head} note(zb);`).holdsError.has('zb'), head).toBe(true);
    }

    expect(
      inCatch(
        "  for (const zw of String(zq)\n    .split('\\n')\n    .filter(Boolean)) note(zw);",
      ).holdsError.has('zw'),
    ).toBe(true);
    expect(
      inCatch(
        "  for (const zw of String(zq)\n    .split('\\n')\n    .map(trim)) note(zw);",
      ).holdsError.has('zw'),
    ).toBe(false);

    const twoStep = errorBoundNames(
      [
        'try {',
        '  go();',
        '} catch (zq) {',
        "  const zlines = String(zq).split('\\n');",
        '  for (const zone of zlines) note(zone);',
        '}',
        '',
      ].join('\n'),
    );
    expect(twoStep.holdsError.has('zone')).toBe(true);
    expect(twoStep.flattened.has('zone')).toBe(false);

    for (const head of [
      'for (const zx of rows)',
      'for (const zx of node.children)',
      'for (const zx of Object.entries(map))',
      'for (const zx of [1, 2, 3])',
      "for (const zx of 'abc'.split(''))",
    ]) {
      expect(errorBoundNames(`${head} note(zx);\n`).holdsError.has('zx'), head).toBe(false);
    }
    for (const head of [
      'for (const zx of zq.fields)',
      'for (const zx of Object.keys(zq))',
      'for (const zx of Object.values(zq))',
      'for (const zx of zq.fields.map(String))',
      'for (const zx of zq.response.rows)',
    ]) {
      expect(inCatch(`  ${head} note(zx);`).holdsError.has('zx'), head).toBe(false);
    }
    expect(errorBoundNames('for (const zx of zqPending) note(zx);\n').holdsError.has('zx')).toBe(
      false,
    );

    expect(errorBoundNames('for (const zx of errors) note(zx);\n').holdsError.has('zx')).toBe(true);

    expect(
      inCatch('  // for (const zghost of String(zq)) note(zghost);').holdsError.has('zghost'),
    ).toBe(false);
    expect(
      inCatch('  const zsql = `\n  for (const zghost of String(zq))\n  `;').holdsError.has(
        'zghost',
      ),
    ).toBe(false);

    expect(
      inCatch(
        "  for (const [zfirst] of String(zq).split('\\n').entries()) note(zfirst);",
      ).holdsError.has('zfirst'),
    ).toBe(false);
    expect(
      inCatch('  for (const { message: zm } of zq.errors) note(zm);').holdsError.has('zm'),
    ).toBe(false);
  });

  it('a regex is blanked whole, and no backslash survives it', () => {
    const source = "const zr = /['\\/`]/g;\nconst zt = 1;\n";
    expect(dynamicParts(source)).toBe(`const zr = ${' '.repeat(9)};\nconst zt = 1;\n`);
    expect(dynamicParts(source).includes('\\')).toBe(false);
  });

  it('binds no phantom name from a comment or a template', () => {
    expect([...errorBoundNames('// catch (ghost) { }').holdsError]).toEqual([]);
    expect([...errorBoundNames('const sql = `\ncatch (ghost) {\n`;').holdsError]).toEqual([]);
    expect([
      ...errorBoundNames('// catch (ghost) { }\ntry { go(); } catch (real) { }').holdsError,
    ]).toEqual(['real']);
  });
});

/**
 * Legal source the mask has to survive, gathered from every way found so far of
 * making a masker manufacture a token that was not in its input.
 *
 * Each member is asserted LEGAL against the compiler before it is used, so the
 * corpus cannot rot into a set of illegal inputs that pass by being refused.
 */
const LEGAL_BUT_HOSTILE: readonly [string, string][] = [
  ['line continuation, single quotes', "const s = 'a\\\n b';\nconst t = 1;\n"],
  ['line continuation, double quotes', 'const s = "a\\\n b";\nconst t = 1;\n'],
  ['line continuation, CRLF', "const s = 'a\\\r\n b';\nconst t = 1;\n"],
  ['two line continuations', "const s = 'a\\\n b\\\n c';\nconst t = 1;\n"],
  ['continuation then an ordinary escape', "const s = 'a\\\n b\\n c';\nconst t = 1;\n"],
  ['escaped backslash before a continuation', "const s = 'a\\\\\\\n b';\nconst t = 1;\n"],
  ['continuation in a template', 'const s = `a\\\n b`;\nconst t = 1;\n'],
  ['continuation inside a line comment', '// a\\\nconst t = 1;\n'],
  ['continuation carrying a quote', "const s = 'a\\\n it\\'s b';\nconst t = 1;\n"],
  ['a quote inside a template hole', 'const s = `a ${x ? "y" : \'z\'} b`;\n'],
  ['a template inside a template hole', 'const s = `a ${`inner ${y}`} b`;\n'],
  ['a regex holding a quote and a slash', "const r = /['\\/`]/g;\nconst t = 1;\n"],
  ['a block comment holding a quote', "/* it's fine */\nconst t = 1;\n"],
  ['a string holding a comment opener', "const s = '/* not a comment */';\nconst t = 1;\n"],
  ['a string holding a backtick', "const s = 'a ` b';\nconst t = 1;\n"],
  ['division that is not a regex', 'const r = a / b / c;\nconst t = 1;\n'],
];

/**
 * The comment kinds a file actually contains at a position the mask blanks.
 *
 * The same classification `probePositions()` buckets by, computed separately so
 * the coverage property below is not the sampler grading its own homework.
 */
function commentKindsIn(source: string, masked: string): string[] {
  const file = ts.createSourceFile(
    'kinds.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found = new Set<string>();
  const note = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const r of ranges ?? []) {
      if (masked[r.pos + 2] !== ' ') continue;
      found.add(
        r.kind === ts.SyntaxKind.SingleLineCommentTrivia
          ? 'line'
          : source.startsWith('/**', r.pos)
            ? 'jsdoc'
            : 'block',
      );
    }
  };
  note(ts.getLeadingCommentRanges(source, 0));
  const visit = (node: ts.Node): void => {
    note(ts.getLeadingCommentRanges(source, node.getFullStart()));
    note(ts.getTrailingCommentRanges(source, node.getEnd()));
    node.forEachChild(visit);
  };
  file.forEachChild(visit);
  return [...found];
}

/** How many comment positions per file the backtick property injects at. */
const PROBES_PER_FILE = 8;

/**
 * Where to inject, asked of the COMPILER rather than of the mask.
 *
 * Every comment TypeScript itself attaches to a node — leading and trailing,
 * line and block — offset two characters in, past the `//` or `/*` so the
 * injection lands in the comment BODY and cannot turn the opener into a regex.
 * (`ts.createScanner` looks like the simpler tool and is the wrong one: without
 * the parser driving it, it re-enters a template literal after the first
 * `${…}` hole and reports the CSS comments inside `ui/workspace-host.ts`'s
 * stylesheet as real comments. Injecting a backtick into a template literal
 * terminates it early, which is a probe bug that looks exactly like a mask bug.
 * The comment-range API cannot make that mistake, because it is asked about
 * node trivia and a template's interior contains no nodes.)
 *
 * Then filtered to positions the mask ALREADY blanks. That is what keeps the
 * property non-circular: the mask decides what is static, and the property is
 * that adding a backtick to something it has itself called static changes
 * nothing it calls code.
 *
 * Finally thinned to `PROBES_PER_FILE`, evenly spaced so the first and last
 * comment of every file are always among them — see the budget note in the
 * test for why the full set is measured but not paid for.
 */
function probePositions(source: string, masked: string): { at: number; kind: string }[] {
  const file = ts.createSourceFile(
    'probe.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const starts = new Map<number, ts.CommentKind>();
  const note = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const r of ranges ?? []) starts.set(r.pos, r.kind);
  };
  note(ts.getLeadingCommentRanges(source, 0));
  const visit = (node: ts.Node): void => {
    note(ts.getLeadingCommentRanges(source, node.getFullStart()));
    note(ts.getTrailingCommentRanges(source, node.getEnd()));
    node.forEachChild(visit);
  };
  file.forEachChild(visit);

  // GUARD(test: extension/test/error-source-scan.test.ts::cannot be blinded by one stray backtick, in any file in the tree): plain block comments would never be probed
  const buckets = new Map<string, number[]>();
  for (const [pos, kind] of [...starts].sort((a, b) => a[0] - b[0])) {
    const at = pos + 2;
    if (masked[at] !== ' ') continue;
    const bucket =
      kind === ts.SyntaxKind.SingleLineCommentTrivia
        ? 'line'
        : source.startsWith('/**', pos)
          ? 'jsdoc'
          : 'block';
    (buckets.get(bucket) ?? buckets.set(bucket, []).get(bucket)!).push(at);
  }

  const spread = (xs: number[], n: number): number[] =>
    xs.length <= n
      ? xs
      : [
          ...new Set(
            Array.from({ length: n }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (n - 1))]!),
          ),
        ];
  const queues = [...buckets.values()].map((xs) => spread(xs, PROBES_PER_FILE));
  const kinds = [...buckets.keys()];
  const picked: { at: number; kind: string }[] = [];
  for (let round = 0; picked.length < PROBES_PER_FILE; round++) {
    if (queues.every((q) => round >= q.length)) break;
    queues.forEach((q, i) => {
      if (round < q.length && picked.length < PROBES_PER_FILE) {
        picked.push({ at: q[round]!, kind: kinds[i]! });
      }
    });
  }
  return picked.sort((a, b) => a.at - b.at);
}
