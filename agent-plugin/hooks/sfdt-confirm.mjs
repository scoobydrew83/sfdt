#!/usr/bin/env node
/**
 * sfdt production confirmation hook (G04), for Claude Code and Codex.
 *
 * A PreToolUse hook: the agent sends the tool call as JSON on stdin before it
 * runs. A shell command or sfdt MCP call that may run `sfdt deploy`,
 * `sfdt rollback` or `sfdt release` needs the person's confirmation:
 *
 * - Claude Code: `permissionDecision: "ask"`, so the person approves or
 *   refuses the call in the client. The model cannot grant it itself.
 * - Codex (and any other agent): `permissionDecision: "deny"` with the reason,
 *   because Codex hooks have no "ask"; the person runs the command themselves.
 *
 * It is a guard against accidents, not a security boundary. It does not read
 * a command the way a shell does: no quoting, comments, here-documents,
 * variables or control flow. It reads text and asks when in doubt:
 *
 * 1. It always answers, and runs nothing. At the first look at the clock
 *    after LIMITS.milliseconds, past a bound in LIMITS, or on an error of its
 *    own, it asks. The answer comes one bounded piece of work after that
 *    look, not at LIMITS.milliseconds exactly.
 * 2. It opens regular files only, never anything under /proc, /sys or /dev,
 *    and reads at most LIMITS.fileBytes of each.
 * 3. A command that mentions sfdt and a gated word (deploy, rollback,
 *    release) asks. The one exception is a plain single sfdt call (PLAIN
 *    below) whose own words make it harmless (`sfdt deploy --dry-run`).
 *    When the program of such a call is written as a path (`./tools/sfdt`,
 *    `node scripts/sfdt.js`), the file there is read: it asks when that
 *    file has both kinds of word.
 * 4. What the command names is read as well: the files whose paths are
 *    words of the command as wordsOf() cuts it, the files a pattern in it
 *    could match as patternTokens() reads patterns, the Makefile of `make`,
 *    and the package.json scripts that the command (with a package runner
 *    word), a file read or another such script names. Where the file is
 *    left to the shell right after an interpreter word (`bash "$SCRIPT"`),
 *    the files next to the ones named are read. One of those that mentions
 *    both asks, and so does one that mentions sfdt when the command has the
 *    gated word.
 * 5. Everything else passes in silence.
 *
 * docs/MCP.md ("As a Claude Code or Codex plugin") describes the hook for
 * the people who use it, with a few examples of what it asks about and of
 * what it does not catch. The exact rules are the comments in this file and
 * the tests in test/agent-plugin.test.js. Hook input that is not a tool call
 * (not JSON, no tool name, no command) is blocked (exit 2), and so is a call
 * whose "ask" or "deny" cannot be written to standard output.
 *
 * No dependencies: it runs with the Node that runs sfdt.
 */
import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GATED_SUBCOMMANDS = ['deploy', 'rollback', 'release'];
// Subcommands where --dry-run makes no change to the org.
const DRY_RUN_OK = new Set(['deploy', 'rollback']);
// The options of the gated subcommands: those that take the next word as
// their value, and plain flags. `--dry-run`, `--help` and `-h` only count when
// they are not such a value (`sfdt deploy --max-turns --dry-run` deploys).
// Kept in step with generated/commands.json by test/agent-plugin.test.js.
export const SFDT_OPTIONS = {
  deploy: {
    value: ['--org', '--source-dir', '--delta-base', '--delta-head', '--overwrite-manifest', '--max-turns'],
    flag: [
      '--skip-preflight', '--dry-run', '--smart', '--prod', '--ai-deps', '--ai-fix',
      '--pr-comment', '--agent', '--tag', '--create-pr', '--notify', '--json',
    ],
  },
  rollback: { value: ['--org', '--manifest', '--confirm-org'], flag: ['--dry-run', '--json'] },
  release: { value: ['--package', '--name'], flag: ['--yes', '--no-commit', '--no-tag', '--json'] },
};
export const GATED_MCP_TOOLS = {
  sfdt_deploy: 'deploy',
  sfdt_quick_deploy: 'deploy',
  sfdt_rollback: 'rollback',
  sfdt_release: 'release',
};
// What the person is told such a call does. A release writes files; at a terminal
// it also offers to deploy and push, its MCP tool never does.
const EFFECTS = {
  deploy: 'changes a Salesforce org',
  rollback: 'changes a Salesforce org',
  release: 'writes release files and can commit, tag, push and deploy them',
};
const MCP_EFFECTS = { ...EFFECTS, release: 'writes release files and can commit and tag them' };
// None of them takes `dryRun`: the field does not make a call harmless.
// Checked against src/lib/mcp-server.js.

// Every bound on the work for one tool call. Past any of them the hook asks.
// docs/MCP.md states `milliseconds` only; test/agent-plugin.test.js reads the
// numbers from here.
export const LIMITS = {
  // The time the hook gives itself, from its start: at the first look at the
  // clock after it, it asks. The agents give a hook 30 seconds
  // (hooks/hooks.json).
  milliseconds: 2000,
  // The hook input on stdin.
  inputBytes: 1024 * 1024,
  // One file, and all the files of one run together.
  fileBytes: 2 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  // The start of a larger file that is looked at for a zero byte.
  binaryCheckBytes: 4096,
  // Bytes asked for in one read.
  readBytes: 65536,
  // Files opened in one run.
  files: 1000,
  // Different words taken from the command and from the scripts it names.
  words: 5000,
  // Directories those words name.
  directories: 64,
  // Directory entries listed, for patterns and for the package.json search.
  listedEntries: 100000,
  // The package.json search below the working directory: directories opened, and levels.
  searchedDirectories: 5000,
  searchDepth: 4,
  // package.json scripts in all the package.json files read.
  scripts: 1000,
  // Paths one word with `{a,b}` groups can stand for.
  braceForms: 64,
  // Characters in one word that is looked up as a path, and in a plain single call.
  wordLength: 4096,
  // Characters in a package.json script name, or in a `*` pattern for script names, that are compared.
  patternLength: 256,
};

/** The hook cannot tell, or will not work it out: the message says why, and the answer is "ask". */
class Ask extends Error {}

