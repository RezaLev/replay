"""Turn raw Playwright trace steps into short Indonesian sentences (Langkah / Ekspektasi / Bukti)."""
import re

MASK = '••••'
SECRET_EL = re.compile(r'password|passwd|secret|token|kata\s*sandi|api[_-]?key', re.I)
ANSI = re.compile(r'\x1b\[[0-9;]*m')

ROLE = {
    'button': 'tombol', 'link': 'tautan', 'heading': 'judul', 'textbox': 'kolom isian',
    'checkbox': 'kotak centang', 'radio': 'pilihan', 'combobox': 'kotak pilihan', 'alert': 'pesan peringatan',
    'dialog': 'dialog', 'img': 'gambar', 'listitem': 'butir daftar', 'list': 'daftar', 'row': 'baris',
    'cell': 'sel', 'tab': 'tab', 'navigation': 'navigasi', 'menuitem': 'menu', 'option': 'opsi', 'table': 'tabel',
}


def _clean(s):
    """Regex literal /a|b/i or quoted string -> readable text."""
    s = s.strip()
    m = re.fullmatch(r'/(.*)/[a-z]*', s, re.S)
    if m:
        return m.group(1).replace('\\', '').replace('|', ' / ').replace('^', '').replace('$', '').strip()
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


_FILTER = re.compile(r'\.filter\(\s*\{\s*(hasText|hasNotText)\s*:\s*((?:/.*?/[a-z]*)|(?:\'[^\']*\')|(?:"[^"]*")|(?:`[^`]*`))\s*\}\s*\)', re.S)
_NTH = re.compile(r'\.(first|last)\(\s*\)|\.nth\(\s*(-?\d+)\s*\)')


def describe_locator(loc):
    """Return (text, secret). Names of elements are wrapped in **bold** markers.
    Chained modifiers (.filter({ hasText }), .first(), .nth(n)) are appended in words."""
    loc = (loc or '').strip()
    extra = []
    for m in _FILTER.finditer(loc):
        extra.append(f"{'tidak ' if m.group(1) == 'hasNotText' else ''}memuat teks '{_clean(m.group(2))}'")
    for m in _NTH.finditer(loc):
        extra.append({'first': 'pertama', 'last': 'terakhir'}.get(m.group(1)) or f'ke-{int(m.group(2)) + 1}')
    if extra:
        base = _NTH.sub('', _FILTER.sub('', loc))
        text, secret = _describe_base(base)
        pos = [x for x in extra if not x.endswith("'") ]
        txt = [x for x in extra if x.endswith("'")]
        return ' '.join([text] + pos + (['yang ' + ' dan '.join(txt)] if txt else [])), secret
    return _describe_base(loc)


def _describe_base(loc):
    secret = bool(SECRET_EL.search(loc))
    m = re.search(r"getByRole\(\s*(['\"])(\w+)\1(?:\s*,\s*\{[^}]*?name:\s*(.+?)\s*(?:,[^}]*)?\})?\s*\)", loc, re.S)
    if m:
        role = ROLE.get(m.group(2), m.group(2))
        name = _clean(m.group(3)) if m.group(3) else ''
        return (f'{role} **{name}**' if name else role), secret
    m = re.search(r'getByText\(\s*(.+?)\s*(?:,\s*\{[^}]*\})?\s*\)', loc, re.S)
    if m:
        return f"teks '{_clean(m.group(1))}'", secret
    m = re.search(r'getByTestId\(\s*(.+?)\s*\)', loc, re.S)
    if m:
        return f'elemen **{_clean(m.group(1))}**', secret
    m = re.search(r'getBy(?:Label|Placeholder|AltText|Title)\(\s*(.+?)\s*(?:,\s*\{[^}]*\})?\s*\)', loc, re.S)
    if m:
        return f'kolom **{_clean(m.group(1))}**', secret
    m = re.search(r'\[(?:name|id|data-testid|aria-label|placeholder)=["\']?([^"\'\]]+)', loc)
    if m:
        return f'kolom **{m.group(1)}**', secret
    m = re.search(r"locator\(\s*(['\"`])(.*?)\1\s*\)", loc, re.S)
    if m:
        return f'elemen **{m.group(2)}**', secret
    return (f'elemen **{loc}**' if loc else 'elemen'), secret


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
    if low == 'navigate' or low.startswith('navigate'):
        return f"Buka halaman {params.get('url', '')}".strip()
    if low.startswith('fill'):
        val = params.get('value')
        if val is None:
            m = re.match(r'fill\s+"(.*)"$', t, re.I)
            val = m.group(1) if m else ''
        return f"Isi {el} dengan '{MASK if secret else val}'"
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
    if low in _ACTIONS:
        return _ACTIONS[low].format(el=el)
    return None


def source_locator(source_line, matcher):
    """`expect(<locator>).matcher(...)` on the spec line -> <locator> (used when the trace carries no locator)."""
    m = re.search(r'expect\((.*)\)\s*\.(?:not\.)?' + re.escape(matcher.replace('not ', '')) + r'\(', source_line or '')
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
