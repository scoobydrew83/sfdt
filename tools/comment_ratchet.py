#!/usr/bin/env python3
"""Comment inventory + ratchet. Usage: comment_ratchet.py inventory|baseline|check [paths...]"""
import glob, json, os, re, subprocess, sys
C_LIKE = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".cs", ".cls", ".trigger", ".java", ".go", ".rs", ".swift", ".kt", ".c", ".h", ".cpp", ".css", ".scss"}
JS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"}
HASH = {".py", ".sh", ".bash", ".rb", ".yml", ".yaml", ".toml"}
SKIP_DIRS = {".git", "node_modules", "dist", "out", ".next", "vendor", "venv", ".venv", "__pycache__", "Library", "Packages", "generated", "__generated__", "coverage", "target", "obj", ".sfdx", ".sf"}
BASELINE = ".comment-audit/baseline.json"
DIRECTIVE = re.compile(r"^(!|eslint|@ts-|ts-|prettier-|biome-|istanbul|c8 |v8 |type:|noqa|pragma|pylint:|mypy:|ruff:|fmt:|nosec|shellcheck|region|endregion|#region|#endregion|go:|nolint|NOSONAR|webpack|@vite|/ <reference|@jsx|-\*-|yaml-language-server|syntax=)|copyright|spdx-|licen[sc]e", re.I)
GUARD = re.compile(r"^GUARD\((?P<ref>[^)]*)\):\s*\S")
STRING = r"""'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`"""
JS_COMMENT = r"//[^\n]*|/\*[\s\S]*?\*/"
TEST_TITLE = re.compile(rf"(?:\b(?:it|test|describe)(?:\.\w+)*|[)`\]])\s*\(\s*({STRING})\s*,")
NOT_RUNNING = re.compile(rf"(?P<string>{STRING})|(?P<comment>{JS_COMMENT})|\b(?:it|test|describe)(?:\.\w+)*\.(?:skip|todo)\b(?:\.\w+)*\s*(?=[(`])")
CALL_PART = re.compile(rf"{STRING}|{JS_COMMENT}|[()]")
SHORTEST_PART_OF_A_TITLE = 12
REGEX = re.compile(r"/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+/")
BEFORE_REGEX = re.compile(r"(?:^|[(,=:\[&|?{;*%~^]|(?<!\+)\+|(?<![\w$)\]])!|\}[^\S\n]*\n|=>|(?<![.\w$])(?:return|typeof|case|in|of|void|delete|do|else|yield|await))\s*$")

def end_of_template(text, start):
    """Where the text of a template that goes on at `start` ends, and whether a ${ ended it."""
    part = re.compile(r"\\[\s\S]|`|\$\{").search(text, start)
    while part and part[0][0] == "\\": part = part.re.search(text, part.end())
    return (part.end(), part[0] == "${") if part else (len(text), False)

def scan(text, ext):
    """Yield (line, kind, body). String-aware; kind is line|block|doc."""
    hash_style, js, i, n, line, braces = ext in HASH, ext in JS, 0, len(text), 1, []
    while i < n:
        c, two, three = text[i], text[i:i+2], text[i:i+3]
        if c == "\n": line += 1; i += 1; continue
        if hash_style and three in ('"""', "'''"):
            j = text.find(three, i + 3); j = n if j < 0 else j + 3
            line += text.count("\n", i, j); i = j; continue
        if js and (c == "`" or c == "}" and braces and braces[-1] == 0):
            if c == "}": braces.pop()
            j, inside = end_of_template(text, i + 1)
            if inside: braces.append(0)
            line += text.count("\n", i, j); i = j; continue
        if js and braces and c in "{}": braces[-1] += 1 if c == "{" else -1
        if js and c == "/" and (regex := REGEX.match(text, i)) and BEFORE_REGEX.search(text[max(0, i - 200):i]):
            i = regex.end(); continue
        if c in "\"'" or (c == "`" and not hash_style):
            j = i + 1
            while j < n and text[j] != c and (c == "`" or text[j] != "\n"):
                j += 2 if text[j] == "\\" else 1
            line += text.count("\n", i, min(j, n)); i = j + 1 if text[j:j+1] == c else j; continue
        if hash_style and c == "#":
            j = text.find("\n", i); j = n if j < 0 else j
            yield line, "line", text[i+1:j].strip(); i = j; continue
        if not hash_style and two == "//" and ext not in {".css"}:
            j = text.find("\n", i); j = n if j < 0 else j
            yield line, "doc" if three == "///" else "line", text[i:j].lstrip("/").strip(); i = j; continue
        if not hash_style and two == "/*":
            j = text.find("*/", i + 2); j = n if j < 0 else j + 2
            body = re.sub(r"^\s*\*+ ?", "", text[i+2:j-2], flags=re.M).strip()
            yield line, "doc" if three == "/**" else "block", body
            line += text.count("\n", i, j); i = j; continue
        i += 1

def classify(kind, body, line):
    if line == 1 and body.startswith("!"): return "directive"
    m = GUARD.match(body)
    if m: return "guard" if m.group("ref").strip() else "guard-missing-ref"
    if DIRECTIVE.search(body): return "directive"
    if kind == "doc": return "doc"
    return "comment"

def tracked():
    """Files git tracks or would add, so build output and ignored folders do not count."""
    out = subprocess.run(["git", "ls-files", "-co", "--exclude-standard", "-z"], capture_output=True, text=True, check=True).stdout
    return set(out.split("\0"))

