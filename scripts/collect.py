#!/usr/bin/env python3
"""Copy sanitized Playwright report data into the local Replay library."""
import base64, hashlib, json, os, re, shutil, sys, urllib.error, urllib.request, uuid, zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from trace_capture import capture, warn_unreadable, _redact as redact_values
from localize import plain_error

SENSITIVE = re.compile(r'password|authorization|token|cookie|secret', re.I)
def scrub(value):
    if isinstance(value, dict): return {k: '[disembunyikan]' if SENSITIVE.search(k) else scrub(v) for k, v in value.items()}
    if isinstance(value, list): return [scrub(v) for v in value]
    return value

def walk_specs(suite, prefix=()):
    """(title, spec, test) for every test in a Playwright JSON suite; title = 'file › describe › test'.
    import_scenarios.py uses this too, so catalog titles equal run titles exactly."""
    name = suite.get('title', '')
    prefix = (*prefix, name) if name else prefix
    for spec in suite.get('specs', []):
        for test in spec.get('tests', []):
            yield ' › '.join((*prefix, spec.get('title', 'Pengujian'))), spec, test
    for child in suite.get('suites', []): yield from walk_specs(child, prefix)

def walk(suite, prefix=()):
    for title, _spec, test in walk_specs(suite, prefix): yield title, test

def read_timeline(attempt, evidence):
    for a in attempt.get('attachments', []):
        if a.get('contentType') != 'application/json' or not re.search(r'linimasa|timeline|replay', a.get('name', ''), re.I): continue
        try:
            if a.get('body'): value = json.loads(base64.b64decode(a['body']))
            else:
                p = Path(a['path']).resolve()
                if not p.is_relative_to(evidence): continue
                value = json.loads(p.read_text(encoding='utf-8'))
            value = value.get('events', []) if isinstance(value, dict) else value
            if isinstance(value, list): return scrub(value), False
        except (ValueError, OSError, KeyError, TypeError): pass
    try: start = datetime.fromisoformat(attempt['startTime'].replace('Z', '+00:00'))
    except (KeyError, ValueError): start = datetime.now(timezone.utc)
    elapsed = 0; events = []
    for step in attempt.get('steps', []):
        events.append({'langkah': step.get('title', 'Langkah'), 'waktu': (start + timedelta(milliseconds=elapsed)).isoformat(), 'perkiraan': True})
        elapsed += max(0, step.get('duration', 0))
    return events, True

def electron_windows(attempt, evidence):
    """Videos of an Electron app's windows, attached by record_electron.cjs: [{'page','start','end','file'}]."""
    out = []
    for a in attempt.get('attachments', []):
        if a.get('name') != 'electron-windows' or not a.get('body'): continue
        try:
            for w in json.loads(base64.b64decode(a['body'])):
                p = Path(w['file']).resolve()
                if p.is_file() and p.is_relative_to(evidence): out.append({'page': str(w['page']), 'start': float(w['start']), 'end': float(w['end']), 'file': str(p)})
        except (ValueError, OSError, KeyError, TypeError): pass
    return out

def read_trace(attempt, evidence, project=None, windows=None):
    for a in attempt.get('attachments', []):
        if a.get('name') != 'trace' or not a.get('path'): continue
        p=Path(a['path']).resolve()
        if p.is_file() and p.is_relative_to(evidence):
            if windows and p.stat().st_size <= 22: continue  # empty zip that stands in for the test's own trace
            try: return capture(p, project, windows)
            except Exception as err:  # one bad trace must not stop the report, but never silently
                warn_unreadable(f'trace {p.parent.name}/{p.name} gagal dibaca; langkah, log, dan panduannya tidak ikut', err)
    return None

GUIDE_INLINE_MAX = 6 * 1024 * 1024  # base64 images in the commit body (body limit 12 MB)

def guide_payload(guide, images):
    """Guide + base64 images for the commit body; images beyond the size budget are dropped (image -> null)."""
    if not guide: return None
    out = {**guide, 'steps': [dict(s) for s in guide['steps']], 'images': {}}
    total = 0
    for s in out['steps']:
        data = (images or {}).get(s.get('image'))
        if data is None: s['image'] = None; continue
        if total + len(data) > GUIDE_INLINE_MAX: s['image'] = None; continue
        total += len(data); out['images'][s['image']] = base64.b64encode(data).decode()
    return out

