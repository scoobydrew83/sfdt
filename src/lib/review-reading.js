// Reading an AI review (the text `sfdt review` gets back) into findings, and the --fail-on gate.
//
// The rule: a review is trusted only when all of it was understood. Every line that carries a
// severity-like tag or word is either read as a finding, or makes the review unreadable, and the
// text must agree with the machine-readable findings block the prompt asks for. The gate fails a
// review that is not trusted. Text inside code blocks and quotes is never read as a finding.

/** Review severities, most severe first (the rubric's SEVERITY list). */
export const REVIEW_SEVERITIES = ['critical', 'high', 'medium', 'low'];

const BLOCK_KEY = 'sfdtFindings';

/** The prompt section that asks for the findings block; sent only when the answer is read. */
export const FINDINGS_BLOCK_SECTION = `## MACHINE-READABLE RESULT (required, in addition to the output format below)
End your answer with one fenced json block that lists every finding of the Findings section, in the same order, with the same severity:
\`\`\`json
{"${BLOCK_KEY}": [{"severity": "high", "category": "Governor Limits", "file": "force-app/main/default/classes/Example.cls", "line": 20}]}
\`\`\`
With no findings the block is {"${BLOCK_KEY}": []}. Your answer is read by a program, so also:
- Write each finding heading exactly as **[SEVERITY] Category — File:Line**, with SEVERITY one of CRITICAL, HIGH, MEDIUM, LOW.
- Outside finding headings, What/Why/Fix text and the counts in the Summary, do not use the words critical, high, medium, low or severity, not even for Code Analyzer findings you dismiss.
- With no findings the Summary is exactly "No issues found in this diff." and nothing else.
- Put notes on acceptable patterns and dismissed Code Analyzer findings under a last heading, ## Notes.`;

/** Count findings per severity. */
export function countFindings(findings) {
  const counts = Object.fromEntries(REVIEW_SEVERITIES.map((s) => [s, 0]));
  for (const f of findings) if (f.severity in counts) counts[f.severity] += 1;
  return counts;
}

// ─── Lines ────────────────────────────────────────────────────────────────────

/**
 * Split the answer into lines of text, code (fences included) and quote. A fence is closed by
 * the same character, at least as long, with nothing after it (CommonMark).
 */
