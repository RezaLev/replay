import { useState } from 'react';
import { Icon } from './icons.tsx';
import SharePill from './SharePill.tsx';
import type { Project } from './types';

const PERIODS: [string, string][] = [['1d', '1 hari'], ['7d', '7 hari'], ['30d', '30 hari'], ['never', 'Tanpa batas']];

/** Drive-style "Akses publik" control: anyone with the link can view the whole folder (read-only). One link per folder. */
export default function PublicLinkBox({ project, onChanged, onNotify }: { project: Project; onChanged: () => Promise<void> | void; onNotify?: (text: string, tone?: 'ok' | 'error') => void }) {
  const isPublic = project.publicVisibility === 'public';
  const [expiresIn, setExpiresIn] = useState('7d');
  const [created, setCreated] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function act(action: 'share-public' | 'share-private') {
    setPending(true); setError('');
    try {
      const res = await fetch('/api/replay/projects/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, projectId: project.id, expiresIn }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal mengubah akses publik.');
      setCreated(action === 'share-public' ? data.link : '');
      await onChanged();
      onNotify?.(action === 'share-public' ? 'Tautan publik dibuat.' : 'Folder kembali privat.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal mengubah akses publik.');
    } finally {
      setPending(false);
    }
  }

  const link = isPublic ? created || project.publicLink || '' : '';

  async function copy() {
    try { await navigator.clipboard.writeText(link); onNotify?.('Tautan disalin.'); } catch { onNotify?.('Gagal menyalin tautan.', 'error'); }
  }

  return (
    <section className="public-link" aria-label="Akses publik">
      <div className="public-link-head">
        <span className="public-link-icon" aria-hidden="true"><Icon name={isPublic ? 'external' : 'lock'} size={18} /></span>
        <div>
          <strong>Akses publik <SharePill project={project} /></strong>
          <small>{isPublic ? 'Siapa saja dengan tautan dapat melihat seluruh folder ini (baca-saja), tanpa login.' : 'Hanya Anda dan pengguna yang diundang yang dapat membuka folder ini.'}</small>
          {isPublic && project.publicExpiresAt && <small>Berlaku hingga {new Date(project.publicExpiresAt).toLocaleString('id-ID')}</small>}
        </div>
      </div>
      {link && (
        <div className="public-link-url">
          <input className="ui-input" readOnly value={link} aria-label="Tautan publik" onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="ui-btn" onClick={copy}><Icon name="copy" size={15} /> Salin</button>
          <small>Membuat tautan baru mematikan tautan yang lama.</small>
        </div>
      )}
      <div className="public-link-actions">
        <label className="ui-field"><span>Masa berlaku</span>
          <select className="ui-input" value={expiresIn} onChange={(e) => setExpiresIn(e.target.value)} disabled={pending}>
            {PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <button type="button" className="ui-btn ui-btn-primary" disabled={pending} onClick={() => act('share-public')}>{isPublic ? 'Buat tautan baru' : 'Jadikan publik'}</button>
        {isPublic && <button type="button" className="ui-btn" disabled={pending} onClick={() => act('share-private')}>Jadikan privat</button>}
      </div>
      {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
    </section>
  );
}