GUIDE_IMAGE_MAX = 1024 * 1024  # server limits, see shared/guide.ts: per image,
RECORDING_MAX = 500 * 1024 * 1024  # video + images of one recording,
GUIDE_IMAGES_MAX = 300  # images of one recording

def guide_upload_names(guide, images, video_bytes=0):
    """Image names to request presigned guideUploadUrls for: referenced by a step, present, within limits."""
    if not guide: return []
    names, total = [], video_bytes
    for s in guide.get('steps', []):
        name = s.get('image'); data = (images or {}).get(name)
        if data is None or name in names or len(data) > GUIDE_IMAGE_MAX or total + len(data) > RECORDING_MAX: continue
        total += len(data); names.append(name)
    return names[:GUIDE_IMAGES_MAX]

def put_guide_images(urls, images, names, uploads=None):
    """PUT each image to its guideUploadUrls entry; returns the names that were stored.
    `uploads` (newer servers: guideUploads {name: {url, contentType}}) wins: its URL is signed with that exact
    Content-Type (and the size sent in guideImageBytes), so send exactly that header and the whole file."""
    def put(name):
        entry = (uploads or {}).get(name) if isinstance(uploads, dict) else None
        entry = entry if isinstance(entry, dict) else {}
        url = entry.get('url') or (urls or {}).get(name)
        if not url: return None
        ctype = entry.get('contentType') or ('image/webp' if name.endswith('.webp') else 'image/jpeg')
        req = urllib.request.Request(url, data=images[name], headers={'Content-Type': ctype, 'User-Agent': USER_AGENT}, method='PUT')
        try:
            with urllib.request.urlopen(req, timeout=60) as _: return name
        except (OSError, urllib.error.URLError) as err:
            print(f'Replay: gambar panduan {name} gagal diunggah ({err}).', file=sys.stderr)
    with ThreadPoolExecutor(6) as pool: return set(pool.map(put, names)) - {None}

def write_guide(folder, guide, images):
    """Write guide.json + guide/NNN.(jpg|webp), removing stale files from a previous collect."""
    gdir = folder / 'guide'
    shutil.rmtree(gdir, ignore_errors=True)
    try: (folder / 'guide.json').unlink()
    except FileNotFoundError: pass
    if not guide or not guide.get('steps'): return
    gdir.mkdir()
    for name, data in (images or {}).items():
        if re.fullmatch(r'\d{3}\.(?:jpg|webp)', name): (gdir / name).write_bytes(data)
    (folder / 'guide.json').write_text(json.dumps(guide, ensure_ascii=False, indent=2), encoding='utf-8')

USER_AGENT = 'replay-collect/1.0'

def kit_version(path=None):
    """Version of the installed kit (skills/replay/VERSION next to scripts/), None when run from the repo."""
    path = Path(path) if path else Path(__file__).resolve().parents[1] / 'VERSION'
    try: return path.read_text(encoding='utf-8').strip()[:64] or None
    except OSError: return None

_KIT_WARNED = set()

def warn_old_kit(server_version, base_url, local=None, out=None):
    """Print (once per server version) an Indonesian notice when the server ships a newer kit than this one.
    Only informative: never raises, never stops the upload. Returns True when a notice was printed."""
    local = kit_version() if local is None else local
    if not isinstance(server_version, str) or not server_version.strip() or not local or server_version.strip() == local: return False
    if server_version in _KIT_WARNED: return False
    _KIT_WARNED.add(server_version)
    base = base_url.rstrip('/')
    if os.name == 'nt':  # PowerShell
        tmp = '$env:TEMP\\replay-agent-kit'
        get = (f'  curl.exe -fsSL "{base}/replay-agent-kit.zip" -o "{tmp}.zip"; Remove-Item "{tmp}" -Recurse -Force -ErrorAction SilentlyContinue; '
               f'Expand-Archive "{tmp}.zip" "{tmp}"')
    else:
        tmp = '/tmp/replay-agent-kit'
        get = f'  curl -fsSL "{base}/replay-agent-kit.zip" -o {tmp}.zip && rm -rf {tmp} && unzip -oq {tmp}.zip -d {tmp}'
    print(f'Replay: kit agen Anda sudah usang (versi {local}, server {server_version.strip()[:64]}). '
          f'Perbarui agar panduan & unggahan memakai versi terbaru:\n{get}\n'
          f'  lalu salin isi skills/replay (dan skills/replay-mobile atau skills/replay-desktop bila terpasang) di {tmp} menimpa folder skill agen, tanpa menghapus folder recordings di dalamnya (lihat {base}/agent-setup.txt).',
          file=out or sys.stderr)
    return True