function classifyLines(raw) {
  const lines = [];
  const blocks = [];
  let open = null;
  raw.split(/\r?\n/).forEach((text, index) => {
    const fence = text.trim().match(/^(`{3,}|~{3,})\s*(.*)$/);
    if (open) {
      lines.push({ text, kind: 'code' });
      if (fence && fence[1][0] === open.mark[0] && fence[1].length >= open.mark.length && !fence[2]) {
        blocks.push({ start: open.start, end: index, body: open.body.join('\n') });
        open = null;
      } else {
        open.body.push(text);
      }
    } else if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
      open = { mark: fence[1], start: index, body: [] };
      lines.push({ text, kind: 'code' });
    } else {
      lines.push({ text, kind: /^\s*>/.test(text) ? 'quote' : 'text' });
    }
  });
  return { lines, blocks, unclosed: !!open };
}

// Bold markers go everywhere; `__` only at the edge of a word, so Foo__c keeps its name.
function stripBold(text) {
  return text.replace(/\*\*/g, '').replace(/(?<![A-Za-z0-9_])__(?=\S)|(?<=\S)__(?![A-Za-z0-9_])/g, '');
}

/** Drop a heading or list marker, leading symbols (emoji) and a "Finding 2:" label. */
function dropPrefix(text) {
  return text
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)*/, '')
    .replace(/^[^\p{L}\p{N}[|`(<"'/]+/u, '')
    .replace(/^(?:finding|issue)\s*#?\d+\s*[.:)—–-]?\s*/i, '')
    .trim();
}

// ─── Severity-like tags and words ─────────────────────────────────────────────

const KNOWN = 'critical|high|medium|low';
// Other words for a severity that have hardly any other use in a review.
const STRONG = 'criticals|criticality|critically|severity|severities|severe|severely|blockers?|show-?stoppers?|fatal|sev-?\\s?[0-9]';
// Words that are a severity only in the place of a label ("Major: ...", a table cell, a tag).
const WEAK = 'blocking|crit|med|major|moderate|minor|trivial|urgent|info|informational|warning|warn|error|danger|important|nit|p[0-5]|s[0-5]';

const word = (alternatives, flags) => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternatives})(?![\\p{L}\\p{N}_])`, flags);
const SEVERITY_WORD = word(`${KNOWN}|${STRONG}`, 'iu');
const SHOUTED_WORD = word(`${KNOWN}|SEVERE|BLOCKERS?|FATAL|SEV-?[0-9]`.toUpperCase(), 'gu');
const LABEL = new RegExp(`^\\(?(?:${KNOWN}|${STRONG}|${WEAK})\\)?\\s*(?:[:—–|]|-(?!\\p{L})|$)`, 'iu');
const SEVERITY_PHRASE = word(`(?:${KNOWN})[ -]severity|severity\\s*(?:is|of|[:=-])?\\s*(?:${KNOWN}|${STRONG}|${WEAK})`, 'iu');
const FILE_TOKEN = /[\w@~+./\\-]{0,300}[\w-]\.(?:[\w-]{1,60}(?=-meta\.xml)|cls|trigger|page|component|cmp|app|evt|design|flow|js|ts|html|css|json|ya?ml|xml|soql|apex|md|txt)(?:-meta\.xml)?(?![\w])/gi;
const FILE_LINE = /[\w-]\.[a-z][a-z.-]*:\d+/i;

/** The line as it is searched for severities: no emphasis, invisible characters or file names. */
function searchable(text) {
  return text
    .replace(/<\/?(?:a|b|strong|em|i|u|s|p|br|hr|div|span|font|code|pre|kbd|details|summary|ul|ol|li|table|thead|tbody|tr|t[dh]|h[1-6])(?:\s[^<>]*)?\/?>/gi, ' ')
    .replace(/[*~]+/g, '')
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(/^(\W*)`([^`]*)`/, '$1$2') // a line that opens with inline code is read as text
    .replace(/`(\[?[\w-]+\]?)`/g, '$1') // so is a single word in inline code
    .replace(/`[^`]*`/g, ' ')
    .replace(FILE_TOKEN, ' ')
    .trim();
}

/** A bracketed tag that may stand for a severity: not a link, a checkbox, SOQL or a redaction. */
function isTag(inner, after) {
  return /\p{L}/u.test(inner) && !/^x$/i.test(inner) && after !== '(' && !/^\s*(?:SELECT|FIND)\s/i.test(inner) && !/^REDACTED/.test(inner);
}

/** Does this text open with a tag or a severity label (`[X] …`, `Major: …`, `P0 - …`)? */
function opensWithLabel(text) {
  const tag = text.match(/^\[([^\]]{1,40})\](.?)/u);
  return (tag && isTag(tag[1], tag[2])) || LABEL.test(text);
}

/** A severity-like tag or word anywhere outside a finding's own text. */
function carriesSeverity(line) {
  const text = searchable(line);
  if (SEVERITY_WORD.test(text)) return true;
  if (opensWithLabel(dropPrefix(text))) return true;
  if (text.includes('|') && text.split('|').some((cell) => opensWithLabel(cell.trim()))) return true;
  const field = text.match(/^\W*[\p{L} ]{2,30}:\s*(.+)$/u);
  if (field && LABEL.test(field[1])) return true;
  return [...text.matchAll(/\[([A-Z][A-Z0-9 _-]*)\](.?)/g)].some((m) => isTag(m[1], m[2]));
}

/**
 * The narrower test for a finding's What/Why/Fix text, where "a critical section" or "low CPU"
 * is ordinary prose: a tag, a label, a shouted severity other than the finding's own, or a
 * statement about severity.
 */
function restatesSeverity(value, own) {
  const text = searchable(value);
  if (opensWithLabel(dropPrefix(text)) || SEVERITY_PHRASE.test(text)) return true;
  if ([...text.matchAll(SHOUTED_WORD)].some((m) => m[0].toLowerCase() !== own)) return true;
  return [...text.matchAll(/\[([^\]]{1,40})\]/g)].some((m) => SEVERITY_WORD.test(m[1]));
}

// ─── The review text ──────────────────────────────────────────────────────────

const FINDING_HEADING = new RegExp(`^\\[(${KNOWN})\\]\\s*(.+?)\\s+[—–-]\\s+(.+?)\\s*$`, 'i');
const FIELD = /^(What|Why|Fix)\s*:\s*(.*)$/i;
const SECTION = /^\s*(#{1,6}\s*)?(?:\*\*|__)?\s*(Summary|Findings)(?=\s*(?:[:*_(—–-]|$))[\s:*_—–-]*(.*)$/i;
const NONE_FOUND = /^\W*No (?:issues|findings) (?:were )?found(?: in (?:this|the) (?:diff|change|changes|review))?[.!]?\W*$/i;
const NOTHING_LISTED = /^\W*(?:none|n\/a|no (?:issues|findings))[.!]?\W*$/i;

/**
 * Take the `N severity` counts and the total out of a Summary line; what is left is returned.
 * "No issues found in this diff." is a total of 0.
 */
function takeSummaryCounts(line, counts) {
  if (NONE_FOUND.test(line)) {
    counts.push(['total', 0]);
    return '';
  }
  return line
    .replace(new RegExp(`(\\d+)\\s+(${KNOWN})(?![\\p{L}\\p{N}_])`, 'giu'), (_, n, sev) => {
      counts.push([sev.toLowerCase(), Number(n)]);
      return ' ';
    })
    .replace(/(\d+)\s+(?:issues?|findings?)(?:\(s\))?\s+found(?: in (?:this|the) diff)?/gi, (_, n) => {
      counts.push(['total', Number(n)]);
      return ' ';
    });
}

function readLocation(text) {
  const location = text.trim().replace(/^`+|`+$/g, '');
  const loc = location.match(/^(.*?):(\d+)(?:-\d+)?$/);
  return { location, file: loc ? loc[1] : location, line: loc ? Number(loc[2]) : null };
}

/** Read the classified lines; `problems` lists everything that was not understood. */
function readLines({ lines, unclosed }) {
  const findings = [];
  const unread = [];
  const counts = [];
  const content = { summary: [], findings: [] };
  let section = null;
  let level = 0;
  let current = null; // the finding whose fields are being read
  let seen = new Set();
  let inText = false; // inside the What/Why/Fix text of `current`

  for (const { text: original, kind } of lines) {
    const text = original.replace(/\s+/g, ' ').trimEnd();
    if (kind !== 'text') {
      // Not read as findings, but not nothing either: a clean review has none under Findings.
      if (section === 'findings') content.findings.push(text);
      continue;
    }
    const line = stripBold(text.normalize('NFKC').replace(/\p{Cf}/gu, ''));
    let plain = dropPrefix(line);
    if (!plain) {
      inText = inText && line.trim() !== '';
      continue;
    }

    const heading = plain.replace(/^`([^`]*)`/, '$1').match(FINDING_HEADING);
    if (heading) {
      if (carriesSeverity(`${heading[2]} — ${heading[3]}`)) {
        unread.push(plain);
        current = null;
      } else {
        current = { severity: heading[1].toLowerCase(), category: heading[2].trim(), ...readLocation(heading[3]), what: '', why: '', fix: '' };
        findings.push(current);
      }
      seen = new Set();
      inText = false;
      if (section === 'findings') content.findings.push(plain);
      continue;
    }

    const field = plain.match(FIELD);
    if (field) {
      const name = field[1].toLowerCase();
      if (!current || seen.has(name) || restatesSeverity(field[2], current.severity)) unread.push(plain);
      else current[name] = field[2].trim();
      seen.add(name);
      inText = !!current;
      continue;
    }

    const isHeading = /^\s*#{1,6}\s/.test(line);
    const isBlockStart = isHeading || /^\s*(?:[-*+]\s|\d+[.)]\s|\||\*\*|__)/.test(text) || /^[\p{L} ]{2,30}:/u.test(plain);
    if (inText && !isBlockStart) {
      if (restatesSeverity(plain, current.severity)) unread.push(plain);
      continue;
    }
    inText = false;

    const named = text.match(SECTION);
    const marked = named && (named[1] || /^\s*(?:\*\*|__)/.test(text) || !named[3]);
    if (marked) {
      section = named[2].toLowerCase();
      level = named[1] ? named[1].trim().length : 7;
      current = null;
      plain = stripBold(named[3]).trim();
      if (!plain) continue;
    } else if (isHeading) {
      if (line.match(/#+/)[0].length <= level) section = null;
      current = null;
    } else if (/^\s*(?:\*\*|__).*(?:\*\*|__)\s*:?\s*$/.test(text)) {
      current = null; // a bold line of its own is a heading too
    }

    const rest = section === 'summary' ? takeSummaryCounts(plain, counts) : plain;
    if (section) content[section].push(rest);
    const placed = section === 'findings' && isBlockStart && FILE_LINE.test(plain);
    const counted = section === 'summary' && new RegExp(`\\d\\s+(?:${WEAK})(?![\\p{L}\\p{N}_])`, 'iu').test(rest);
    if (placed || counted || carriesSeverity(rest)) unread.push(plain);
  }

  const problems = [];
  if (unclosed) problems.push('a code block is never closed, so the rest of the review could not be read');
  if (unread.length) {
    problems.push(
      `${unread.length} line(s) that look like a finding or a severity could not be read (first: "${unread[0].slice(0, 120)}")`,
    );
  }
  const read = countFindings(findings);
  const off = counts.filter(([what, n]) => n !== (what === 'total' ? findings.length : read[what]));
  if (off.length) {
    const say = (what, n) => (what === 'total' ? `${n} issue(s)` : `${n} ${what}`);
    const got = off.map(([what]) => say(what, what === 'total' ? findings.length : read[what]));
    problems.push(`its Summary says ${off.map(([what, n]) => say(what, n)).join(', ')} but ${got.join(', ')} were read`);
  }
  if (!problems.length && !findings.length) {
    const zero = counts.some(([what, n]) => what === 'total' && n === 0);
    const saysOnlyThat = zero && content.summary.length === 1 && !/[\p{L}\p{N}]/u.test(content.summary[0]);
    if (!saysOnlyThat || !content.findings.every((l) => NONE_FOUND.test(l) || NOTHING_LISTED.test(l))) {
      problems.push(
        'it lists no findings, but does not say just "No issues found in this diff." under its Summary heading with nothing under Findings',
      );
    }
  }
  return { findings, problems };
}

function reading(findings, problems) {
  return problems.length ? { parsed: false, findings, reason: problems.join('; ') } : { parsed: true, findings };
}

/**
 * Read the findings out of review text written to the rubric's format
 * (`**[SEVERITY] Category — File:Line**` then What/Why/Fix lines; `###`, list and numbered forms
 * of the heading are read too). This is the text alone; readReview() also needs the findings block.
 *
 * `parsed` is true only when every line that looks like a finding or a severity was read, the
 * findings agree with the counts the Summary states, and a review with no findings says exactly
 * that. Otherwise `reason` says why.
 *
 * @param {string} text
 * @returns {{parsed: boolean, findings: object[], reason?: string}}
 */
export function parseReviewFindings(text) {
  const { findings, problems } = readLines(classifyLines(String(text ?? '')));
  return reading(findings, problems);
}

/** The severities the findings block lists, or the reason it cannot be used. */
function readFindingsBlock(blocks, unclosed) {
  if (!blocks.length) {
    return { problem: `it has no machine-readable findings block${unclosed ? ' (a code block is never closed)' : ''}` };
  }
  if (blocks.length > 1) return { problem: 'it has more than one machine-readable findings block' };
  let list;
  try {
    list = JSON.parse(blocks[0].body)?.[BLOCK_KEY];
  } catch {
    return { problem: 'its machine-readable findings block is not valid JSON' };
  }
  if (!Array.isArray(list)) return { problem: `"${BLOCK_KEY}" in its machine-readable findings block is not a list` };
  const severities = list.map((f) => String(f?.severity ?? '').trim().toLowerCase());
  const unknown = severities.find((s) => !REVIEW_SEVERITIES.includes(s));
  if (unknown !== undefined) return { problem: `its machine-readable findings block has the unknown severity "${unknown.slice(0, 40)}"` };
  return { counts: countFindings(severities.map((severity) => ({ severity }))) };
}

/**
 * Read a whole answer: the review text and the findings block the prompt asked for. `parsed` is
 * true only when both were understood and list the same number of findings of each severity.
 * `text` is the review without the block, for people.
 *
 * @param {string} answer
 * @returns {{parsed: boolean, findings: object[], reason?: string, text: string}}
 */
export function readReview(answer) {
  const { lines, blocks, unclosed } = classifyLines(String(answer ?? ''));
  const own = blocks.filter((b) => b.body.includes(`"${BLOCK_KEY}"`));
  const review = lines.filter((_, i) => !own.some((b) => i >= b.start && i <= b.end));
  const { findings, problems } = readLines({ lines: review, unclosed });
  const block = readFindingsBlock(own, unclosed);
  if (block.problem) {
    problems.push(block.problem);
  } else {
    const read = countFindings(findings);
    const off = REVIEW_SEVERITIES.filter((s) => block.counts[s] !== read[s]);
    if (off.length) {
      const say = (counts) => off.map((s) => `${counts[s]} ${s}`).join(', ');
      problems.push(`its findings block lists ${say(block.counts)} but ${say(read)} were read in the text`);
    }
  }
  return { ...reading(findings, problems), text: review.map((l) => l.text).join('\n').trim() };
}

/**
 * `--fail-on <severity>`: fail when a finding is at or above it. A review that could not be
 * read fails closed. No threshold, no gate.
 */
export function evaluateGate(review, failOn) {
  const { parsed, findings } = review;
  if (failOn === undefined || failOn === null || failOn === false) return { failOn: null, failed: false };
  const threshold = String(failOn).toLowerCase();
  const rank = REVIEW_SEVERITIES.indexOf(threshold);
  if (rank < 0) throw new Error(`--fail-on must be one of ${REVIEW_SEVERITIES.join(', ')} (got "${failOn}")`);
  if (!parsed) {
    return {
      failOn: threshold,
      failed: true,
      reason: `could not read severities from the review output${review.reason ? ` (${review.reason})` : ''}`,
    };
  }
  const hits = findings.filter((f) => REVIEW_SEVERITIES.indexOf(f.severity) <= rank);
  return hits.length
    ? { failOn: threshold, failed: true, reason: `${hits.length} finding(s) at ${threshold} or above` }
    : { failOn: threshold, failed: false };
}
