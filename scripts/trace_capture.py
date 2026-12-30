"""Extract bounded, redacted evidence from a Playwright trace without exporting the trace."""
import base64, json, os, re, shutil, subprocess, sys, tempfile, zipfile
from datetime import datetime, timezone
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode, quote, unquote
from pathlib import Path
from localize import localize_action, localize_expect, matcher_arg, describe_locator, short_url, MASK, SECRET_EL

# names of request/response fields and URL parameters; card data by name too (expiry is too short to be masked by value)
SECRET = re.compile(r'password|authorization|token|cookie|secret|api[_-]?key|session'
    r'|card[_-]?(?:number|num$|no$|exp|cvv|cvc)|(?:^|[_-])(?:cvv|cvc|csc)2?$|exp(?:iry|iration)?[_-]?(?:month|year)',re.I)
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
    dropped,_=_dropped_calls(_call_tree(z))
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
        if hidden or j.get('title') in IGNORE_TITLES or cid in dropped:continue
        when=iso(base+j.get('startTime',0)); params=j.get('params') or {}
        if j.get('method')=='test.step':
            titles.append({'langkah':scrub(j.get('title','Langkah')),'waktu':when})
        elif j.get('method')=='pw:api':
            text=localize_action(j.get('title'),params)
            if text: items.append(('a',scrub(text),when,cid))
        elif j.get('method')=='expect':
            m=re.match(r'Expect\s+"(.*)"$',j.get('title') or '')
            if m and m.group(1) not in ('toPass','poll'):  # retry wrappers, not expectations
                matcher=m.group(1); src=_source_line(j.get('stack')); arg=matcher_arg(src,matcher)
                items.append(('e',scrub(localize_expect(matcher,params,arg,src)),when,cid))
    actions=[{'langkah':t.replace('**',''),'waktu':w,'perkiraan':True,'_cid':c} for k,t,w,c in items if k=='a']
    return {
        'steps': titles or actions,
        'langkah': [t for k,t,_,_ in items if k=='a'] if not titles else [x['langkah'] for x in titles],
        'ekspektasi': [t for k,t,_,_ in items if k=='e'],
    }

GUIDE_MAX_STEPS = 300
GUIDE_MAX_IMAGE = 1024 * 1024
# Screencast frames trail the page by ~40-60ms, and a click needs about as long to show its effect (spinners,
# navigation), so only a tiny look-ahead is allowed for pointer actions; fast-fading menus/modals may still be partial.
# Fill/press: right after a navigation the newest frames still show the loading page, so look a bit further ahead;
# showing the typed value is fine for a guide.
GUIDE_LAG={'click':8,'dblclick':8,'hover':8,'check':8,'uncheck':8,'select':8,'fill':60,'press':60}
GUIDE_METHODS = {
    ('Frame','click'):'click', ('Frame','dblclick'):'dblclick', ('Frame','fill'):'fill', ('Frame','selectOption'):'select',
    ('Frame','type'):'fill', ('Frame','check'):'check', ('Frame','uncheck'):'uncheck', ('Frame','press'):'press', ('Frame','hover'):'hover',
    ('Frame','setInputFiles'):'upload', ('Frame','goto'):'goto', ('Keyboard','press'):'press',
    # other navigations are stored as 'goto' (the shared guide contract has no separate action for them)
    ('Page','reload'):'goto', ('Page','goBack'):'goto', ('Page','goForward'):'goto',
}
_NAV_TEXT={'reload':'Muat ulang halaman','goBack':'Kembali ke halaman sebelumnya','goForward':'Maju ke halaman berikutnya'}
_OUTLINE = re.compile(r'^replay outline (\d+) (.+)$')  # written by record_hook.cjs: ms shown, box in the page
_PERFORM = re.compile(r'^\s*performing .* action')
_ATTEMPT = re.compile(r'^\s*attempting .* action')
_WAITING = re.compile(r'^waiting for (.+)$')

def _call_tree(z):
    """callId -> {'parent','method','title','params','start','done','err'} for every call in test.trace."""
    nodes={}
    if 'test.trace' not in z.namelist(): return nodes
    for line in z.read('test.trace').splitlines():
        try:j=json.loads(line)
        except ValueError:continue
        cid=j.get('callId')
        if j.get('type')=='before' and cid:
            nodes[cid]={'parent':j.get('parentId'),'method':j.get('method'),'title':j.get('title'),'params':j.get('params') or {},
                        'start':j.get('startTime',0),'done':False,'err':False}
        elif j.get('type')=='after' and cid in nodes:
            nodes[cid]['done']=True; nodes[cid]['err']=bool(j.get('error'))
    return nodes

_RETRY = re.compile(r'toPass|poll', re.I)

def _dropped_calls(nodes):
    """Calls whose steps must not appear in a guide/skema: attempts of `expect(...).toPass()` / `expect.poll()` that
    failed and were retried, and actions that failed but whose error was caught (the test went on).
    The failure that made the test fail (error propagated up to the test) is kept, so failed runs show where they broke."""
    kids={}
    for cid,n in nodes.items(): kids.setdefault(n['parent'],[]).append(cid)
    for v in kids.values(): v.sort(key=lambda c:nodes[c]['start'])
    err_below=set()
    for cid,n in nodes.items():
        if n['err']:
            anc=cid
            while anc in nodes and anc not in err_below: err_below.add(anc); anc=nodes[anc]['parent']
    def chain_failed(cid):
        anc=nodes[cid]['parent']
        while anc in nodes:
            if nodes[anc]['done'] and not nodes[anc]['err']: return False
            anc=nodes[anc]['parent']
        return True
    drop=set()
    for cid,n in nodes.items():
        if n['method']!='expect' or not _RETRY.search(n['title'] or ''): continue
        segs=[]; seg=[]
        for k in kids.get(cid,[]):
            seg.append(k)
            if k in err_below: segs.append((seg,True)); seg=[]
        if seg: segs.append((seg,False))
        keep_last=n['err'] or not n['done']  # the retry itself failed: its last attempt is where the test broke
        for i,(sg,bad) in enumerate(segs):
            if bad and not (keep_last and i==len(segs)-1): drop.update(sg)
    errs=sorted((c for c,n in nodes.items() if n['err'] and n['method']=='pw:api'),key=lambda c:nodes[c]['start'])
    final=next((c for c in reversed(errs) if chain_failed(c)),None)
    for c in errs:
        if c!=final: drop.add(c)
    out=set()
    for cid in nodes:
        anc=cid
        while anc in nodes:
            if anc in drop: out.add(cid); break
            anc=nodes[anc]['parent']
    return out, final

def _test_calls(z, nodes=None):
    """callId -> {'title','params','hidden','step'} from test.trace (hooks/fixtures flagged hidden;
    step = title of the innermost enclosing test.step)."""
    nodes=_call_tree(z) if nodes is None else nodes
    out={}
    for cid,n in nodes.items():
        hidden=n['title'] in IGNORE_TITLES; step=None; anc=n['parent']
        while anc in nodes:
            m=nodes[anc]
            if m['method'] in ('hook','fixture'): hidden=True; break
            if step is None and m['method']=='test.step': step=m['title']
            anc=m['parent']
        if n['method']=='pw:api': out[cid]={'title':n['title'],'params':n['params'],'hidden':hidden,'step':step}
        else: out[cid]={'title':None,'params':{},'hidden':hidden,'step':step}
    return out