def new_batch_id(env=os.environ):
    """Batch id: in GitHub Actions the workflow run (+attempt), so every collect() call in one run (matrix
    shards, several specs) lands in one batch; elsewhere a fresh uuid per collect() call."""
    run_id = re.sub(r'[^A-Za-z0-9]', '', env.get('GITHUB_RUN_ID') or '')
    if env.get('GITHUB_ACTIONS') and run_id:
        attempt = re.sub(r'[^A-Za-z0-9]', '', env.get('GITHUB_RUN_ATTEMPT') or '') or '1'
        return f'gh-{run_id}-{attempt}'[:64]
    return uuid.uuid4().hex

def upload_remote(base_url, api_key, project_meta, meta, video_path):
    base = base_url.rstrip('/')
    # Cloudflare (error 1010) blocks urllib's default 'Python-urllib' User-Agent, so always send our own.
    headers = {'Authorization': f'Bearer {api_key}', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT}
    ext = video_path.suffix.lstrip('.').lower() if video_path else None
    guide, images = meta.get('guide'), meta.get('guideImages') or {}
    names = guide_upload_names(guide, images, video_path.stat().st_size if video_path else 0)
    init_body = json.dumps({
        'projectName': project_meta['name'], 'projectPath': project_meta['path'],
        'runId': meta['id'], 'title': meta['title'], 'reportTitle': meta.get('reportTitle'),
        'batchId': meta.get('batchId'), 'batchLabel': meta.get('batchLabel'),
        'status': meta.get('status'), 'startedAt': meta.get('startedAt'), 'duration': meta.get('duration'),
        'hasVideo': bool(video_path), 'videoExt': ext or 'webm',
        # Sizes let the server check limits up front and lock Content-Length into the presigned URLs
        # (older servers ignore these fields).
        **({'videoBytes': video_path.stat().st_size} if video_path else {}),
        **({'guideImages': names, 'guideImageBytes': {n: len(images[n]) for n in names}} if names else {}),
    }).encode()
    req = urllib.request.Request(f'{base}/api/replay/upload/init', data=init_body, headers=headers, method='POST')
    with urllib.request.urlopen(req, timeout=60) as resp:
        init_res = json.loads(resp.read().decode())
    try: warn_old_kit(init_res.get('kitVersion'), base)
    except Exception: pass  # the notice is a courtesy; it must never break an upload
    if video_path and init_res.get('uploadUrl'):
        put_headers = {'Content-Type': init_res.get('contentType') or ('video/mp4' if ext == 'mp4' else 'video/webm'), 'User-Agent': USER_AGENT}
        put_req = urllib.request.Request(init_res['uploadUrl'], data=video_path.read_bytes(), headers=put_headers, method='PUT')
        with urllib.request.urlopen(put_req, timeout=600) as _:
            pass
    if not guide:
        guide_body = None
    elif isinstance(init_res.get('guideUploadUrls'), dict):
        # Images go straight to storage via presigned URLs; the commit carries only the steps.
        done = put_guide_images(init_res['guideUploadUrls'], images, names, init_res.get('guideUploads'))
        guide_body = {**guide, 'steps': [{**s, 'image': s.get('image') if s.get('image') in done else None} for s in guide['steps']]}
    else:
        guide_body = guide_payload(guide, images)  # older server: inline base64 images
    commit_body = json.dumps({
        'uploadToken': init_res['uploadToken'],
        'events': meta.get('events', []),
        'videoStart': meta.get('videoStart'),
        'approximate': meta.get('approximate', False),
        'skema': meta.get('skema'),
        'guide': guide_body,
    }).encode()
    c_req = urllib.request.Request(f'{base}/api/replay/upload/commit', data=commit_body, headers=headers, method='POST')
    with urllib.request.urlopen(c_req, timeout=180) as c_resp:
        result = json.loads(c_resp.read().decode())
    if guide and isinstance(result, dict) and result.get('guideMissingImages'):
        print(f'Replay: {len(result["guideMissingImages"])} gambar panduan tidak tersimpan: {", ".join(result["guideMissingImages"])}', file=sys.stderr)
    return result