const WORD = 'A-Za-z0-9_';
// sfdt as a word: `sfdt`, `/usr/local/bin/sfdt`, `bin/sfdt.js`, `@sfdt/cli`, `sfdt@latest`, `sf sfdt:deploy`.
// Not after a dot: `.sfdt/` is the configuration directory of a project, not the program.
const SFDT = new RegExp(`(?<![${WORD}.])sfdt(?![${WORD}])`, 'i');
// A gated word: not inside a longer run of letters, digits or underscores.
const GATED = new RegExp(`(?<![${WORD}])(${GATED_SUBCOMMANDS.join('|')})(?![${WORD}])`, 'i');
// The characters the shell expands into something this hook cannot see: $ ` { * ? [
const EXPANSION = /[$`{*?[]/;

/** Looks at no clock: for the callers that have none. */
const noClock = () => {};

/**
 * Is there a match of `start` whose next word passes `test`? The next word is
 * the first one after the match, on the same line, that does not start with
 * "-". One pass over the text; `tick` looks at the clock, once for every 256
 * words it passes.
 */
function firstWordAfter(text, start, test, tick = noClock) {
  const starts = new RegExp(start.source, start.ignoreCase ? 'gi' : 'g');
  const word = /[^ \t\r\n]*/y;
  const blank = /[ \t]+/y;
  let passed = 0;
  for (let found = starts.exec(text); found; found = starts.exec(text)) {
    let at = starts.lastIndex;
    word.lastIndex = at;
    at += word.exec(text)[0].length; // the rest of the word the match is in
    for (;;) {
      if ((++passed & 255) === 0) tick();
      blank.lastIndex = at;
      const gap = blank.exec(text);
      if (!gap) break;
      word.lastIndex = at + gap[0].length;
      const next = word.exec(text)[0];
      if (!next.startsWith('-')) {
        if (test(next)) return true;
        break;
      }
      at += gap[0].length + next.length;
    }
    starts.lastIndex = Math.max(starts.lastIndex, at); // a match among the flags passed over would end at the same word
  }
  return false;
}

/** Is there an sfdt whose subcommand the shell fills in (`sfdt $CMD`, `sfdt dep*`, `sfdt --json "$@"`)? */
const unreadableSubcommand = (text, tick) => firstWordAfter(text, SFDT, (next) => EXPANSION.test(next), tick);

// The characters of a plain single call: letters, digits and _ @ % + = : , . / -
// in words separated by spaces or tabs. No quote, no backslash, no "$", no
// ";", "&", "|", "<", ">", "(", ")", "{", "}", "[", "]", "*", "?", "!", "#",
// "~", "^", no backquote, no line break inside.
const PLAIN_WORD = '[A-Za-z0-9_@%+=:,./-]+';
const PLAIN = new RegExp(`^${PLAIN_WORD}(?:[ \\t]+${PLAIN_WORD})*$`);
const PLAIN_ELEMENT = new RegExp(`^${PLAIN_WORD}$`);

// Words that run package.json scripts by name.
const RUNNER_NAMES = [
  'npm', 'pnpm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx', 'corepack', 'deno',
  'run-s', 'run-p', 'npm-run-all', 'npm-run-all2', 'concurrently', 'conc', 'turbo', 'nx', 'lerna',
];
// ... and `node --run <script>`.
const RUNNER = new RegExp(`(?<![${WORD}])(?:${RUNNER_NAMES.join('|')})(?![${WORD}])|(?<![${WORD}-])--run(?![${WORD}-])`);
// Words that hand arguments this hook cannot see to the command after them.
const FEEDER = /(?<![\w.-])(?:xargs|parallel)(?![\w.-])/;
// Words that run a file as a program, or a pattern of files.
const INTERPRETER = new RegExp(
  '(?<![\\w.-])(?:bash|sh|zsh|dash|ksh|mksh|fish|csh|tcsh|source|exec|eval|xargs|parallel|make|gmake|' +
    'node|nodejs|deno|bun|tsx|ts-node|python|python3|ruby|perl|php|pwsh|powershell)(?![\\w.-])|(?<![^\\s;&|(])\\.(?=\\s)',
);
const MAKE = /(?<![\w.-])g?make(?![\w.-])/;
const MAKEFILES = ['Makefile', 'makefile', 'GNUmakefile'];
// A file whose words are looked up in turn: it starts with "#!", or is named like a shell script or a Makefile.
const SCRIPT_NAME = /(?:\.(?:sh|bash|zsh|ksh|command|mk)|(?:^|[\\/])(?:GNUmakefile|[Mm]akefile))$/;
// Never touched, whatever names them.
const PSEUDO = /^\/(?:proc|sys|dev)(?:\/|$)/;

/**
 * Where the variables of a word are, as [start, end] pairs from left to right: `${…}` up to the first "}", `$NAME`,
 * and `$1`, `$@`, `$*`, `$#`, `$?`, `$!`, `$$`, `$-`. One pass over the word, however its "${" and "}" are nested.
 */
function variableSpans(word) {
  const spans = [];
  let close = -1; // the first "}" at or after the place last looked from; -2 when there is none to the end
  for (let i = word.indexOf('$'); i !== -1; i = word.indexOf('$', i)) {
    const next = word.charCodeAt(i + 1); // NaN at the end of the word
    let end = 0;
    if (next === 123 /* { */) {
      if (close !== -2 && close < i + 2) {
        close = word.indexOf('}', i + 2);
        if (close === -1) close = -2;
      }
      if (close !== -2) end = close + 1;
    } else if ((next >= 65 && next <= 90) || (next >= 97 && next <= 122) || next === 95) {
      end = i + 2;
      for (; end < word.length; end++) {
        const c = word.charCodeAt(end);
        if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95)) break;
      }
    } else if ((next >= 48 && next <= 57) || '@*#?!$-'.includes(word[i + 1] ?? ' ')) end = i + 2;
    if (end) {
      spans.push([i, end]);
      i = end;
    } else i++;
  }
  return spans;
}
/** The word with its variables taken out. */
function withoutVariables(word) {
  if (!word.includes('$')) return word;
  let out = '';
  let from = 0;
  for (const [start, end] of variableSpans(word)) {
    out += word.slice(from, start);
    from = end;
  }
  return out + word.slice(from);
}
// Words after which the next word is the file or the code that runs: the interpreter words, and find's -exec.
const LAUNCHER = new RegExp(`${INTERPRETER.source}|(?<![\\w.-])-(?:exec|execdir|ok|okdir)(?![\\w.-])`);

/**
 * A word with no name of its own: a `$(…)` or backquote substitution, or only variables and `{}` (`"$SCRIPT"`, `"$@"`,
 * `{}`). A word longer than LIMITS.wordLength counts as one.
 */