_NODE_CACHE={}  # id(snapshot) -> post-order nodes; cleared per trace (snapshots stay alive meanwhile)

def _snap_nodes(sn):
    """Post-order flat node list of a frame snapshot (what back-references [[ago, i]] index into)."""
    if id(sn) not in _NODE_CACHE:
        out=[]; stack=[(sn.get('html'),False)]
        while stack:
            n,done=stack.pop()
            if isinstance(n,str): out.append(n)
            elif isinstance(n,list) and n and isinstance(n[0],str):
                if done: out.append(n)
                else:
                    stack.append((n,True))
                    for c in reversed(n[2:]): stack.append((c,False))
        _NODE_CACHE[id(sn)]=out
    return _NODE_CACHE[id(sn)]

def _snapshot_target(snaps, index):
    """(type, label) of the element marked __playwright_target__ in snaps[index] (label from aria-label,
    <label for=id>, placeholder); (None, None) when absent. Back-references into earlier snapshots are followed."""
    found=[]; labels={}
    def resolve(n,r):
        if isinstance(n,list) and n and isinstance(n[0],list) and len(n[0])==2:
            e=r-n[0][0]
            if 0<=e<=r and e<len(snaps):
                lst=_snap_nodes(snaps[e]); o=n[0][1]
                if isinstance(o,int) and 0<=o<len(lst): return lst[o],e
            return None,r
        return n,r
    def text_of(n,r,depth=0):
        n,r=resolve(n,r)
        if isinstance(n,str): return n
        if depth<50 and isinstance(n,list) and n and isinstance(n[0],str): return ''.join(text_of(c,r,depth+1) for c in n[2:])
        return ''
    stack=[(snaps[index].get('html'),index,0)]
    while stack:
        n,r,depth=stack.pop()
        n,r=resolve(n,r)
        if depth>400 or not (isinstance(n,list) and n and isinstance(n[0],str)): continue
        attrs=n[1] if len(n)>1 and isinstance(n[1],dict) else {}
        if n[0].upper()=='LABEL' and attrs.get('for'): labels[attrs['for']]=' '.join(text_of(n,r).split())
        if '__playwright_target__' in attrs and not found and r==index: found.append((n[0].upper(),attrs))
        for c in reversed(n[2:]): stack.append((c,r,depth+1))
    if not found: return None,None
    tag,attrs=found[0]
    typ=(attrs.get('type') or '').lower() if tag=='INPUT' else tag.lower()
    label=attrs.get('aria-label') or labels.get(attrs.get('id') or '\0') or (attrs.get('placeholder') if re.search(r'[^\W\d_]{2}',str(attrs.get('placeholder') or '')) else None)  # "1234 1234" names nothing
    return typ,(label.strip()[:80] if isinstance(label,str) and label.strip() else None)

def _snapshot_elements(snaps, index):
    """(tag, attrs, r) of every element of snaps[index], back-references into earlier snapshots followed (r = the
    snapshot the node was recorded in)."""
    def resolve(n,r):
        if isinstance(n,list) and n and isinstance(n[0],list) and len(n[0])==2:
            e=r-n[0][0]
            if 0<=e<=r and e<len(snaps):
                lst=_snap_nodes(snaps[e]); o=n[0][1]
                if isinstance(o,int) and 0<=o<len(lst): return lst[o],e
            return None,r
        return n,r
    stack=[(snaps[index].get('html'),index,0)]
    while stack:
        n,r,depth=stack.pop()
        n,r=resolve(n,r)
        if depth>400 or not (isinstance(n,list) and n and isinstance(n[0],str)): continue
        yield n[0],(n[1] if len(n)>1 and isinstance(n[1],dict) else {}),r
        for c in reversed(n[2:]): stack.append((c,r,depth+1))

def _scroll_state(snaps, index):
    """Scroll offsets recorded in a snapshot (document and inner scrollers, document order)."""
    return [(a.get('__playwright_scroll_top_'),a.get('__playwright_scroll_left_')) for _,a,_ in _snapshot_elements(snaps,index)
            if '__playwright_scroll_top_' in a or '__playwright_scroll_left_' in a]

_IDENTITY_ATTRS=('id','name','data-testid','data-test','data-cy','aria-label','href','placeholder','title','role','type','for')

def _target_identity(snaps, index):
    """(tag, identifying attributes) of the action's target (__playwright_target__) in a snapshot, or None."""
    for tag,a,_ in _snapshot_elements(snaps,index):
        if '__playwright_target__' in a: return tag.upper(),tuple((k,a[k]) for k in _IDENTITY_ATTRS if k in a)
    return None

def _target_still_there(snaps, index, ident):
    """True when the target is in the snapshot: still marked, or re-rendered as an element with the same tag and
    identifying attributes (frameworks often replace the clicked node)."""
    tag,keys=ident
    for t,a,_ in _snapshot_elements(snaps,index):
        if '__playwright_target__' in a: return True
        if t.upper()==tag and all(a.get(k)==v for k,v in keys): return True
    return False

def _jpeg_size(data):
    """(width, height) of a JPEG from its SOF marker, or None."""
    i=2
    while i+9<len(data):
        if data[i]!=0xFF: return None
        m=data[i+1]
        if m in (0xD8,0x01) or 0xD0<=m<=0xD7: i+=2; continue
        ln=int.from_bytes(data[i+2:i+4],'big')
        if m in (0xC0,0xC1,0xC2,0xC3,0xC5,0xC6,0xC7,0xC9,0xCA,0xCB,0xCD,0xCE,0xCF):
            h=int.from_bytes(data[i+5:i+7],'big'); w=int.from_bytes(data[i+7:i+9],'big')
            return (w,h) if w and h else None
        i+=2+ln
    return None

