import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { COMMENT_MAX_LENGTH, type Discussion, type StepComment } from '../shared/comments.ts';
import { splitMentions } from '../shared/mentions.ts';
import { formatDateTimeWib, formatRelDayTimeWib } from './datetime.ts';
import { Icon } from './icons.tsx';
import './styles/step-thread.css';

export interface DiscussionTarget {
  projectId: string;
  runId: string;
  /** A reply was added (1) or removed (-1); keeps the count in the recording lists right. */
  onCount?: (delta: 1 | -1) => void;
}

/** 'off': no replies here (dev mode without accounts, demo, public pages); only the owner's note works. */
type DiscussionState = 'off' | 'loading' | 'ready' | 'error';

export interface DiscussionController {
  state: DiscussionState;
  items: StepComment[];
  people: string[];
  runId: string;
  reload: () => void;
  send: (index: number, text: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

const API = '/api/replay/comments';
const EMPTY: Discussion = { items: [], people: [] };
/** Unsent replies by run and step, so closing a thread or playlist autoplay does not lose them. */
const drafts = new Map<string, string>();

/** fetch + JSON; throws the message of the server. */
async function call<T>(url: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw Object.assign(Error(body?.error || fallback), { status: res.status });
  return body as T;
}

/** Loads the replies of a recording. Without a target (demo, public pages) nothing is requested. */
export function useDiscussion(target: DiscussionTarget | null | undefined): DiscussionController {
  const projectId = target?.projectId || '';
  const runId = target?.runId || '';
  const [state, setState] = useState<DiscussionState>(runId ? 'loading' : 'off');
  const [data, setData] = useState<Discussion>(EMPTY);
  const request = useRef(0);

  const load = useCallback(() => {
    if (!runId) return;
    const mine = ++request.current;
    call<Discussion>(`${API}?${new URLSearchParams({ projectId, runId })}`, undefined, 'Balasan gagal dimuat.')
      .then(d => { if (mine === request.current) { setData(d); setState('ready'); } })
      // A failed refresh keeps the replies that are already shown.
      .catch(e => { if (mine === request.current) setState(s => (e.status === 404 ? 'off' : s === 'ready' ? s : 'error')); });
  }, [projectId, runId]);

  useEffect(() => {
    setData(EMPTY);
    setState(runId ? 'loading' : 'off');
    load();
    return () => { request.current++; };
  }, [load, runId]);

  return {
    state, items: data.items, people: data.people, runId,
    reload: load,
    send: async (index, text) => {
      const { item } = await call<{ item: StepComment }>(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, runId, index, text }),
      }, 'Balasan gagal dikirim.');
      request.current++; // a refresh that started earlier does not know this reply
      setData(d => ({ ...d, items: [...d.items, item] }));
      target?.onCount?.(1);
    },
    remove: async id => {
      await call(`${API}?${new URLSearchParams({ id })}`, { method: 'DELETE' }, 'Balasan gagal dihapus.');
      request.current++;
      setData(d => ({ ...d, items: d.items.filter(c => c.id !== id) }));
      target?.onCount?.(-1);
    },
  };
}

interface NoteEditorProps {
  value: string;
  onSave: (note: string) => Promise<void>;
  onClose: () => void;
}

/** The owner's note on a step: one text, also shown on public links. */
function NoteEditor({ value, onSave, onClose }: NoteEditorProps) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (saving) return;
    setSaving(true); setError('');
    try { await onSave(draft); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Catatan gagal disimpan.'); setSaving(false); }
  }
  return (
    <div>
      <textarea className="ui-input" rows={2} maxLength={2000} autoFocus value={draft} aria-label="Catatan langkah" placeholder="Catatan untuk langkah ini…" onChange={e => setDraft(e.target.value)} onKeyDown={e => {
        if (e.key === 'Escape') onClose();
        else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void save(); }
      }} />
      {error && <p className="rp-note-error" role="alert">{error}</p>}
      <div className="rp-note-actions">
        <button type="button" className="ui-btn" disabled={saving} onClick={onClose}>Batal</button>
        <button type="button" className="ui-btn ui-btn-primary" disabled={saving} onClick={save}>{saving ? 'Menyimpan…' : 'Simpan'}</button>
      </div>
    </div>
  );
}

