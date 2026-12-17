import { library, readRun, writeRun, createShareLink, validIds, invalidateLibrary } from './recordings.mjs';

const PROTOCOL = '2024-11-05';
const SCOPES = { list_projects: 'read', list_recordings: 'read', get_recording: 'read', get_share_link: 'share', add_annotation: 'write' };

const TOOLS = [
  { name: 'list_projects', description: 'Daftar semua folder proyek dan ringkasan rekamannya.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'list_recordings', description: 'Daftar rekaman lintas proyek, dengan filter opsional.', inputSchema: { type: 'object', properties: { projectId: { type: 'string', description: 'Filter per project id (16 hex)' }, status: { type: 'string', enum: ['passed', 'failed', 'skipped'] }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }, additionalProperties: false } },
  { name: 'get_recording', description: 'Ambil detail satu rekaman termasuk seluruh events (langkah & network).', inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, runId: { type: 'string' } }, required: ['projectId', 'runId'], additionalProperties: false } },
  { name: 'get_share_link', description: 'Buat atau perbarui tautan publik untuk sebuah rekaman dan kembalikan URL-nya.', inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, runId: { type: 'string' }, expiresIn: { type: 'string', enum: ['1d', '7d', '30d', 'never'], default: '7d' } }, required: ['projectId', 'runId'], additionalProperties: false } },
  { name: 'add_annotation', description: 'Pasang atau perbarui catatan pada satu langkah rekaman (kosongkan note untuk menghapus).', inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, runId: { type: 'string' }, index: { type: 'integer', minimum: 0, maximum: 9999 }, note: { type: 'string', maxLength: 2000 } }, required: ['projectId', 'runId', 'index', 'note'], additionalProperties: false } },
];

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function flatRuns(projects) {
  return projects.flatMap((p) => p.runs.filter((r) => !r.deleted).map((r) => ({ projectId: p.id, projectName: p.name, ...r })));
}

async function callTool(name, args = {}, cred) {
  const need = SCOPES[name];
  if (need && cred.via === 'key' && !cred.scopes.includes(need)) throw fail('API key tidak memiliki scope yang diperlukan.', 403);
  switch (name) {
    case 'list_projects':
      return library();
    case 'list_recordings': {
      const { projectId, status, limit = 50 } = args;
      if (projectId && !/^[a-f0-9]{16}$/.test(projectId)) throw fail('projectId tidak valid.');
      if (status && !['passed', 'failed', 'skipped'].includes(status)) throw fail('status tidak valid.');
      let runs = flatRuns(await library());
      if (projectId) runs = runs.filter((r) => r.projectId === projectId);
      if (status) runs = runs.filter((r) => r.status === status);
      return runs.slice(0, Math.min(limit, 200));
    }
    case 'get_recording': {
      if (!validIds(args.projectId, args.runId)) throw fail('projectId/runId tidak valid.');
      const { record } = await readRun(args.projectId, args.runId);
      return record;
    }
    case 'get_share_link': {
      if (!validIds(args.projectId, args.runId)) throw fail('projectId/runId tidak valid.');
      const expiresIn = args.expiresIn || '7d';
      const { record, dir } = await readRun(args.projectId, args.runId);
      const share = await createShareLink(record, expiresIn);
      await writeRun(dir, record);
      invalidateLibrary();
      return { ...share, projectId: args.projectId, runId: args.runId };
    }
    case 'add_annotation': {
      if (!validIds(args.projectId, args.runId)) throw fail('projectId/runId tidak valid.');
      if (!Number.isInteger(args.index) || args.index < 0 || args.index > 9999 || typeof args.note !== 'string' || args.note.length > 2000) throw fail('index/note tidak valid.');
      const { record, dir } = await readRun(args.projectId, args.runId);
      record.annotations ??= {};
      if (args.note.trim()) record.annotations[args.index] = args.note.trim(); else delete record.annotations[args.index];
      if (!Object.keys(record.annotations).length) delete record.annotations;
      await writeRun(dir, record);
      invalidateLibrary();
      return { ok: true, annotations: record.annotations || {} };
    }
    default: throw fail(`Tool tidak dikenal: ${name}`, 404);
  }
}

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function handleMessage(msg, cred) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcErr(msg?.id ?? null, -32600, 'Request JSON-RPC tidak valid.');
  const { id, method, params } = msg;
  if (method.startsWith('notifications/')) return null;
  switch (method) {
    case 'initialize':
      return ok(id, { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'replay', version: '1.0.0' } });
    case 'ping': return ok(id, {});
    case 'tools/list': return ok(id, { tools: TOOLS });
    case 'tools/call': {
      const { name, arguments: args } = params || {};
      if (!TOOLS.some((t) => t.name === name)) return rpcErr(id, -32602, `Tool tidak dikenal: ${name}`);
      try {
        const result = await callTool(name, args || {}, cred);
        return ok(id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
      } catch (e) {
        return ok(id, { content: [{ type: 'text', text: e.message }], isError: true });
      }
    }
    default: return rpcErr(id, -32601, `Method tidak dikenal: ${method}`);
  }
}

export async function handleMcp(req, res, cred) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(JSON.stringify(rpcErr(null, -32600, 'Hanya POST yang didukung.'))); }
  let raw = '';
  try { for await (const c of req) { raw += c; if (raw.length > 1024 * 1024) { res.statusCode = 413; return res.end(JSON.stringify(rpcErr(null, -32600, 'Payload terlalu besar.'))); } } }
  catch { res.statusCode = 400; return res.end(JSON.stringify(rpcErr(null, -32700, 'Body tidak dapat dibaca.'))); }
  let body;
  try { body = JSON.parse(raw); }
  catch { res.statusCode = 400; return res.end(JSON.stringify(rpcErr(null, -32700, 'JSON tidak valid.'))); }
  const messages = Array.isArray(body) ? body : [body];
  const responses = [];
  for (const m of messages) { const r = await handleMessage(m, cred); if (r) responses.push(r); }
  if (!responses.length) { res.statusCode = 202; return res.end(); }
  res.end(JSON.stringify(Array.isArray(body) ? responses : responses[0]));
}
