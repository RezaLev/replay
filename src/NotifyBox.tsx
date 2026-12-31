import { useEffect, useState } from 'react';
import './styles/admin.css';
import './styles/notify.css';
import type { Project } from './types';

interface Recipient {
  email: string;
  kind: 'user' | 'outside';
  state: 'active' | 'no-access' | 'unsubscribed';
}

interface NotifySettings {
  available: boolean;
  enabled: boolean;
  max: number;
  recipients: Recipient[];
  added?: Recipient;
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

  async function call(init?: RequestInit): Promise<NotifySettings | null> {
    setError('');
    try {
      const res = await fetch(`/api/replay/notify${init ? '' : `?projectId=${project.id}`}`, init);
      const body = await res.json();
      if (!res.ok) throw Error(body.error || 'Pengaturan notifikasi gagal dimuat.');
      setData(body);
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
  const add = () => email.trim() && !pending && !full && act('add', email.trim());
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
      <div className="private-share-input">
        <input
          className="ui-input"
          type="email"
          value={email}
          disabled={full}
          placeholder={full ? `Maksimal ${data.max} penerima` : 'Email penerima'}
          aria-label="Email penerima notifikasi"
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="ui-btn" disabled={pending || full || !email.trim()} onClick={add}>Tambah</button>
      </div>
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
