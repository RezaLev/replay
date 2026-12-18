"""Extract bounded, redacted evidence from a Playwright trace without exporting the trace."""
import json, re, zipfile
from datetime import datetime, timezone
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
from pathlib import Path
from localize import localize_action, localize_expect, matcher_arg

SECRET = re.compile(r'password|authorization|token|cookie|secret|api[_-]?key|session',re.I)
TEXT_SECRET = re.compile(r'(?i)(bearer\s+|(?:password|token|secret|api[_-]?key|authorization)\s*[=:]\s*)([^\s,;]+)')
ACTION_PREFIXES = (
    'page.goto', 'page.reload', 'page.goBack', 'page.goForward', 'page.waitForURL',
    'page.click', 'page.dblclick', 'page.fill', 'page.press', 'page.selectOption', 'page.check', 'page.uncheck', 'page.setInputFiles',
    'locator.click', 'locator.dblclick', 'locator.fill', 'locator.press', 'locator.selectOption', 'locator.check', 'locator.uncheck', 'locator.setInputFiles', 'locator.hover',
    'keyboard.press', 'expect.',
)
IGNORE_TITLES = {'Before Hooks', 'After Hooks', 'Worker Cleanup'}

def scrub(value):
    if isinstance(value,dict): return {k:'[disembunyikan]' if SECRET.search(str(k)) else scrub(v) for k,v in value.items()}
    if isinstance(value,list): return [scrub(x) for x in value[:500]]
    if isinstance(value,str):
        value=TEXT_SECRET.sub(r'\1[disembunyikan]',value[:16384])
        try:
            u=urlsplit(value)
            if u.scheme in ('http','https') and u.netloc:
                return urlunsplit((u.scheme,u.netloc,u.path,urlencode([(k,'[disembunyikan]' if SECRET.search(k) else v) for k,v in parse_qsl(u.query,keep_blank_values=True)]),''))
        except ValueError: pass
    return value

def iso(ms): return datetime.fromtimestamp(ms/1000,timezone.utc).isoformat().replace('+00:00','Z')
def body(z,data):
    if not isinstance(data,dict): return None
    # Playwright stores bodies in the zip under resources/<_sha1>; older/other writers may use _file or inline text.
    ref=data.get('_sha1') or data.get('_file')
    path=None
    if ref:
        path=ref if ref in z.namelist() else f'resources/{ref}'
    text=data.get('text') or None
    mime=data.get('mimeType','').lower()
    if 'json' not in mime: return '[Konten non-JSON tidak disertakan]' if path or text else None
    if text is None and path:
        try:
            info=z.getinfo(path)
            if info.file_size>1_000_000:return '[Respons terlalu besar]'
            text=z.read(info).decode('utf-8')
        except (KeyError,UnicodeDecodeError): return '[Tidak tersedia]'
    if not text:return None
    try:return scrub(json.loads(text))
    except (TypeError,ValueError):return '[JSON tidak dapat dibaca]'

def action_label(entry):
    api = entry.get('apiName') or ''
    if not api:
        cls, method = entry.get('class'), entry.get('method')
        if isinstance(cls, str) and isinstance(method, str):
            api = f'{cls[0].lower() + cls[1:]}.{method}'
    if not any(api == p or api.startswith(p) for p in ACTION_PREFIXES):
        return None
    raw_title = entry.get('title')
    if isinstance(raw_title, str) and raw_title.strip() and raw_title.strip() not in IGNORE_TITLES:
        # Never expose typed values in fallback step titles if Playwright included quoted fill text.
        if api.endswith('.fill'):
            sel = entry.get('params', {}).get('selector')
            if isinstance(sel, str) and sel.strip():
                return str(scrub(f'Isi {sel.strip()}'))[:140]
        return str(scrub(raw_title.strip()))[:140]
    params = entry.get('params') if isinstance(entry.get('params'), dict) else {}
    if api == 'page.goto' and isinstance(params.get('url'), str):
        return f'Buka {scrub(params["url"])}'[:140]
    sel = params.get('selector')
    if isinstance(sel, str) and sel.strip():
        return f'{api} {scrub(sel.strip())}'[:140]
    return api[:140]

def _source_line(stack):
    """Line of the spec file that issued a step (trace was just produced on this machine)."""
    try:
        top = stack[0]
        return Path(top['file']).read_text(encoding='utf-8').splitlines()[top['line'] - 1]
    except (OSError, IndexError, KeyError, TypeError, ValueError):
        return ''

