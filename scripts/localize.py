"""Turn raw Playwright trace steps into short Indonesian sentences (Langkah / Ekspektasi / Bukti)."""
import re

MASK = '••••'
ANSI = re.compile(r'\x1b\[[0-9;]*m')

ROLE = {
    'button': 'tombol', 'link': 'tautan', 'heading': 'judul', 'textbox': 'kolom isian',
    'checkbox': 'kotak centang', 'radio': 'pilihan', 'combobox': 'kotak pilihan', 'alert': 'pesan peringatan',
    'dialog': 'dialog', 'img': 'gambar', 'listitem': 'butir daftar', 'list': 'daftar', 'row': 'baris',
    'cell': 'sel', 'tab': 'tab', 'navigation': 'navigasi', 'menuitem': 'menu', 'option': 'opsi', 'table': 'tabel',
}


_QUANT = re.compile(r'(?:([?*+])|\{(\d+)(?:,\d*)?\})\??')
_GAP, _ANY = '\0', '…'  # "anything" (dropped at the edges of a name) / a varying part such as a number


def _regex_text(src):
    """Regex source -> the text a reader would see: `RBIA( \\d+)?` -> "RBIA", `Halaman \\d+` -> "Halaman …", `a|b` -> "a / b".
    Optional parts, anchors and lookarounds are dropped. '' when nothing readable is left."""
    n = len(src)

    def escape(i):
        """(text, next index) of the escape whose backslash is at i."""
        ch = src[i + 1:i + 2]
        m = re.compile(r'\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2}))').match(src, i)
        if m:
            return chr(int(m.group(1) or m.group(2), 16)), m.end()
        m = re.compile(r'\\(?:[pP]\{[^}]*\}|k<[^>]*>|[1-9]\d*)').match(src, i)
        if m:
            return _ANY, m.end()
        if ch in 'bB':
            return '', i + 2
        return (' ' if ch in 'sntrfv' else _ANY if ch in 'dw' else _GAP if ch in 'DWS' else ch), i + 2

    def char_class(i):
        """(text, next index) of the [...] at i: one letter in both cases or a separator stays readable."""
        j, items, negated = i + 1, [], src[i + 1:i + 2] == '^'
        j += negated
        while j < n and src[j] != ']':
            text, j = escape(j) if src[j] == '\\' else (src[j], j + 1)
            items.append(text)
        if negated or _GAP in items:
            return _GAP, j + 1
        if ' ' in items:
            return ' ', j + 1
        same = len({x.lower() for x in items}) == 1 or not any(x.isalnum() or x == _ANY for x in items)
        return (items[0] if items and same else _ANY), j + 1  # [Ss] -> S, [.,] -> .

    def alternatives(i, depth):
        """(list of alternative texts, next index) up to the closing parenthesis of this group."""
        alts, parts = [], []

        def flush():
            parts_ = [p for p in parts if p]
            if len(parts_) == 1 and isinstance(parts_[0], list):
                alts.extend(parts_[0])  # /^(a|b)$/ reads like /a|b/
            else:
                alts.append(''.join('/'.join(p) if isinstance(p, list) else p for p in parts_))
            parts.clear()

        while i < n and not (src[i] == ')' and depth):
            ch = src[i]
            if ch == '|':
                flush()
                i += 1
                continue
            wild = False
            if ch in '^$':
                atom, i = '', i + 1
            elif ch == '\\':
                atom, i = escape(i)
            elif ch == '[':
                atom, i = char_class(i)
            elif ch == '(':
                look = re.compile(r'\?<?[=!]').match(src, i + 1)
                head = re.compile(r'\?(?:<\w+>|[a-z-]*:)').match(src, i + 1)
                atom, i = alternatives(look.end() if look else head.end() if head else i + 1, depth + 1)
                i += 1
                if look or '' in atom:  # an empty alternative makes the group optional
                    atom = ''
            else:
                atom, i, wild = ch, i + 1, ch == '.'
            q = _QUANT.match(src, i)
            if q:
                i = q.end()
                if wild:
                    atom = _GAP
                if q.group(1) == '*' and atom in (_GAP, _ANY):
                    atom = _GAP
                elif (q.group(1) in ('?', '*') or q.group(2) == '0') and atom != ' ':
                    atom = ''
            parts.append(atom)
        flush()
        return alts, i

    def tidy(text):
        text = re.sub(r'\s+', ' ', text.strip(_GAP + ' ')).replace(_GAP, _ANY)
        return re.sub(f'{_ANY}(?: ?{_ANY})+', _ANY, text).strip()

    texts = [t for t in map(tidy, alternatives(0, 0)[0]) if t.strip(_ANY + ' ')]
    return ' / '.join(dict.fromkeys(texts))


