import { defineConfig } from 'vite';
import { readdir, readFile, stat, writeFile, rename, mkdir, access } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import * as auth from './scripts/auth.mjs';
const root=path.join(path.dirname(fileURLToPath(import.meta.url)),'recordings');
let libraryCache={at:0,data:null};
async function library(){if(libraryCache.data&&Date.now()-libraryCache.at<1500)return libraryCache.data;const projects=[];for(const id of await readdir(root).catch(()=>[])){if(!/^[a-f0-9]{16}$/.test(id))continue;try{const project=JSON.parse(await readFile(path.join(root,id,'project.json'),'utf8'));const runs=[];for(const run of await readdir(path.join(root,id))){if(!/^[a-f0-9]{20}$/.test(run))continue;try{const {events,share,...summary}=JSON.parse(await readFile(path.join(root,id,run,'run.json'),'utf8'));runs.push({...summary,eventCount:Array.isArray(events)?events.length:0,noteCount:summary.annotations?Object.keys(summary.annotations).length:0,shareVisibility:share?.visibility==='public'?'public':'private',shareExpiresAt:share?.expiresAt||null})}catch{}}runs.sort((a,b)=>(b.startedAt||'').localeCompare(a.startedAt||''));const trash=[];for(const run of await readdir(path.join(root,'.trash',id)).catch(()=>[])){if(!/^[a-f0-9]{20}$/.test(run))continue;try{const {events,share,...summary}=JSON.parse(await readFile(path.join(root,'.trash',id,run,'run.json'),'utf8'));trash.push({...summary,deleted:true})}catch{}}projects.push({...project,runs,trash})}catch{}}const sorted=projects.sort((a,b)=>a.name.localeCompare(b.name));libraryCache={at:Date.now(),data:sorted};return sorted}
async function manage(req,res,cred){
  libraryCache.at=0;
  const reply=(status,data)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
  if(req.method!=='POST')return reply(405,{error:'Metode tidak didukung.'});
  const origin=req.headers.origin;if(origin && origin!==`http://${req.headers.host}` && origin!==`https://${req.headers.host}`)return reply(403,{error:'Asal permintaan tidak diizinkan.'});
  if(!req.headers['content-type']?.startsWith('application/json'))return reply(415,{error:'Format permintaan tidak didukung.'});
  try {
    let body='';for await(const chunk of req){body+=chunk;if(body.length>16384)return reply(413,{error:'Permintaan terlalu besar.'})}
    const {action,projectId,runId,title,destinationId,expiresIn,index,note}=JSON.parse(body);
    if(cred.via==='key'){const need=(action==='share-public'||action==='share-private')?'share':'write';if(!cred.scopes.includes(need))return reply(403,{error:'API key tidak memiliki scope yang diperlukan.'})}
    if(!/^[a-f0-9]{16}$/.test(projectId||'')||!/^[a-f0-9]{20}$/.test(runId||''))return reply(400,{error:'Identitas rekaman tidak valid.'});
    const folder=action==='restore'?path.join(root,'.trash',projectId,runId):path.join(root,projectId,runId), metaPath=path.join(folder,'run.json');
    const record=JSON.parse(await readFile(metaPath,'utf8'));let shareLink=null;
    if(record.id!==runId||record.projectId!==projectId)return reply(409,{error:'Identitas rekaman tidak sesuai.'});
    if(action==='restore'){const destination=path.join(root,projectId,runId);try{await access(destination);return reply(409,{error:'Rekaman dengan identitas yang sama sudah ada.'})}catch(e){if(e.code!=='ENOENT')throw e}await access(path.join(root,projectId,'project.json'));await rename(folder,destination);return reply(200,{ok:true})}
    else if(action==='share-public'){if(record.archivedAt)return reply(409,{error:'Pulihkan rekaman dari arsip sebelum membagikannya.'});let base='';try{base=(await readFile(path.join(root,'..','.share-public-url'),'utf8')).trim()}catch{}if(!/^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(base)){let tunnel;try{tunnel=JSON.parse(await readFile(path.join(root,'..','.share-tunnel.json'),'utf8'));if(!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(tunnel.url)||!Number.isInteger(tunnel.pid))throw Error();process.kill(tunnel.pid,0);const ready=await fetch('http://127.0.0.1:20241/ready',{signal:AbortSignal.timeout(2000)});if(!ready.ok)throw Error();base=tunnel.url}catch{return reply(503,{error:'Server berbagi belum terhubung. Jalankan npm run share terlebih dahulu.'})}}const periods={'1d':86400000,'7d':604800000,'30d':2592000000,'never':null};if(!Object.hasOwn(periods,expiresIn))return reply(400,{error:'Masa berlaku tidak valid.'});const token=randomBytes(32).toString('base64url');record.share={visibility:'public',tokenHash:createHash('sha256').update(token).digest('hex'),expiresAt:periods[expiresIn]===null?null:new Date(Date.now()+periods[expiresIn]).toISOString()};shareLink=`${base}/s/${token}`;}
    else if(action==='share-private'){delete record.share;}
    else if(action==='rename') {if(typeof title!=='string'||!title.trim()||title.trim().length>200)return reply(400,{error:'Nama wajib diisi dan maksimal 200 karakter.'});record.title=title.trim();}
    else if(action==='archive'){record.archivedAt=new Date().toISOString();delete record.share;}
    else if(action==='unarchive')delete record.archivedAt;
    else if(action==='annotate'){if(!Number.isInteger(index)||index<0||index>9999||typeof note!=='string'||note.length>2000)return reply(400,{error:'Catatan tidak valid.'});record.annotations??={};if(note.trim())record.annotations[index]=note.trim();else delete record.annotations[index];if(!Object.keys(record.annotations).length)delete record.annotations;}
    else if(action==='delete'){
      const trash=path.join(root,'.trash',projectId);await mkdir(trash,{recursive:true});const target=path.join(trash,runId);
      try{await access(target);return reply(409,{error:'Rekaman sudah ada di tempat sampah.'})}catch(e){if(e.code!=='ENOENT')throw e}
      const previous=JSON.stringify(record);delete record.share;await writeFile(metaPath,JSON.stringify(record,null,2));try{await rename(folder,target)}catch(e){await writeFile(metaPath,previous);throw e}return reply(200,{ok:true});
    } else if(action==='move'){
      if(!/^[a-f0-9]{16}$/.test(destinationId||'')||destinationId===projectId)return reply(400,{error:'Pilih folder tujuan yang berbeda.'});
      await access(path.join(root,destinationId,'project.json'));const target=path.join(root,destinationId,runId);
      try{await access(target);return reply(409,{error:'Rekaman sudah ada di folder tujuan.'})}catch(e){if(e.code!=='ENOENT')throw e}
      const previous=JSON.stringify(record);record.projectId=destinationId;if(record.video)record.video=record.video.replace(`/replay-files/${projectId}/${runId}/`,`/replay-files/${destinationId}/${runId}/`);
      await writeFile(metaPath,JSON.stringify(record,null,2));try{await rename(folder,target)}catch(e){await writeFile(metaPath,previous);throw e}return reply(200,{ok:true});
    } else return reply(400,{error:'Aksi tidak dikenal.'});
    const temp=path.join(folder,`.run-${process.pid}-${Date.now()}.tmp`);await writeFile(temp,JSON.stringify(record,null,2));await rename(temp,metaPath);return reply(200,{ok:true,...(shareLink?{link:shareLink}:{})});
  }catch(e){return reply(e.code==='ENOENT'?404:400,{error:e.code==='ENOENT'?'Rekaman atau folder tidak ditemukan.':'Permintaan tidak dapat diselesaikan.'})}
}
const replyJson=(res,status,data,headers={})=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');for(const[k,v]of Object.entries(headers))res.setHeader(k,v);res.end(JSON.stringify(data));};
async function readBody(req,limit=16384){let b='';for await(const c of req){b+=c;if(b.length>limit)return null}return b}
function getCookie(req,name){const h=req.headers.cookie||'';for(const p of h.split(';')){const[i,...v]=p.trim().split('=');if(i===name)return decodeURIComponent(v.join('='))}return null}
const originOk=(req)=>{const o=req.headers.origin;return !o||o===`http://${req.headers.host}`||o===`https://${req.headers.host}`};
const loginHits=new Map();
function loginLimited(ip){const now=Date.now();let h=loginHits.get(ip);if(!h||now>h.reset){h={count:0,reset:now+60000};loginHits.set(ip,h)}h.count++;if(loginHits.size>5000)loginHits.clear();return h.count>10}
const SESSION_COOKIE='replay_session';
const sessionCookie=(token,maxAge)=>`${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
async function requireAuth(req,res,scope){
  const bearer=req.headers.authorization;
  if(bearer&&bearer.startsWith('Bearer ')){
    const cred=await auth.verifyKey(bearer.slice(7));
    if(!cred){replyJson(res,401,{error:'API key tidak valid atau sudah dicabut.'});return null}
    if(scope&&!cred.scopes.includes(scope)){replyJson(res,403,{error:'API key tidak memiliki scope yang diperlukan.'});return null}
    return {...cred,via:'key'};
  }
  const user=await auth.sessionUser(getCookie(req,SESSION_COOKIE));
  if(!user){replyJson(res,401,{error:'Login diperlukan.'});return null}
  return {user,scopes:['read','write','share'],via:'session'};
}
async function authApi(req,res,url){
  const p=url.pathname;
  if(p==='/api/auth/status'&&req.method==='GET')return replyJson(res,200,await auth.authStatus());
  if(p==='/api/auth/me'&&req.method==='GET'){const user=await auth.sessionUser(getCookie(req,SESSION_COOKIE));return user?replyJson(res,200,{user}):replyJson(res,401,{error:'Belum masuk.'})}
  if(p==='/api/auth/register'&&req.method==='POST'){
    if(!originOk(req))return replyJson(res,403,{error:'Asal permintaan tidak diizinkan.'});
    const body=JSON.parse(await readBody(req)||'{}');
    try{return replyJson(res,200,{ok:true,user:await auth.register(body.email,body.password)})}catch(e){return replyJson(res,e.status||400,{error:e.message})}
  }
  if(p==='/api/auth/login'&&req.method==='POST'){
    if(!originOk(req))return replyJson(res,403,{error:'Asal permintaan tidak diizinkan.'});
    const ip=req.socket.remoteAddress||'unknown';if(loginLimited(ip))return replyJson(res,429,{error:'Terlalu banyak percobaan. Coba lagi nanti.'});
    const body=JSON.parse(await readBody(req)||'{}');
    try{const r=await auth.login(body.email,body.password);res.setHeader('Set-Cookie',sessionCookie(r.token,2592000));return replyJson(res,200,{user:r.user})}catch(e){return replyJson(res,e.status||401,{error:e.message})}
  }
  if(p==='/api/auth/logout'&&req.method==='POST'){if(!originOk(req))return replyJson(res,403,{error:'Asal permintaan tidak diizinkan.'});await auth.logout(getCookie(req,SESSION_COOKIE));res.setHeader('Set-Cookie',sessionCookie('',0));return replyJson(res,200,{ok:true})}
  if(p==='/api/auth/keys'){
    const cred=await requireAuth(req,res);if(!cred)return true;
    if(cred.via!=='session')return replyJson(res,403,{error:'API key tidak dapat mengelola key lain.'});
    if(req.method==='GET')return replyJson(res,200,await auth.listKeys(cred.user.id));
    if(req.method==='POST'){
      if(!req.headers['content-type']?.startsWith('application/json'))return replyJson(res,415,{error:'Format permintaan tidak didukung.'});
      const body=JSON.parse(await readBody(req)||'{}');
      try{return replyJson(res,200,await auth.createKey(cred.user.id,body.name,body.scopes))}catch(e){return replyJson(res,e.status||400,{error:e.message})}
    }
    if(req.method==='DELETE'){const id=url.searchParams.get('id');try{await auth.revokeKey(cred.user.id,id);return replyJson(res,200,{ok:true})}catch(e){return replyJson(res,e.status||400,{error:e.message})}}
  }
  return null;
}
function replayApi(){return {name:'replay-library',configureServer(server){server.middlewares.use(async(req,res,next)=>{const url=new URL(req.url,'http://localhost');const handled=await authApi(req,res,url);if(handled!==null)return;if(url.pathname.startsWith('/api/auth/'))return replyJson(res,404,{error:'Endpoint tidak ditemukan.'});
  if(url.pathname==='/api/replay/recordings/action'){const cred=await requireAuth(req,res);return cred?manage(req,res,cred):null}
  if(url.pathname==='/api/replay/projects'){const cred=await requireAuth(req,res,'read');if(!cred)return;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(await library()));return}
  const match=url.pathname.match(/^\/replay-files\/([a-f0-9]{16})\/([a-f0-9]{20})\/(run\.json|video\.(?:webm|mp4))$/);if(!match)return next();const cred=await requireAuth(req,res,'read');if(!cred)return;const file=path.join(root,...match.slice(1));try{const st=await stat(file);const type=file.endsWith('.json')?'application/json':file.endsWith('.mp4')?'video/mp4':'video/webm';res.setHeader('Content-Type',type);res.setHeader('Accept-Ranges','bytes');const range=req.headers.range;if(range&&type.startsWith('video/')){const m=/^bytes=(\d+)-(\d*)$/.exec(range);if(!m){res.statusCode=416;res.end();return}const start=Number(m[1]),end=m[2]?Math.min(Number(m[2]),st.size-1):st.size-1;if(start>end||start>=st.size){res.statusCode=416;res.end();return}res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${st.size}`);res.setHeader('Content-Length',end-start+1);createReadStream(file,{start,end}).pipe(res)}else{res.setHeader('Content-Length',st.size);createReadStream(file).pipe(res)}}catch{res.statusCode=404;res.end('Not found')}})}}}
export default defineConfig({plugins:[replayApi()],server:{host:'127.0.0.1'},build:{rollupOptions:{input:{main:path.join(path.dirname(fileURLToPath(import.meta.url)),'index.html'),share:path.join(path.dirname(fileURLToPath(import.meta.url)),'share.html'),login:path.join(path.dirname(fileURLToPath(import.meta.url)),'login.html')}}}});
