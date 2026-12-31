import { KIT_VERSION } from '../../shared/kitVersion.ts';
import { redactText } from '../../shared/redactText.ts';

// Minimal MCP client over Streamable HTTP: one tools/call against Timebox, nothing else.
// The current protocol (2026-07-28) has no handshake: every request carries its version. Servers of an older revision
// refuse that with 400 and get the handshake of 2025-11-25 (initialize, notifications/initialized, session header).
// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http

const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const CALL_TIMEOUT_MS = 20_000;
/** JSON-RPC errors that mean "not handled": wrong version, unknown method, not initialized. The tool did not run. */
const NOT_HANDLED = new Set([-32600, -32601, -32002, -32020, -32022]);
/** Some firewalls refuse requests without a User-Agent (Workers send none). */
export const USER_AGENT = 'Replay';
const CLIENT = { name: 'Replay', version: KIT_VERSION };

export type TimeboxErrorCode = 'off' | 'not_connected' | 'reconnect' | 'unauthorized' | 'forbidden' | 'busy' | 'rejected' | 'unreachable' | 'uncertain';

/** Messages are written here and shown to the user; they never contain a token, a code or a raw upstream error. */
export class TimeboxError extends Error {
  readonly code: TimeboxErrorCode;
  readonly status: number;
  constructor(code: TimeboxErrorCode, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const unreachable = () => new TimeboxError('unreachable', 502, 'Timebox sedang tidak bisa dihubungi. Coba lagi nanti.');

/** Response body as text, or null when it is larger than `max`. */
export async function readCapped(res: Response, max: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + decoder.decode();
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    out += decoder.decode(value, { stream: true });
  }
}

interface RpcMessage {
  id?: unknown;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

const answers = (value: unknown, id: number): RpcMessage | null => {
  for (const m of Array.isArray(value) ? value : [value]) {
    if (m && typeof m === 'object' && ('result' in m || 'error' in m) && ((m as RpcMessage).id === id || ('error' in m && (m as RpcMessage).id == null))) return m as RpcMessage;
  }
  return null;
};

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** Reads the answer to request `id` from a JSON body or an event stream (which may carry notifications first and stay open after). */
async function readAnswer(res: Response, id: number): Promise<RpcMessage | null> {
  if (!(res.headers.get('content-type') || '').toLowerCase().includes('text/event-stream')) {
    const text = await readCapped(res, MAX_RESPONSE_BYTES);
    return text ? answers(parse(text), id) : null;
  }
  if (!res.body) return null;
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const event = (block: string) => {
    const data = block.split(/\r\n|\n|\r/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    return data ? answers(parse(data), id) : null;
  };
  let buffer = '';
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return event(buffer + decoder.decode());
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) return null;
      let from = Math.max(0, buffer.length - 3);
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const end = /\r\n\r\n|\n\n|\r\r/g;
        end.lastIndex = from;
        const hit = end.exec(buffer);
        if (!hit) break;
        const found = event(buffer.slice(0, hit.index));
        if (found) return found;
        buffer = buffer.slice(hit.index + hit[0].length);
        from = 0;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** What the tool returned: structuredContent, else the text block as JSON, else the plain text. */
export interface ToolResult {
  data: unknown;
  text: string;
}

function toolResult(result: Record<string, unknown>): ToolResult {
  const blocks = Array.isArray(result.content) ? (result.content as { type?: string; text?: unknown }[]) : [];
  const texts = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text as string);
  const text = texts.join('\n');
  if (result.isError === true) throw rejected(text);
  if (typeof result.resultType === 'string' && result.resultType !== 'complete') throw rejected('');
  const data = result.structuredContent ?? texts.map(parse).find((v) => v !== null && typeof v === 'object') ?? null;
  return { data, text };
}

export function rejected(detail: string): TimeboxError {
  const short = redactText(detail).replace(/\s+/g, ' ').trim().slice(0, 200);
  return new TimeboxError('rejected', 502, short ? `Timebox menolak permintaan ini: ${short}` : 'Timebox menolak permintaan ini.');
}

export const uncertain = () =>
  new TimeboxError('uncertain', 502, 'Timebox tidak memberi jawaban yang jelas. Periksa dulu di Timebox apakah tugasnya sudah dibuat sebelum mencoba lagi.');

/** Servers known to need the handshake, so later calls in this instance skip the refused first request. */
const legacyServers = new Set<string>();

/**
 * Calls one tool. `writes`: a lost answer may mean the change was made, so that is reported as "uncertain" and never retried.
 * Throws TimeboxError('unauthorized') on 401, which is safe to retry with a new token.
 */
export async function callTool(endpoint: string, token: string, name: string, args: Record<string, unknown>, { writes = false } = {}): Promise<ToolResult> {
  const signal = AbortSignal.timeout(CALL_TIMEOUT_MS);
  const send = (body: unknown, headers: Record<string, string>, method = 'POST') =>
    fetch(endpoint, {
      method,
      redirect: 'manual', // never carry the token to another address
      signal,
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const lost = writes ? uncertain : unreachable;

  /** Sends tools/call. null = this server did not handle it (older protocol), the tool did not run. */
  const call = async (params: Record<string, unknown>, headers: Record<string, string>): Promise<ToolResult | null> => {
    let res: Response;
    let answer: RpcMessage | null;
    try {
      res = await send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...params } }, headers);
      refuse(res);
      answer = await readAnswer(res, 1);
    } catch (e) {
      throw e instanceof TimeboxError ? e : lost();
    }
    if (answer?.error) {
      if (res.status === 400 || res.status === 404 || NOT_HANDLED.has(Number(answer.error.code))) return null;
      if (answer.error.code === -32603) throw lost(); // internal error: it may have run
      throw rejected(String(answer.error.message || ''));
    }
    if (res.status === 400 || res.status === 404) return null;
    if (res.status >= 300 && res.status < 500) throw rejected('');
    if (!res.ok || !answer?.result) throw lost();
    return toolResult(answer.result);
  };