def _clean(s):
    """Regex literal /a|b/i or quoted string -> readable text."""
    s = s.strip()
    m = re.fullmatch(r'/(.*)/[a-z]*', s, re.S)
    if m:
        return _regex_text(m.group(1)) or s  # nothing readable (e.g. /^\d+$/): show the pattern itself
    if len(s) >= 2 and s[0] in '\'"`' and s[-1] == s[0]:
        return s[1:-1]
    return s


def _arg(raw):
    """Matcher argument for display: regex -> /x/, string -> 'x', other -> as is."""
    raw = raw.strip()
    if not raw:
        return ''
    if raw[0] in '\'"`' and raw[-1] == raw[0] and len(raw) >= 2:
        return f"'{raw[1:-1]}'"
    return raw


# Fields whose typed value must never be shown (matched against the whole locator/selector, label or placeholder).
SECRET_EL = re.compile(
    r'pass(?:word|wd|code|phrase)?(?![a-z])|\bpwd|sandi|confirm|konfirmasi|\botp\b|one[\s_-]?time|\bpin\b|\bcvc\b|\bcvv\b'
    r'|secret|rahasia|token|api[\s_-]?key|credential|kredensial'
    # payment cards: number and expiry (label, id/name, or autocomplete="cc-number")
    r'|\bcard[\s_-]?(?:number|num\b|no\b|exp)|(?:nomor|no\.?)\s*kartu|\bcc[\s_-]?(?:number|num\b|exp|csc)',
    re.I)

_SEG_START = re.compile(r'(getByRole|getByText|getByLabel|getByPlaceholder|getByAltText|getByTitle|getByTestId|locator|filter|first|last|nth|and|or|frameLocator|contentFrame|owner)\s*\(')


_REGEX = r'/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\[\\])+/[a-z]*'


def _regex_end(s, i):
    """End of the regex literal starting at s[i], or 0: its commas, quotes and parentheses are not syntax."""
    m = re.compile(_REGEX).match(s, i) if s[i] == '/' and s[:i].rstrip()[-1:] in ('', '(', ',', ':') else None
    return m.end() if m else 0


def _segments(loc):
    """Split a Playwright locator description into [(method, args)] at top-level `.method(` boundaries."""
    out, i, n = [], 0, len(loc)
    while i < n:
        m = _SEG_START.match(loc, i)
        if not m:
            nxt = loc.find('.', i + 1)
            if nxt < 0:
                break
            i = nxt + 1
            continue
        j = m.end(); depth = 1; quote = None
        while j < n and depth:
            ch = loc[j]
            if not quote and _regex_end(loc, j):
                j = _regex_end(loc, j)
                continue
            if quote:
                if ch == '\\':
                    j += 1
                elif ch == quote:
                    quote = None
            elif ch in '\'"`':
                quote = ch
            elif ch in '([{':
                depth += 1
            elif ch in ')]}':
                depth -= 1
            j += 1
        out.append((m.group(1), loc[m.end():j - 1].strip()))
        i = j
        if i < n and loc[i] == '.':
            i += 1
    return out


def _first_arg(args):
    """First top-level argument of an argument list + the option object text after it (if any)."""
    depth = 0; quote = None; skip = 0
    for k, ch in enumerate(args):
        if k < skip:
            continue
        if not quote and _regex_end(args, k):
            skip = _regex_end(args, k)
            continue
        if quote:
            if ch == '\\':
                continue
            if ch == quote:
                quote = None
        elif ch in '\'"`':
            quote = ch
        elif ch in '([{':
            depth += 1
        elif ch in ')]}':
            depth -= 1
        elif ch == ',' and depth == 0:
            return args[:k].strip(), args[k + 1:].strip()
    return args.strip(), ''