_ISO_TIME = re.compile(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[\d.]*(?:Z|[+-]\d\d:\d\d)?')

def warn_unreadable(what, err):
    """Say on stderr that part of a recording is missing. Only the error type and place: its message may hold trace data."""
    tb=err.__traceback__
    while tb and tb.tb_next: tb=tb.tb_next
    at=f' di {Path(tb.tb_frame.f_code.co_filename).name}:{tb.tb_lineno}' if tb else ''
    print(f'Replay: {what} ({type(err).__name__}{at}).',file=sys.stderr)

def _secret_pattern(sv):
    """Where a secret value counts as the secret. Digits (CVV, PIN, OTP, card number) must not be part of a longer
    number, and other short values not part of a longer word: CVV 123 is not the "123" of a phone number, and masking
    it there would give the CVV away. Card numbers also match when grouped (4811 1111 ...)."""
    if re.fullmatch(r'[0-9]+',sv):
        return r'(?<![0-9])'+(r'[ -]?'.join(sv) if len(sv)>=12 else sv)+r'(?![0-9])'
    if len(sv)<6: return r'(?<![^\W_])'+re.escape(sv)+r'(?![^\W_])'
    return re.escape(sv)

def _redact(value, secrets):
    """Replace every secret value (and its URL-encoded form) inside strings of a JSON-like value with MASK."""
    if not secrets: return value
    if isinstance(value,dict): return {k:_redact(v,secrets) for k,v in value.items()}
    if isinstance(value,list): return [_redact(v,secrets) for v in value]
    if isinstance(value,str):
        if _ISO_TIME.fullmatch(value): return value  # PIN 2026 must not break the timestamps
        for sv in secrets:
            value=re.sub(_secret_pattern(sv),MASK,value)
            q=quote(sv,safe='')
            if q!=sv and q in value: value=value.replace(q,MASK)
    return value

def _secret_field(a):
    """True for the attributes of a secret field: a password, a secret-looking name, or hidden by mask_secrets.js while
    recording (which also sees wrapping labels), so texts and pictures hide exactly what the video hides."""
    return (str(a.get('type') or '').lower()=='password' or 'text-security' in str(a.get('style') or '')
            or any(SECRET_EL.search(str(a[k])) for k in ('id','name','aria-label','placeholder','autocomplete') if a.get(k)))

def _typed_into_secret(snaps, index, text):
    """True when a secret field (type=password, or its name/label looks secret) holds `text` in snaps[index]."""
    for tag,a,_ in _snapshot_elements(snaps,index):
        if tag.upper() in ('INPUT','TEXTAREA') and text in str(a.get('__playwright_value_') or a.get('value') or ''):
            if _secret_field(a): return True
    return False

def _mask_frames(frames, secrets):
    """Copy of the DOM snapshots (frameId -> list) with secret values masked in field values and visible text, so the
    guide pictures rendered from them do not show them. The node structure stays the same (back-references use it)."""
    def value(a,v):
        return MASK if v and _secret_field(a) else _redact(v,secrets)
    def walk(n,tag=''):
        if isinstance(n,str): return n if tag in ('STYLE','SCRIPT') else _redact(n,secrets)
        if not (isinstance(n,list) and n and isinstance(n[0],str)): return n
        tag=n[0].upper(); a=n[1] if len(n)>1 and isinstance(n[1],dict) else None
        if a and tag in ('INPUT','TEXTAREA') and str(a.get('type') or '').lower() not in ('checkbox','radio','submit','button','hidden'):
            n=[n[0],{k:(value(a,v) if k in ('value','__playwright_value_') and isinstance(v,str) else v) for k,v in a.items()},*n[2:]]
        return [n[0],*n[1:2],*(walk(c,tag) for c in n[2:])]
    return {fid:[{**{k:v for k,v in sn.items() if k!='_nodes'},'html':walk(sn.get('html'))} for sn in fl] for fid,fl in frames.items()}

def secret_values(z, nodes=None, shown=None):
    """Values typed into secret fields anywhere in the trace (locator/label/placeholder looks secret, or the target
    input is type=password in the DOM snapshot). page.keyboard.type() names no element: its text is secret when a secret
    field holds it afterwards, or when the last element acted on was secret.
    Used to mask the same value wherever else it shows up.
    `shown` (list, optional) receives the wall-clock ms at which a secret was typed in plain sight: into a field that is
    neither type=password nor covered by mask_secrets.js, so the video and the screencast frames show it from then on."""
    nodes=_call_tree(z) if nodes is None else nodes
    out=set(); _NODE_CACHE.clear()
    for n in nodes.values():
        v=(n['params'] or {}).get('value',(n['params'] or {}).get('text'))
        if n['method']=='pw:api' and isinstance(v,str) and (n['title'] or '').lower().startswith(('fill','type','press sequentially')) and describe_locator(n['params'].get('locator',''))[1]:
            out.add(v)
    for name in (x for x in z.namelist() if x.endswith('.trace') and x!='test.trace'):
        fills={}; keyboard={}; per_frame={}; last=None; secret_calls=set(); base=0; at={}; plain={}; _NODE_CACHE.clear()
        for line in z.read(name).splitlines():
            try:j=json.loads(line)
            except ValueError:continue
            if j.get('type')=='context-options': base=j.get('wallTime',0)-j.get('monotonicTime',0)
            if j.get('type')=='before':
                prm=j.get('params') or {}; cid=j.get('callId'); at[cid]=base+j.get('startTime',0)
                if j.get('method') in ('keyboardType','keyboardInsertText') or (j.get('class')=='Keyboard' and j.get('method') in ('type','insertText')):
                    if isinstance(prm.get('text'),str) and prm['text']:
                        keyboard[cid]=prm['text']
                        if last in secret_calls: out.add(prm['text'])
                    continue
                if prm.get('selector') and j.get('method') in ('click','dblclick','tap','focus','fill','type','press'):
                    last=cid
                    if SECRET_EL.search(str(prm['selector'])): secret_calls.add(cid)
            if j.get('type')=='before' and j.get('method') in ('fill','type') and isinstance((j.get('params') or {}).get('value',(j.get('params') or {}).get('text')),str):
                prm=j['params']; fills[j.get('callId')]=prm.get('value',prm.get('text'))
                if SECRET_EL.search(str(prm.get('selector') or '')): out.add(fills[j.get('callId')])
            elif j.get('type')=='frame-snapshot':
                sn=j.get('snapshot') or {}
                fl=per_frame.setdefault(sn.get('frameId'),[]); fl.append(sn)
                cid=sn.get('callId')
                if cid==last and cid not in secret_calls or (cid in fills and fills[cid] not in out):
                    typ,label=_snapshot_target(fl,len(fl)-1)
                    if typ=='password' or (label and SECRET_EL.search(label)) or any('__playwright_target__' in a and _secret_field(a) for _,a,_ in _snapshot_elements(fl,len(fl)-1)):
                        secret_calls.add(cid)
                        if cid in fills: out.add(fills[cid])
                if shown is not None and (cid in fills or cid in keyboard):
                    for tag,a,_ in _snapshot_elements(fl,len(fl)-1):
                        held=str(a.get('__playwright_value_') or '')
                        if tag.upper() in ('INPUT','TEXTAREA') and ('__playwright_target__' in a if cid in fills else keyboard[cid] in held):
                            plain[cid]=str(a.get('type') or '').lower()!='password' and 'text-security' not in str(a.get('style') or '')
                if cid in keyboard and keyboard[cid] not in out and _typed_into_secret(fl,len(fl)-1,keyboard[cid]): out.add(keyboard[cid])
        if shown is not None: shown.extend(at.get(c,0) for c,p in plain.items() if p and fills.get(c,keyboard.get(c)) in out)
    _NODE_CACHE.clear()
    return sorted((v for v in out if len(v)>=3),key=len,reverse=True)

def video_page(z):
    """(pageId, wall-clock ms of its first screencast frame) of the page the test video shows.
    Playwright records the video of the `page` fixture, which lives in the first browser context created; contexts the
    test opens itself (browser.newContext()) come later even when their trace file sorts first."""
    best=None
    for name in sorted(x for x in z.namelist() if x.endswith('.trace') and x!='test.trace'):
        base=None; wall=None; first={}
        for line in z.read(name).splitlines():
            try:j=json.loads(line)
            except ValueError:continue
            if j.get('type')=='context-options':
                base=j.get('wallTime',0)-j.get('monotonicTime',0); wall=j.get('wallTime',0)
            elif j.get('type')=='screencast-frame' and base is not None and j.get('pageId') not in first:
                first[j.get('pageId')]=base+j.get('timestamp',0)
        if not first: continue
        pid,start=min(first.items(),key=lambda kv:kv[1])
        if best is None or (wall,start)<best[0]: best=((wall,start),pid,start)
    return (best[1],best[2]) if best else (None,None)

def main_window(z, windows):
    """The Electron window (record_electron.cjs: {'page','start','end','file'}, ms) whose video tells the test: the one
    with the most user actions while it was filmed (not a splash screen, a hidden window, or the part before / after
    the test when several tests share an app). Without any action: the one filmed longest."""
    tcalls=_test_calls(z); acts=[]
    for name in (x for x in z.namelist() if x.endswith('.trace') and x!='test.trace'):
        base=None; at={}; page={}
        for line in z.read(name).splitlines():
            try:j=json.loads(line)
            except ValueError:continue
            if j.get('type')=='context-options': base=j.get('wallTime',0)-j.get('monotonicTime',0)
            elif j.get('type')=='before' and base is not None and (j.get('class'),j.get('method')) in GUIDE_METHODS: at[j.get('callId')]=base+j.get('startTime',0)
            elif j.get('type')=='frame-snapshot':
                sn=j.get('snapshot') or {}; page.setdefault(sn.get('callId'),sn.get('pageId'))
        acts+=[(page.get(c),t) for c,t in at.items() if not (tcalls.get(c) or {}).get('hidden')]
    return max(windows,key=lambda w:(sum(1 for p,t in acts if p==w['page'] and w['start']-1000<=t<=w['end']+1000),w['end']-w['start']),default=None)

def page_address(url, project_root=None):
    """Page URL for the guide. A file of a desktop app: its path in the project (else its name), not where this
    computer keeps it, which would show the name of whoever ran the test."""
    if not url or not str(url).lower().startswith('file:'): return scrub(url) if url else None
    u=urlsplit(url); path=unquote(u.path); name=path.rsplit('/',1)[-1]
    if project_root:
        try: name=Path(re.sub(r'^/(?=[A-Za-z]:)','',path)).resolve().relative_to(Path(project_root).resolve()).as_posix()
        except (ValueError,OSError): pass
    return name+(f'#{u.fragment}' if u.fragment and not SECRET.search(u.fragment) else '')

def _guide_text(action, title, params, locator, entry, target=(None,None)):
    """Indonesian instruction for a step (values of secret fields stay masked)."""
    p=dict(params or {}); p['locator']=p.get('locator') or locator or ''
    ep=entry.get('params') or {}
    typ,label=target
    el0,secret=describe_locator(p['locator'])
    secret=secret or typ=='password' or bool(label and SECRET_EL.search(label))
    # `locator('#auth-password')` says little: name the field by its label from the DOM snapshot instead
    if label and el0.startswith('elemen') and action in ('fill','select','check','uncheck','upload','press'):
        p['locator']="getByLabel('"+label.replace("'",'')+"')"
    if secret: p['secret']=True
    text=None
    if action=='goto' and entry.get('method') in _NAV_TEXT: return _NAV_TEXT[entry['method']]
    if title and action!='select': text=localize_action(title,p)
    if text: return text.replace('**','')
    el,_=describe_locator(p['locator'])
    el=el.replace('**','')
    if action=='goto': return f"Buka halaman {short_url(ep.get('url') or p.get('url') or '')}".strip()
    if action=='fill' and entry.get('method')=='type': return f"Ketik '{MASK if secret else (p.get('text') if p.get('text') is not None else ep.get('text',''))}' di {el}"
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

def compute_boxes(z, frames, targets, project_root=None, timeout=GUIDE_BOX_TIMEOUT, prints=None, places=None):
    """Render DOM snapshots in headless Chromium (scripts/guide_boxes.mjs): measure each target box and
    screenshot the render (2x WebP, <= GUIDE_MAX_IMAGE).
    frames: frameId -> [raw frame-snapshot dicts]; targets: [{'id','callId','frameId','index'}].
    Returns ({id: {'x','y','w','h'}}, {id: webp bytes}) — only for rendered targets. Any failure -> ({},{}) (never raises).
    `places` (dict, optional) receives {'raw': {id: box}, 'after': {id: box}}: where the target was in the recorded page
    at / after the action (= in the video).
    `prints` (dict, optional) receives {id: 64x36 grayscale thumbnail bytes} of the rendered images (see _same_picture)."""
    node=shutil.which('node'); script=Path(__file__).with_name('guide_boxes.mjs')
    if not targets or not node or not script.is_file() or not _boxes_enabled(): return {},{}
    try:
        with tempfile.TemporaryDirectory(prefix='replay-boxes-') as tmp:
            tmp=Path(tmp); rdir=tmp/'res'; rdir.mkdir()
            need={}
            for t in targets:
                for fid,i in [(t['frameId'],t['index']),*t.get('frames',{}).items(),*([(t['frameId'],t['after']['index']),*t['after'].get('frames',{}).items()] if t.get('after') else [])]:
                    need[fid]=max(need.get(fid,-1),i)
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
            def clean(m):
                return {k:{c:b[c] for c in ('x','y','w','h')} for k,b in (m or {}).items()
                        if isinstance(b,dict) and all(isinstance(b.get(c),(int,float)) for c in ('x','y','w','h')) and b['w']>=0 and b['h']>=0}
            out=clean(parsed.get('boxes'))
            if places is not None:
                for k in ('raw','after'): places[k]=clean(parsed.get(k))
            imgs={}
            for k,fp in (parsed.get('images') or {}).items():
                try:
                    fp=Path(fp).resolve()
                    if not fp.is_relative_to((tmp/'img').resolve()) or fp.stat().st_size>GUIDE_MAX_IMAGE: continue
                    data=fp.read_bytes()
                except (OSError,ValueError,TypeError): continue
                if data[:4]==b'RIFF' and data[8:12]==b'WEBP': imgs[k]=data
            if prints is not None:
                for k,b64 in (parsed.get('prints') or {}).items():
                    try: raw=base64.b64decode(b64) if isinstance(b64,str) else b''
                    except ValueError: continue
                    if k in imgs and len(raw)==PRINT_PIXELS: prints[k]=raw
        return out,imgs
    except (OSError,ValueError,KeyError,TypeError,AttributeError,subprocess.SubprocessError,zipfile.BadZipFile):
        return {},{}

PRINT_PIXELS = 64*36  # guide_boxes.mjs PRINT_W x PRINT_H grayscale thumbnail
# Two thumbnails show "the same picture" when at most this share of their pixels differ by more than PRINT_DELTA
# (a hover-revealed button or a blinking caret changes a few pixels; a dialog, a new page or typed text far more).
PRINT_DELTA = 24
PRINT_MAX_CHANGED = 0.02

def _same_picture(a, b):
    """True when two guide_boxes.mjs thumbnails are (nearly) identical images."""
    if not a or not b or len(a)!=len(b): return False
    changed=sum(1 for x,y in zip(a,b) if abs(x-y)>PRINT_DELTA)
    return changed <= len(a)*PRINT_MAX_CHANGED

PRINT_FLAT = 0.98  # share of pixels in the background colour above which a picture shows (almost) nothing

def _flat_picture(a):
    """True when a thumbnail is one background colour except a few pixels: a page still loading (blank + spinner)."""
    if not a: return False
    counts=[0]*256
    for x in a: counts[x]+=1
    bg=max(range(256),key=counts.__getitem__)
    near=sum(counts[max(0,bg-8):bg+9])
    return near >= len(a)*PRINT_FLAT

# A screencast JPEG this small (bytes per pixel) is a near-uniform frame: the page had not painted yet.
GUIDE_BLANK_BPP = 0.008
GUIDE_NAV_WINDOW = 3000   # ms after a navigation in which to look for the loaded page's picture
GUIDE_HOVER_MERGE = 2000  # ms: a hover right before a click on the same page is just the way there
# Video highlight timing (GuideStep.boxFrom / boxUntil): Playwright logs these once the target can be acted on; when the
# action had to wait for it (moving / appearing) or scrolled it into view, frames before that show it elsewhere.
_SETTLED = re.compile(r'^\s*(done scrolling|element is visible|element is .*stable)')
_UNSETTLED = re.compile(r'^\s*element is (not stable|not visible|outside of the viewport)')
GUIDE_FRAME_WAIT = 500    # ms after the moment looked for in which the next screencast frame must arrive

def _blank_frame(z, f):
    """True when screencast frame f=(ts, ref, w, h) is (nearly) one flat colour, judged by its JPEG size."""
    try: size=z.getinfo(f[1]).file_size
    except KeyError: return True
    w,h=(f[2] or 1280),(f[3] or 720)
    return size < w*h*GUIDE_BLANK_BPP

# context options that change how a page lays out / paints; guide_boxes.mjs renders snapshots with the same ones
_RENDER_OPTS=('viewport','isMobile','hasTouch','colorScheme','reducedMotion','forcedColors')

def _render_context(opts):
    """Subset of a trace's context-options the snapshot render must reproduce (viewport, mobile/touch, colour scheme...)."""
    if not isinstance(opts,dict): return {}
    out={}
    for k in _RENDER_OPTS:
        v=opts.get(k)
        if k=='viewport':
            if isinstance(v,dict) and isinstance(v.get('width'),int) and isinstance(v.get('height'),int) and v['width']>0 and v['height']>0:
                out[k]={'width':v['width'],'height':v['height']}
        elif k in ('isMobile','hasTouch'):
            if isinstance(v,bool): out[k]=v
        elif isinstance(v,str) and v in ('light','dark','no-preference','reduce','active','none'): out[k]=v
    return out

def _ctx_field(frame_ctx, frame_id):
    c=frame_ctx.get(frame_id)
    return {'context':c} if c else {}

def _drop_repeated_nav_images(steps, prints):
    """A navigation's picture is the loaded page just before the next action; when that next step is on the same page
    and its own picture is (nearly) the same, the navigation would only repeat it without a highlight: the
    navigation step keeps its text and loses the image (`_noimg`); so does one pictured while the page was still
    loading (a blank page with a spinner). A navigation followed by a step on another page,
    by a step without picture, or by a visibly different picture keeps its image (it is the only view of that page)."""
    for i,s in enumerate(steps[:-1]):
        nx=steps[i+1]
        if s['action']!='goto' or nx['_page']!=s['_page']: continue
        a,b=str(s['_cid']),str(nx['_cid'])
        # a navigation pictured while the page still loads (blank + spinner) shows nothing the next step doesn't
        if s.get('_webp') and nx.get('_webp'): same=_same_picture(prints.get(a),prints.get(b)) or _flat_picture(prints.get(a))
        elif not s.get('_webp') and not nx.get('_webp'): same=bool(s['ref']) and s['ref']==nx['ref']
        else: same=False
        if same: s['_noimg']=True

def _frame_wall(f, base):
    """Wall-clock ms of screencast frame f: when the page painted it (frameSwapWallTime, the time the video places it
    at), else when Playwright received it."""
    return f[4] if len(f)>4 and f[4] is not None else base+f[0]

def _next_frame(fl, base, wall):
    """Wall time of the first screencast frame painted at/after `wall` (within GUIDE_FRAME_WAIT), else None."""
    for f in fl:
        w=_frame_wall(f,base)
        if w>=wall: return w if w<=wall+GUIDE_FRAME_WAIT else None
    return None

def _iframes(snaps, index):
    """frameId -> bounding rect of the iframes in a snapshot whose content was recorded too."""
    out={}
    for tag,a,_ in _snapshot_elements(snaps,index):
        src=str(a.get('src') or '')
        if tag.upper() in ('IFRAME','FRAME') and src.startswith('/snapshot/'):
            try: out[src.rsplit('/',1)[-1]]=json.loads(a.get('__playwright_bounding_rect__') or 'null')
            except ValueError: out[src.rsplit('/',1)[-1]]=None
    return out

def _sub_snapshots(raw_frames, sub_frames, frame_id, index):
    """iframe id -> index of the content it had in snapshot `index` of `frame_id` (nested iframes included)."""
    out={}; main=raw_frames[frame_id][index]; todo=[(raw_frames[frame_id],index)]
    while todo and sub_frames:
        for fid in _iframes(*todo.pop()):
            fl=sub_frames.get(fid)
            if not fl or fid in out: continue
            same=[i for i,sn in enumerate(fl) if sn.get('callId')==main.get('callId') and sn.get('phase')==main.get('phase')]
            older=[i for i,sn in enumerate(fl) if (sn.get('timestamp') or 0)<=(main.get('timestamp') or 0)]
            if same or older: out[fid]=(same or older)[-1]; todo.append((fl,out[fid]))
    return out

def _outlined_box(s):
    """Where the recorded video shows an outline around the step's target (record_hook.cjs), or None."""
    vp=s['viewport']
    try: b=json.loads(s['_outline'].group(2)); b={'x':b['x'],'y':b['y'],'w':b['width'],'h':b['height']}
    except (AttributeError,TypeError,KeyError,ValueError): return None
    return b if vp and b['w']>0 and b['h']>0 and 0<b['x']+b['w']/2<vp['w'] and 0<b['y']+b['h']/2<vp['h'] else None

def _video_box(s, vp):
    """(box, late): where the video shows a step's target; late = only after the action (fill() scrolls the page while it
    focuses the field). (None, False) when the video never shows it."""
    def seen(b): return bool(b) and b['w']>0 and b['h']>0 and 0<b['x']+b['w']/2<vp['w'] and 0<b['y']+b['h']/2<vp['h']
    if seen(s['_rec']): return s['_rec'],False
    if seen(s.get('_raw')): return s['_raw'],False
    if seen(s.get('_after')): return s['_after'],True
    return None,False

def _highlight_timing(z, s, raw_frames, snap_at):
    """Video highlight fields of a step (GuideStep.frame / boxFrom / boxUntil), see shared/guide.ts."""
    out={}
    if s['action']=='goto' or not (s['box'] or s['point']): return out
    base=s['_base']; fl=s['_fl']; cid=s['_cid']; mono=s['_mono']; lg=s.get('_logs') or []
    if fl:
        f=min(fl,key=lambda f:abs(f[0]-mono))
        try: size=_jpeg_size(z.read(f[1])[:65536])
        except KeyError: size=None
        if size: out['frame']={'w':size[0],'h':size[1]}
    act=snap_at.get(s['_snap']) or snap_at.get(('action',cid))
    bef=snap_at.get(('before',cid)); aft=snap_at.get(('after',cid))
    scrolled=False
    if act and bef and act[0]==bef[0] and act[0] in raw_frames:
        try: scrolled=_scroll_state(raw_frames[act[0]],bef[1])!=_scroll_state(raw_frames[act[0]],act[1])
        except (IndexError,TypeError): scrolled=False
    if scrolled or any(_UNSETTLED.match(m) for tm,m in lg if tm<=mono):
        t0=max((tm for tm,m in lg if tm<=mono and _SETTLED.match(m)),default=mono)
        w=_next_frame(fl,base,base+t0)
        if w is not None: out['boxFrom']=iso(w)
    if act and aft and aft[0] in raw_frames and act[0] in raw_frames:
        # the target left the page with the action (removed, or a new document without it was loaded); a target
        # without identifying attributes can't be told from a re-rendered copy, so it keeps the plain window
        try:
            ident=_target_identity(raw_frames[act[0]],act[1])
            gone=bool(ident and ident[1]) and not _target_still_there(raw_frames[aft[0]],aft[1],ident)
        except (IndexError,TypeError): gone=False
        if gone:
            end=base+max(s['_end'],mono)
            w=_next_frame(fl,base,end)
            out['boxUntil']=iso(w if w is not None else end)
    return out

def guide(z, project_root=None, _ignore_recorded=False, vpage=None):
    """Step-by-step guide: one step per user action with the screencast frame just before it and the target box.
    Failed retry attempts / caught failures are left out, a hover that only leads to the next click is merged into it,
    navigations get a picture of the loaded page (never a blank frame), and every step carries the test.step it
    belongs to (`group`) and whether it happened in the page the video shows (`inVideo`)."""
    nodes=_call_tree(z); shown=[]; secrets=secret_values(z,nodes,shown); tcalls=_test_calls(z,nodes); dropped,final=_dropped_calls(nodes); _NODE_CACHE.clear()
    if vpage is None: vpage=video_page(z)[0]
    steps=[]; raw_frames={}; snap_at={}; frame_ctx={}; sub_frames={}; sub_target={}
    for name in sorted(x for x in z.namelist() if x.endswith('.trace') and x!='test.trace'):
        base=None; opts_vp=None; ctx_opts={}; calls={}; logs={}; inputs={}; snaps={}; frames={}; order=[]; ends={}; targets_dom={}; psnaps={}
        for line in z.read(name).splitlines():
            try:j=json.loads(line)
            except ValueError:continue
            t=j.get('type'); cid=j.get('callId')
            if t=='context-options':
                base=j.get('wallTime',0)-j.get('monotonicTime',0)
                vp=(j.get('options') or {}).get('viewport')
                if isinstance(vp,dict) and vp.get('width') and vp.get('height'): opts_vp={'w':vp['width'],'h':vp['height']}
                ctx_opts=_render_context(j.get('options'))
            elif t=='before':
                action=GUIDE_METHODS.get((j.get('class'),j.get('method')))
                if action: calls[cid]=(action,j); order.append(cid)
            elif t=='after' and cid in calls:
                ends[cid]=(j.get('endTime'),bool(j.get('error')))
            elif t=='log' and cid in calls:
                logs.setdefault(cid,[]).append((j.get('time',0),str(j.get('message',''))))
            elif t=='input' and cid in calls:
                inputs[cid]={'box':None if _ignore_recorded else j.get('box'),'point':None if _ignore_recorded else j.get('point'),'snap':j.get('inputSnapshot'),'at':logs[cid][-1][0] if logs.get(cid) else None}
            elif t=='frame-snapshot':
                sn=j.get('snapshot') or {}; sid=sn.get('callId')
                if sn.get('isMainFrame',True) and sn.get('frameId') and isinstance(sn.get('html'),list):
                    fl=raw_frames.setdefault(sn['frameId'],[]); fl.append(sn)
                    if ctx_opts: frame_ctx.setdefault(sn['frameId'],ctx_opts)
                    if sn.get('snapshotName'): snap_at[sn['snapshotName']]=(sn['frameId'],len(fl)-1)
                    if sn.get('phase') in ('action','before','after'): snap_at[(sn['phase'],sid)]=(sn['frameId'],len(fl)-1)
                    if isinstance(sn.get('timestamp'),(int,float)) and not str(sn.get('frameUrl') or '').startswith('about:'):
                        psnaps.setdefault(sn.get('pageId'),[]).append((sn['timestamp'],sn['frameId'],len(fl)-1))
                    if sid in calls and sid not in targets_dom:
                        tg=_snapshot_target(fl,len(fl)-1)
                        if tg[0] or tg[1]: targets_dom[sid]=tg
                elif sn.get('frameId') and isinstance(sn.get('html'),list):
                    fl=sub_frames.setdefault(sn['frameId'],[]); fl.append(sn)
                    if sid in calls and sid not in sub_target and _target_identity(fl,len(fl)-1):
                        sub_target[sid]=sn['frameId']; targets_dom[sid]=_snapshot_target(fl,len(fl)-1)
                if sid in calls and sn.get('isMainFrame',True):
                    key=(sid,sn.get('phase'))
                    if key not in snaps:
                        snaps[key]={'pageId':sn.get('pageId'),'url':sn.get('frameUrl'),'viewport':sn.get('viewport')}
            elif t=='screencast-frame':
                ref=j.get('file') or (f"resources/{j['sha1']}" if j.get('sha1') else None)
                if ref and ref in z.namelist():
                    sw=j.get('frameSwapWallTime')
                    frames.setdefault(j.get('pageId'),[]).append((j.get('timestamp',0),ref,j.get('width'),j.get('height'),sw if isinstance(sw,(int,float)) else None))
        if base is None: continue
        for fl in frames.values(): fl.sort(key=lambda f:f[0])
        default_page=next(iter(frames),None)
        # page -> (start, moment it acted) of every user action there (incl. hidden/dropped ones): an action that
        # waits for its element (e.g. a hover right after a navigation) acts only once the page has painted
        page_calls={}
        for cid in order:
            pg=(snaps.get((cid,'before')) or snaps.get((cid,'after')) or {}).get('pageId') or default_page
            lg=logs.get(cid,[]); st=calls[cid][1].get('startTime',0)
            acted=[tm for tm,m in lg if _PERFORM.match(m)] or [tm for tm,m in lg if _ATTEMPT.match(m)]
            page_calls.setdefault(pg,[]).append((st,acted[-1] if acted else st))
        for cid in order:
            action,b=calls[cid]; tc=tcalls.get(cid)
            if tc and tc['hidden']: continue
            if cid in dropped: continue
            lg=logs.get(cid,[]); inp=inputs.get(cid,{})
            start=b.get('startTime',0); end,err=ends.get(cid,(None,False))
            if err and cid not in nodes and cid!=order[-1]: continue  # no test.trace: a failed, non-final action
            perform=[tm for tm,m in lg if _PERFORM.match(m)]; attempt=[tm for tm,m in lg if _ATTEMPT.match(m)]
            if action=='goto': marker=start
            else: marker=(perform[-1] if perform else inp.get('at') if inp.get('at') is not None else attempt[0] if attempt else start)
            outlined=[(tm,m) for tm,m in ((tm,_OUTLINE.match(m)) for tm,m in lg) if m]
            if outlined and not perform: marker=outlined[-1][0]  # typed once the outline was shown
            sb=snaps.get((cid,'before')) or {}; sa=snaps.get((cid,'after')) or {}
            page=sb.get('pageId') or sa.get('pageId') or default_page
            fl=frames.get(page) or []
            pick=None
            if action!='goto':
                k=-1
                for i,f in enumerate(fl):
                    if f[0]<=marker+GUIDE_LAG.get(action,-2): k=i
                    else: break
                if k<0 and fl: k=0
                # blank guard: a flat frame (page not painted yet) -> the next painted frame shortly after
                while 0<=k<len(fl) and _blank_frame(z,fl[k]) and fl[k][0]<=marker+500: k+=1
                pick=fl[k] if 0<=k<len(fl) and not _blank_frame(z,fl[k]) else None
            locator=''
            for _,m in lg:
                w=_WAITING.match(m)
                if w: locator=w.group(1); break
            text=_guide_text(action,tc and tc['title'],tc and tc['params'],locator,b,targets_dom.get(cid,(None,None)))
            url=(sa.get('url') if action=='goto' else sb.get('url')) or sb.get('url') or sa.get('url')
            vp=sb.get('viewport') or sa.get('viewport')
            viewport={'w':vp['width'],'h':vp['height']} if isinstance(vp,dict) and vp.get('width') and vp.get('height') else opts_vp
            if viewport is None and pick and pick[2] and pick[3]: viewport={'w':pick[2],'h':pick[3]}
            bx=inp.get('box'); pt=inp.get('point')
            box={'x':bx['x'],'y':bx['y'],'w':bx['width'],'h':bx['height']} if isinstance(bx,dict) and action!='goto' else None
            point={'x':pt['x'],'y':pt['y']} if isinstance(pt,dict) and action!='goto' else None
            steps.append({'_t':marker+base,'action':action,'text':str(scrub(text))[:300],'waktu':iso(base+marker),
                'url':page_address(url,project_root),'pageTitle':None,
                'ref':pick[1] if pick else None,'viewport':viewport,'box':box,'point':point,'_cid':cid,'_snap':inp.get('snap'),
                '_page':page,'_mono':marker,'_start':start,'_end':end if isinstance(end,(int,float)) else start,'_fl':fl,'_psnaps':psnaps.get(page) or [],'_calls':page_calls.get(page) or [],
                '_outline':outlined[-1][1] if outlined else None,'_group':tc and tc.get('step'),'_base':base,'_failed':cid==final or (err and cid not in nodes),'_logs':lg})
    steps.sort(key=lambda s:s['_t'])
    # a hover immediately followed by a pointer action on the same page only shows the way to that element
    steps=[s for i,s in enumerate(steps) if not (s['action']=='hover' and i+1<len(steps) and steps[i+1]['action'] in ('click','dblclick','check','uncheck')
           and steps[i+1]['_page']==s['_page'] and steps[i+1]['_t']-s['_t']<=GUIDE_HOVER_MERGE)]
    steps=steps[:GUIDE_MAX_STEPS]
    targets=[]
    for i,s in enumerate(steps):
        if s['action']=='goto':
            # the loaded page: latest DOM snapshot / last painted frame between the navigation and the next step there
            # (bounded by the next action on that page, even one left out of the guide, e.g. a failed retry attempt)
            nxt=next((x for x in steps[i+1:] if x['_page']==s['_page']),None)
            nxt_call=min((acted for st,acted in s['_calls'] if st>s['_start']),default=float('inf'))
            hi=min(nxt['_mono'] if nxt else float('inf'), nxt_call, s['_end']+GUIDE_NAV_WINDOW)
            cand=[f for f in s['_fl'] if s['_start']<=f[0]<=hi and not _blank_frame(z,f)]
            if cand: s['ref']=cand[-1][1]
            sn=[x for x in s['_psnaps'] if s['_end']<=x[0]<=hi]
            if sn: targets.append({'id':str(s['_cid']),'callId':s['_cid'],'frameId':sn[-1][1],'index':sn[-1][2],**_ctx_field(frame_ctx,sn[-1][1])})
            # "Lihat di video" for a navigation lands on the loaded page (the moment pictured), not on the blank start
            at=max(([cand[-1][0]] if cand else [])+([sn[-1][0]] if sn else []),default=None)
            if at is not None: s['waktu']=iso(s['_base']+at)
            continue
        loc=snap_at.get(s['_snap']) or snap_at.get(('action',s['_cid'])) or snap_at.get(f"input@{s['_cid']}")
        if loc: targets.append({'id':str(s['_cid']),'callId':s['_cid'],'frameId':loc[0],'index':loc[1],**_ctx_field(frame_ctx,loc[0]),**({'hover':True,**({'point':s['point']} if s['point'] else {})} if s['action'] in _POINTER_ACTIONS else {})})
    prints={}; places={}
    for t in targets:
        t['frames']=_sub_snapshots(raw_frames,sub_frames,t['frameId'],t['index'])
        if t['callId'] in sub_target: t['targetFrame']=sub_target[t['callId']]
        aft=snap_at.get(('after',t['callId']))
        if aft and aft[0]==t['frameId'] and not t.get('hover'): t['after']={'index':aft[1],'frames':_sub_snapshots(raw_frames,sub_frames,*aft)}
    for s in steps:
        # recorded boxes of a target in an iframe are relative to that iframe: move them to where it is in the page
        loc=snap_at.get(('action',s['_cid'])) or snap_at.get(('before',s['_cid']))
        rect=_iframes(raw_frames[loc[0]],loc[1]).get(sub_target[s['_cid']]) if s['_cid'] in sub_target and loc else None
        for k in ('box','point'):
            if s[k] and s['_cid'] in sub_target: s[k]={**s[k],'x':s[k]['x']+rect['left'],'y':s[k]['y']+rect['top']} if rect else None
        s['_rec']=s['box']
    if targets:
        all_frames={**raw_frames,**sub_frames}
        measured,rendered=compute_boxes(z,_mask_frames(all_frames,secrets) if secrets else all_frames,targets,project_root,prints=prints,places=places)
        # Box/image consistency rule: when the step image is the rendered snapshot, the box MUST come from that same
        # render (the recorded box may be from another scroll position/moment than the render); the recorded box and
        # point are kept only when the image is a screencast frame, or when the render found no target element.
        for s in steps:
            cid=str(s['_cid'])
            if cid in rendered:
                s['_webp']=rendered[cid]
                t=next(t for t in targets if str(t['callId'])==cid); vp=raw_frames[t['frameId']][t['index']].get('viewport')
                # the image covers the render's viewport (what guide_boxes.mjs used: snapshot viewport, else the
                # context's viewport, else 1280x720)
                if not (isinstance(vp,dict) and vp.get('width') and vp.get('height')): vp=(t.get('context') or {}).get('viewport')
                s['viewport']={'w':vp['width'],'h':vp['height']} if isinstance(vp,dict) and vp.get('width') and vp.get('height') else {'w':1280,'h':720}
            if s['action']=='goto': continue
            s['_raw']=places.get('raw',{}).get(cid); s['_after']=places.get('after',{}).get(cid)
            b=measured.get(cid)
            if b and (s['box'] is None or cid in rendered):
                s['box']=b
                if s['action'] in _POINTER_ACTIONS and (s['point'] is None or cid in rendered): s['point']={'x':round(b['x']+b['w']/2,2),'y':round(b['y']+b['h']/2,2)}
    _NODE_CACHE.clear()
    _drop_repeated_nav_images(steps,prints)
    out=[]; images={}
    for n,s in enumerate(steps,1):
        name=None
        if s.get('_noimg'): pass
        elif s.get('_webp'):
            name=f'{n:03d}.webp'; images[name]=s['_webp']
        elif s['ref'] and not (shown and s['_t']>=min(shown)):  # a screencast frame cannot be masked
            try:
                info=z.getinfo(s['ref'])
                if info.file_size<=GUIDE_MAX_IMAGE:
                    name=f'{n:03d}.jpg'; images[name]=z.read(info)
            except KeyError: pass
        step={'n':n,'text':s['text'],'action':s['action'],'waktu':s['waktu'],'url':s['url'],'pageTitle':s['pageTitle'],
              'image':name,'viewport':s['viewport'] if name or s['viewport'] else None,'box':s['box'],'point':s['point']}
        step.update(_highlight_timing(z,s,raw_frames,snap_at))
        drawn=_outlined_box(s)
        if drawn and s['viewport']:
            # the video itself carries the outline: the player only adds the label, next to it
            step['outline']=int(s['_outline'].group(1)); step.pop('boxFrom',None)
            if not s['box'] or any(abs(drawn[k]-s['box'][k])>2 for k in drawn): step['videoBox']=drawn
        elif s['action']!='goto' and s['box'] and s['viewport']:
            vb,late=_video_box(s,s['viewport'])
            if vb is None or any(abs(vb[k]-s['box'][k])>2 for k in vb): step['videoBox']=vb
            if late:
                end=s['_base']+max(s['_end'],s['_mono']); w=_next_frame(s['_fl'],s['_base'],end)
                step['boxFrom']=iso(w if w is not None else end)
        if s['_group']: step['group']=str(scrub(s['_group']))[:200]
        if vpage and s['_page']!=vpage: step['inVideo']=False
        if s['_failed']: step['failed']=True
        out.append(step)
    _NODE_CACHE.clear()
    return {'v':1,'steps':out}, images

def capture(file, project_root=None, windows=None):
    """windows: videos of an Electron app's windows (see main_window); the result's 'videoFile' is the one to show."""
    events=[]; video_start=None; page_id=None
    explicit_steps=0; fallback_steps=[]; began=float('inf')
    with zipfile.ZipFile(file) as z:
        # the video is of the fixture page (first context), not of whichever trace file sorts first
        window=main_window(z,windows) if windows else None
        page_id,video_start=(window['page'],window['start']) if window else video_page(z)
        call_page={}
        for name in sorted(x for x in z.namelist() if x.endswith('.trace') and x!='test.trace'):
            base=None
            for line in z.read(name).splitlines():
                try:j=json.loads(line)
                except ValueError:continue
                if j.get('type')=='context-options':base=j.get('wallTime',0)-j.get('monotonicTime',0); began=min(began,j.get('wallTime',0))
                if j.get('type')=='frame-snapshot':
                    sn=j.get('snapshot') or {}
                    if sn.get('callId') and sn.get('pageId'): call_page.setdefault(sn['callId'],sn['pageId'])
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
            for st in sc['steps'] or fallback_steps:
                cid=st.pop('_cid',None)
                # an action in another browser window than the video: the timeline must not seek the video for it
                if page_id and cid in call_page and call_page[cid]!=page_id: st['inVideo']=False
                events.append(st)
        for name in sorted(x for x in z.namelist() if x.endswith('.network')):
            for line in z.read(name).splitlines():
                try:
                    snap=json.loads(line).get('snapshot',{});req=snap.get('request',{});resp=snap.get('response',{})
                    if snap.get('_resourceType') not in ('xhr','fetch') or (page_id and snap.get('pageref')!=page_id):continue
                    events.append({'waktu':snap['startedDateTime'],'metode':req.get('method'),'url':scrub(req.get('url','')),'status':resp.get('status'),'durasi':snap.get('time'),'payload':body(z,req.get('postData')),'response':body(z,resp.get('content'))})
                except (ValueError,KeyError,TypeError):continue
        try: g,gi=guide(z,project_root,vpage=page_id)
        except (ValueError,KeyError,TypeError,OSError,zipfile.BadZipFile) as err:
            g,gi={'v':1,'steps':[]},{}; warn_unreadable('panduan tidak dibuat dari trace',err)
        shown=[]; secrets=secret_values(z,shown=shown)
    if windows:  # an app shared by hooks and tests has several trace parts, each listing the earlier requests
        # (and those of the tests before this one)
        seen=set(); fresh=lambda e: (k:=json.dumps(e,sort_keys=True)) not in seen and not seen.add(k) and str(e['waktu'])>=iso(began)[:19]
        events=[e for e in events if not e.get('metode') or fresh(e)]
    # a value typed into a secret field is masked everywhere else it shows up (other fills, titles, logs, bodies)
    events=_redact(events,secrets); skema=_redact({'langkah':sc['langkah'],'ekspektasi':sc['ekspektasi']},secrets)
    if g['steps']: g=_redact(g,secrets)
    return {'guide':g if g['steps'] else None,'guideImages':gi,'events':events,'videoStart':iso(video_start) if video_start is not None else None,'hasExplicitSteps':explicit_steps>0,'skema':skema,'secretValues':secrets,'secretShown':bool(shown),**({'videoFile':window['file']} if window else {})}