def local_project(project, root=None):
    """Local folder of a repo: recordings/<sha256(path)[:16]>/project.json (kept name wins). Returns (meta, dir).
    meta name/path are also what uploads send as projectName/projectPath (server folder = owner + path)."""
    project = Path(project).resolve()
    root = Path(root) if root else Path(__file__).resolve().parents[1] / 'recordings'; project_id = hashlib.sha256(str(project).encode()).hexdigest()[:16]
    runs = root / project_id; runs.mkdir(parents=True, exist_ok=True)
    project_meta = {'id': project_id, 'name': project.name, 'path': str(project)}
    try:
        prev_proj = json.loads((runs / 'project.json').read_text(encoding='utf-8'))
        if isinstance(prev_proj.get('name'), str) and prev_proj['name'].strip():
            project_meta['name'] = prev_proj['name'].strip()
    except (OSError, ValueError):
        pass
    (runs / 'project.json').write_text(json.dumps(project_meta, ensure_ascii=False),encoding='utf-8')
    return project_meta, runs

def upload_gaps(reply, meta, video):
    """What the server's commit reply does not prove it stored, in Indonesian; empty = the server has everything.
    A field an older server does not send counts as a gap, so the local copy is kept."""
    if not isinstance(reply, dict) or not reply.get('ok') or not reply.get('url'): return ['jawaban server']
    guide, skema = meta.get('guide') or {}, meta.get('skema') or {}
    steps = guide.get('steps') or []
    images = {s.get('image') for s in steps} & set(meta.get('guideImages') or {})
    checks = [('video', not video or reply.get('hasVideo') is True),
              ('log', reply.get('eventCount') == len(meta.get('events') or [])),
              ('skema', reply.get('skema') is True or not any(skema.get(k) for k in ('langkah', 'ekspektasi', 'bukti'))),
              ('langkah panduan', not steps or reply.get('guideSteps') == len(steps)),
              ('gambar panduan', not reply.get('guideMissingImages') and (not images or reply.get('guideImages') == len(images)))]
    return [name for name, ok in checks if not ok]

def drop_uploaded(folder, reply, meta, video):
    """Delete the local copy of a recording the server provably has in full. Only in an installed kit (in the repo,
    recordings/ is the app's own library), never with local notes, and not with REPLAY_KEEP_LOCAL=1."""
    if kit_version() is None or os.environ.get('REPLAY_KEEP_LOCAL', '').strip().lower() not in ('', '0', 'false'): return False
    gaps = upload_gaps(reply, meta, video)
    if meta.get('annotations'): gaps.append('catatan lokal')
    if gaps:
        print(f'Replay: salinan lokal disimpan, belum terbukti ada di server: {", ".join(gaps)} -> {folder}', file=sys.stderr)
        return False
    try: shutil.rmtree(folder)
    except OSError as err:
        print(f'Replay: salinan lokal gagal dihapus ({err}) -> {folder}', file=sys.stderr)
        return False
    return True

FAILED_UPLOADS = []  # titles of failed tests uploaded by this process

def offer_analysis():
    """Last line for the agent that runs this: failed tests are on the server, so ask the user (SKILL.md 3b). Nobody to ask in CI."""
    if FAILED_UPLOADS and os.environ.get('CI', '').strip().lower() in ('', '0', 'false'):
        print(f'Replay: {len(FAILED_UPLOADS)} rekaman tes gagal sudah ada di server. Tawarkan ke pengguna untuk menganalisis penyebabnya (SKILL.md 3b).', file=sys.stderr)

