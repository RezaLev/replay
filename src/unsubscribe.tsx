import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import './styles/shell.css';
import './styles/auth.css';
import './styles/unsubscribe.css';
import { Icon } from './icons.tsx';

interface Info {
  folder: string;
  email: string;
  unsubscribed: boolean;
}

/** /unsubscribe/<token> from a batch email. Opening it changes nothing (mail scanners do that too); the button POSTs. */
function UnsubscribeApp() {
  const token = location.pathname.split('/').pop();
  const [info, setInfo] = useState<Info | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch(`/api/unsubscribe/${token}`)
      .then(async (r) => {
        if (r.status === 404) return setState('missing');
        if (!r.ok) throw Error();
        setInfo(await r.json());
        setState('ready');
      })
      .catch(() => setState('failed'));
  }, [token]);

  async function confirm() {
    setPending(true);
    setError('');
    try {
      const r = await fetch(`/unsubscribe/${token}`, { method: 'POST' });
      if (!r.ok) throw Error();
      setInfo((i) => i && { ...i, unsubscribed: true });
    } catch {
      setError('Belum berhasil. Coba lagi sebentar lagi.');
    } finally {
      setPending(false);
    }
  }

  const icon = <span className="share-card-icon"><Icon name="logo" size={24} /></span>;
  if (state === 'loading') return <main className="share-state"><div className="share-card" role="status" aria-live="polite"><span className="spinner" /><p>Memuat…</p></div></main>;
  if (state !== 'ready' || !info) {
    return <main className="share-state"><div className="share-card" role="alert">{icon}
      <h1>{state === 'missing' ? 'Tautan tidak berlaku' : 'Halaman gagal dimuat'}</h1>
      <p>{state === 'missing' ? 'Tautan ini salah ketik, sudah kedaluwarsa, atau foldernya sudah dihapus.' : 'Periksa koneksi Anda, lalu muat ulang halaman ini.'}</p>
    </div></main>;
  }
  if (info.unsubscribed) {
    return <main className="share-state"><div className="share-card" role="status">{icon}
      <h1>Anda sudah berhenti berlangganan</h1>
      <p>{info.email} tidak akan menerima email lagi tentang folder <strong>{info.folder}</strong>.</p>
    </div></main>;
  }
  return <main className="share-state"><div className="share-card">{icon}
    <h1>Berhenti menerima email?</h1>
    <p>{info.email} tidak akan menerima email lagi saat ada tes gagal di folder <strong>{info.folder}</strong>.</p>
    <button type="button" className="ui-btn ui-btn-primary" disabled={pending} onClick={confirm}>{pending ? 'Memproses…' : 'Berhenti menerima email'}</button>
    {error && <p role="alert">{error}</p>}
  </div></main>;
}

createRoot(document.getElementById('root')!).render(<UnsubscribeApp />);