def scenario(z):
    """Readable Indonesian steps from test.trace: user actions -> langkah, assertions -> ekspektasi."""
    if 'test.trace' not in z.namelist():
        return {'steps': [], 'langkah': [], 'ekspektasi': []}
    base=None; parents={}; methods={}; items=[]; titles=[]
    for line in z.read('test.trace').splitlines():
        try:j=json.loads(line)
        except ValueError:continue
        if j.get('type')=='context-options':base=j.get('wallTime',0)-j.get('monotonicTime',0)
        if base is None or j.get('type')!='before':continue
        cid=j.get('callId'); parents[cid]=j.get('parentId'); methods[cid]=j.get('method')
        anc=j.get('parentId'); hidden=False
        while anc:
            if methods.get(anc) in ('hook','fixture'):hidden=True;break
            anc=parents.get(anc)
        if hidden or j.get('title') in IGNORE_TITLES:continue
        when=iso(base+j.get('startTime',0)); params=j.get('params') or {}
        if j.get('method')=='test.step':
            titles.append({'langkah':scrub(j.get('title','Langkah')),'waktu':when})
        elif j.get('method')=='pw:api':
            text=localize_action(j.get('title'),params)
            if text: items.append(('a',scrub(text),when))
        elif j.get('method')=='expect':
            m=re.match(r'Expect\s+"(.*)"$',j.get('title') or '')
            if m:
                matcher=m.group(1); arg=matcher_arg(_source_line(j.get('stack')),matcher)
                items.append(('e',scrub(localize_expect(matcher,params,arg)),when))
    actions=[{'langkah':t.replace('**',''),'waktu':w,'perkiraan':True} for k,t,w in items if k=='a']
    return {
        'steps': titles or actions,
        'langkah': [t for k,t,_ in items if k=='a'] if not titles else [x['langkah'] for x in titles],
        'ekspektasi': [t for k,t,_ in items if k=='e'],
    }

def capture(file):
    events=[]; video_start=None; page_id=None
    explicit_steps=0; fallback_steps=[]
    with zipfile.ZipFile(file) as z:
        for name in sorted(x for x in z.namelist() if x.endswith('.trace') and x!='test.trace'):
            base=None
            for line in z.read(name).splitlines():
                try:j=json.loads(line)
                except ValueError:continue
                if j.get('type')=='context-options':base=j.get('wallTime',0)-j.get('monotonicTime',0)
                if j.get('type')=='screencast-frame' and video_start is None and base is not None:
                    page_id=j.get('pageId'); video_start=base+j.get('timestamp',0)
                if j.get('type')=='console' and base is not None and (page_id is None or j.get('pageId')==page_id):
                    events.append({'type':'console','level':j.get('messageType','log'),'message':scrub(j.get('text','')),'waktu':iso(base+j.get('time',0))})
                if base is not None and j.get('type')=='before' and len(fallback_steps)<120:
                    label=action_label(j)
                    if label:
                        fallback_steps.append({'langkah':label,'waktu':iso(base+j.get('startTime',0)),'perkiraan':True})
        if 'test.trace' in z.namelist():
            base=None
            for line in z.read('test.trace').splitlines():
                try:j=json.loads(line)
                except ValueError:continue
                if j.get('type')=='context-options':base=j.get('wallTime',0)-j.get('monotonicTime',0)
                if base is not None and j.get('type')=='before':
                    if j.get('method')=='test.step':
                        events.append({'langkah':scrub(j.get('title','Langkah')),'waktu':iso(base+j.get('startTime',0))})
                        explicit_steps+=1
                    elif explicit_steps==0 and len(fallback_steps)<120:
                        label=action_label(j)
                        if label:
                            fallback_steps.append({'langkah':label,'waktu':iso(base+j.get('startTime',0)),'perkiraan':True})
        sc=scenario(z)
        if explicit_steps==0:
            events.extend(sc['steps'] or fallback_steps)
        for name in sorted(x for x in z.namelist() if x.endswith('.network')):
            for line in z.read(name).splitlines():
                try:
                    snap=json.loads(line).get('snapshot',{});req=snap.get('request',{});resp=snap.get('response',{})
                    if snap.get('_resourceType') not in ('xhr','fetch') or (page_id and snap.get('pageref')!=page_id):continue
                    events.append({'waktu':snap['startedDateTime'],'metode':req.get('method'),'url':scrub(req.get('url','')),'status':resp.get('status'),'durasi':snap.get('time'),'payload':body(z,req.get('postData')),'response':body(z,resp.get('content'))})
                except (ValueError,KeyError,TypeError):continue
    return {'events':events,'videoStart':iso(video_start) if video_start is not None else None,'hasExplicitSteps':explicit_steps>0,'skema':{'langkah':sc['langkah'],'ekspektasi':sc['ekspektasi']}}
