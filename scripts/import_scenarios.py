#!/usr/bin/env python3
"""Import skenario: upload the list of ALL Playwright scenarios of a repo to its Replay folder, without running them.

The Skema tab then shows every planned scenario; the ones that never ran appear as "Belum dijalankan".

  python3 import_scenarios.py <list.json> <project_root> [--merge]
  python3 import_scenarios.py --run <project_root> [--runner "npx playwright"] [-c playwright.config.ts] [--project chromium] [--merge]

<list.json> is the output of `npx playwright test --list --reporter=json`; --run produces it itself (cwd = project_root).
Titles come from collect.py's walk (file › describe › test), so they equal the titles of uploaded runs exactly.
With REPLAY_URL + REPLAY_API_KEY the list goes to POST $REPLAY_URL/api/replay/scenarios/import (same folder as
collect.py: owner + absolute project path); without them it is written to recordings/<project_id>/catalog.json."""
import json, os, re, shlex, shutil, subprocess, sys, tempfile, urllib.error, urllib.request
from datetime import datetime, timezone
from pathlib import Path
from collect import USER_AGENT, local_project, walk_specs

MAX_SCENARIOS = 2000     # server limits (shared/report/catalog.ts)
MAX_TITLE = 500
MAX_FILE = 300
MAX_STEPS = 50
MAX_STEP = 300
MAX_TAGS = 20
MAX_TAG = 60
MAX_SCAN_CHARS = 200_000  # bound on how far one test body is scanned for test.step titles
RUN_TITLE_MAX = 200       # uploads keep this much of a run title (server initUpload); longer catalog titles are cut to it

# Only a literal title directly followed by ',' counts: test.step('loop ' + n, ...) is built at runtime, skipped.
STEP_RE = re.compile(r"""\btest\s*\.\s*step\s*\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`)(?=\s*,)""")
# A '/' after one of these (or at the start) begins a regex literal, not a division.
_REGEX_BEFORE = set('(,=:[!&|?{};+-*%<>~^') | {''}
_ESC = {'n': ' ', 't': ' ', 'r': ' ', '\\': '\\', "'": "'", '"': '"', '`': '`'}


def _unescape(s):
    return re.sub(r'\\(.)', lambda m: _ESC.get(m.group(1), m.group(1)), s)


def _code_of_call(text, start):
    """Source of the call whose '(' is the first one at/after `start`, with comments blanked; '' when not found.
    Strings are kept (step titles live there). Small scanner: strings, template literals, // and /* comments and
    regex literals (a '/' after an operator/opening bracket, up to the closing '/' outside [...] on the same line).
    Heuristic limits: `${...}` holding nested template literals, or a regex right after `)`/a keyword such as
    `return`, can end the scan early or late; the result is then just fewer/more step titles, never an error."""
    i = text.find('(', start)
    if i < 0: return ''
    out, depth, n, end = [], 0, len(text), min(len(text), i + MAX_SCAN_CHARS)
    while i < end:
        c = text[i]
        if c in '\'"`':
            j = i + 1
            while j < n and text[j] != c:
                if text[j] == '\\': j += 1
                elif c != '`' and text[j] == '\n': break
                j += 1
            out.append(text[i:j + 1]); i = j + 1; continue
        if text.startswith('//', i):
            j = text.find('\n', i); i = n if j < 0 else j; continue
        if text.startswith('/*', i):
            j = text.find('*/', i + 2); i = n if j < 0 else j + 2; out.append(' '); continue
        if c == '/':
            k = len(out) - 1
            while k >= 0 and out[k] in ' \t\r\n': k -= 1
            if (out[k][-1] if k >= 0 else '') in _REGEX_BEFORE:
                j, in_class = i + 1, False
                while j < n and text[j] != '\n':
                    if text[j] == '\\': j += 2; continue
                    if text[j] == '[': in_class = True
                    elif text[j] == ']': in_class = False
                    elif text[j] == '/' and not in_class: break
                    j += 1
                if j < n and text[j] == '/':
                    out.append(text[i:j + 1]); i = j + 1; continue
        if c in '([{': depth += 1
        elif c in ')]}':
            depth -= 1
            if depth == 0: out.append(c); break
        out.append(c); i += 1
    return ''.join(out)


def planned_steps(source, line, column=1):
    """Literal test.step('…') titles inside the test that starts at line:column of `source` (text), in order.
    Titles built at runtime (template literals with ${…}, variables) are skipped."""
    if not source or not isinstance(line, int) or line < 1: return []
    lines = source.split('\n')
    if line > len(lines): return []
    start = sum(len(l) + 1 for l in lines[:line - 1]) + max(0, (column or 1) - 1)
    steps = []
    for m in STEP_RE.finditer(_code_of_call(source, start)):
        raw = next(g for g in m.groups() if g is not None)
        if m.group(3) is not None and '${' in raw: continue
        title = ' '.join(_unescape(raw).split())
        if title: steps.append(title[:MAX_STEP])
        if len(steps) >= MAX_STEPS: break
    return steps


