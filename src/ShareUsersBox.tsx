import { useEffect, useState } from 'react';
import './styles/admin.css';

interface ShareUserItem {
  id: string;
  userId: string;
  email: string;
  createdAt: string;
  status?: 'active' | 'pending';
}

interface ShareUsersBoxProps {
  projectId: string;
  runId?: string;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

export default function ShareUsersBox({ projectId, runId, onNotify }: ShareUsersBoxProps) {
  const [items, setItems] = useState<ShareUserItem[] | null>(null);
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function refresh() {
    try {
      const qs = new URLSearchParams({ projectId, ...(runId ? { runId } : {}) });
      const res = await fetch(`/api/replay/shares?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal memuat daftar penerima.');
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar penerima.');
      setItems([]);
    }
  }

  useEffect(() => {
    refresh();
  }, [projectId, runId]);

  async function addShare() {
    const clean = email.trim();
    if (!clean) return;
    setPending(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/replay/shares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, ...(runId ? { runId } : {}), email: clean }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal membagikan akses.');
      setEmail('');
      const to = data.item?.email || clean;
      if (data.invited) {
        const what = runId ? 'Rekaman' : 'Folder';
        setNotice(`Undangan registrasi dikirim ke ${to}. ${what} akan muncul setelah mereka mendaftar.`);
      } else {
        onNotify?.(`Akses dibagikan ke ${to}.`);
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membagikan akses.');
    } finally {
      setPending(false);
    }
  }

  async function resendInvite(item: ShareUserItem) {
    setResendingId(item.id);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/replay/shares/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, ...(runId ? { runId } : {}), email: item.email }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal mengirim ulang undangan.');
      setNotice(`Undangan registrasi dikirim ulang ke ${item.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim ulang undangan.');
    } finally {
      setResendingId(null);
    }
  }

  async function removeShare(id: string) {
    setRevokingId(id);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`/api/replay/shares?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal mencabut akses.');
      onNotify?.('Akses pengguna dicabut.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mencabut akses.');
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <div className="private-share-box">
      <div className="private-share-head">
        <strong>Bagikan ke pengguna (Private)</strong>
        <small>Penerima mendapat akses baca-saja (read-only). Email yang belum terdaftar menerima undangan registrasi.</small>
      </div>
      <div className="private-share-input">
        <input
          className="ui-input"
          type="email"
          value={email}
          placeholder="Email pengguna (mis. qa@example.com)"
          aria-label="Email penerima akses private"
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addShare();
            }
          }}
        />
        <button type="button" className="ui-btn" disabled={pending || !email.trim()} onClick={addShare}>
          {pending ? 'Menambah…' : 'Bagikan'}
        </button>
      </div>
      {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
      {notice && <p className="ui-callout ui-callout-ok" role="status">{notice}</p>}
      <div className="private-share-list">
        {items === null ? (
          <p className="private-share-empty">Memuat daftar penerima…</p>
        ) : items.length === 0 ? (
          <p className="private-share-empty">Belum dibagikan ke pengguna lain.</p>
        ) : (
          items.map((item) => (
            <div key={item.id} className={`private-share-row${item.status === 'pending' ? ' is-pending' : ''}`}>
              <span className="ui-avatar" aria-hidden="true">{item.email.slice(0, 1)}</span>
              <span className="private-share-who">
                <span className="private-share-email" title={item.email}>{item.email}</span>
                {item.status === 'pending' && <span className="ui-badge ui-badge-warn">Menunggu registrasi</span>}
              </span>
              {item.status === 'pending' && (
                <>
                  <button
                    type="button"
                    className="ui-btn ui-btn-ghost"
                    disabled={resendingId === item.id}
                    onClick={() => resendInvite(item)}
                  >
                    {resendingId === item.id ? 'Mengirim…' : 'Kirim ulang'}
                  </button>
                </>
              )}
              <button
                type="button"
                className="ui-btn ui-btn-ghost ui-btn-danger"
                disabled={revokingId === item.id}
                onClick={() => removeShare(item.id)}
              >
                {revokingId === item.id ? 'Mencabut…' : item.status === 'pending' ? 'Batalkan' : 'Cabut'}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
