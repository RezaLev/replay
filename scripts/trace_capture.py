"""Extract bounded, redacted evidence from a Playwright trace without exporting the trace."""
import json, os, re, shutil, subprocess, tempfile, zipfile
from datetime import datetime, timezone
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
from pathlib import Path
from localize import localize_action, localize_expect, matcher_arg, describe_locator, MASK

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
                matcher=m.group(1); src=_source_line(j.get('stack')); arg=matcher_arg(src,matcher)
                items.append(('e',scrub(localize_expect(matcher,params,arg,src)),when))
    actions=[{'langkah':t.replace('**',''),'waktu':w,'perkiraan':True} for k,t,w in items if k=='a']
    return {
        'steps': titles or actions,
        'langkah': [t for k,t,_ in items if k=='a'] if not titles else [x['langkah'] for x in titles],
        'ekspektasi': [t for k,t,_ in items if k=='e'],
    }

GUIDE_MAX_STEPS = 300
GUIDE_MAX_IMAGE = 512 * 1024
# Screencast frames trail the page by ~40-60ms, and a click needs about as long to show its effect (spinners,
# navigation), so only a tiny look-ahead is allowed for pointer actions; fast-fading menus/modals may still be partial.
# Fill/press: right after a navigation the newest frames still show the loading page, so look a bit further ahead;
# showing the typed value is fine for a guide.
GUIDE_LAG={'click':8,'dblclick':8,'hover':8,'check':8,'uncheck':8,'select':8,'fill':60,'press':60}
GUIDE_METHODS = {
    ('Frame','click'):'click', ('Frame','dblclick'):'dblclick', ('Frame','fill'):'fill', ('Frame','selectOption'):'select',
    ('Frame','check'):'check', ('Frame','uncheck'):'uncheck', ('Frame','press'):'press', ('Frame','hover'):'hover',
    ('Frame','setInputFiles'):'upload', ('Frame','goto'):'goto', ('Keyboard','press'):'press',
}
_PERFORM = re.compile(r'^\s*performing .* action')
_ATTEMPT = re.compile(r'^\s*attempting .* action')
_WAITING = re.compile(r'^waiting for (.+)$')

def _test_calls(z):
    """callId -> {'title','params','hidden'} from test.trace (hooks/fixtures flagged hidden)."""
    out={}
    if 'test.trace' not in z.namelist(): return out
    parents={}; methods={}
    for line in z.read('test.trace').splitlines():
        try:j=json.loads(line)
        except ValueError:continue
        if j.get('type')!='before':continue
        cid=j.get('callId'); parents[cid]=j.get('parentId'); methods[cid]=j.get('method')
        anc=j.get('parentId'); hidden=j.get('title') in IGNORE_TITLES
        while anc and not hidden:
            if methods.get(anc) in ('hook','fixture'):hidden=True
            anc=parents.get(anc)
        if j.get('method')=='pw:api':
            out[cid]={'title':j.get('title'),'params':j.get('params') or {},'hidden':hidden}
        else: out.setdefault(cid,{'title':None,'params':{},'hidden':hidden})
    return out

def _guide_text(action, title, params, locator, entry):
    """Indonesian instruction for a step (values of secret fields stay masked)."""
    p=dict(params or {}); p['locator']=p.get('locator') or locator or ''
    ep=entry.get('params') or {}
    text=None
    if title and action!='select': text=localize_action(title,p)
    if text: return text.replace('**','')
    el,secret=describe_locator(p['locator'])
    el=el.replace('**','')
    if action=='goto': return f"Buka halaman {ep.get('url') or p.get('url') or ''}".strip()
    if action=='fill': return f"Isi {el} dengan '{MASK if secret else (p.get('value') if p.get('value') is not None else ep.get('value',''))}'"
    if action=='press': return f"Tekan tombol '{ep.get('key') or p.get('key') or ''}'"
    if action=='select':
        o=(ep.get('options') or [{}])[0]; v=(o.get('label') or o.get('value') or '') if isinstance(o,dict) else ''
        return f"Pilih '{v}' pada {el}"
    if action=='upload': return f'Unggah berkas ke {el}'
    return {'click':'Klik','dblclick':'Klik ganda','check':'Centang','uncheck':'Hilangkan centang','hover':'Arahkan kursor ke'}.get(action,'Klik')+f' {el}'