def _source_path(data, spec_file, project_root):
    """Absolute path of a spec file from the list report (paths are relative to config.rootDir / a project testDir)."""
    if not spec_file: return None
    cfg = data.get('config') or {}
    bases = [cfg.get('rootDir')] + [p.get('testDir') for p in cfg.get('projects') or [] if isinstance(p, dict)] + [str(project_root)]
    for base in bases:
        if isinstance(base, str) and base:
            p = Path(base) / spec_file
            if p.is_file(): return p
    return None


def scenarios_from_list(data, project_root, out_err=sys.stderr):
    """Catalog entries from a `playwright test --list --reporter=json` report: one per title (Playwright projects
    that list the same test collapse into one), with file, line, tags and planned test.step titles.
    Titles over the server limit are cut to the length uploads keep (so they still match runs), with a warning."""
    out, seen, sources = [], set(), {}
    total = 0
    for suite in data.get('suites', []):
        for title, spec, _test in walk_specs(suite):
            if not title.strip(): continue
            if len(title.strip()) > MAX_TITLE:
                print(f'Replay: judul skenario lebih dari {MAX_TITLE} karakter dipotong ke {RUN_TITLE_MAX}: {title[:80]}…', file=out_err)
                title = title.strip()[:RUN_TITLE_MAX]
            if title in seen: continue
            seen.add(title)
            total += 1
            if len(out) >= MAX_SCENARIOS: continue
            file = spec.get('file') if isinstance(spec.get('file'), str) else ''
            line = spec.get('line') if isinstance(spec.get('line'), int) and spec.get('line') >= 0 else None
            if file not in sources:
                path = _source_path(data, file, project_root)
                try: sources[file] = path.read_text(encoding='utf-8') if path else None
                except (OSError, UnicodeDecodeError): sources[file] = None
            tags = [t[:MAX_TAG] for t in spec.get('tags') or [] if isinstance(t, str) and t.strip()][:MAX_TAGS]
            out.append({'title': title, 'file': file[:MAX_FILE], 'line': line,
                        'langkah': planned_steps(sources[file], line, spec.get('column') or 1), 'tags': tags})
    if total > MAX_SCENARIOS:
        print(f'Replay: {total} skenario ditemukan; hanya {MAX_SCENARIOS} pertama yang diimpor (batas server).', file=out_err)
    return out


def list_errors(data):
    """Error messages of a --list report (e.g. a spec with a syntax error: Playwright then lists no test from it)."""
    errs = data.get('errors') if isinstance(data, dict) else None
    if not isinstance(errs, list): return []
    return [str((e.get('message') if isinstance(e, dict) else e) or 'galat').strip().split('\n')[0][:300] for e in errs]


def payload(project_meta, scenarios, mode='replace'):
    return {'projectName': project_meta['name'], 'projectPath': project_meta['path'], 'mode': mode, 'scenarios': scenarios}