/** The "@…" being typed right before the caret, or null. */
function mentionQuery(text: string, caret: number): { from: number; query: string } | null {
  const m = /(?:^|[\s(])@([^\s@]*(?:@[^\s@]*)?)$/.exec(text.slice(0, caret));
  return m ? { from: caret - m[1].length - 1, query: m[1].toLowerCase() } : null;
}

function Composer({ talk, index, autoFocus, onClose }: { talk: DiscussionController; index: number; autoFocus: boolean; onClose: () => void }) {
  const key = `${talk.runId}:${index}`;
  const [text, setTextState] = useState(() => drafts.get(key) || '');
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissed, setDismissed] = useState(-1); // start of the "@" whose list was closed with Escape
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();

  const setText = (v: string) => { if (v) drafts.set(key, v); else drafts.delete(key); setTextState(v); };
  const mention = mentionQuery(text, caret);
  const matches = mention && mention.from !== dismissed
    ? talk.people.filter(p => p.toLowerCase().includes(mention.query) && p.toLowerCase() !== mention.query)
    : [];
  const active = Math.min(picked, matches.length - 1);

  const listed = matches.length > 0;
  /** Why "@…" offers nobody; nothing while a full address of the list is typed. */
  const nobody = !mention || mention.from === dismissed || listed ? ''
    : !talk.people.length ? 'Belum ada orang lain yang bisa disebut. Bagikan rekaman atau foldernya dulu, lalu coba lagi.'
      : talk.people.some(p => p.toLowerCase() === mention.query) ? ''
        : `Tidak ada orang yang cocok dengan “${mention.query}”.`;
  useEffect(() => { if (listed) document.getElementById(listId)?.scrollIntoView({ block: 'nearest' }); }, [listId, listed]);
  useEffect(() => { document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' }); }, [listId, active]);
  /** Field and Kirim button in view, also after a new reply pushed them down. */
  const show = () => box.current?.scrollIntoView({ block: 'nearest' });
  useEffect(() => { if (nobody) show(); }, [nobody]);

  const pick = (email: string) => {
    const el = ref.current;
    if (!el || !mention) return;
    const before = `${text.slice(0, mention.from)}@${email} `;
    const next = (before + text.slice(caret).replace(/^ /, '')).slice(0, COMMENT_MAX_LENGTH);
    // Rendered at once, so the caret is right before the next key: moving it a frame later scrambles fast typing.
    flushSync(() => { setText(next); setCaret(before.length); setPicked(0); });
    el.focus();
    el.setSelectionRange(before.length, before.length);
  };

  async function send() {
    if (sending || !text.trim()) return;
    setSending(true); setError('');
    try { await talk.send(index, text); setText(''); setCaret(0); }
    catch (e) { setError(e instanceof Error ? e.message : 'Balasan gagal dikirim.'); }
    finally { setSending(false); ref.current?.focus(); requestAnimationFrame(show); }
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (listed && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const move = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (move) { e.preventDefault(); setPicked((active + move + matches.length) % matches.length); return; }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); pick(matches[active]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed(mention!.from); return; }
    }
    if (e.key === 'Escape' && nobody) { e.preventDefault(); setDismissed(mention!.from); }
    else if (e.key === 'Escape' && !text.trim()) onClose();
    else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void send(); }
  };

  return (
    <div ref={box} className="st-composer">
      <textarea
        ref={ref} className="ui-input" rows={2} maxLength={COMMENT_MAX_LENGTH} autoFocus={autoFocus} value={text} readOnly={sending}
        aria-label={`Balasan untuk langkah ${index + 1}`} aria-describedby={`${listId}-hint`} aria-autocomplete="list"
        aria-controls={listed ? listId : undefined} aria-activedescendant={listed ? `${listId}-${active}` : undefined}
        placeholder="Tulis balasan, ketik @ untuk menyebut orang…"
        onChange={e => { setText(e.target.value); setCaret(e.target.selectionStart); setPicked(0); if (!mentionQuery(e.target.value, e.target.selectionStart)) setDismissed(-1); }}
        onFocus={show}
        onSelect={e => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
      />
      {listed && (
        <ul id={listId} role="listbox" aria-label="Sebut orang" className="st-people">
          {matches.map((p, i) => (
            <li key={p} id={`${listId}-${i}`} role="option" aria-selected={i === active} onPointerDown={e => e.preventDefault()} onClick={() => pick(p)}>
              <span className="ui-avatar" aria-hidden="true">{p.charAt(0)}</span><span>{p}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="st-nobody" role="status">{nobody}</p>
      {error && <p className="rp-note-error" role="alert">{error}</p>}
      <div className="st-send">
        <p id={`${listId}-hint`}>{text.length > COMMENT_MAX_LENGTH - 200 ? `${text.length}/${COMMENT_MAX_LENGTH} karakter` : 'Tidak tampil di tautan publik.'}</p>
        <button type="button" className="ui-btn ui-btn-primary" disabled={sending || !text.trim()} onClick={send}>{sending ? 'Mengirim…' : 'Kirim'}</button>
      </div>
    </div>
  );
}

function Reply({ item, onRemove }: { item: StepComment; onRemove: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const author = item.author || 'Akun yang sudah dihapus';
  async function remove() {
    setBusy(true); setError('');
    try { await onRemove(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Balasan gagal dihapus.'); setBusy(false); }
  }
  return (
    <li className="st-reply">
      <span className="ui-avatar" aria-hidden="true">{item.author?.charAt(0) || '?'}</span>
      <div className="st-reply-main">
        <div className="st-reply-head">
          <strong title={author}>{author}</strong>
          <time dateTime={item.at} title={formatDateTimeWib(item.at)}>{formatRelDayTimeWib(item.at)}</time>
          {item.canDelete && !asking && <button type="button" className="st-delete" aria-label={`Hapus balasan ${author}`} title="Hapus balasan" onClick={() => setAsking(true)}><Icon name="trash" size={14} /></button>}
        </div>
        <p className="st-text">{splitMentions(item.text, item.mentions).map((p, i) => (p.email ? <mark key={i}>{p.text}</mark> : p.text))}</p>
        {asking && (
          <div className="st-ask" role="group" aria-label="Hapus balasan">
            <span>Hapus balasan ini?</span>
            <button type="button" className="ui-btn" disabled={busy} onClick={() => { setAsking(false); setError(''); }}>Batal</button>
            <button type="button" className="ui-btn ui-btn-danger" autoFocus disabled={busy} onClick={remove}>{busy ? 'Menghapus…' : 'Hapus'}</button>
          </div>
        )}
        {error && <p className="rp-note-error" role="alert">{error}</p>}
      </div>
    </li>
  );
}

interface StepThreadProps {
  index: number;
  note?: string;
  onAnnotate?: ((index: number, note: string) => Promise<void>) | null;
  talk: DiscussionController;
  open: boolean;
  onToggle: (open: boolean) => void;
}

/** Button on a step of the player timeline and, when open, its note and replies. Renders nothing for read-only viewers without replies. */
export default function StepThread({ index, note, onAnnotate, talk, open, onToggle }: StepThreadProps) {
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const panelId = useId();
  const replies = talk.items.filter(c => c.index === index);
  const talking = talk.state !== 'off';

  // Opening fetches replies written since the page was loaded.
  useEffect(() => {
    if (!open) { setEditing(false); return; }
    talk.reload();
    panel.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  if (!onAnnotate && talk.state !== 'ready' && talk.state !== 'error') return null;
  const close = () => { onToggle(false); toggle.current?.focus(); };
  const label = talking
    ? `Diskusi langkah ${index + 1}${note ? ', ada catatan' : ''}${replies.length ? `, ${replies.length} balasan` : ''}`
    : `${note ? 'Edit' : 'Tambah'} catatan langkah ${index + 1}`;

  return <>
    <button ref={toggle} type="button" className={`rp-note-toggle st-toggle${note || replies.length ? ' has-note' : ''}`} aria-label={label} title={talking ? 'Diskusi' : undefined} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => onToggle(!open)}>
      <Icon name={talking ? 'message' : 'edit'} size={15} />{replies.length > 0 && <span>{replies.length}</span>}
    </button>
    {open && (
      <div ref={panel} id={panelId} className="rp-note-edit st-panel" role="group" aria-label={label}>
        {onAnnotate && (editing || !talking)
          ? <NoteEditor value={note || ''} onSave={n => onAnnotate(index, n)} onClose={() => { if (!talking) return close(); setEditing(false); toggle.current?.focus(); }} />
          : note
            ? <div className="st-note">
                <div className="st-note-head"><strong>Catatan</strong>{onAnnotate && <button type="button" className="st-link" onClick={() => setEditing(true)}>Edit catatan</button>}</div>
                <p className="st-text">{note}</p>
              </div>
            : onAnnotate && <button type="button" className="st-link" onClick={() => setEditing(true)}>Tambah catatan</button>}
        {talk.state === 'loading' && <p className="st-info" role="status">Memuat balasan…</p>}
        {talk.state === 'error' && <p className="st-info" role="alert">Balasan gagal dimuat. <button type="button" className="st-link" onClick={talk.reload}>Coba lagi</button></p>}
        {talk.state === 'ready' && <>
          <ul className="st-replies" aria-label="Balasan" aria-live="polite">
            {replies.map(c => <Reply key={c.id} item={c} onRemove={async () => { await talk.remove(c.id); toggle.current?.focus(); }} />)}
          </ul>
          <Composer talk={talk} index={index} autoFocus={!note && !replies.length} onClose={close} />
        </>}
      </div>
    )}
  </>;
}
