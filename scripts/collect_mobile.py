#!/usr/bin/env python3
"""Turn the folders written by appium_proxy.mjs (raw.json, video.mp4, NNN.png per test) into Replay recordings.
Usage: collect_mobile.py <folder> <project root> <title> [status of tests that did not report one]"""
import hashlib, json, re, shutil, struct, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from collect import GUIDE_IMAGE_MAX, local_project, new_batch_id, offer_analysis, save_run
from localize import MASK, plain_error
from trace_capture import _redact as redact_values, iso, scrub

VIDEO_WIDTH = 720         # phones record at 1080+ px wide; this stays readable and well under the upload limit
DESKTOP_WIDTH = 1280      # a window on a computer has smaller text
DESKTOP = ('mac', 'windows')
OUTLINE = 600             # ms the outline of the next target shows in the video at most
OUTLINE_COLOR = '0x6d3be8'
COVER = '0x9ca3af'        # solid cover over secret fields
ROLE = [(re.compile(p), r) for p, r in (
    (r'^ComboBox$', 'pilihan'), (r'^(Edit|Document)$', 'kolom'), (r'^Hyperlink$', 'tautan'), (r'^TabItem$', 'tab'),  # Windows
    (r'PopUpButton', 'pilihan'), (r'MenuItem|MenuBarItem', 'menu'), (r'Link$', 'tautan'),
    (r'EditText|TextField|TextView$|SearchField|ComboBox', 'kolom'), (r'CheckBox', 'kotak centang'), (r'Switch|Toggle', 'sakelar'),
    (r'RadioButton', 'pilihan'), (r'Spinner|Picker', 'pilihan'), (r'Button$', 'tombol'), (r'Image', 'gambar'))]
KEYS = {'3': 'Home', '4': 'Kembali', '66': 'Enter', '67': 'Hapus', '61': 'Tab', '82': 'Menu', '187': 'Aplikasi terakhir'}
_GLYPHS = re.compile('[\ue000-\uf8ff\U000f0000-\U0010fffd]')  # icon fonts put these in names: "\uf1b1, Proyek"


def clean_text(s):
    """Name of an element as a reader sees it: without icon characters, on one line."""
    s = re.sub(r'\s+', ' ', _GLYPHS.sub('', str(s or '')))
    return re.sub(r'^[\s,]+|[\s,]+$', '', re.sub(r'(?:\s*,){2,}', ',', s))[:120]


def locator_text(loc):
    """Readable part of a locator: `new UiSelector().text("Simpan")` / `//*[@text='Simpan']` / accessibility id -> Simpan."""
    value = str((loc or {}).get('value') or '')
    if (loc or {}).get('using') in ('accessibility id', 'name'):
        return clean_text(value)
    if (loc or {}).get('using') == 'id':
        return clean_text(value.rsplit('/', 1)[-1])
    m = (re.search(r'(?i)(?:text|description|label|name|content-desc)\w*\s*(?:\(\s*|,\s*|(?:==|=|CONTAINS|BEGINSWITH)(?:\[c\])?\s*)(["\'])(.+?)\1', value)
         or re.search(r'^~(.+)$', value))
    return clean_text(m.group(m.lastindex)) if m else ''


def element_name(a):
    """(words, name) of the target, e.g. ('kolom', 'Nama Proyek')."""
    el = a.get('el') or {}
    role = next((r for p, r in ROLE if p.search(el.get('cls') or '')), '')
    if el.get('cls') in ('android.widget.TextView', 'XCUIElementTypeStaticText', 'Text'):
        role = ''
    hint = clean_text(el.get('hint')).rstrip(' .\u2026:')  # "Cari proyek..."
    text = clean_text(el.get('text'))
    if role == 'kolom':  # its text is what was typed (or the placeholder), not its name
        name = clean_text(el.get('desc')) or clean_text(el.get('above')).rstrip(' :*') or hint or locator_text(a.get('locator'))
    else:
        name = clean_text(el.get('desc')) or text or clean_text(el.get('above')).rstrip(' :*') or locator_text(a.get('locator'))
    return role, name or clean_text(str(el.get('id') or '').rsplit('/', 1)[-1])