def upload(base_url, api_key, body):
    headers = {'Authorization': f'Bearer {api_key}', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT}
    req = urllib.request.Request(f'{base_url.rstrip("/")}/api/replay/scenarios/import', data=json.dumps(body).encode(), headers=headers, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as err:
        try: msg = json.loads(err.read().decode()).get('error')
        except (ValueError, OSError, AttributeError): msg = None
        raise ValueError(f'HTTP {err.code}: {msg or err.reason}') from None


def write_local(runs_dir, scenarios, mode='replace'):
    """recordings/<project_id>/catalog.json for the local dev server (scripts/recordings.ts reads it)."""
    path = Path(runs_dir) / 'catalog.json'
    before = []
    try: before = json.loads(path.read_text(encoding='utf-8')).get('scenarios') or []
    except (OSError, ValueError, AttributeError): pass
    titles = {s['title'] for s in scenarios}
    merged = scenarios if mode == 'replace' else [s for s in before if isinstance(s, dict) and s.get('title') not in titles] + scenarios
    path.write_text(json.dumps({'v': 1, 'importedAt': datetime.now(timezone.utc).isoformat(), 'scenarios': merged}, ensure_ascii=False, indent=2), encoding='utf-8')
    removed = len([s for s in before if isinstance(s, dict) and s.get('title') not in titles]) if mode == 'replace' else 0
    return path, removed


_CMD_META = re.compile(r'([()\][%!^"`<>&|;, *?])')

def runner_command(runner, args):
    """argv for subprocess. Windows starts npx/pnpm/yarn (.cmd files) through cmd.exe: same escaping as spawn_command.mjs."""
    if os.name != 'nt': return [*shlex.split(runner), *args]
    cmd, *rest = [p[1:-1] if len(p) > 1 and p[0] == p[-1] == '"' else p for p in shlex.split(runner, posix=False)]  # keeps backslashes
    file = shutil.which(cmd) or cmd
    if not file.lower().endswith(('.cmd', '.bat')): return [file, *rest, *args]
    caret = lambda s: _CMD_META.sub(r'^\1', s)
    quote = lambda s: '"' + re.sub(r'(\\+)$', r'\1\1', re.sub(r'(\\*)"', r'\1\1\\"', s)) + '"'
    line = ' '.join([caret(os.path.normpath(file)), *(caret(caret(quote(a))) for a in [*rest, *args])])
    return f'"{os.environ.get("ComSpec", "cmd.exe")}" /d /s /c "{line}"'


def list_tests(project_root, runner='npx playwright', extra=()):
    """Run `<runner> test --list --reporter=json [extra]` in project_root (does not run any test) and parse it."""
    with tempfile.TemporaryDirectory(prefix='replay-list-') as d:
        out = Path(d) / 'list.json'
        cmd = runner_command(runner, ['test', '--list', '--reporter=json', *extra])
        res = subprocess.run(cmd, cwd=project_root, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=300,
                             env={**os.environ, 'PLAYWRIGHT_JSON_OUTPUT_NAME': str(out)})
        text = out.read_text(encoding='utf-8') if out.is_file() else res.stdout
        try: data = json.loads(text)
        except ValueError:
            raise ValueError(f'daftar tes tidak terbaca (exit {res.returncode}): {(res.stderr or res.stdout).strip()[-400:]}') from None
        if not isinstance(data, dict) or not isinstance(data.get('suites'), list):
            raise ValueError('output --list tidak berisi suites')
        if res.returncode != 0:
            why = '; '.join(list_errors(data)) or (res.stderr or '').strip()[-300:]
            raise ValueError(f'playwright test --list gagal (exit {res.returncode}): {why}; katalog tidak diubah')
        return data


def import_scenarios(data, project_root, mode='replace', root=None, env=os.environ, out=sys.stderr):
    # A broken listing (spec with a syntax error, no tests found) must never replace the client-visible catalog.
    errors = list_errors(data)
    if errors:
        raise ValueError(f'daftar tes berisi galat ({"; ".join(errors[:3])}); katalog tidak diubah')
    scenarios = scenarios_from_list(data, Path(project_root).resolve(), out)
    if not scenarios:
        raise ValueError('tidak ada skenario di daftar tes; katalog tidak diubah')
    project_meta, runs_dir = local_project(project_root, root)
    body = payload(project_meta, scenarios, mode)
    remote_url, remote_key = env.get('REPLAY_URL'), env.get('REPLAY_API_KEY')
    if remote_url and remote_key:
        res = upload(remote_url, remote_key, body)
        removed = f' ({res["removed"]} dihapus dari katalog)' if res.get('removed') else ''
        print(f'Replay: {res.get("imported", len(scenarios))} skenario diimpor -> {remote_url.rstrip("/")}{res.get("url", "")}{removed}', file=out)
        return res
    path, removed = write_local(runs_dir, scenarios, mode)
    for s in scenarios[:20]:
        steps = f' ({len(s["langkah"])} langkah)' if s['langkah'] else ''
        print(f'  - {s["title"]}{steps}', file=out)
    if len(scenarios) > 20: print(f'  … dan {len(scenarios) - 20} lainnya', file=out)
    print(f'Replay: {len(scenarios)} skenario (REPLAY_URL/REPLAY_API_KEY belum diisi) disimpan lokal -> {path}', file=out)
    return {'projectId': project_meta['id'], 'imported': len(scenarios), 'removed': removed, 'local': str(path)}


USAGE = ('Pemakaian: python3 import_scenarios.py <list.json> <project_root> [--merge]\n'
         '      atau: python3 import_scenarios.py --run <project_root> [--runner "npx playwright"] [-c config] [--project nama] [--merge]')


def main(argv):
    mode, run, runner, extra, pos = 'replace', False, 'npx playwright', [], []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == '--merge': mode = 'merge'
        elif a == '--run': run = True
        elif a == '--runner' and i + 1 < len(argv): runner = argv[i + 1]; i += 1
        elif a in ('-c', '--config', '--project') and i + 1 < len(argv): extra += [a, argv[i + 1]]; i += 1
        elif a.startswith(('--config=', '--project=')): extra.append(a)
        elif a in ('-h', '--help'): print(USAGE); return 0
        else: pos.append(a)
        i += 1
    if (run and len(pos) != 1) or (not run and len(pos) != 2): print(USAGE, file=sys.stderr); return 2
    try:
        if run:
            root = Path(pos[0]).resolve()
            data = list_tests(root, runner, extra)
        else:
            data = json.loads(Path(pos[0]).read_text(encoding='utf-8')); root = Path(pos[1]).resolve()
        import_scenarios(data, root, mode)
        return 0
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, urllib.error.URLError) as err:
        print(f'Replay: import skenario gagal: {err}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