def _opt(opts, key):
    m = re.search(r'\b' + key + r'\s*:\s*(' + _REGEX + r'|\'(?:\\.|[^\'])*\'|"(?:\\.|[^"])*"|`[^`]*`|[\w.-]+)', opts or '')
    return _clean(m.group(1)) if m else ''


def _describe_one(method, args):
    """(text, hasText) for a single locator segment; text is None when the segment says nothing readable."""
    first, opts = _first_arg(args)
    if method == 'getByRole':
        role = ROLE.get(_clean(first), _clean(first))
        name = _opt(opts, 'name')
        return (f'{role} **{name}**' if name else role), ''
    if method == 'getByText':
        return f"teks '{_clean(first)}'", ''
    if method == 'getByTestId':
        return f'elemen **{_clean(first)}**', ''
    if method in ('getByLabel', 'getByPlaceholder', 'getByAltText', 'getByTitle'):
        return f'kolom **{_clean(first)}**', ''
    if method == 'locator':
        sel = _clean(first)
        has = _opt(opts, 'hasText')
        m = re.search(r'\[(?:name|id|data-testid|aria-label|placeholder)=["\']?([^"\'\]]+)', sel)
        if m:
            return f'kolom **{m.group(1)}**', has
        return f'elemen **{sel}**', has
    if method == 'filter':
        return None, _opt(args, 'hasText')
    return None, ''


def _context(method, args, text, has):
    """Readable context phrase for an ancestor segment ('' when it adds nothing)."""
    if has:
        first, _ = _first_arg(args)
        rowish = method == 'getByRole' and _clean(first) in ('row', 'listitem') or re.search(r'row|baris|item|\btr\b|\bli\b', _clean(first), re.I)
        return f"pada {'baris' if rowish else 'bagian'} **{has}**"
    if method == 'getByRole' and text:
        role = _clean(_first_arg(args)[0])
        if role in ('row', 'listitem', 'cell'):
            return f'pada {text}'
        return f'di {text}'
    if method == 'getByTestId' and text:
        return f'di {text}'
    return ''


_POSITION = ('first', 'last', 'nth')


def _modifier_words(mods):
    """Words for the .filter()/.first()/.last()/.nth() segments narrowing one locator segment
    -> (position words, text-filter phrases), e.g. (['pertama'], ["memuat teks 'X'"])."""
    pos, txt = [], []
    for method, args in mods:
        if method == 'first':
            pos.append('pertama')
        elif method == 'last':
            pos.append('terakhir')
        elif method == 'nth':
            m = re.fullmatch(r'\s*(-?\d+)\s*', args)
            if m:
                n = int(m.group(1))
                pos.append(f'ke-{n + 1}' if n >= 0 else 'terakhir' if n == -1 else f'ke-{-n} dari akhir')
        elif method == 'filter':
            has, hasnot = _opt(args, 'hasText'), _opt(args, 'hasNotText')
            if has:
                txt.append(f"memuat teks '{has}'")
            if hasnot:
                txt.append(f"tidak memuat teks '{hasnot}'")
    return pos, txt