def action_text(a, desktop=False):
    """Indonesian sentence for an action; names are wrapped in ** like the web steps."""
    role, name = element_name(a)
    el = ' '.join(x for x in (role, f'**{name}**' if name else '') if x) or 'elemen'
    kind, value = a.get('kind'), str(a.get('value') or '')
    if kind == 'fill':
        return f"Isi {el if el != 'elemen' else 'kolom'} dengan '{MASK if a.get('secret') else value}'"
    if kind == 'find':
        return f'{el[:1].upper()}{el[1:]} tidak ditemukan di layar'
    if kind == 'swipe':
        d = a.get('direction')
        if not d and a.get('to'):
            dx, dy = a['to']['x'] - a['from']['x'], a['to']['y'] - a['from']['y']
            d = ('right' if dx > 0 else 'left') if abs(dx) > abs(dy) else ('down' if dy > 0 else 'up')
        return f"Geser layar ke {dict(up='atas', down='bawah', left='kiri', right='kanan').get(d, 'atas')}"
    if kind == 'scroll': return 'Gulir layar'
    if kind == 'back': return 'Tekan tombol **Kembali** di HP'
    if kind == 'key': return f"Tekan tombol **{KEYS.get(value, value)}**"
    if kind == 'open': return f'Buka aplikasi {value}'.strip()
    if kind == 'link': return f'Buka tautan {scrub(value)}'
    tap = 'Klik' if desktop else 'Ketuk'
    verb = {'dblclick': f'{tap} dua kali', 'longpress': 'Tekan lama', 'clear': 'Kosongkan', 'rightclick': 'Klik kanan', 'hover': 'Arahkan kursor ke', 'drag': 'Geser'}.get(kind, tap)
    return f"{verb} {'layar' if el == 'elemen' and not a.get('box') else el}"


def tidy_actions(actions):
    """Without the noise of clients: clearing a field right before filling it, tries that failed and were repeated."""
    out = []
    for i, a in enumerate(actions):
        nxt = actions[i + 1] if i + 1 < len(actions) else None
        same = nxt and nxt.get('box') == a.get('box') and nxt.get('locator') == a.get('locator')
        if a.get('kind') == 'clear' and same and nxt.get('kind') == 'fill': continue
        if a.get('failed') and nxt: continue
        out.append(a)
    return out


def first_frame_ms(video, clock_offset):
    """Wall-clock ms (this computer's clock) of the first video frame. Android's screenrecord stores the device time of
    every frame in the file: magic, version 2, ns to add to get epoch time, frame count, frame times. None if missing."""
    data = video.read_bytes()
    i = data.rfind(b'#VV1NSC0PET1ME2#')
    if i < 0 or clock_offset is None: return None
    try:
        version, offset, count, first = struct.unpack_from('<IQIQ', data, i + 16)
    except struct.error:
        return None
    return (offset + first) / 1e6 - clock_offset if version == 2 and count else None


def reason(raw, actions):
    """Short Indonesian reason why the test failed."""
    msg = str(raw.get('error') or '')
    if raw.get('status') != 'failed' or not msg: return None
    m = re.search(r'(?:after|within) (\d+)\s*ms', msg)
    if m and actions and actions[-1].get('kind') == 'find':
        return f"{action_text(actions[-1]).replace('**', '')} ({round(int(m.group(1)) / 1000)} detik)"
    return plain_error(msg)


def _run(*args):
    try: return subprocess.run([str(a) for a in args], capture_output=True, text=True, encoding='utf-8', errors='replace')
    except OSError as err: return subprocess.CompletedProcess(args, 1, '', f'{args[0]}: {err}')  # not installed


def _ffmpeg(*args):
    return _run('ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', *args)


def _encoder():
    listing = _run('ffmpeg', '-hide_banner', '-encoders').stdout
    for name, opts in (('libx264', ['-preset', 'veryfast', '-crf', '24']), ('h264_videotoolbox', ['-b:v', '2500k']), ('h264_mf', ['-b:v', '2500k']), ('libopenh264', ['-b:v', '2500k'])):
        if re.search(rf'\b{name}\b', listing): return ['-c:v', name, *opts]
    return None


def _box(b, k, color, thick, pad=0, when=None):
    x, y, w, h = (round(v * k) for v in (b['x'] - pad, b['y'] - pad, b['w'] + 2 * pad, b['h'] + 2 * pad))
    span = f":enable='between(t,{when[0]:.3f},{when[1]:.3f})'" if when else ''
    return f'drawbox=x={max(0, x)}:y={max(0, y)}:w={w + min(0, x)}:h={h + min(0, y)}:color={color}:t={thick}{span}'