GUIDE_BOX_TIMEOUT = 90       # seconds for the whole node render run (every step is rendered + screenshotted)
GUIDE_BOX_MAX_JOB = 40*1024*1024  # skip when the snapshot payload would be larger than this
_POINTER_ACTIONS = {'click','dblclick','hover','check','uncheck'}

def _boxes_enabled():
    return os.environ.get('REPLAY_GUIDE_BOXES','1').strip().lower() not in ('0','false','off','no')

def _res_name(content):
    if not isinstance(content,dict): return None
    return content.get('_sha1') or (content.get('_file') or '').rsplit('/',1)[-1] or None

def _network_resources(z):
    """Stylesheets/fonts/images from *.network (no scripts/documents) -> job resource list; sha1 = file name in resources/."""
    out=[]
    for name in sorted(x for x in z.namelist() if x.endswith('.network')):
        for line in z.read(name).splitlines():
            try:
                s=json.loads(line).get('snapshot') or {}; req=s.get('request') or {}; resp=s.get('response') or {}
                content=resp.get('content') or {}; sha=_res_name(content); mime=content.get('mimeType') or ''
            except (ValueError,AttributeError): continue
            if not sha or re.search(r'javascript|ecmascript|html|json',mime): continue
            out.append({'url':req.get('url'),'method':req.get('method','GET'),'status':resp.get('status'),'mono':s.get('_monotonicTime'),
                        'frameref':s.get('_frameref'),'sha1':sha,'mime':mime,'size':content.get('size') or 0})
    return out

def compute_boxes(z, frames, targets, project_root=None, timeout=GUIDE_BOX_TIMEOUT):
    """Render DOM snapshots in headless Chromium (scripts/guide_boxes.mjs): measure each target box and
    screenshot the render (2x WebP, <= GUIDE_MAX_IMAGE).
    frames: frameId -> [raw frame-snapshot dicts]; targets: [{'id','callId','frameId','index'}].
    Returns ({id: {'x','y','w','h'}}, {id: webp bytes}) — only for rendered targets. Any failure -> ({},{}) (never raises)."""
    node=shutil.which('node'); script=Path(__file__).with_name('guide_boxes.mjs')
    if not targets or not node or not script.is_file() or not _boxes_enabled(): return {},{}
    try:
        with tempfile.TemporaryDirectory(prefix='replay-boxes-') as tmp:
            tmp=Path(tmp); rdir=tmp/'res'; rdir.mkdir()
            need={}
            for t in targets: need[t['frameId']]=max(need.get(t['frameId'],-1),t['index'])
            fr={fid:frames[fid][:i+1] for fid,i in need.items()}
            resources=[r for r in _network_resources(z) if r['url']]
            names=set(z.namelist())
            for fs in fr.values():
                for sn in fs:
                    for o in sn.get('resourceOverrides') or []:
                        sha=o.get('sha1') or (o.get('file') or '').rsplit('/',1)[-1]
                        if sha and o.get('url'):
                            o['sha1']=sha
                            if not any(r['sha1']==sha for r in resources): resources.append({'url':None,'sha1':sha})
            for sha in {r['sha1'] for r in resources}:
                if '/' in sha or '..' in sha or 'resources/'+sha not in names: continue
                info=z.getinfo('resources/'+sha)
                if info.file_size<=5*1024*1024: (rdir/sha).write_bytes(z.read(info))
            resources=[r for r in resources if r['url']]
            job={'resourcesDir':str(rdir),'imagesDir':str(tmp/'img'),'resources':resources,'frames':fr,'targets':targets}
            data=json.dumps(job)
            if len(data)>GUIDE_BOX_MAX_JOB: return {},{}
            (tmp/'job.json').write_text(data,encoding='utf-8')
            cmd=[node,str(script),str(tmp/'job.json'),'--deadline-ms',str(max(1,int(timeout*1000)-8000))]
            if project_root: cmd+=['--project-root',str(project_root)]
            res=subprocess.run(cmd,capture_output=True,timeout=timeout,text=True,encoding='utf-8',errors='replace')
            if os.environ.get('REPLAY_GUIDE_BOXES_DEBUG') and res.stderr: print(res.stderr,file=__import__('sys').stderr)
            parsed=json.loads(res.stdout or '{}')
            out={}
            for k,b in (parsed.get('boxes') or {}).items():
                if isinstance(b,dict) and all(isinstance(b.get(c),(int,float)) for c in ('x','y','w','h')) and b['w']>=0 and b['h']>=0:
                    out[k]={c:b[c] for c in ('x','y','w','h')}
            imgs={}
            for k,fp in (parsed.get('images') or {}).items():
                try:
                    fp=Path(fp).resolve()
                    if not fp.is_relative_to((tmp/'img').resolve()) or fp.stat().st_size>GUIDE_MAX_IMAGE: continue
                    data=fp.read_bytes()
                except (OSError,ValueError,TypeError): continue
                if data[:4]==b'RIFF' and data[8:12]==b'WEBP': imgs[k]=data
        return out,imgs
    except (OSError,ValueError,KeyError,TypeError,AttributeError,subprocess.SubprocessError,zipfile.BadZipFile):
        return {},{}