def describe_locator(loc):
    """Return (text, secret). Names of elements are wrapped in **bold** markers.
    For chained locators the LAST (target) segment is described, with readable context from its ancestors:
    `getByRole('dialog', {name: 'X'}).getByRole('button', {name: 'Y'})` -> "tombol **Y** di dialog **X**".
    Modifiers narrow the segment they follow: `.first()/.last()/.nth(n)` -> "pertama/terakhir/ke-n",
    `.filter({ hasText })` on the target -> "yang memuat teks 'X'", on an ancestor -> context ("pada baris **X**")."""
    loc = (loc or '').strip()
    secret = bool(SECRET_EL.search(loc))
    groups = []  # [method, args, text, hasText, [modifier segments]]
    for method, args in _segments(loc):
        if method in _POSITION or method == 'filter':
            if groups:
                groups[-1][4].append((method, args))
            continue
        text, has = _describe_one(method, args)
        groups.append([method, args, text, has, []])
    target = next((k for k in range(len(groups) - 1, -1, -1) if groups[k][2]), None)
    if target is None:
        m = re.search(r'\[(?:name|id|data-testid|aria-label|placeholder)=["\']?([^"\'\]]+)', loc)
        if m:
            return f'kolom **{m.group(1)}**', secret
        return (f'elemen **{loc}**' if loc else 'elemen'), secret
    method, args, text, has, mods = groups[target]
    pos, txt = _modifier_words(mods)
    ctx = []
    if has and method == 'locator' and target > 0:
        # `.locator('.row', {hasText: X})` as the target (rare) -> describe as the row
        ctx.append(_context('locator', args, text, has))
    elif has:
        txt.insert(0, f"memuat teks '{has}'")
    words = [text, *pos] + (['yang ' + ' dan '.join(txt)] if txt else [])
    for k in range(target - 1, -1, -1):
        a_method, a_args, a_text, a_has, a_mods = groups[k]
        a_has = a_has or next((_opt(x, 'hasText') for m_, x in a_mods if m_ == 'filter' and _opt(x, 'hasText')), '')
        phrase = _context(a_method, a_args, a_text, a_has)
        a_pos, _ = _modifier_words(a_mods)
        if phrase and a_pos:
            phrase = ' '.join([phrase, *a_pos])
        if phrase and phrase not in ctx:
            ctx.append(phrase)
        if len(ctx) >= 2:
            break
    return ' '.join(words + ctx), secret


def short_url(url):
    """URL for step text: origin dropped for loopback/private hosts (the local test server is meaningless to readers)."""
    url = (url or '').strip()
    m = re.match(r'(?i)^https?://([^/?#]+)(.*)$', url)
    if not m:
        return url
    host = m.group(1).rsplit('@', 1)[-1]
    host = host[1:host.index(']')] if host.startswith('[') and ']' in host else host.split(':')[0]
    if is_local_host(host):
        rest = m.group(2) or '/'
        return rest if rest.startswith('/') else '/' + rest
    return url


def is_local_host(host):
    h = (host or '').lower().strip('[]')
    if h in ('localhost', '::1', '0.0.0.0') or h.endswith('.localhost') or h.endswith('.local'):
        return True
    p = h.split('.')
    if len(p) == 4 and all(x.isdigit() for x in p):
        a, b = int(p[0]), int(p[1])
        return a in (10, 127) or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168) or (a == 169 and b == 254)
    return False


_ACTIONS = {
    'click': 'Klik {el}', 'double click': 'Klik ganda {el}', 'dblclick': 'Klik ganda {el}',
    'check': 'Centang {el}', 'uncheck': 'Hilangkan centang {el}', 'hover': 'Arahkan kursor ke {el}',
    'clear': 'Kosongkan {el}', 'focus': 'Fokus ke {el}', 'tap': 'Ketuk {el}',
}


def localize_action(title, params):
    """Return a sentence for an action step, or None when it is not a user-visible action."""
    params = params or {}
    t = (title or '').strip()
    low = t.lower()
    el, secret = describe_locator(params.get('locator', ''))
    secret = secret or bool(params.get('secret'))
    if low == 'navigate' or low.startswith('navigate'):
        return f"Buka halaman {short_url(params.get('url', ''))}".strip()
    if low.startswith('fill'):
        val = params.get('value')
        if val is None:
            m = re.match(r'fill\s+"(.*)"$', t, re.I)
            val = m.group(1) if m else ''
        return f"Isi {el} dengan '{MASK if secret else val}'"
    if low.startswith('type') or low.startswith('press sequentially'):
        val = params.get('text')
        if val is None:
            m = re.match(r'(?:type|press sequentially)\s+"(.*)"$', t, re.I)
            val = m.group(1) if m else ''
        return f"Ketik '{MASK if secret else val}' di {el}"
    if low.startswith('press'):
        m = re.match(r'press\s+"(.*)"$', t, re.I)
        return f"Tekan tombol '{params.get('key') or (m.group(1) if m else '')}'"
    if low.startswith('select'):
        m = re.match(r'select\s+"(.*)"$', t, re.I)
        return f"Pilih '{m.group(1) if m else ''}' pada {el}"
    if low == 'reload':
        return 'Muat ulang halaman'
    if low in ('go back', 'goback'):
        return 'Kembali ke halaman sebelumnya'
    if low in ('go forward', 'goforward'):
        return 'Maju ke halaman berikutnya'
    if low in _ACTIONS:
        return _ACTIONS[low].format(el=el)
    return None