def inventory(paths):
    rows, known = [], tracked()
    for root in paths or ["."]:
        walker = [(os.path.dirname(root) or ".", [], [os.path.basename(root)])] if os.path.isfile(root) else os.walk(root)
        for d, dirs, files in walker:
            dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS and not x.startswith(".comment-audit"))
            for f in sorted(files):
                ext = os.path.splitext(f)[1]
                if ext not in C_LIKE | HASH or f.endswith((".min.js", ".d.ts", ".meta")): continue
                p = os.path.normpath(os.path.join(d, f)).replace(os.sep, "/")
                if p not in known: continue
                try: text = open(p, encoding="utf-8").read()
                except (UnicodeDecodeError, OSError): continue
                for ln, kind, body in scan(text, ext):
                    rows.append({"file": p, "line": ln, "kind": kind, "class": classify(kind, body, ln), "lines": body.count("\n") + 1, "text": body[:300]})
    return rows

def end_of_calls(text, end):
    """Where the argument lists that start at `end` are over: one for skip(...), two for skip.each(...)(...)."""
    depth = 0
    for part in CALL_PART.finditer(text, end):
        if depth == 0 and text[end:part.start()].strip(): break
        depth += {"(": 1, ")": -1}.get(part[0], 0)
        if depth < 0: break
        if depth == 0: end = part.end()
    return end

def running_code(text):
    """The text of a test file without comments and without skipped tests and suites."""
    kept, at = [], 0
    while part := NOT_RUNNING.search(text, at):
        kept.append(text[at:part.start()] + (part["string"] or ""))
        at = part.end() if part["string"] or part["comment"] else end_of_calls(text, part.end())
    return "".join(kept) + text[at:]

def test_titles(path, cache={}):
    """Titles of the tests and describe blocks in a file that run, or None without the file."""
    if path not in cache:
        try: text = open(path, encoding="utf-8").read()
        except OSError: cache[path] = None; return None
        cache[path] = [re.sub(r"\\(.)", r"\1", m[1][1:-1]) for m in TEST_TITLE.finditer(running_code(text))]
    return cache[path]

def broken_reference(ref):
    """Why a GUARD reference leads nowhere, or None. A name may be a part of a title: titles hold brackets and %s."""
    adr = re.fullmatch(r"adr: (\d{4})", ref)
    if adr: return None if glob.glob(f"docs/adr/{adr[1]}-*.md") else f"there is no ADR {adr[1]} in docs/adr"
    test = re.fullmatch(r"test: ([^:]+)::(.+)", ref)
    if not test: return "write GUARD(test: path::name) or GUARD(adr: 0007)"
    path, name = test.groups()
    titles = test_titles(path)
    if titles is None: return f"there is no test file {path}"
    if name in titles or len(name) >= SHORTEST_PART_OF_A_TITLE and any(name in title for title in titles): return None
    return f'no running test in {path} is named "{name}"'

def counts(rows):
    out = {}
    for r in rows:
        if r["class"] == "comment": out[r["file"]] = out.get(r["file"], 0) + 1
    return dict(sorted(out.items()))

def main():
    cmd, paths = (sys.argv[1] if len(sys.argv) > 1 else ""), sys.argv[2:]
    force = "--force" in paths; paths = [p for p in paths if p != "--force"]
    if cmd not in {"inventory", "baseline", "check"}: sys.exit(__doc__)
    rows = inventory(paths)
    if cmd == "inventory":
        summary = {}
        for r in rows: summary[r["class"]] = summary.get(r["class"], 0) + 1
        print(json.dumps({"summary": summary, "comment_lines": sum(r["lines"] for r in rows if r["class"] == "comment"), "comments": rows}, indent=1)); return
    old = json.load(open(BASELINE)) if os.path.exists(BASELINE) else None
    if old and paths != old["paths"] and not (cmd == "baseline" and force): paths = old["paths"]; rows = inventory(paths)
    now = counts(rows)
    bad = [f'{r["file"]}:{r["line"]}: GUARD needs a reference, e.g. GUARD(test: path::name) or GUARD(adr: 0007)' for r in rows if r["class"] == "guard-missing-ref"]
    lost = [f'{r["file"]}:{r["line"]}: {why}' for r in rows if r["class"] == "guard" for why in [broken_reference(GUARD.match(r["text"])["ref"].strip())] if why]
    grew = [f"{f}: {c} comments, baseline allows {old['files'].get(f, 0)}" for f, c in now.items() if old and c > old["files"].get(f, 0)]
    if cmd == "baseline":
        if grew and not force: sys.exit("Refusing to raise the baseline (use --force only with human approval):\n" + "\n".join(grew))
        os.makedirs(os.path.dirname(BASELINE), exist_ok=True)
        json.dump({"paths": paths, "total": sum(now.values()), "files": now}, open(BASELINE, "w"), indent=1); print(f"baseline: {sum(now.values())} comments in {len(now)} files"); return
    if old is None: sys.exit(f"No {BASELINE}. Run: comment_ratchet.py baseline <paths>")
    if lost:
        print("\n".join(lost)); print("\nA GUARD names a test or ADR that is gone. Renamed or moved: update the GUARD. Deleted: restore the test, because the code under the GUARD has lost its protection. Do not delete the GUARD.")
        if not (bad or grew): sys.exit(1)
    if bad or grew:
        print("\n".join(bad + grew)); sys.exit("\nComment ratchet failed. Do not add a comment. Tautology or stale: delete it. Excuse: fix the code or file an issue. Decision: write an ADR. Load-bearing workaround: cover it with a test, then GUARD(test: ...): <one line>.")
    print(f"comment ratchet ok: {sum(now.values())} remaining (baseline {old['total']})")
main()
