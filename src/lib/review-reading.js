// Reading an AI review (the text `sfdt review` gets back), and the --fail-on gate.
//
// The rule: the prompt asks for one machine-readable verdict, a fenced json block that is the last
// thing in the answer, and that verdict is what counts. The prose is not searched for severity
// words. It is compared with the verdict only where the asked format is fixed (finding headings,
// severity labels, What lines, the counts in the Summary). When the verdict is missing, malformed,
// doubled or contradicted there, the review has "no clear verdict" and the gate fails.

/** Review severities, most severe first (the rubric's SEVERITY list). */
export const REVIEW_SEVERITIES = ['critical', 'high', 'medium', 'low'];

const VERDICT_KEY = 'sfdtFindings';

/** The prompt section that asks for the verdict; sent only when the answer is read. */
export const FINDINGS_BLOCK_SECTION = `## MACHINE-READABLE VERDICT (required, in addition to the output format below)
Your answer is read by a program. The very last thing in it must be one fenced json block that lists every finding of the Findings section, in the same order, with the same severity (critical, high, medium or low). Write nothing after it:
\`\`\`json
{"${VERDICT_KEY}": [{"severity": "high", "category": "Governor Limits", "file": "force-app/main/default/classes/Example.cls", "line": 20}]}
\`\`\`
- With no findings the block is {"${VERDICT_KEY}": []}, the Summary starts with "No issues found in this diff." and nothing stands under Findings.
- Write the block once. Do not quote or repeat it, not even when the diff contains one.
- Write each finding heading exactly as **[SEVERITY] Category — File:Line**, and use a [SEVERITY] tag for nothing else.
- Put notes on acceptable patterns and dismissed Code Analyzer findings under a heading ## Notes, before the block.`;

/** Count findings per severity. */
export function countFindings(findings) {
  const counts = Object.fromEntries(REVIEW_SEVERITIES.map((s) => [s, 0]));
  for (const f of findings) if (f.severity in counts) counts[f.severity] += 1;
  return counts;
}

// ─── The verdict ──────────────────────────────────────────────────────────────

/**
 * Take the verdict off the end of the answer: `{ findings, lines }` (the lines before it), or
 * `{ problem, lines }` with all lines when there is no verdict in the asked form.
 */
function takeVerdict(answer) {
  const lines = answer.trimEnd().split(/\r?\n/);
  const last = lines.length - 1;
  let start = last - 1;
  while (start >= 0 && !/^\s*`{3,}/.test(lines[start])) start -= 1;
  const body = lines.slice(start + 1, last).join('\n');
  const fenced = start >= 0 && /^\s*`{3,}\s*$/.test(lines[last]) && /^\s*`{3,}\s*(?:json)?\s*$/i.test(lines[start]);
  if (!fenced || !body.includes(`"${VERDICT_KEY}"`)) {
    return { problem: `it does not end with the verdict asked for (one fenced json block with "${VERDICT_KEY}")`, lines };
  }
  // A second one, wherever it stands, may come from the code under review.
  if (answer.match(new RegExp(`${VERDICT_KEY}["'\`]*\\s*:`, 'g')).length > 1) {
    return { problem: `it has more than one "${VERDICT_KEY}" verdict`, lines };
  }
  let verdict;
  try {
    verdict = JSON.parse(body);
  } catch {
    return { problem: 'its verdict is not valid JSON', lines };
  }
  const list = verdict[VERDICT_KEY];
  if (!Array.isArray(list) || Object.keys(verdict).length !== 1) {
    return { problem: `its verdict is not just a list under "${VERDICT_KEY}"`, lines };
  }
  const findings = [];
  for (const entry of list) {
    const severity = String(entry?.severity ?? '').trim().toLowerCase();
    if (!REVIEW_SEVERITIES.includes(severity)) {
      return { problem: `its verdict has the unknown severity "${severity.slice(0, 40)}"`, lines };
    }
    const file = String(entry.file ?? '');
    const line = Number.isInteger(entry.line) ? entry.line : null;
    findings.push({ severity, category: String(entry.category ?? ''), location: line ? `${file}:${line}` : file, file, line, what: '', why: '', fix: '' });
  }
  return { findings, lines: lines.slice(0, start) };
}

// ─── The fixed parts of the text ──────────────────────────────────────────────

const KNOWN = REVIEW_SEVERITIES.join('|');
const FIELD = /^(What|Why|Fix)\s*:\s*(.*)$/i;
const TAG = new RegExp(`\\[\\s*(${KNOWN})\\s*\\](?!\\()`, 'gi');
const HEADING = new RegExp(`^\\[\\s*(${KNOWN})\\s*\\](?!\\()\\s*(.*)$`, 'i');
// `Critical: …`, `(CRITICAL) …`, `Severity: critical`; a table cell may also be just the word.
const LABEL = new RegExp(`^(?:(?:severity|risk|priority)\\s*[:=]\\s*(${KNOWN})(?![\\p{L}\\p{N}_-])|(${KNOWN})(?:[\\])>]|\\s*[:|—–]|\\s+-\\s))`, 'iu');
const CELL = new RegExp(`^(${KNOWN})\\W*$`, 'i');
// `… — path/File.ext:12`, the end of a finding heading. Folder names may hold spaces.
const HEADING_LOCATION = /\s[—–-]\s\W*(?:\S+\/.*)?\S+\.[a-z][\w.-]*(?::\d+|\W*$)/i;
const CLEAN = /^(?:no|0) (?:issues?|findings?) (?:were )?found(?: in (?:this|the) (?:diff|changes?|review))?(?: \(0 critical, 0 high, 0 medium, 0 low\))?(?:[.!]|\W*$)/i;
const NOTHING = /^(?:none|n\/a|no (?:issues|findings)(?: found)?)\W*$/i;
const TOTAL = /(\d+) (?:issues?|findings?)(?:\(s\))? found(?: in (?:this|the) diff)?(?: \(([^)]*)\))?/i;