def source_locator(source_line, matcher):
    """`expect(<locator>).matcher(...)` on the spec line -> <locator> (used when the trace carries no locator)."""
    m = re.search(r'expect(?:\.soft)?\((.*)\)\s*\.(?:not\.)?' + re.escape(matcher.replace('not ', '')) + r'\(', source_line or '')
    return m.group(1).strip() if m else ''


def localize_expect(matcher, params, arg='', source=''):
    params = params or {}
    if not params.get('locator') and matcher.replace('not ', '') not in ('toHaveURL', 'toHaveTitle'):
        loc = source_locator(source, matcher)
        if loc:
            params = {**params, 'locator': loc}
    text = _expect(matcher, params, arg)
    return text[:1].upper() + text[1:]


def _expect(matcher, params, arg=''):
    """Sentence for an `expect(...).matcher(arg)` assertion."""
    params = params or {}
    neg = matcher.startswith('not ')
    matcher = matcher[4:] if neg else matcher
    el, _ = describe_locator(params.get('locator', ''))
    no = 'tidak ' if neg else ''
    arg = _arg(arg)
    if matcher == 'toHaveURL':
        return f'Alamat halaman {no}sesuai {arg}'.strip()
    if matcher == 'toHaveTitle':
        return f'Judul tab {no}sesuai {arg}'.strip()
    if matcher in ('toBeVisible', 'toBeInViewport'):
        return f'{el} {no}terlihat di layar'
    if matcher == 'toBeHidden':
        return f'{el} {"" if neg else "tidak "}terlihat di layar'
    if matcher == 'toHaveText':
        return f'{el} {no}berisi teks persis {arg}'
    if matcher == 'toContainText':
        return f'{el} {no}memuat teks {arg}'
    if matcher == 'toHaveCount':
        return f'Jumlah elemen {el.split(" ", 1)[-1]} {"bukan" if neg else "adalah"} {arg}'
    if matcher == 'toHaveValue':
        return f'Isi {el} {no}sama dengan {arg}'
    if matcher == 'toBeEnabled':
        return f'{el} {no}aktif'
    if matcher == 'toBeDisabled':
        return f'{el} {no}nonaktif'
    if matcher == 'toBeChecked':
        return f'{el} {no}tercentang'
    if matcher == 'toHaveAttribute':
        return f'Atribut {arg} pada {el} {no}sesuai'
    return f'Pemeriksaan {matcher}{(" pada " + el) if params.get("locator") else ""}{(" " + arg) if arg else ""}'


def matcher_arg(source_line, matcher):
    """Pull the argument text out of `...matcher(<arg>)` on the spec's source line."""
    if not source_line:
        return ''
    m = re.search(r'\.' + re.escape(matcher.replace('not ', '')) + r'\((.*)\)\s*;?\s*$', source_line.strip())
    if not m:
        return ''
    arg = m.group(1)
    depth = 0
    for i, ch in enumerate(arg):  # keep the first argument only
        depth += ch in '([{'
        depth -= ch in ')]}'
        if ch == ',' and depth == 0:
            return arg[:i]
    return arg


def plain_error(message):
    """Short Indonesian reason for a failed attempt."""
    msg = ANSI.sub('', message or '').strip()
    if not msg:
        return None
    exp = re.search(r'Expected[^:\n]*:\s*(.+)', msg)
    rec = re.search(r'Received[^:\n]*:\s*(.+)', msg)
    if exp and rec:
        return f"Diharapkan {exp.group(1).strip()[:120]}, tetapi yang tampil {rec.group(1).strip()[:120]}"
    to = re.search(r'Timeout[: ]+(\d+)\s*ms', msg, re.I) or re.search(r'(\d+)ms exceeded', msg)
    loc = re.search(r'Locator:\s*(.+)', msg)
    if to and loc:
        el, _ = describe_locator(loc.group(1))
        return f'{el[0].upper() + el[1:]} tidak ditemukan di halaman ({int(to.group(1)) // 1000} detik)'
    if to:
        return f'Waktu tunggu {int(to.group(1)) // 1000} detik habis'
    return msg.splitlines()[0][:220]
