import { useEffect, useId, useState } from 'react';
import './styles/admin.css';
import './styles/notify.css';
import type { Project } from './types';

interface Recipient {
  email: string;
  kind: 'user' | 'outside';
  state: 'active' | 'no-access' | 'unsubscribed';
}

interface Suggestion {
  email: string;
  kind: Recipient['kind'];
  access: boolean;
}

interface NotifySettings {
  available: boolean;
  enabled: boolean;
  max: number;
  recipients: Recipient[];
  added?: Recipient;
  /** Only when the settings are loaded, not after a change. */
  suggestions?: Suggestion[];
}

const NOTE: Record<Recipient['state'], string> = {
  active: '',
  'no-access': 'Tidak punya akses ke folder, jadi tidak dikirimi email.',
  unsubscribed: 'Sudah berhenti berlangganan, jadi tidak dikirimi email lagi.',
};

/** "Notifikasi email" of a folder (owner only): one email when a finished test batch has failures. */
export default function NotifyBox({ project }: { project: Project }) {
  const [data, setData] = useState<NotifySettings | null>(null);
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState<Recipient | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1); // option picked with the arrow keys; -1: Enter adds what is typed
  const listId = useId();

  async function call(init?: RequestInit): Promise<NotifySettings | null> {
    setError('');
    try {
      const res = await fetch(`/api/replay/notify${init ? '' : `?projectId=${project.id}`}`, init);
      const body = await res.json();
      if (!res.ok) throw Error(body.error || 'Pengaturan notifikasi gagal dimuat.');
      setData(body);
      if (body.suggestions) setSuggestions(body.suggestions);
      return body;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pengaturan notifikasi gagal dimuat.');
      return null;
    }
  }

  useEffect(() => {
    call();
  }, [project.id]);

  async function act(action: 'enable' | 'disable' | 'add' | 'remove', address?: string) {
    setPending(true);
    setAdded(null);
    const body = await call({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: project.id, action, email: address }),
    });
    if (body && action === 'add') {
      setEmail('');
      setOpen(false);
      setActive(-1);
      setAdded(body.added || null);
    }
    setPending(false);
  }

  const alert = error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>;
  if (!data) return alert || <p className="ui-dialog-text">Memuat pengaturan…</p>;
  if (!data.available) {
    return <p className="ui-callout ui-callout-warn">Email belum tersedia di server ini, jadi notifikasi tidak dapat dikirim. Minta administrator mengatur layanan email.</p>;
  }

  const isPublic = project.publicVisibility === 'public';
  const full = data.recipients.length >= data.max;
  const add = (address = email.trim()) => address && !pending && !full && act('add', address);
  const query = email.trim().toLowerCase();
  const matches = suggestions.filter((s) => s.email.includes(query) && s.email !== query && !data.recipients.some((r) => r.email === s.email));
  const pickable = matches.filter((s) => s.access); // sorted first by the server
  const listed = open && !full && matches.length > 0;
  const unknown = open && !full && !listed && query !== '' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(query);
  const owner = project.ownerEmail;
  return (
    <div className="private-share-box">
      <label className="notify-toggle">
        <input type="checkbox" checked={data.enabled} disabled={pending} onChange={(e) => act(e.target.checked ? 'enable' : 'disable')} />
        <span>
          <strong>Kirim email bila ada tes gagal</strong>
          <small>Satu email per batch, sekitar 10–15 menit setelah rekaman terakhir masuk. Batch yang sudah selesai sebelum ini dinyalakan tidak dikirim.</small>
        </span>
      </label>
      {data.enabled && data.recipients.length === 0 && <p className="ui-callout ui-callout-warn" role="status">Belum ada penerima, jadi belum ada email yang dikirim.</p>}

      <div className="private-share-head">
        <strong>Penerima ({data.recipients.length}/{data.max})</strong>
        <small>Pengguna Replay harus sudah punya akses ke folder ini. Email di luar Replay menerima tautan publik folder, jadi bisa melihat seluruh isinya.</small>
      </div>
      <div className="private-share-input notify-search">
        <input
          role="combobox"
          aria-expanded={listed}
          aria-controls={listed ? listId : undefined}
          aria-activedescendant={listed && active >= 0 ? `${listId}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          className="ui-input"
          type="email"
          value={email}
          disabled={full}
          placeholder={full ? `Maksimal ${data.max} penerima` : 'Cari atau tulis email penerima'}
          aria-label="Email penerima notifikasi"
          onChange={(e) => { setEmail(e.target.value); setOpen(true); setActive(-1); }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => { setOpen(false); setActive(-1); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const move = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
            if (move && pickable.length) {
              e.preventDefault();
              if (!open) return setOpen(true);
              const next = active < 0 && move < 0 ? pickable.length - 1 : (active + move + pickable.length) % pickable.length;
              setActive(next);
              document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'Enter') {
              e.preventDefault();
              add(listed ? pickable[active]?.email : undefined);
            } else if (e.key === 'Escape' && listed) {
              e.preventDefault(); // closes the list, not the dialog
              setOpen(false);
              setActive(-1);
            }
          }}
        />
        <button type="button" className="ui-btn" disabled={pending || full || !email.trim()} onClick={() => add()}>Tambah</button>
        {listed && (
          <ul id={listId} role="listbox" aria-label="Email yang sudah ada" className="notify-people">
            {matches.map((s, i) => (
              <li key={s.email} id={`${listId}-${i}`} role="option" aria-selected={i === active} aria-disabled={!s.access} onPointerDown={(e) => e.preventDefault()} onClick={() => s.access && add(s.email)}>
                <span className="ui-avatar" aria-hidden="true">{s.email.slice(0, 1)}</span>
                <span className="notify-people-email">{s.email}</span>
                <small>{!s.access ? 'Belum punya akses ke folder' : s.kind === 'outside' ? 'Di luar Replay' : s.email === owner ? 'Anda' : ''}</small>
              </li>
            ))}
          </ul>
        )}
      </div>
      {unknown && <p className="notify-unknown" role="status">Tidak ada email yang cocok. Untuk menambah email baru, tulis alamat lengkapnya lalu klik Tambah.</p>}
      {owner && !full && !data.recipients.some((r) => r.email === owner) && (
        <button type="button" className="ui-btn ui-btn-ghost notify-me" disabled={pending} onClick={() => act('add', owner)}>Tambahkan email saya</button>
      )}
      {alert}
      {added?.kind === 'outside' && added.state === 'active' && (
        <p className="ui-callout ui-callout-warn" role="status">
          <strong>{added.email}</strong> bukan pengguna Replay. Lewat tautan publik di email, ia bisa melihat <strong>seluruh isi folder ini</strong>, bukan hanya tes yang gagal.
          {!isPublic && ' Tautan publik folder ini sedang mati, jadi untuk sekarang emailnya dikirim tanpa tautan.'}
        </p>
      )}
      <ul className="private-share-list notify-list" aria-label="Penerima notifikasi">
        {data.recipients.length === 0 && <li className="private-share-empty">Belum ada penerima.</li>}
        {data.recipients.map((r) => (
          <li key={r.email} className="private-share-row">
            <span className="ui-avatar" aria-hidden="true">{r.email.slice(0, 1)}</span>
            <span className="private-share-who">
              <span className="private-share-email" title={r.email}>{r.email}</span>
              {r.state === 'active' ? r.kind === 'outside' && <span className="ui-badge ui-badge-muted">Di luar Replay</span> : (
                <>
                  <span className="ui-badge ui-badge-warn">{r.state === 'unsubscribed' ? 'Berhenti berlangganan' : 'Tidak punya akses'}</span>
                  <small className="notify-note">{NOTE[r.state]}</small>
                </>
              )}
            </span>
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-danger" disabled={pending} aria-label={`Hapus penerima ${r.email}`} onClick={() => act('remove', r.email)}>Hapus</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