def render_video(src, out, raw, actions, start):
    """Re-encode the screen recording: covers over secret fields, an outline on each target just before its action, steady
    25 fps up to the end of the test (screenrecord writes frames only when the screen changes). False when it fails."""
    probe = _run('ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,duration', '-of', 'json', src)
    enc = _encoder()
    try: st = json.loads(probe.stdout)['streams'][0]; vw, vh = st['width'], st['height']; length = float(st.get('duration') or 0)
    except (ValueError, KeyError, IndexError): return False
    if not enc: return False
    end = max(0.0, (raw['endedAt'] - start) / 1000)
    vf = ['fps=25', f'tpad=stop_mode=clone:stop_duration={max(0.0, end - length):.3f}']
    desktop = raw.get('platform') in DESKTOP
    if desktop:  # secret fields were last looked at then
        vf.append(f'trim=end={max(.1, end):.3f}')
    vp = raw.get('viewport') or next((a['viewport'] for a in raw['actions'] if a.get('viewport')), None)
    k = vw / vp['w'] if vp else 1
    fits = lambda v: bool(v) and abs(v['w'] / v['h'] - vw / vh) < .02  # not while the phone is turned
    for m in raw.get('masks') or []:
        vf.append(_box(m['box'], k, COVER, 'fill', 4, ((m['from'] - start) / 1000 - .1, (m['to'] - start) / 1000 + .1)))
    crop = raw.get('crop')
    thick = max(4, round(crop['w'] / 200)) if crop else max(6, round(vw / 150))
    for a in actions:
        box = a.get('videoBox') or (fits(a.get('viewport')) and a.get('box'))
        if a.get('outline') and box:
            t = (a['t'] - start) / 1000
            vf.append(_box(box, k, OUTLINE_COLOR, thick, 6, (t - a['outline'] / 1000, t)))
    if crop:  # the whole monitor was filmed: keep the part with the app's windows
        vf.append(f"crop={min(vw - crop['x'], crop['w']) // 2 * 2}:{min(vh - crop['y'], crop['h']) // 2 * 2}:{crop['x']}:{crop['y']}")
        vw = crop['w']
    vf.append(f'scale={min(vw, DESKTOP_WIDTH if desktop else VIDEO_WIDTH) // 2 * 2}:-2')
    r = _ffmpeg('-i', src, '-map', '0:v:0', '-vf', ','.join(vf), *enc, '-pix_fmt', 'yuv420p', '-g', '50', '-movflags', '+faststart', out)
    if r.returncode: print(f'Replay: video tidak bisa diproses ffmpeg ({(r.stderr.strip().splitlines() or [r.returncode])[-1]}).', file=sys.stderr)
    return r.returncode == 0 and out.stat().st_size > 0


def render_image(src, viewport, masks):
    """Screenshot PNG -> JPEG bytes (secret fields covered), or None."""
    out = src.with_suffix('.jpg')
    w = struct.unpack('>I', src.read_bytes()[16:20])[0]
    vf = [*(_box(b, w / viewport['w'], COVER, 'fill', 4) for b in masks or []), f'scale={min(w, 1080) // 2 * 2}:-2']
    for q in (4, 9, 16):
        if _ffmpeg('-i', src, '-frames:v', '1', '-vf', ','.join(vf), '-pix_fmt', 'yuvj420p', '-q:v', q, out).returncode: return None
        data = out.read_bytes()
        if len(data) <= GUIDE_IMAGE_MAX: return data
    return None