function unnamed(raw) {
  if (raw.length > LIMITS.wordLength) return true; // too long to look at: it may be anything
  const word = raw.replace(/['"\\]/g, '');
  if (word.includes('$(') || word.includes('`')) return true;
  if (!word.includes('$') && !word.includes('{}')) return false;
  return !/[A-Za-z0-9]/.test(withoutVariables(word).replaceAll('{}', ''));
}
/** Is the word after an interpreter word one the shell fills in (`bash "$SCRIPT"`, `xargs sh -c '{}'`, `eval "$(cat x)"`)? */
const unnamedProgram = (text, tick) => firstWordAfter(text, LAUNCHER, unnamed, tick);

// Runner commands that run package.json scripts of fixed names. The table is
// npm's, spellings included: the command word names those scripts as well.
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
const TEST_SCRIPTS = ['pretest', 'test', 'posttest'];
const LIFECYCLE = {
  test: TEST_SCRIPTS,
  t: TEST_SCRIPTS,
  tst: TEST_SCRIPTS,
  start: ['prestart', 'start', 'poststart'],
  stop: ['prestop', 'stop', 'poststop'],
  restart: ['prerestart', 'restart', 'postrestart', 'prestop', 'stop', 'poststop', 'prestart', 'start', 'poststart'],
  ...Object.fromEntries(
    [
      ...['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add'],
      ...['ci', 'clean-install', 'ic', 'install-clean', 'isntall-clean'],
      ...['rebuild', 'rb', 'link', 'ln', 'update', 'up', 'upgrade', 'udpate', 'dedupe', 'ddp'],
    ].map((name) => [name, INSTALL_SCRIPTS]),
  ),
  ...Object.fromEntries(
    ['install-test', 'it', 'install-ci-test', 'cit', 'clean-install-test', 'sit'].map((name) => [name, [...INSTALL_SCRIPTS, ...TEST_SCRIPTS]]),
  ),
  publish: ['prepublishOnly', 'prepack', 'prepare', 'postpack', 'publish', 'postpublish'],
  pack: ['prepack', 'prepare', 'postpack'],
  version: ['preversion', 'version', 'postversion'],
};

/** The words that name the package.json script `name`: itself, `x` for `prex` and `postx`, and the runner commands that run it. */
function scriptWords(name) {
  const words = [name];
  const hooked = /^(?:pre|post)(.+)$/.exec(name);
  if (hooked) words.push(hooked[1]);
  for (const [command, scripts] of Object.entries(LIFECYCLE)) {
    if (scripts.includes(name) || (hooked && scripts.includes(hooked[1]))) words.push(command);
  }
  return [...new Set(words)];
}

/**
 * The flag that makes a gated sfdt call harmless, if one really is a flag:
 * `--help`/`-h`, or `--dry-run` for deploy and rollback. A word does not count
 * when it is the value of an option before it, when it follows `--`, or when
 * the word before it is an option this hook does not know (which may take it
 * as a value).
 */
function passFlag(sub, args) {
  const spec = SFDT_OPTIONS[sub];
  let dryRun = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--') break;
    if (spec.value.includes(a)) {
      k++; // its value, whatever it looks like
      continue;
    }
    if (a === '--help' || a === '-h') return true;
    if (a === '--dry-run') dryRun = true;
    else if (a.startsWith('-') && !a.includes('=') && !spec.flag.includes(a)) k++;
  }
  return dryRun && DRY_RUN_OK.has(sub);
}

const SFDT_PROGRAM = /^sfdt(?:\.(?:c?js|mjs|cmd|exe|bat|ps1))?$/i;
const SFDT_PACKAGE = /^(?:sfdt|@sfdt\/cli)(?:@[A-Za-z0-9_.-]+)?$/i;

/**
 * A plain single sfdt call: one simple command made of PLAIN characters whose
 * program is sfdt (`sfdt`, a path that ends in `sfdt` or `sfdt.js`,
 * `node <path>/sfdt.js`, `npx sfdt`, `npx @sfdt/cli`).
 *
 * @returns {null | { gated: string|null, file: string|null }} null when the
 *   text is not one; `gated`: the gated subcommand it runs for real, or null
 *   when its own words make it harmless; `file`: the program where it is
 *   written as a path to a file (a first word with a "/", or the word after
 *   `node`) and not as a command name the shell looks up.
 */
function plainSfdtCall(text) {
  // Blanks and line feeds around the call do not count.
  let from0 = 0;
  let to = text.length;
  while (from0 < to && ' \t\n'.includes(text[from0])) from0++;
  while (to > from0 && ' \t\n'.includes(text[to - 1])) to--;
  if (to - from0 > LIMITS.wordLength) return null;
  const line = text.slice(from0, to);
  if (!PLAIN.test(line)) return null;
  const words = line.split(/[ \t]+/);
  let from;
  let file = null;
  if (SFDT_PROGRAM.test(words[0].slice(words[0].lastIndexOf('/') + 1))) {
    from = 1;
    if (words[0].includes('/')) file = words[0];
  } else if (/^(?:node|nodejs)$/.test(words[0]) && words[1] && /(?:^|\/)sfdt\.(?:c?js|mjs)$/i.test(words[1])) {
    from = 2;
    file = words[1];
  } else if (words[0] === 'npx' && words[1] && SFDT_PACKAGE.test(words[1])) from = 2;
  else return null;
  const args = words.slice(from);
  // In capitals or not, as for every gated word.
  const gated = (word) => (GATED_SUBCOMMANDS.includes(word.toLowerCase()) ? word.toLowerCase() : null);
  const first = args[0];
  if (first === undefined || first === '--help' || first === '-h') return { gated: null, file };
  // A flag before the subcommand other than --help: only an sfdt call that names no gated word is let through.
  if (first.startsWith('-')) return { gated: args.map(gated).find(Boolean) ?? null, file };
  const sub = gated(first);
  if (!sub) return { gated: null, file };
  return { gated: passFlag(sub, args.slice(1)) ? null : sub, file };
}

/**
 * The readings of a text. Every test for a word is made on each of them:
 * the text as written; the text with quotes and backslashes taken out
 * (`sf'dt' de"p"loy`); and the text with each backslash and the character
 * after it turned into a blank, quotes taken out (`printf 'a\nnpm run ship'`).
 */
function readingsOf(text) {
  if (!/['"\\]/.test(text)) return [text];
  const out = [text, text.replace(/['"\\]/g, '')];
  if (text.includes('\\')) out.push(text.replace(/\\[^]/g, ' ').replace(/['"]/g, ''));
  return out;
}
const anyReading = (readings, pattern) => readings.some((reading) => pattern.test(reading));

/**
 * What a text mentions: sfdt (`s`) and a gated word (`g`, with the word
 * found). In a command line (the command itself, a package.json script, a
 * file read as a script) sfdt with a subcommand that is not written out
 * counts as both. A text that is a plain single sfdt call which its own
 * words make harmless mentions neither.
 *
 * @param {string[]} readings
 * @param {{ commandLine?: boolean, plain?: boolean, tick?: () => void }} [how] `tick` looks at the clock.
 */
function mentions(readings, { commandLine = false, plain = true, tick = noClock } = {}) {
  const s = anyReading(readings, SFDT);
  tick();
  let word;
  for (const reading of readings) if ((word = GATED.exec(reading)?.[1])) break;
  tick();
  // In a command line, what sfdt runs may not be written out: the word after it is one the shell fills in
  // (`sfdt $CMD`, `sfdt dep*`, `sfdt "$@"`), or its arguments come from xargs or parallel.
  const unseen = !word && s && commandLine && (readings.some((reading) => unreadableSubcommand(reading, tick)) || anyReading(readings, FEEDER));
  const g = Boolean(word) || unseen;
  if (s && g && plain) {
    const call = plainSfdtCall(readings[0]);
    if (call && !call.gated) return { s: false, g: false, what: '' };
  }
  return { s, g, what: word ? `\`${word.toLowerCase()}\`` : 'a subcommand the hook cannot read' };
}

/**
 * Is `name` in `text` as a word of its own: not next to a letter, a digit, "_", ".", "/" or "-"? `tick` looks at the
 * clock, once for every 1,024 places the name is found at.
 */
function hasWord(text, name, tick) {
  let found = 0;
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
    if ((++found & 1023) === 0) tick();
    const before = text[at - 1];
    const after = text[at + name.length];
    if (!(before && /[\w./-]/.test(before)) && !(after && /[\w./-]/.test(after))) return true;
  }
  return false;
}

/** Does `name` match the pattern `tokens` ("*" any run, "?" any one character)? Linear in name × pattern. */
function wildcard(tokens, name) {
  let t = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (t < tokens.length && tokens[t] !== '*' && (tokens[t] === '?' || tokens[t] === name[n])) {
      t++;
      n++;
    } else if (t < tokens.length && tokens[t] === '*') {
      star = t++;
      mark = n;
    } else if (star !== -1) {
      t = star + 1;
      n = ++mark;
    } else return false;
  }
  while (t < tokens.length && tokens[t] === '*') t++;
  return t === tokens.length;
}

/**
 * Where the `[…]` set that opens at `part[open]` ends: the place of its "]", read as bash reads it. "!" or "^" may
 * come first; a "]" right after that is a member of the set; `[:alpha:]`, `[.x.]` and `[=x=]` inside the set are
 * members that hold a "]" of their own. -1 when the set is never closed: the "[" is then an ordinary character.
 * Asks when a `[:`, `[.` or `[=` inside the set is never closed, because what such a pattern matches is not certain.
 */
function setEnd(part, open) {
  let i = open + 1;
  if (part[i] === '!' || part[i] === '^') i++;
  if (part[i] === ']') i++;
  for (; i < part.length; i++) {
    if (part[i] === ']') return i;
    const kind = part[i] === '[' ? part[i + 1] : '';
    if (kind === ':' || kind === '.' || kind === '=') {
      const end = part.indexOf(`${kind}]`, i + 2);
      if (end === -1) throw new Ask('a pattern in the command has a bracket expression this hook cannot read');
      i = end + 1;
    }
  }
  return -1;
}

/**
 * One path part of a pattern as tokens for wildcard(): "*" for `*`, a variable
 * and a `{1..9}` range; "?" for `?` and a `[…]` set; every other character as
 * itself. null when the part has none of them.
 */
function patternTokens(part) {
  const tokens = [];
  const variables = part.includes('$') ? variableSpans(part) : [];
  // Past the last "]" or "}" no set and no range can close.
  const lastSetEnd = part.lastIndexOf(']');
  const lastRangeEnd = part.lastIndexOf('}');
  let v = 0;
  let special = false;
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    let token = ch;
    if (ch === '*') token = '*';
    else if (ch === '?') token = '?';
    else if (ch === '[') {
      const close = i < lastSetEnd ? setEnd(part, i) : -1;
      if (close !== -1) {
        token = '?';
        i = close;
      }
    } else if (ch === '{') {
      const close = i < lastRangeEnd ? part.indexOf('}', i + 1) : -1;
      if (close !== -1 && part.slice(i, close).includes('..')) {
        token = '*';
        i = close;
      }
    } else if (ch === '$') {
      while (v < variables.length && variables[v][0] < i) v++;
      if (v < variables.length && variables[v][0] === i) {
        token = '*';
        i = variables[v][1] - 1;
      }
    }
    if (token !== ch || ch === '*' || ch === '?') special = true;
    if (token === '*' && tokens.at(-1) === '*') continue;
    tokens.push(token);
  }
  return special ? tokens : null;
}

const BRACE_GROUP = /\{([^{},]*,[^{}]*)\}/;
/** Has the word a `{1..3}` range: a pair of braces with ".." and no other brace between them? */
const hasRange = (form) => {
  if (!form.includes('..')) return false;
  for (const group of form.matchAll(/\{([^{}]*)\}/g)) if (group[1].includes('..')) return true;
  return false;
};
/**
 * Is the word a pattern: has it `*`, `?`, `[`, a `{a,b}` or `{1..3}` group, or
 * a variable next to letters or digits of its own (`$NAME.sh`) or in a path (`./$f`)?
 */
function hasPattern(form) {
  if (/[*?[]/.test(form) || BRACE_GROUP.test(form) || hasRange(form)) return true;
  return form.includes('$') && (form.includes('/') || /[A-Za-z0-9]/.test(withoutVariables(form)));
}
/** Is the path part nothing but variables (`$f`, `"${NAME}"`)? What it matches is taken as a file only, never as a directory to look in. */
const onlyVariables = (part) => part.includes('$') && !/[A-Za-z0-9*?[{]/.test(withoutVariables(part));

/** The texts a word with `{a,b}` groups stands for, each group filled in; asks past LIMITS.braceForms. */
function braceForms(form) {
  let forms = [form];
  for (;;) {
    const next = [];
    let any = false;
    for (const f of forms) {
      const group = BRACE_GROUP.exec(f);
      if (!group) {
        next.push(f);
        continue;
      }
      any = true;
      for (const option of group[1].split(',')) next.push(f.slice(0, group.index) + option + f.slice(group.index + group[0].length));
      if (next.length > LIMITS.braceForms) {
        throw new Ask(`a word with braces stands for more than ${LIMITS.braceForms} paths, more than this hook works out`);
      }
    }
    forms = next;
    if (!any) return forms;
  }
}

// A variable name: letters, digits and "_", a number, or one of @ * # ? ! $ -
const VARIABLE_NAME = '(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?!$-])';
// A variable written out whole: `${NAME}`, `$NAME`, `$1`.
const WHOLE_VARIABLE = `\\$\\{[!#]?${VARIABLE_NAME}\\}|\\$[A-Za-z_][A-Za-z0-9_]*|\\$[0-9@*#?!$-]`;
// The start of a variable that carries a text of its own: one that stands in for it (`${NAME:-`, `${NAME-`,
// `${NAME:=`, `${NAME=`, `${NAME:+`, `${NAME+`, `${NAME:?`, `${NAME?`) or is put in place of a part of its value
// (`${NAME/old/`, `${NAME//old/`, `${NAME/#/`, `${NAME/%/`, where `old` is up to 64 characters with no "/", "}"
// or blank); also with "!" before the name, and with an index after it: "[", up to 64 characters none of which
// is "]" or a blank, and "]" (`${LIST[0]:-`; not `${LIST[ 0 ]:-`, and not `${LIST[I[0]]:-`). The text runs on to
// the "}" that closes the variable.
const STAND_IN_START = `\\$\\{!?${VARIABLE_NAME}(?:\\[[^\\]\\s]{0,64}\\])?(?::?[-=+?]|//?[^/}\\s]{0,64}/)`;
const STAND_IN = new RegExp(STAND_IN_START);
const VARIABLE_OR_START = new RegExp(`${STAND_IN_START}|${WHOLE_VARIABLE}`, 'g');
const START_OR_CLOSE = new RegExp(`(${WHOLE_VARIABLE})|${STAND_IN_START}|\\}`, 'g');
// Where the second cut is made: blanks and ! " # $ % & ' ( ) + , : ; < = > @ [ ] ^ ` { | } ~
const SECOND_CUT = /[\s!"#$%&'()+,:;<=>@[\]^`{|}~]+/;
// "#!" and the rest of its word: taken out before the second cut, or `#!/bin/bash` at the top of every script
// would name the shell as a file to read.
const HASH_BANG = /#!\S*/g;
// The characters the first cut does not cut at; without one of them the second cut finds no new word.
const SECOND_CUT_NEEDED = /[!"#$%'+@[\]^{}~\\]/;

/**
 * The words of a text, as this hook cuts them. The text is cut twice.
 *
 * First at blanks (unless a backslash comes first) and at ; & | ( ) < > and
 * backquotes; quotes and backslashes are taken out of each piece. The piece is
 * a word, and so is each part of it between "=", ":" and ",". The inside of
 * each pair of quotes that holds a blank is one more piece, taken whole (a
 * path with spaces).
 *
 * A piece with a STAND_IN_START has a second form: the piece with every
 * STAND_IN_START and every "}" that is not part of a whole variable taken out,
 * so the text that stands in for a variable is read where the variable is
 * (`${DIR:-scripts}/ship.sh` is also `scripts/ship.sh`). The second form is a
 * word, and so is each part of it between "=", ":" and ","
 * (`S=${X:-scripts/ship}.sh` is also `S=scripts/ship.sh`, and so
 * `scripts/ship.sh`). Each part of the piece itself between "=", ":" and ","
 * that has a STAND_IN_START gives its own second form as a word too.
 *
 * Then, with every HASH_BANG, every whole variable and every STAND_IN_START
 * turned into a blank, at SECOND_CUT; backslashes are taken out of each
 * piece. So a path next to a bracket, a brace, a quote or a comma is a word
 * (`['bash','scripts/ship.sh']`), and so is the text that stands in for a
 * variable (`${RUNNER:-./scripts/ship.sh}`). A piece of this cut is left out
 * when it is nothing but dots and slashes, or has "*" or "?".
 */
function wordsOf(text, add, tick = noClock) {
  // The second form of a word that has a STAND_IN_START; null for a word that has none.
  const secondForm = (word) => (word.includes('${') && STAND_IN.test(word) ? word.replace(START_OR_CLOSE, (_all, whole) => whole ?? '') : null);
  const take = (piece) => {
    const word = piece.replace(/['"\\]/g, '');
    if (!word) return;
    add(word);
    const parts = /[=:,]/.test(word) ? word.split(/[=:,]/) : [];
    for (const part of parts) if (part) add(part);
    const again = secondForm(word);
    if (again === null) return;
    add(again);
    if (!parts.length) return;
    tick();
    // `S=${X:-scripts/ship}.sh`: the path is a part of the second form, and of no part of the piece as written.
    for (const part of again.split(/[=:,]/)) if (part) add(part);
    for (let p = 0; p < parts.length; p++) {
      if ((p & 255) === 255) tick(); // a long piece has many parts, and a part with no second form offers no word
      const partAgain = secondForm(parts[p]);
      if (partAgain) add(partAgain);
    }
  };
  for (const piece of text.split(/(?<!\\)\s+|[;&|()<>`]/)) if (piece) take(piece);
  tick();
  for (const quoted of text.matchAll(/'([^']*)'|"([^"]*)"/g)) {
    const inside = quoted[1] ?? quoted[2];
    if (/\s/.test(inside)) take(inside);
  }
  tick();
  if (!SECOND_CUT_NEEDED.test(text)) return;
  const second = text.replace(HASH_BANG, ' ').replace(VARIABLE_OR_START, ' ');
  tick();
  for (const piece of second.split(SECOND_CUT)) {
    const word = piece.includes('\\') ? piece.replaceAll('\\', '') : piece;
    // Left out: nothing but dots and slashes, which is what this cut leaves of `"$DIR"/` (the root directory would be
    // searched); and a piece with "*" or "?", because part of a pattern (`**/` of `**/{aura,lwc}/**/*.js`) is not
    // the pattern the shell sees and matches far more.
    if (!/^[./]*$/.test(word) && !/[*?]/.test(word)) add(word);
  }
}

/** The forms of a word that are tried as a path: as written, without its variables, and without a leading `~name/`. */
function pathForms(word) {
  const forms = new Set([word]);
  if (word.includes('$')) {
    const bare = withoutVariables(word);
    // What is left of `$DIR/` is "/": not tried, or every word would be looked up in the root directory.
    if (bare && !/^[./]+$/.test(bare)) forms.add(bare);
  }
  for (const f of [...forms]) {
    if (!f.startsWith('~')) continue;
    const slash = f.indexOf('/');
    if (slash === -1) continue;
    if (slash === 1) forms.add(path.join(os.homedir(), f.slice(2)));
    if (f.length > slash + 1) forms.add(f.slice(slash + 1));
  }
  return [...forms];
}

/**
 * Decide for the text of one shell command.
 *
 * @param {string} command
 * @param {{ cwd?: string, deadline?: number, plain?: boolean }} [options]
 *   `plain: false` when the text was put together from an argument array that
 *   has an element with other than PLAIN characters.
 * @returns {string|null} why the call needs confirmation, or null to let it through.
 */
function inspectCommand(command, { cwd = process.cwd(), deadline = Date.now() + LIMITS.milliseconds, plain = true } = {}) {
  try {
    return inspect(command, cwd, deadline, plain);
  } catch (err) {
    if (err instanceof Ask) return err.message;
    return `the hook failed while reading the command (${err?.message ?? err}), so it cannot tell what the command runs`;
  }
}

function inspect(command, startDir, deadline, plain) {
  const tick = () => {
    if (Date.now() > deadline) throw new Ask(`the hook could not read the command within ${LIMITS.milliseconds} milliseconds`);
  };
  tick();
  // Backslash-newline joins two lines; the shell drops a zero byte.
  const text = command.replaceAll('\0', '').replace(/\\\r?\n/g, '');

  // Rule 3: the command itself.
  const call = plain ? plainSfdtCall(text) : null;
  if (call?.gated) return `the command runs \`sfdt ${call.gated}\`, which ${EFFECTS[call.gated]}`;
  // A call that passes ends here when its program is a command name; a program written as a path is read below.
  if (call && !call.file) return null;
  const readings = readingsOf(text);
  tick();
  const own = mentions(readings, { commandLine: true, plain, tick });
  if (own.s && own.g) return `the command mentions sfdt and ${own.what}`;

  // Rule 4: what the command names.
  const kinds = new Map(); // path -> { kind: 'file'|'dir'|'other', real } | null
  const lists = new Map(); // directory -> names
  const dirs = []; // where words are tried as paths
  const dirSet = new Set();
  const packageDirs = []; // where a package.json is looked for, with the directories above them
  const packageDirSet = new Set();
  const words = [];
  const wordSet = new Set();
  const units = []; // texts read: the command, files, package.json scripts
  const filesTaken = new Set();
  const packagesRead = new Set();
  const scripts = [];
  const buffer = { bytes: null };
  let files = 0;
  let totalBytes = 0;
  let listed = 0;
  let searched = false;
  let interpreter = false;
  let anyFile = false;
  let anyFileDone = 0;
  let makefiles = false;
  let changed = true;

  let root = path.resolve(startDir);
  const shown = (abs) => {
    const rel = path.relative(root, abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : abs;
  };

  /** What is at a path, without opening it: a regular file, a directory, something else, or nothing. */
  const kindOf = (abs) => {
    if (kinds.has(abs)) return kinds.get(abs);
    tick();
    let result = null;
    if (PSEUDO.test(abs)) result = { kind: 'other', real: abs };
    else {
      try {
        if (lstatSync(abs, { throwIfNoEntry: false })) {
          const real = realpathSync.native(abs);
          if (PSEUDO.test(real)) result = { kind: 'other', real };
          else {
            const st = statSync(real);
            result = { kind: st.isFile() ? 'file' : st.isDirectory() ? 'dir' : 'other', real };
          }
        }
      } catch {
        result = null; // a link that leads nowhere or in a circle, a name the system refuses
      }
    }
    kinds.set(abs, result);
    return result;
  };

  /** The start of a regular file as text: at most LIMITS.fileBytes, read in a bounded loop. null when it is not one. */
  const readText = (real) => {
    tick();
    if (++files > LIMITS.files) throw new Ask(`the command names more than ${LIMITS.files} files, more than this hook reads`);
    let fd;
    try {
      // O_NONBLOCK: opening returns at once even if the name was swapped for a FIFO after the check.
      fd = openSync(real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      const st = fstatSync(fd);
      if (!st.isFile()) return null;
      buffer.bytes ??= Buffer.allocUnsafe(LIMITS.fileBytes);
      const room = LIMITS.totalBytes - totalBytes;
      const overTotal = () => new Ask(`the files the command names hold more than ${LIMITS.totalBytes} bytes, more than this hook reads`);
      if (st.size > LIMITS.fileBytes) {
        // Too large to read. A zero byte near its start marks a binary file (a program, an archive, an image): skipped.
        if (room < LIMITS.binaryCheckBytes) throw overTotal();
        tick();
        const head = readSync(fd, buffer.bytes, 0, LIMITS.binaryCheckBytes, 0);
        totalBytes += head;
        if (buffer.bytes.subarray(0, head).includes(0)) return null;
        throw new Ask(`${shown(real)} is larger than ${LIMITS.fileBytes} bytes, more than this hook reads of one file`);
      }
      if (st.size > room) throw overTotal();
      // A file that grows while it is read is cut off at the bound.
      const most = Math.min(LIMITS.fileBytes, room);
      let got = 0;
      while (got < most) {
        tick();
        const n = readSync(fd, buffer.bytes, got, Math.min(LIMITS.readBytes, most - got), null);
        if (n === 0) break;
        got += n;
      }
      totalBytes += got;
      // NUL bytes dropped, so UTF-16 text reads as its letters.
      return buffer.bytes.toString('utf8', 0, got).replaceAll('\0', '');
    } catch (err) {
      if (err instanceof Ask) throw err;
      return null; // no permission, gone since the check
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  };

  /** The entries of a directory: [name, isDirectory][]. Empty when it cannot be listed. */
  const list = (dir) => {
    if (lists.has(dir)) return lists.get(dir);
    const entries = [];
    lists.set(dir, entries);
    const at = kindOf(dir);
    if (at?.kind !== 'dir') return entries;
    let handle;
    try {
      tick();
      handle = opendirSync(at.real);
      for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
        tick();
        if (++listed > LIMITS.listedEntries) throw new Ask(`the command leads to more than ${LIMITS.listedEntries} directory entries, more than this hook lists`);
        entries.push([entry.name, entry.isDirectory()]);
      }
    } catch (err) {
      if (err instanceof Ask) throw err;
    } finally {
      try {
        handle?.closeSync();
      } catch {
        // already closed
      }
    }
    return entries;
  };

  /** A directory to try words in. `packages`: its package.json, and those above it, are read as well. */
  const addDir = (real, packages = true) => {
    if (!dirSet.has(real)) {
      // The working directory is the first of them.
      if (dirSet.size >= LIMITS.directories) {
        throw new Ask(`the command leads to more than ${LIMITS.directories} directories, the working directory counted, more than this hook looks in`);
      }
      dirSet.add(real);
      dirs.push(real);
      changed = true;
    }
    if (packages && !packageDirSet.has(real)) {
      packageDirSet.add(real);
      packageDirs.push(real);
      changed = true;
    }
  };

  let offered = 0;
  const addWord = (word) => {
    if ((++offered & 255) === 0) tick(); // the cuts of a long text offer many words
    if (!word || wordSet.has(word)) return;
    if (wordSet.size >= LIMITS.words) throw new Ask(`the command and the scripts it names hold more than ${LIMITS.words} different words, more than this hook looks up`);
    wordSet.add(word);
    words.push({ word, done: 0 });
    changed = true;
  };

  /** The words of a text that was read go to the list of words to look up, and the flags it raises are set. */
  const follow = (unit) => {
    wordsOf(unit.readings[0], addWord, tick);
    if (unit.readings[2]) wordsOf(unit.readings[2], addWord, tick);
    tick();
    if (!interpreter && anyReading(unit.readings, INTERPRETER)) {
      interpreter = true;
      for (const w of words) w.done = 0; // patterns without a "/" now count
      changed = true;
    }
    // `bash "$SCRIPT"`: the file that runs is not written out. Any file next to the ones the command names may be it.
    tick();
    if (!anyFile && unit.readings.some((reading) => unnamedProgram(reading, tick))) {
      anyFile = true;
      changed = true;
    }
    tick();
    if (!makefiles && anyReading(unit.readings, MAKE)) {
      makefiles = true;
      for (const name of MAKEFILES) addWord(name);
    }
    // Script names given by a pattern: `run-s 'build:*'`, `concurrently "npm:watch-*"`.
    if (unit.runner && unit.readings[0].includes('*')) {
      for (const piece of unit.readings[0].split(/[\s'"`;&|()<>]+/)) {
        if (!piece.includes('*')) continue;
        tick();
        // A pattern too long to compare quickly stands for every name.
        unit.stars.push(piece.length > LIMITS.patternLength ? ['*'] : (patternTokens(piece.replace(/^(?:npm|pnpm|yarn|bun|node):/, '')) ?? ['*']));
      }
    }
  };

  /**
   * Take a text into what was read: a file, or a package.json script (`commandLine`).
   * `followed`: its words are looked up as files, directories and patterns.
   */
  const read = (raw, label, followed, commandLine = false) => {
    tick();
    // A file or a script names package.json scripts by their words alone, with a runner word or without.
    const unit = { readings: readingsOf(raw.replaceAll('\0', '').replace(/\\\r?\n/g, '')), runner: false, naming: true, tested: 0, stars: [] };
    tick();
    const m = mentions(unit.readings, { commandLine, tick });
    if (m.s && m.g) throw new Ask(`${label} mentions sfdt and ${m.what}`);
    if (m.s && own.g) throw new Ask(`the command has ${own.what} and ${label} mentions sfdt`);
    tick();
    unit.runner = anyReading(unit.readings, RUNNER);
    units.push(unit);
    changed = true;
    if (followed) follow(unit);
    return unit;
  };

  const takeFile = (real) => {
    if (filesTaken.has(real)) return;
    filesTaken.add(real);
    const fileText = readText(real);
    if (fileText === null) return;
    const script = fileText.startsWith('#!') || SCRIPT_NAME.test(real);
    const unit = read(fileText, `the file ${shown(real)}`, script, script);
    // A script may run what lies next to it (`cd "$(dirname "$0")"`), and with a runner word the package.json scripts there.
    if (script) addDir(path.dirname(real), unit.runner);
  };

  const take = (abs) => {
    const at = kindOf(abs);
    if (at?.kind === 'dir') addDir(at.real);
    else if (at?.kind === 'file') takeFile(at.real);
  };

  const takeIfFile = (abs) => {
    const at = kindOf(abs);
    if (at?.kind === 'file') takeFile(at.real);
  };

  /** Every entry of `dir` and below that the pattern `form` could name, one directory level per path part. */
  const takePattern = (form, dir) => {
    for (const filled of braceForms(form)) {
      const parts = filled.split('/');
      const last = parts.findLast((part) => part !== '');
      const filesOnly = last !== undefined && onlyVariables(last);
      if (filesOnly && filled.endsWith('/')) continue; // `$DIR/`: a directory the hook cannot name
      let found = [filled.startsWith('/') ? '/' : dir];
      for (const part of parts) {
        if (part === '' || part === '.') continue;
        const tokens = part === '..' ? null : patternTokens(part);
        const next = [];
        for (const at of found) {
          tick();
          if (!tokens) {
            next.push(path.join(at, part));
            continue;
          }
          const fixed = tokens.filter((t) => t !== '*').length;
          for (const [name] of list(at)) {
            tick();
            if (name.length < fixed || (name.startsWith('.') && !part.startsWith('.'))) continue;
            if (wildcard(tokens, name)) next.push(path.join(at, name));
          }
        }
        found = next;
        if (found.length > LIMITS.listedEntries) throw new Ask(`a pattern in the command matches more than ${LIMITS.listedEntries} paths, more than this hook follows`);
        if (!found.length) break;
      }
      for (const abs of found) {
        if (filesOnly) takeIfFile(abs);
        else take(abs);
      }
    }
  };

  const lookUp = (word, dir) => {
    if (word.length > LIMITS.wordLength) return;
    for (const form of pathForms(word)) {
      tick();
      if (path.isAbsolute(form)) {
        take(path.normalize(form));
        // `$(git rev-parse --show-toplevel)/scripts/x.sh` leaves `/scripts/x.sh`: tried below each directory too.
        take(path.join(dir, form));
      } else take(path.resolve(dir, form));
      if (hasPattern(form) && (form.includes('/') || interpreter)) {
        takePattern(form, dir);
        if (path.isAbsolute(form)) takePattern(form.replace(/^\/+/, ''), dir);
      }
    }
  };

  /** Read the package.json of `dir`, if it has one, into `scripts`. */
  const readPackage = (dir) => {
    if (packagesRead.has(dir)) return;
    packagesRead.add(dir);
    const file = path.join(dir, 'package.json');
    const at = kindOf(file);
    if (!at || at.kind === 'dir') return;
    if (at.kind !== 'file') throw new Ask(`${shown(file)} is not a regular file, so this hook does not open it and cannot tell what its scripts run`);
    if (packagesRead.has(at.real)) return;
    packagesRead.add(at.real);
    const packageText = readText(at.real);
    if (packageText === null) throw new Ask(`${shown(file)} cannot be read, so this hook cannot tell what its scripts run`);
    let parsed;
    try {
      parsed = JSON.parse(packageText.replace(/^\uFEFF/, ''));
    } catch {
      // Not JSON as it stands (comments, another encoding): its whole text stands for one script that every text which can name a script names.
      scripts.push({ name: null, words: [], body: packageText, label: `${shown(file)}, which is not valid JSON,`, home: path.dirname(at.real), named: false });
      changed = true;
      return;
    }
    const table = parsed && typeof parsed === 'object' && parsed.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {};
    for (const [name, body] of Object.entries(table)) {
      tick();
      if (typeof body !== 'string' || !name) continue;
      if (scripts.length >= LIMITS.scripts) throw new Ask(`the package.json files hold more than ${LIMITS.scripts} scripts, more than this hook reads`);
      scripts.push({ name, words: scriptWords(name), body, label: `the ${shown(file)} script "${name}"`, home: path.dirname(at.real), named: false });
      changed = true;
    }
  };

  /** Every package.json up to LIMITS.searchDepth levels below `root`: the workspace packages a runner may mean. */
  const searchPackages = (root) => {
    const queue = [[root, 0]];
    let opened = 0;
    while (queue.length) {
      tick();
      const [dir, depth] = queue.shift();
      if (++opened > LIMITS.searchedDirectories) {
        throw new Ask(
          `the working directory and the directories below it are more than ${LIMITS.searchedDirectories}, more than this hook searches for package.json files`,
        );
      }
      const entries = list(dir);
      if (entries.some(([name]) => name === 'package.json')) readPackage(dir);
      if (depth >= LIMITS.searchDepth) continue;
      for (const [name, isDir] of entries) {
        if (isDir && !name.startsWith('.') && name !== 'node_modules') queue.push([path.join(dir, name), depth + 1]);
      }
    }
  };

  const nameScript = (script) => {
    if (script.named) return;
    script.named = true;
    read(script.body, script.label, true, true);
    addDir(script.home);
  };

  /** Does the text of `unit` name `script`: one of its words as a word of the text, or a `*` pattern that matches its name? */
  const names = (unit, script) => {
    if (script.name === null) return true;
    for (const word of script.words) {
      tick();
      if (unit.readings.some((reading) => hasWord(reading, word, tick))) return true;
    }
    // A name too long to compare quickly counts as named by any pattern.
    return unit.stars.some((tokens) => {
      tick();
      return script.name.length > LIMITS.patternLength || wildcard(tokens, script.name);
    });
  };

  const start = kindOf(root);
  if (start?.kind === 'dir') root = start.real;
  if (call) {
    // A plain single call that passes, with its program written as a path: a file called sfdt need not be sfdt.
    // The file there is read, and nothing else: it asks when the file has both kinds of word, written out. It is
    // not read as a command line, or the launcher a package manager writes for sfdt (`exec node …/sfdt.js "$@"`)
    // would ask before every call.
    const program = kindOf(path.resolve(root, call.file));
    const programText = program?.kind === 'file' ? readText(program.real) : null;
    if (programText !== null) read(programText, `the file ${shown(program.real)}`, false, false);
    return null;
  }
  addDir(root);
  // The command names package.json scripts only when it has a runner word.
  const runner0 = anyReading(readings, RUNNER);
  const command0 = { readings, runner: runner0, naming: runner0, tested: 0, stars: [] };
  units.push(command0);
  follow(command0);
  // A runner word with an expansion character, or with a word that feeds it arguments: any script may be the one it runs.
  const anyScript = command0.runner && (EXPANSION.test(text) || anyReading(readings, FEEDER));

  while (changed) {
    changed = false;
    tick();
    // Each word in each directory.
    for (let w = 0; w < words.length; w++) {
      const entry = words[w];
      // "." and ".." on their own are taken from the working directory only, so `cd ..` does not walk to the root.
      const reach = /^[./]+$/.test(entry.word) ? 1 : dirs.length;
      for (; entry.done < reach; entry.done++) lookUp(entry.word, dirs[entry.done]);
    }
    // A file the shell fills in after an interpreter word: every file directly in the directories found, hidden ones left out.
    if (anyFile) {
      for (; anyFileDone < dirs.length; anyFileDone++) {
        const dir = dirs[anyFileDone];
        for (const [name, isDir] of list(dir)) {
          tick();
          if (!isDir && !name.startsWith('.')) takeIfFile(path.join(dir, name));
        }
      }
    }
    // The package.json scripts, once there is a text that can name one: the command with a runner word, or a file.
    if (command0.naming || units.length > 1) {
      for (let d = 0; d < packageDirs.length; d++) {
        for (let dir = packageDirs[d]; ; dir = path.dirname(dir)) {
          tick();
          readPackage(dir);
          if (path.dirname(dir) === dir) break;
        }
      }
      // With a runner word in a text that was read, the packages below the working directory count too (workspaces).
      if (!searched && units.some((unit) => unit.runner)) {
        searched = true;
        searchPackages(dirs[0]);
      }
      for (let u = 0; u < units.length; u++) {
        const unit = units[u];
        if (!unit.naming) continue;
        for (; unit.tested < scripts.length; unit.tested++) {
          const script = scripts[unit.tested];
          if (!script.named && names(unit, script)) nameScript(script);
        }
      }
      if (anyScript) for (let s = 0; s < scripts.length; s++) nameScript(scripts[s]);
    }
  }
  return null;
}

/**
 * Decide for one PreToolUse payload.
 *
 * @param {unknown} payload
 * @param {{ deadline?: number }} [options] when the answer is due (a clock time in milliseconds)
 * @returns {{ block: string } | { confirm: string } | null}
 *   block: not a tool call this hook can read (fail closed); confirm: needs the person; null: allow.
 */
export function decide(payload, { deadline = Date.now() + LIMITS.milliseconds } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { block: 'the hook input is not a JSON object' };
  }
  const tool = payload.tool_name;
  if (typeof tool !== 'string' || !tool) return { block: 'the hook input has no tool_name' };
  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();

  if (tool === 'Bash' || tool === 'shell' || tool === 'exec_command') {
    const command = payload.tool_input?.command;
    // An array is a program and its arguments, one word each.
    if (Array.isArray(command) && !command.every((word) => typeof word === 'string')) {
      return { block: 'the shell call has a command array with an element that is not a string' };
    }
    const text = Array.isArray(command) ? command.join(' ') : command;
    if (typeof text !== 'string') return { block: 'the shell call has no command string' };
    // An element with a blank or any other character outside PLAIN is not one plain word.
    const plain = !Array.isArray(command) || command.every((word) => PLAIN_ELEMENT.test(word));
    const reason = inspectCommand(text, { cwd, deadline, plain });
    return reason ? { confirm: reason } : null;
  }

  const name = tool.split('__').at(-1);
  // An own entry of the table only: `constructor` and `toString` are names of every object, and of no gated tool.
  const sub = Object.hasOwn(GATED_MCP_TOOLS, name) ? GATED_MCP_TOOLS[name] : undefined;
  if (sub) {
    return { confirm: `the MCP tool \`${name}\` runs \`sfdt ${sub}\`, which ${MCP_EFFECTS[sub]}` };
  }
  return null;
}

/** The exit code and the text for stdout and stderr ('' for none) that answer `result`. */
function answer(result, agent) {
  if (!result) return { code: 0, out: '', err: '' };
  if (result.block) return { code: 2, out: '', err: `sfdt confirmation hook: blocked because ${result.block}.\n` };
  const ask = agent === 'claude';
  const reason = ask
    ? `sfdt: ${result.confirm}. This hook is a guard against accidents: it asks when it finds sfdt and deploy, rollback or release in a call or in the files and scripts the call names. ` +
      'Approve only if you mean to run it and the target org is the one you mean, especially production.'
    : `sfdt: ${result.confirm}. It may run sfdt deploy, rollback or release, which needs a person's confirmation, and this agent cannot ask for it; ` +
      'run the command yourself in a terminal after checking the target org.';
  const out =
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: ask ? 'ask' : 'deny',
        permissionDecisionReason: reason,
      },
    }) + '\n';
  return { code: 0, out, err: '' };
}

/** Is standard output closed, or the null device, so that nothing written to it arrives? */
function outputLost() {
  let out;
  try {
    out = fstatSync(1);
  } catch {
    return true;
  }
  // Node opens the null device in place of a standard output that was closed when it started.
  if (process.platform === 'win32' || !out.isCharacterDevice()) return false;
  try {
    const nul = statSync(os.devNull);
    return nul.isCharacterDevice() && nul.rdev === out.rdev;
  } catch {
    return false;
  }
}

function main() {
  const deadline = Date.now() + LIMITS.milliseconds;
  // Whatever goes wrong in the hook itself, the answer is "ask".
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, (err) => finish({ confirm: `the hook failed (${err?.message ?? err}), so it cannot tell what this call runs` }));
  }
  const flag = process.argv.indexOf('--agent');
  const agent = flag !== -1 ? process.argv[flag + 1] : 'unknown';
  let done = false;
  let timer;
  const finish = (result) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    const { code, out, err } = answer(result, agent);
    // Leave as soon as the answer is written, whether or not stdin was ever closed.
    if (!out && !err) process.exit(code);
    const leave = (stream, text, exitCode) => {
      process.exitCode = exitCode; // also when the process ends before the write is over
      setTimeout(() => process.exit(exitCode), 1000).unref(); // a stream that never takes the text
      stream.on('error', () => process.exit(exitCode));
      stream.write(text, () => process.exit(exitCode));
    };
    if (!out) return leave(process.stderr, err, code);
    // "ask" or "deny" that does not arrive would read as "allow" (exit code 0 and no output): block the call instead.
    let lost = false;
    const undelivered = (why) => {
      if (lost) return;
      lost = true;
      leave(process.stderr, `sfdt confirmation hook: blocked because its answer could not be written to standard output (${why}).\n`, 2);
    };
    if (outputLost()) return undelivered('it is closed or is the null device');
    process.stdout.on('error', (error) => undelivered(error?.code ?? error?.message ?? error));
    process.stdout.write(out, (error) => (error ? undelivered(error.code ?? error.message) : process.exit(code)));
  };
  // The input never ended: answer anyway.
  timer = setTimeout(
    () => finish({ confirm: `the hook input did not arrive within ${LIMITS.milliseconds} milliseconds, so the hook cannot tell what this call runs` }),
    LIMITS.milliseconds,
  );
  const chunks = [];
  let size = 0;
  const tooLarge = () =>
    finish({ confirm: `the hook input is larger than ${LIMITS.inputBytes} bytes, more than this hook reads, so it cannot tell what this call runs` });
  const judge = () => {
    if (done) return;
    if (size > LIMITS.inputBytes) return tooLarge();
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      finish({ block: 'the hook input is not valid JSON' });
      return;
    }
    let result;
    try {
      result = decide(payload, { deadline });
    } catch (err) {
      result = { confirm: `the hook failed (${err?.message ?? err}), so it cannot tell what this call runs` };
    }
    finish(result);
  };
  process.stdin.on('data', (chunk) => {
    size += chunk.length;
    // Past the bound nothing more is kept; the rest is let through unread so the agent can finish writing.
    if (size > LIMITS.inputBytes) chunks.length = 0;
    else chunks.push(chunk);
  });
  process.stdin.on('end', judge);
  process.stdin.on('error', judge);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
