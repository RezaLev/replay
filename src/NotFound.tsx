import { Icon } from './icons.tsx';

const TEXT = {
  page: ['Halaman tidak ditemukan', 'Alamat ini tidak ada di Replay. Periksa lagi tautannya, atau kembali ke daftar rekaman.'],
  folder: ['Folder tidak ditemukan', 'Folder ini tidak ada, sudah dihapus, atau tidak dibagikan ke akun Anda.'],
  recording: ['Rekaman tidak ditemukan', 'Rekaman ini tidak ada, sudah dihapus permanen, atau tidak dibagikan ke akun Anda.'],
} as const;

/** 404 inside the app shell: unknown address, or a folder / recording that does not exist or is not visible to this user. */
export default function NotFound({ kind = 'page', detail, onHome, onGuide }: { kind?: keyof typeof TEXT; detail?: string; onHome: () => void; onGuide?: () => void }) {
  const [title, text] = TEXT[kind];
  return (
    <main className="library-main not-found" aria-labelledby="not-found-title">
      <div className="ui-empty not-found-box">
        <span className="not-found-code" aria-hidden="true">404</span>
        <strong id="not-found-title">{title}</strong>
        <p>{detail || text}</p>
        <div className="not-found-actions">
          <button type="button" className="ui-btn ui-btn-primary" onClick={onHome}><Icon name="library" size={16} />Ke semua rekaman</button>
          {onGuide && <button type="button" className="ui-btn" onClick={onGuide}><Icon name="guide" size={16} />Buka panduan</button>}
        </div>
      </div>
    </main>
  );
}