def guide(z, project_root=None, _ignore_recorded=False):
    """Step-by-step guide: one step per user action with the screencast frame just before it and the target box."""
    tcalls=_test_calls(z)
    steps=[]; frames_used={}; raw_frames={}; snap_at={}
    for name in sorted(x for x in z.namelist() if x.endswith('.trace') and x!='test.trace'):
        base=None; opts_vp=None; calls={}; logs={}; inputs={}; snaps={}; frames={}; order=[]
        for line in z.read(name).splitlines():
            try:j=json.loads(line)
            except ValueError:continue
            t=j.get('type'); cid=j.get('callId')
            if t=='context-options':
                base=j.get('wallTime',0)-j.get('monotonicTime',0)
                vp=(j.get('options') or {}).get('viewport')
                if isinstance(vp,dict) and vp.get('width') and vp.get('height'): opts_vp={'w':vp['width'],'h':vp['height']}
            elif t=='before':
                action=GUIDE_METHODS.get((j.get('class'),j.get('method')))
                if action: calls[cid]=(action,j); order.append(cid)
            elif t=='log' and cid in calls:
                logs.setdefault(cid,[]).append((j.get('time',0),str(j.get('message',''))))
            elif t=='input' and cid in calls:
                inputs[cid]={'box':None if _ignore_recorded else j.get('box'),'point':None if _ignore_recorded else j.get('point'),'snap':j.get('inputSnapshot'),'at':logs[cid][-1][0] if logs.get(cid) else None}
            elif t=='frame-snapshot':
                sn=j.get('snapshot') or {}; sid=sn.get('callId')
                if sn.get('isMainFrame',True) and sn.get('frameId') and isinstance(sn.get('html'),list):
                    fl=raw_frames.setdefault(sn['frameId'],[]); fl.append(sn)
                    if sn.get('snapshotName'): snap_at[sn['snapshotName']]=(sn['frameId'],len(fl)-1)
                    if sn.get('phase')=='action': snap_at[('action',sid)]=(sn['frameId'],len(fl)-1)
                if sid in calls and sn.get('isMainFrame',True):
                    key=(sid,sn.get('phase'))
                    if key not in snaps:
                        snaps[key]={'pageId':sn.get('pageId'),'url':sn.get('frameUrl'),'viewport':sn.get('viewport')}
            elif t=='screencast-frame':
                ref=j.get('file') or (f"resources/{j['sha1']}" if j.get('sha1') else None)
                if ref and ref in z.namelist():
                    frames.setdefault(j.get('pageId'),[]).append((j.get('timestamp',0),ref,j.get('width'),j.get('height')))
        if base is None: continue
        for fl in frames.values(): fl.sort(key=lambda f:f[0])
        default_page=next(iter(frames),None)
        for cid in order:
            action,b=calls[cid]; tc=tcalls.get(cid)
            if tc and tc['hidden']: continue
            lg=logs.get(cid,[]); inp=inputs.get(cid,{})
            start=b.get('startTime',0)
            perform=[tm for tm,m in lg if _PERFORM.match(m)]; attempt=[tm for tm,m in lg if _ATTEMPT.match(m)]
            if action=='goto': marker=start
            else: marker=(perform[-1] if perform else inp.get('at') if inp.get('at') is not None else attempt[0] if attempt else start)
            sb=snaps.get((cid,'before')) or {}; sa=snaps.get((cid,'after')) or {}
            page=sb.get('pageId') or sa.get('pageId') or default_page
            fl=frames.get(page) or []
            pick=None
            for f in fl:
                if f[0]<=marker+GUIDE_LAG.get(action,-2): pick=f
                else: break
            if pick is None and fl and action!='goto': pick=fl[0]
            locator=''
            for _,m in lg:
                w=_WAITING.match(m)
                if w: locator=w.group(1); break
            text=_guide_text(action,tc and tc['title'],tc and tc['params'],locator,b)
            url=(sa.get('url') if action=='goto' else sb.get('url')) or sb.get('url') or sa.get('url')
            vp=sb.get('viewport') or sa.get('viewport')
            viewport={'w':vp['width'],'h':vp['height']} if isinstance(vp,dict) and vp.get('width') and vp.get('height') else opts_vp
            if viewport is None and pick and pick[2] and pick[3]: viewport={'w':pick[2],'h':pick[3]}
            bx=inp.get('box'); pt=inp.get('point')
            box={'x':bx['x'],'y':bx['y'],'w':bx['width'],'h':bx['height']} if isinstance(bx,dict) and action!='goto' else None
            point={'x':pt['x'],'y':pt['y']} if isinstance(pt,dict) and action!='goto' else None
            steps.append({'_t':marker+base,'action':action,'text':str(scrub(text))[:300],'waktu':iso(base+marker),
                'url':scrub(url) if url else None,'pageTitle':None,
                'ref':pick[1] if pick else None,'viewport':viewport,'box':box,'point':point,'_cid':cid,'_snap':inp.get('snap')})
    steps.sort(key=lambda s:s['_t']); steps=steps[:GUIDE_MAX_STEPS]
    targets=[]
    for s in steps:
        if s['action']=='goto': continue
        loc=snap_at.get(s['_snap']) or snap_at.get(('action',s['_cid'])) or snap_at.get(f"input@{s['_cid']}")
        if loc: targets.append({'id':str(s['_cid']),'callId':s['_cid'],'frameId':loc[0],'index':loc[1]})
    if targets:
        measured,rendered=compute_boxes(z,raw_frames,targets,project_root)
        # Box/image consistency rule: when the step image is the rendered snapshot, the box MUST come from that same
        # render (the recorded box may be from another scroll position/moment than the render); the recorded box and
        # point are kept only when the image is a screencast frame, or when the render found no target element.
        for s in steps:
            cid=str(s['_cid'])
            if cid in rendered:
                s['_webp']=rendered[cid]
                t=next(t for t in targets if str(t['callId'])==cid); vp=raw_frames[t['frameId']][t['index']].get('viewport')
                # the image covers the render's viewport (what guide_boxes.mjs used: snapshot viewport, else 1280x720)
                s['viewport']={'w':vp['width'],'h':vp['height']} if isinstance(vp,dict) and vp.get('width') and vp.get('height') else {'w':1280,'h':720}
            b=measured.get(cid)
            if b and (s['box'] is None or cid in rendered):
                s['box']=b
                if s['action'] in _POINTER_ACTIONS and (s['point'] is None or cid in rendered): s['point']={'x':round(b['x']+b['w']/2,2),'y':round(b['y']+b['h']/2,2)}
    out=[]; images={}
    for n,s in enumerate(steps,1):
        name=None
        if s.get('_webp'):
            name=f'{n:03d}.webp'; images[name]=s['_webp']
        elif s['ref']:
            try:
                info=z.getinfo(s['ref'])
                if info.file_size<=GUIDE_MAX_IMAGE:
                    name=f'{n:03d}.jpg'; images[name]=z.read(info)
            except KeyError: pass
        out.append({'n':n,'text':s['text'],'action':s['action'],'waktu':s['waktu'],'url':s['url'],'pageTitle':s['pageTitle'],
                    'image':name,'viewport':s['viewport'] if name or s['viewport'] else None,'box':s['box'],'point':s['point']})
    return {'v':1,'steps':out}, images

def capture(file, project_root=None):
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
        try: g,gi=guide(z,project_root)
        except (ValueError,KeyError,TypeError,OSError,zipfile.BadZipFile): g,gi={'v':1,'steps':[]},{}
    return {'guide':g if g['steps'] else None,'guideImages':gi,'events':events,'videoStart':iso(video_start) if video_start is not None else None,'hasExplicitSteps':explicit_steps>0,'skema':{'langkah':sc['langkah'],'ekspektasi':sc['ekspektasi']}}