  if (!legacyServers.has(endpoint)) {
    const done = await call(
      { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': CLIENT, 'io.modelcontextprotocol/clientCapabilities': {} } },
      { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': 'tools/call', 'Mcp-Name': name },
    );
    if (done) return done;
  }

  let session: Record<string, string>;
  try {
    const res = await send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: LEGACY[0], capabilities: {}, clientInfo: CLIENT } }, {});
    refuse(res);
    const version = (await readAnswer(res, 0))?.result?.protocolVersion;
    if (!res.ok || typeof version !== 'string' || !LEGACY.includes(version)) throw unreachable();
    const id = res.headers.get('mcp-session-id');
    session = { 'MCP-Protocol-Version': version, ...(id ? { 'Mcp-Session-Id': id } : {}) };
    const ready = await send({ jsonrpc: '2.0', method: 'notifications/initialized' }, session);
    await ready.body?.cancel().catch(() => undefined);
  } catch (e) {
    legacyServers.delete(endpoint);
    throw e instanceof TimeboxError ? e : unreachable();
  }
  legacyServers.add(endpoint);
  try {
    const done = await call({}, session);
    if (!done) throw rejected('');
    return done;
  } finally {
    // Ends the session; servers without sessions answer 405, which is fine.
    if (session['Mcp-Session-Id']) await send(null, session, 'DELETE').then((r) => r.body?.cancel(), () => undefined).catch(() => undefined);
  }
}

/** Statuses that are a definite "no": nothing ran on the other side. */
export function refuse(res: Response): void {
  if (![401, 403, 429].includes(res.status)) return;
  void res.body?.cancel().catch(() => undefined);
  if (res.status === 401) throw new TimeboxError('unauthorized', 401, 'Sambungan Timebox ditolak.');
  if (res.status === 403) throw new TimeboxError('forbidden', 502, 'Akun Timebox Anda tidak punya izin untuk ini.');
  throw new TimeboxError('busy', 502, 'Timebox sedang membatasi permintaan. Coba lagi sebentar lagi.');
}