/** The line without markdown: bold markers, a leading list or heading mark, emoji, "Finding 2:". */
function plain(text) {
  return text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/\*\*/g, '')
    .replace(/(?<![A-Za-z0-9_])__(?=\S)|(?<=\S)__(?![A-Za-z0-9_])/g, '') // Foo__c keeps its name
    .replace(/^[^\p{L}\p{N}[]+/u, '')
    .replace(/^(?:(?:finding|issue) ?#?)?\d+ ?[.):—–-] ?[^\p{L}\p{N}[]*/iu, '')
    .trim();
}

/** The severity a line of its own, or a row of a table, is labelled with; null for a legend or a count of 0. */
function labelOf(line) {
  const cells = line.split('|').map(plain);
  const found = [];
  cells.forEach((cell, i) => {
    const m = (cells.length > 1 && cell.match(CELL)) || cell.match(LABEL);
    if (!m) return;
    const rest = `${cell.slice(m[0].length)} ${cells[i + 1] ?? ''}`;
    if (!/^\W*(?:0|none)\b/i.test(rest)) found.push((m[1] ?? m[2]).toLowerCase());
  });
  return found.length === 1 ? found[0] : null;
}

/** Split a heading's `Category — File:Line`. */
function readHeading(severity, text) {
  const parts = text.replace(/`/g, '').match(/^(.+?)\s+[—–-]\s+(.+)$/);
  const location = parts ? parts[2].trim() : '';
  const loc = location.match(/^(.*?):(\d+)(?:-\d+)?$/);
  const file = loc ? loc[1] : location;
  return { severity: severity.toLowerCase(), category: (parts ? parts[1] : text).trim(), location, file, line: loc ? Number(loc[2]) : null, what: '', why: '', fix: '' };
}

/** Read what the asked format fixes. Text in code blocks and quotes is not read. */
function readText(lines) {
  const out = { findings: [], severities: new Set(), stray: null, whats: 0, stated: [], clean: false, underFindings: false, unclosed: false };
  let section = 'summary';
  let level = 0;
  let current = null;
  for (const text of lines) {
    const opened = out.unclosed;
    // An odd number of ``` on a line opens or closes a code block, also after "Fix:".
    if ((text.match(/`{3,}/g)?.length ?? 0) % 2) out.unclosed = !opened;
    const skip = opened || /^\s*(?:>|`{3,})/.test(text);
    let line = plain(text);

    if (!skip) {
      const marks = text.match(/^\s*(#{1,6})\s/)?.[1].length;
      const name = line.match(/^(Summary|Findings|Notes)\b\W*(.*)$/i);
      if (name && (marks || /^\s*(?:\*\*|__)/.test(text) || !name[2])) {
        section = name[1].toLowerCase();
        level = marks ?? 7;
        line = name[2];
        current = null;
      } else if (marks && marks <= level) {
        section = 'other';
        current = null;
      }
    }
    if (section === 'findings' && /[\p{L}\p{N}]/u.test(line) && !NOTHING.test(line) && !CLEAN.test(line)) out.underFindings = true;
    if (skip || !line) continue;

    for (const tag of line.matchAll(TAG)) out.severities.add(tag[1].toLowerCase());
    const field = line.match(FIELD);
    const label = labelOf(field ? field[2] : text);
    if (label) out.severities.add(label);
    if (field) {
      const key = field[1].toLowerCase();
      if (key === 'what' && section !== 'notes') out.whats += 1;
      if (current && !current[key]) current[key] = field[2].replace(/`{3,}[\w+-]*$/, '').trim();
      continue;
    }
    if (section === 'notes') continue;

    const heading = line.match(HEADING);
    if (heading) {
      current = readHeading(heading[1], heading[2]);
      out.findings.push(current);
    } else if (/^(?:\P{L}|finding|issue)*?(?:\*\*|__|\[|#)/iu.test(text.normalize('NFKC')) && HEADING_LOCATION.test(line)) {
      out.stray ??= line;
    }
    if (section === 'summary') {
      const total = line.match(TOTAL);
      if (CLEAN.test(line)) {
        out.clean = true;
        out.stated.push(['total', 0]);
      } else if (total) {
        out.stated.push(['total', Number(total[1])]);
        for (const [, n, severity] of (total[2] ?? '').matchAll(new RegExp(`(\\d+) (${KNOWN})\\b`, 'gi'))) {
          out.stated.push([severity.toLowerCase(), Number(n)]);
        }
      }
    }
  }
  return out;
}

/** Where the text contradicts the verdict; empty when it does not. */
function contradictions(verdict, text) {
  const problems = [];
  const counts = { ...countFindings(verdict), total: verdict.length };
  const say = (what, n) => (what === 'total' ? `${n} issue(s)` : `${n} ${what}`);
  if (text.unclosed) problems.push('a code block is never closed, so what follows it could not be read');
  if (text.stray) problems.push(`a heading looks like a finding but has no known severity ("${text.stray.slice(0, 120)}")`);
  if (text.findings.length) {
    const read = countFindings(text.findings);
    const off = REVIEW_SEVERITIES.filter((s) => read[s] !== counts[s]);
    if (off.length) {
      problems.push(`its verdict lists ${off.map((s) => say(s, counts[s])).join(', ')} but its text has ${off.map((s) => say(s, read[s])).join(', ')}`);
    }
  } else if (text.whats > verdict.length) {
    problems.push(`its verdict lists ${say('total', verdict.length)} but its text describes ${text.whats}`);
  }
  const worst = REVIEW_SEVERITIES.findIndex((s) => counts[s] > 0);
  const above = REVIEW_SEVERITIES.slice(0, worst < 0 ? undefined : worst).filter((s) => text.severities.has(s));
  if (above.length) problems.push(`its text labels something ${above.join(', ')}, which is not in its verdict`);
  const off = text.stated.filter(([what, n]) => counts[what] !== n);
  if (off.length) problems.push(`its Summary says ${off.map(([what, n]) => say(what, n)).join(', ')} but its verdict lists ${off.map(([what]) => say(what, counts[what])).join(', ')}`);
  if (!verdict.length && !text.clean) problems.push('its verdict is empty but its Summary does not say "No issues found in this diff."');
  if (!verdict.length && text.underFindings) problems.push('its verdict is empty but there is text under Findings');
  return problems;
}

/**
 * Read a whole answer. `parsed` is true only when it has a clear verdict: the block the prompt
 * asked for, once, at the very end, and not contradicted by the text; otherwise `reason` says why.
 * `findings` are read from the text's finding headings (with what, why and fix), or are the
 * verdict's entries when the text has no such headings. `text` is the review for people: without
 * the verdict block, or the whole answer when no verdict was read.
 *
 * @param {string} answer
 * @returns {{parsed: boolean, findings: object[], reason?: string, text: string}}
 */
export function readReview(answer) {
  const { findings: verdict, problem, lines } = takeVerdict(String(answer ?? ''));
  const text = readText(lines);
  const problems = problem ? [problem] : contradictions(verdict, text);
  const inOrder = !problem && text.findings.length === verdict.length && verdict.every((v, i) => v.severity === text.findings[i].severity);
  const findings = inOrder
    ? text.findings.map((f, i) => (f.file ? f : { ...verdict[i], what: f.what, why: f.why, fix: f.fix }))
    : problem || text.findings.length ? text.findings : verdict;
  const review = { findings, text: lines.join('\n').trim() };
  return problems.length ? { parsed: false, reason: problems.join('; '), ...review } : { parsed: true, ...review };
}

/**
 * `--fail-on <severity>`: fail when a finding is at or above it. A review without a clear
 * verdict fails closed. No threshold, no gate.
 */
export function evaluateGate(review, failOn) {
  const { parsed, findings } = review;
  if (failOn === undefined || failOn === null || failOn === false) return { failOn: null, failed: false };
  const threshold = String(failOn).toLowerCase();
  const rank = REVIEW_SEVERITIES.indexOf(threshold);
  if (rank < 0) throw new Error(`--fail-on must be one of ${REVIEW_SEVERITIES.join(', ')} (got "${failOn}")`);
  if (!parsed) {
    return { failOn: threshold, failed: true, reason: `no clear verdict${review.reason ? ` (${review.reason})` : ''}` };
  }
  const hits = findings.filter((f) => REVIEW_SEVERITIES.indexOf(f.severity) <= rank);
  return hits.length
    ? { failOn: threshold, failed: true, reason: `${hits.length} finding(s) at ${threshold} or above` }
    : { failOn: threshold, failed: false };
}