def build(folder, raw, video_out):
    """(events, skema, guide, images, video start ms, has video) of one recorded test."""
    actions = tidy_actions(raw.get('actions') or [])
    steps = raw.get('steps') or []
    secrets = sorted({str(a['value']) for a in raw.get('actions') or [] if a.get('secret') and a.get('value')}, key=len, reverse=True)
    src = folder / 'video.mp4'
    start = exact = None
    if src.is_file() and raw.get('recStart'):
        exact = first_frame_ms(src, raw.get('clockOffset'))
        if raw.get('platform') in DESKTOP: exact = raw['recStart']  # mac_camera / win_camera says when its first frame was made
        start = exact if exact is not None else raw['recStart']
    prev = 0
    for a in actions:  # the target was measured at `seen`; before that (or before the previous action) it may have been elsewhere
        if a.get('box') and a.get('seen') and a.get('inVideo') is not False:
            a['outline'] = max(0, int(min(OUTLINE, a['t'] - max(a['seen'], prev))))
        prev = a['t']
    has_video = start is not None and render_video(src, video_out, raw, actions, start)
    with ThreadPoolExecutor(4) as pool:
        jobs = {a['image']: pool.submit(render_image, folder / a['image'], a['viewport'], a.get('masks')) for a in actions if a.get('image')}
        pictures = {k: j.result() for k, j in jobs.items()}
    images, guide = {}, []
    texts = [action_text(a, raw.get('platform') in DESKTOP) for a in actions]
    for a, text in zip(actions, texts):
        n = len(guide) + 1; data = pictures.get(a.get('image')); name = f'{n:03d}.jpg' if data else None
        if data: images[name] = data
        box = a.get('box'); at = a.get('from') or (box and {'x': box['x'] + box['w'] / 2, 'y': box['y'] + box['h'] / 2})
        group = steps[a['step'] - 1]['title'] if a.get('step') else None
        shown = a.get('videoBox'); crop = raw.get('crop')
        if shown and crop: shown = {**shown, 'x': shown['x'] - crop['x'], 'y': shown['y'] - crop['y']}
        guide.append({'n': n, 'text': text.replace('**', ''), 'action': a['kind'] if a['kind'] in ('click', 'dblclick', 'fill', 'longpress', 'swipe') else 'press',
                      'waktu': iso(a['t']), 'url': None, 'pageTitle': None, 'image': name, 'viewport': a.get('viewport'), 'box': box, 'point': at or None,
                      **({'group': group} if group else {}), **({'failed': True} if a.get('failed') else {}), **({'inVideo': False} if a.get('inVideo') is False else {}),
                      **({'videoBox': shown, 'videoViewport': {'w': crop['w'], 'h': crop['h']}} if shown and crop and has_video else {}),
                      **({'outline': a['outline'], 'boxUntil': iso(a['t'])} if a.get('outline') and has_video else {})})
    listed = [{'langkah': s['title'], 'waktu': iso(s['t'])} for s in steps] or [{'langkah': g['text'], 'waktu': g['waktu']} for g in guide]
    logs = [{'type': 'console', 'level': x['level'], 'message': x['message'], 'waktu': iso(x['t'])} for x in raw.get('logs') or []]
    events = sorted(listed + logs, key=lambda e: e['waktu'])
    skema = {'langkah': [s['title'] for s in steps] or texts, 'ekspektasi': [x['text'] for x in raw.get('expects') or []],
             'bukti': reason(raw, actions)}
    clean = lambda v: redact_values(scrub(v), secrets)
    return clean(events), clean(skema), redact_values({'v': 1, 'steps': guide}, secrets) if guide else None, images, start, has_video, exact is not None


def collect_mobile(source, project, title, fallback='unknown', root=None):
    project_meta, runs = local_project(project, root)
    batch_id = new_batch_id(); label = (title or '').strip()[:200] or None; count = 0
    for folder in sorted(p for p in source.iterdir() if (p / 'raw.json').is_file()):
        raw = json.loads((folder / 'raw.json').read_text(encoding='utf-8'))
        name = ' › '.join(x for x in (raw.get('file'), raw.get('title')) if x) or f'{label or "Sesi Appium"} › sesi {folder.name}'
        run_id = hashlib.sha256(f'{source}:{folder.name}:{raw["startedAt"]}'.encode()).hexdigest()[:20]
        out = runs / run_id; out.mkdir(exist_ok=True)
        events, skema, guide, images, start, has_video, exact = build(folder, raw, out / 'video.mp4')
        if raw.get('recStart') and not has_video:
            (out / 'video.mp4').unlink(missing_ok=True)  # never the original: it may show secret fields
            print(f'Replay: rekaman "{name}" disimpan tanpa video.', file=sys.stderr)
        meta = {'id': run_id, 'projectId': project_meta['id'], 'title': name[:200], 'reportTitle': title, 'batchId': batch_id, 'batchLabel': label,
                'status': raw.get('status') or fallback, 'startedAt': iso(raw['startedAt']), 'duration': raw['endedAt'] - raw['startedAt'],
                'approximate': has_video and not exact, 'videoStart': iso(start) if has_video else None,
                'video': f'/replay-files/{project_meta["id"]}/{run_id}/video.mp4' if has_video else None, 'events': events}
        save_run(out, project_meta, meta, skema, guide, images, 'video.mp4' if has_video else None); count += 1
    return count


if __name__ == '__main__':
    try: print(f'Replay: {collect_mobile(Path(sys.argv[1]).resolve(), Path(sys.argv[2]), sys.argv[3], *sys.argv[4:5])} rekaman diproses', file=sys.stderr); offer_analysis()
    except (OSError, ValueError, KeyError, TypeError, IndexError) as e: print(f'Replay: gagal menyimpan hasil: {type(e).__name__}: {e}', file=sys.stderr); sys.exit(1)