def save_run(folder, project_meta, meta, skema, guide, gimages, video):
    """Write one recording to its local folder (video already there) and upload it when REPLAY_URL/REPLAY_API_KEY are set.
    After a complete upload an installed kit deletes the folder again, see drop_uploaded."""
    try:
        previous=json.loads((folder/'run.json').read_text(encoding='utf-8'))
        if isinstance(previous.get('annotations'),dict):meta['annotations']=previous['annotations']
    except (OSError,ValueError):pass
    (folder/'run.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding='utf-8')
    skema['v']=1; meta['skema']=skema
    (folder/'skema.json').write_text(json.dumps(skema,ensure_ascii=False,indent=2),encoding='utf-8')
    write_guide(folder, guide, gimages)
    if guide: meta['guide'] = guide; meta['guideImages'] = gimages
    remote_url, remote_key = os.environ.get('REPLAY_URL'), os.environ.get('REPLAY_API_KEY')
    if remote_url and remote_key:
        try:
            up = upload_remote(remote_url, remote_key, project_meta, meta, folder / video if video else None)
            if isinstance(up, dict) and up.get('url'):
                print(f'Replay: terunggah -> {remote_url.rstrip("/")}{up["url"]}', file=sys.stderr)
                if meta.get('status') in ('failed', 'timedOut', 'interrupted'): FAILED_UPLOADS.append(meta.get('title'))
            drop_uploaded(folder, up, meta, video)
        except (OSError, urllib.error.URLError, ValueError, KeyError) as err:
            print(f'Replay: gagal unggah ke {remote_url} ({err}); tersimpan lokal.', file=sys.stderr)
    else:
        # Local mode: the folder holds run.json, skema.json, guide.json, guide/*, video.* (see SKILL.md 2c).
        print(f'Replay: disimpan -> {folder}', file=sys.stderr)

def collect(report, project, title, root=None):
    data = json.loads(report.read_text(encoding='utf-8')); evidence = report.parent.resolve(); project = project.resolve()
    project_meta, runs = local_project(project, root)
    project_id = project_meta['id']
    count=0; batch_id=new_batch_id(); batch_label=(title or '').strip()[:200] or None
    for suite in data.get('suites', []):
      for name, test in walk(suite):
       for idx, attempt in enumerate(test.get('results', [])):
        run_id = hashlib.sha256(f'{report}:{name}:{test.get("projectName")}:{idx}'.encode()).hexdigest()[:20]
        folder=runs/run_id; folder.mkdir(exist_ok=True)
        windows=electron_windows(attempt,evidence)
        events, timeline_inferred = read_timeline(attempt,evidence); trace=read_trace(attempt,evidence,project,windows); video=None
        inferred = timeline_inferred
        if trace:
            recorded=trace['events']
            explicit_from_attachment = [x for x in events if x.get('langkah')] if not timeline_inferred else []
            if not trace.get('hasExplicitSteps') and explicit_from_attachment:
                # Prefer an explicit 'Replay timeline' attachment over inferred trace action fallbacks.
                recorded = [x for x in recorded if not (x.get('langkah') and x.get('perkiraan'))]
                recorded.extend(explicit_from_attachment)
            elif not any(x.get('langkah') for x in recorded):
                recorded.extend(x for x in events if x.get('langkah'))
            events=scrub(recorded); inferred=not bool(trace.get('videoStart'))
        shown=(trace or {}).get('videoFile') or (windows[0]['file'] if windows else None)
        for a in [{'contentType':'video/webm','path':shown}] if shown else attempt.get('attachments', []):
            if not a.get('contentType','').startswith('video/') or not a.get('path'): continue
            p=Path(a['path']).resolve()
            if p.is_file() and p.is_relative_to(evidence) and p.suffix.lower() in ('.webm','.mp4'):
                video='video'+p.suffix.lower(); shutil.copyfile(p,folder/video); break
        if video and trace and trace.get('secretShown'):
            print(f'Replay: PERINGATAN: video "{name}" menampilkan isi kolom rahasia (mis. nomor kartu atau OTP). Rekam ulang lewat run_playwright_replay.mjs, yang menutup kolom itu otomatis (lihat SKILL.md).',file=sys.stderr)
        # values typed into secret fields (trace_capture.secret_values) are masked in every other text too
        secrets=(trace or {}).get('secretValues') or []
        events=redact_values(events,secrets)
        meta={'id':run_id,'projectId':project_id,'title':name,'reportTitle':title,'batchId':batch_id,'batchLabel':batch_label,'status':attempt.get('status','unknown'),'startedAt':attempt.get('startTime'),'duration':attempt.get('duration'),'approximate':inferred,'videoStart':trace.get('videoStart') if trace else None,'video':f'/replay-files/{project_id}/{run_id}/{video}' if video else None,'events':events}
        skema=dict((trace or {}).get('skema') or {'langkah':[],'ekspektasi':[]})
        errs=attempt.get('errors') or []
        skema['bukti']=plain_error(errs[0].get('message','')) if errs and attempt.get('status') in ('failed','timedOut') else None
        save_run(folder, project_meta, meta, redact_values(skema,secrets), (trace or {}).get('guide'), (trace or {}).get('guideImages') or {}, video); count+=1
    return count
if __name__=='__main__':
    try: print(f'Replay: {collect(Path(sys.argv[1]).resolve(),Path(sys.argv[2]),sys.argv[3])} rekaman diproses',file=sys.stderr); offer_analysis()
    except (OSError,ValueError,KeyError,TypeError,IndexError) as e: print(f'Replay: gagal menyimpan hasil: {e}',file=sys.stderr);sys.exit(1)
