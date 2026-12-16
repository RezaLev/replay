"""Extract bounded, redacted evidence from a Playwright trace without exporting the trace."""
import json, re, zipfile
from datetime import datetime, timezone
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode

SECRET = re.compile(r'password|authorization|token|cookie|secret|api[_-]?key|session',re.I)
TEXT_SECRET = re.compile(r'(?i)(bearer\s+|(?:password|token|secret|api[_-]?key|authorization)\s*[=:]\s*)([^\s,;]+)')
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
    mime=data.get('mimeType','').lower()
    if 'json' not in mime: return '[Konten non-JSON tidak disertakan]' if data.get('_file') or data.get('text') else None
    text=data.get('text')
    if text is None and data.get('_file'):
        try:
            info=z.getinfo(data['_file'])
            if info.file_size>1_000_000:return '[Respons terlalu besar]'
            text=z.read(info).decode('utf-8')
        except (KeyError,UnicodeDecodeError): return '[Tidak tersedia]'
    if text is None:return None
    try:return scrub(json.loads(text))
    except (TypeError,ValueError):return '[JSON tidak dapat dibaca]'

def capture(file):
    events=[]; video_start=None; page_id=None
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
        if 'test.trace' in z.namelist():
            base=None
            for line in z.read('test.trace').splitlines():
                try:j=json.loads(line)
                except ValueError:continue
                if j.get('type')=='context-options':base=j.get('wallTime',0)-j.get('monotonicTime',0)
                if base is not None and j.get('type')=='before' and j.get('method')=='test.step':events.append({'langkah':scrub(j.get('title','Langkah')),'waktu':iso(base+j.get('startTime',0))})
        for name in sorted(x for x in z.namelist() if x.endswith('.network')):
            for line in z.read(name).splitlines():
                try:
                    snap=json.loads(line).get('snapshot',{});req=snap.get('request',{});resp=snap.get('response',{})
                    if snap.get('_resourceType') not in ('xhr','fetch') or (page_id and snap.get('pageref')!=page_id):continue
                    events.append({'waktu':snap['startedDateTime'],'metode':req.get('method'),'url':scrub(req.get('url','')),'status':resp.get('status'),'durasi':snap.get('time'),'payload':body(z,req.get('postData')),'response':body(z,resp.get('content'))})
                except (ValueError,KeyError,TypeError):continue
    return {'events':events,'videoStart':iso(video_start) if video_start is not None else None}
