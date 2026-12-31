import { useEffect, useState } from 'react';
import './styles/timebox.css';
import { Icon } from './icons.tsx';
import { TimeboxKeyForm, timeboxConnect, timeboxDisconnect, timeboxStatus, type TimeboxStatus } from './TimeboxTask.tsx';

/** Pengaturan → Timebox. Not shown when the server has the integration off (and in local dev mode). */
export default function TimeboxSettings({ onNotify }: { onNotify?: (text: string, tone?: 'ok' | 'error') => void }) {
  const [status, setStatus] = useState<TimeboxStatus | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [keyForm, setKeyForm] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const refresh = () => timeboxStatus().then(setStatus);
  useEffect(() => { void refresh(); }, []);
  if (!status?.enabled) return null;

  async function run(action: () => Promise<void>) {
    setPending(true); setError('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'Permintaan gagal. Coba lagi.'); }
    setPending(false);
  }
  const connect = () => run(() => timeboxConnect('/settings'));
  const disconnect = () => run(async () => {
    const { revoked } = await timeboxDisconnect();
    setConfirm(false);
    await refresh();
    if (status?.viaKey) onNotify?.('API key dihapus dari Replay. Bila tidak dipakai lagi, cabut juga di Timebox.');
    else if (revoked) onNotify?.('Sambungan Timebox diputus.');
    else setError('Sambungan dihapus dari Replay, tetapi Timebox belum mengonfirmasi. Cabut juga akses Replay di pengaturan Timebox.');
  });

  return (
    <section className="set-section" aria-labelledby="settings-timebox">
      <div className="set-info">
        <h2 className="adm-h2" id="settings-timebox">Timebox</h2>
        <p className="adm-sub">Buat tugas dari rekaman yang gagal, atas nama akun Timebox Anda sendiri.</p>
      </div>
      <div className="set-content">
        <div className="tb-account">
          {status.connected
            ? <span className="ui-badge ui-badge-ok">Terhubung</span>
            : <span className="ui-badge ui-badge-muted">Belum terhubung</span>}
          {status.connected && status.since && <small className="adm-dim">sejak {new Date(status.since).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}{status.viaKey && ', dengan API key'}</small>}
          <div className="tb-account-actions">
            {!status.connected
              ? !keyForm && <><button type="button" className="ui-btn" disabled={pending} onClick={() => { setError(''); setKeyForm(true); }}>Pakai API key</button><button type="button" className="ui-btn ui-btn-primary" disabled={pending} onClick={connect}><Icon name="link" size={15} />{pending ? 'Membuka Timebox…' : 'Hubungkan Timebox'}</button></>
              : confirm
                ? <><button type="button" className="ui-btn" disabled={pending} onClick={() => setConfirm(false)}>Batal</button><button type="button" className="ui-btn ui-btn-danger ui-btn-primary" disabled={pending} onClick={disconnect}>{pending ? 'Memutus…' : 'Ya, putuskan'}</button></>
                : <button type="button" className="ui-btn ui-btn-danger" onClick={() => setConfirm(true)}>Putuskan</button>}
          </div>
        </div>
        {keyForm && !status.connected && <TimeboxKeyForm onCancel={() => setKeyForm(false)} onDone={() => { setKeyForm(false); void refresh(); onNotify?.('Timebox terhubung.'); }} />}
        {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
      </div>
    </section>
  );
}
