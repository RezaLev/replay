import { useEffect, useRef, useState, type ReactNode } from 'react';
import './styles/admin.css';
import { Icon, type IconName } from './icons.tsx';
import { PageTitle } from './TopBar.tsx';
import { FLAKY_WINDOW } from '../shared/report/build.ts';

const SECTIONS = [
  { id: 'guide-start', label: 'Mulai cepat' },
  { id: 'guide-api-key', label: 'API key' },
  { id: 'guide-agent', label: 'Dengan AI agent' },
  { id: 'guide-manual', label: 'Playwright manual' },
  { id: 'guide-results', label: 'Membaca hasil' },
  { id: 'guide-share', label: 'Berbagi & hak akses' },
  { id: 'guide-mobile', label: 'Aplikasi mobile' },
  { id: 'guide-desktop', label: 'Aplikasi desktop' },
  { id: 'guide-import', label: 'Import skenario' },
  { id: 'guide-ci', label: 'Otomatis dari CI/CD' },
  { id: 'guide-api', label: 'MCP & REST API' },
  { id: 'guide-faq', label: 'Tips & pemecahan masalah' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];
const sectionNo = (id: SectionId) => SECTIONS.findIndex(s => s.id === id) + 1;

/** Where the manual steps unzip the kit; every command on this page uses it. */
const KIT = '.replay-kit/skills/replay';

const PATHS: { icon: IconName; tone: string; title: string; text: string; target: SectionId; badge?: string }[] = [
  { icon: 'bot', tone: 'primary', title: 'AI agent', text: 'Claude Code, Codex, Cursor: setup otomatis lewat satu prompt.', target: 'guide-agent', badge: 'Paling mudah' },
  { icon: 'terminal', tone: 'info', title: 'Manual', text: 'Unduh kit, lalu jalankan tes dari terminal Anda.', target: 'guide-manual' },
  { icon: 'git-branch', tone: 'warn', title: 'CI/CD', text: 'Rekam setiap push & pull request, satu batch per run.', target: 'guide-ci' },
  { icon: 'play', tone: 'ok', title: 'Menonton & berbagi', text: 'Putar rekaman, baca Skema, dan bagikan ke tim atau klien. Tanpa kode.', target: 'guide-results' },
];

const GLOSSARY: { icon: IconName; term: string; text: ReactNode }[] = [
  { icon: 'folder', term: 'Folder', text: <>Wadah rekaman satu repo. Ditentukan oleh pemilik dan <code>projectPath</code> (path absolut root repo).</> },
  { icon: 'video', term: 'Rekaman', text: <>Hasil satu tes: video dan langkahnya. Untuk web dan Electron juga request network dan log console.</> },
  { icon: 'list-checks', term: 'Panduan bergambar', text: <>Langkah bergambar ala tutorial yang dibuat otomatis dari tes Anda. Ada di tab <strong>Panduan</strong> tiap rekaman.</> },
  { icon: 'circle-check', term: 'Skema', text: <>Laporan per skenario: status terbaru, langkah, ekspektasi, dan bukti kegagalan.</> },
  { icon: 'calendar', term: 'Batch', text: <>Kumpulan rekaman dari satu kali menjalankan tes (satu perintah atau satu run CI).</> },
  { icon: 'history', term: 'Riwayat / Log', text: <>Berapa kali satu skenario dites, kapan, dan apa hasil tiap percobaannya.</> },
  { icon: 'book-open', term: 'Katalog skenario', text: <>Daftar semua tes di repo, termasuk yang belum pernah dijalankan.</> },
  { icon: 'download', term: 'Kit', text: <>Zip berisi script perekam dan petunjuk untuk AI agent.</> },
  { icon: 'terminal', term: 'Wrapper', text: <>Script di dalam kit yang menjalankan tes Anda, lalu mengunggah hasilnya.</> },
  { icon: 'bot', term: 'MCP', text: <>Cara AI agent memanggil Replay secara langsung, misalnya untuk membaca kegagalan tes.</> },
  { icon: 'alert', term: 'Flaky', text: <>Tes yang kadang lulus, kadang gagal: terbaru lulus, tetapi ada yang gagal di {FLAKY_WINDOW} percobaan terakhir. Di Skema dihitung sebagai <strong>Gagal</strong>.</> },
];

const SCOPES: { scope: string; ui: string; allows: ReactNode }[] = [
  { scope: 'read', ui: 'Baca', allows: <>Melihat folder, rekaman, Skema, Riwayat, ekspor, ringkasan kegagalan, pemakaian penyimpanan, dan daftar penerima akses.</> },
  { scope: 'write', ui: 'Kelola', allows: <>Mengunggah rekaman, import skenario, mengubah nama/memindah/mengarsipkan/menghapus rekaman, mengelola folder, dan menulis catatan langkah.</> },
  { scope: 'share', ui: 'Bagikan', allows: <>Membuat atau mencabut tautan publik (rekaman dan folder) serta membagikan akses ke pengguna lewat email.</> },
];

const AGENT_PROMPTS = [
  'Pasang Replay di proyek ini. Ikuti instruksi di <URL>/agent-setup.txt.',
  'Jalankan tests/checkout.spec.ts, rekam, dan unggah ke Replay dengan judul "Uji checkout".',
  'Import semua skenario Playwright repo ini ke folder Replay-nya.',
  'Ringkas kegagalan tes terakhir di Replay dan sarankan perbaikannya.',
  'Buat tautan publik 7 hari untuk rekaman gagal terakhir.',
  'Tambahkan deskripsi "Gunakan akun demo" pada langkah 2 Panduan bergambar rekaman terakhir.',
  'Berapa sisa kuota penyimpanan Replay saya?',
  'Periksa apakah kit Replay saya sudah versi terbaru, lalu perbarui bila perlu.',
];

const RUNNER_FLAGS: [string, ReactNode][] = [
  ['--title "Judul"', <>Judul pemanggilan tes; tampil sebagai label batch. Bawaan: <code>Pengujian Playwright</code>.</>],
  ['--project-root <path>', <>Root repo yang menentukan folder di Replay. Bawaan: direktori saat ini. Wajib diisi bila perintah dijalankan dari subfolder.</>],
  ['--runner "<perintah>"', <>Perintah Playwright, mis. <code>pnpm exec playwright</code> atau <code>yarn playwright</code>. Bawaan: <code>npx playwright</code>.</>],
  ['--no-import', <>Lewati import katalog skenario sebelum tes berjalan.</>],
  ['--no-mask', <>Jangan blur kolom rahasia (nomor kartu, CVV, OTP) di video dan gambar.</>],
  ['--pause <ms>', <>Lama outline elemen tampil di video sebelum tiap aksi. Bawaan: <code>400</code>; <code>0</code> mematikannya. Tes ikut menunggu selama itu.</>],
  ['-h, --help', <>Tampilkan cara pakai.</>],
  ['-- <argumen>', <>Semua setelah <code>--</code> diteruskan apa adanya ke <code>playwright test</code> (file spec, <code>--project</code>, <code>--grep</code>, dll.).</>],
];

const MOBILE_DEVICES: [string, ReactNode, ReactNode][] = [
  ['Emulator', <>Data aman: semua perubahan dibuang setelah tes. Tidak butuh HP, dan kondisinya sama di setiap tes.</>, <>Paling berat: sekitar 8,5 GB disk dan 6–7 GB RAM. Perilaku khas merek HP tertentu tidak terlihat.</>],
  ['HP wireless', <>Ringan untuk komputer, tanpa kabel, dan diuji di HP sungguhan.</>, <>Harus satu Wi-Fi, dan tes gagal bila sambungan putus. Port bisa berubah setiap kali wireless debugging dinyalakan ulang.</>],
  ['HP kabel', <>Ringan untuk komputer dan paling stabil untuk HP sungguhan.</>, <>HP harus tetap tersambung kabel data selama tes. Tes berjalan di data asli HP, sama seperti wireless.</>],
];

const MOBILE_FLAGS: [string, ReactNode][] = [
  ['--device <jenis>', <><code>emulator</code>, <code>wireless</code> (HP lewat Wi-Fi), atau <code>usb</code> (HP lewat kabel). Wajib dipilih, kecuali sudah disimpan.</>],
  ['--save-device', <>Ingat pilihan perangkat ini untuk proyek ini, di komputer Anda. <code>--forget-device</code> melupakannya.</>],
  ['--devices', <>Tampilkan perangkat yang bisa dipilih dan pilihan yang tersimpan.</>],
  ['--avd <nama>', <>Pilih emulator tertentu. Emulator dinyalakan khusus untuk tes dan semua perubahan dibuang, jadi datanya aman.</>],
  ['--offline', <>Matikan internet emulator yang dinyalakan untuk tes.</>],
  ['--udid <id>', <>Pilih HP tertentu bila ada beberapa. Tes berjalan di data aslinya.</>],
  ['--keep-helpers', <>Biarkan aplikasi pembantu Appium di perangkat. Bawaan: yang dipasang oleh sesi itu dihapus lagi setelah tes.</>],
  ['--appium-url <url>', <>Pakai server Appium yang sudah berjalan.</>],
  ['-- <perintah>', <>Perintah tes Anda, dalam bahasa apa pun, mis. <code>npm test</code> atau <code>pytest</code>.</>],
];

const ENV_VARS: [string, ReactNode][] = [
  ['REPLAY_URL', <>Alamat server Replay, mis. <code>https://replay.example.com</code>.</>],
  ['REPLAY_API_KEY', <>API key <code>rk_…</code> dengan scope <code>write</code>. Tanpa <code>REPLAY_URL</code> dan key ini, hasil hanya disimpan lokal.</>],
  ['REPLAY_KEEP_LOCAL', <>Setel <code>1</code> agar salinan lokal rekaman yang sudah terunggah tidak dihapus.</>],
  ['REPLAY_RECORD', <>Disetel <code>1</code> oleh wrapper. Pakai di <code>playwright.config.*</code> untuk menyalakan video &amp; trace.</>],
];

const MCP_TOOLS: [string, string, ReactNode][] = [
  ['list_projects', 'read', <>Daftar folder + ringkasan rekaman; folder berkatalog membawa <code>catalog {'{ scenarios, notRun }'}</code>.</>],
  ['list_recordings', 'read', <>Cari rekaman lintas folder (filter <code>projectId</code>, <code>status</code>, <code>query</code>, arsip; maks 200).</>],
  ['get_recording', 'read', <>Detail satu rekaman. <code>includeEvents: false</code> untuk metadata, catatan, balasan, dan daftar <code>panduan</code>.</>],
  ['get_failure_summary', 'read', <>Ringkasan debugging: langkah, request 4xx/5xx, console error/warning.</>],
  ['get_storage_stats', 'read', <>Pemakaian penyimpanan total dan per folder.</>],
  ['get_share_link', 'share', <>Buat/perbarui tautan publik rekaman (<code>1d</code>, <code>7d</code>, <code>30d</code>, <code>never</code>).</>],
  ['add_annotation', 'write', <>Catatan pada langkah; <code>target: "panduan"</code> mengisi deskripsi langkah Panduan bergambar.</>],
  ['save_failure_analysis', 'write', <>Simpan dugaan penyebab rekaman gagal beserta buktinya (<code>event</code> dari <code>get_failure_summary</code>); <code>cause</code> kosong menghapusnya.</>],
  ['manage_recording', 'write', <>rename, move, archive, unarchive, delete (masuk Tempat sampah), atau <code>revoke-share</code> (butuh <code>share</code>).</>],
  ['manage_folder', 'write', <>create, rename, atau delete folder (opsional pindahkan rekaman dulu).</>],
  ['request_upload', 'write', <>Langkah 1 unggah manual: token + URL PUT video &amp; gambar (berlaku 30 menit).</>],
  ['commit_recording', 'write', <>Langkah 2 unggah manual: simpan event, skema, dan langkah Panduan bergambar.</>],
  ['import_scenarios', 'write', <>Unggah katalog semua skenario ke folder (<code>replace</code> atau <code>merge</code>).</>],
];

const REST: [string, string, string][] = [
  ['GET /api/replay/projects', 'read', 'Folder dan rekaman yang bisa Anda lihat'],
  ['GET /api/replay/report?projectId=…', 'read', 'Data Skema satu folder (JSON)'],
  ['GET /api/replay/export?projectId=…&format=…', 'read', 'Unduh laporan Skema: format pdf, xlsx, csv, atau md'],
  ['GET /api/replay/history?projectId=…&runId=…', 'read', 'Riwayat percobaan satu skenario'],
  ['GET /api/replay/storage', 'read', 'Pemakaian penyimpanan'],
  ['POST /api/replay/upload/init', 'write', 'Mulai unggahan: URL PUT presigned + token + kitVersion'],
  ['POST /api/replay/upload/commit', 'write', 'Selesaikan unggahan (event, skema, Panduan bergambar)'],
  ['POST /api/replay/scenarios/import', 'write', 'Import katalog skenario'],
  ['GET /api/replay/kit-version', '—', 'Versi kit terbaru (tanpa login)'],
  ['/mcp', '—', 'Server MCP (JSON-RPC lewat HTTP); scope dicek per tool'],
];

const ACCESS: [string, string, string, string, string, string][] = [
  ['Pemilik folder', 'Semua', 'Lengkap', 'Ya', 'Ya', 'Kelola, import, bagikan, catatan'],
  ['Admin', 'Semua folder', 'Lengkap', 'Ya', 'Ya', 'Baca-saja, bisa membalas'],
  ['Penerima folder', 'Semua di folder', 'Lengkap', 'Ya', 'Ya', 'Baca-saja, bisa membalas'],
  ['Penerima rekaman', 'Yang dibagikan saja', 'Skenario rekaman itu, tanpa katalog', 'Rekaman itu saja', 'Tidak', 'Baca-saja, bisa membalas'],
  ['Tautan publik folder', 'Semua yang aktif, tanpa login', 'Lengkap + ekspor', 'Ya', 'Ya', 'Tidak'],
  ['Tautan publik rekaman', 'Satu rekaman, tanpa login', 'Tidak', 'Tidak', 'Tidak', 'Tidak'],
];

/** Dark code block with a language label and a copy button. */
function CodeBlock({ label, code, onNotify }: { label: string; code: string; onNotify?: GuideProps['onNotify'] }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      onNotify?.('Kode disalin.');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      onNotify?.('Gagal menyalin kode.', 'error');
    }
  }
  return (
    <div className="doc-code">
      <div className="doc-code-head">
        <span>{label}</span>
        <button type="button" onClick={copy} aria-label={`Salin kode ${label}`}><Icon name={copied ? 'check' : 'copy'} size={13} />{copied ? 'Tersalin' : 'Salin'}</button>
      </div>
      <pre className="adm-pre">{code}</pre>
    </div>
  );
}

function SectionTitle({ id, children }: { id: SectionId; children: ReactNode }) {
  const n = sectionNo(id);
  return <h2><span className="doc-num" aria-hidden="true">{n}</span><span className="sr-only">{n}. </span>{children}</h2>;
}

/**
 * On wide screens a table that scrolls inside its own box; on phones each row becomes a card with the column name
 * above every value (data-label). The explicit roles keep it a table for screen readers when CSS turns it into blocks.
 */
function DocTable({ label, head, rows }: { label: string; head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="doc-table-wrap" role="region" aria-label={label} tabIndex={0}>
      <table className="doc-table" role="table">
        <thead role="rowgroup"><tr role="row">{head.map(h => <th key={h} scope="col" role="columnheader">{h}</th>)}</tr></thead>
        <tbody role="rowgroup">{rows.map((r, i) => (
          <tr key={i} role="row">{r.map((c, j) => j === 0
            ? <th key={j} scope="row" role="rowheader">{c}</th>
            : <td key={j} role="cell" data-label={head.length > 2 ? head[j] : undefined /* two columns need no label */}><div>{c}</div></td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Callout({ tone, icon, children }: { tone: 'warn' | 'primary' | 'bad'; icon: IconName; children: ReactNode }) {
  return <p className={`doc-callout tone-${tone}`}><Icon name={icon} size={16} /><span>{children}</span></p>;
}

/** Collapsed block: a question in the FAQ, or reference material most readers skip. */
function Faq({ q, children }: { q: string; children: ReactNode }) {
  return (
    <details className="doc-faq">
      <summary><span>{q}</span><Icon name="chevron" size={16} /></summary>
      <div className="doc-faq-body">{children}</div>
    </details>
  );
}

interface GuideProps {
  /** Timebox is switched on at this server: explain it. */
  timebox: boolean;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

export default function Guide({ onNotify, timebox }: GuideProps) {
  const origin = typeof location !== 'undefined' ? location.origin : 'http://127.0.0.1:5173';
  const [copiedKey, setCopiedKey] = useState<'setup' | 'zip' | null>(null);
  const [activeId, setActiveId] = useState<SectionId>(SECTIONS[0].id);
  const activeLabel = SECTIONS.find(s => s.id === activeId)?.label;
  /** Past the first screen: "Ke atas" has somewhere to go. */
  const [scrolled, setScrolled] = useState(false);
  const jumpRef = useRef<HTMLDetailsElement>(null);
  const topRef = useRef<HTMLElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  // After a TOC click the scroll passes other sections; keep the clicked entry until that scroll settles.
  const lockUntil = useRef(0);

  // Highlight the table-of-contents entry for the last section whose heading has reached the top of the reading area.
  // The page scrolls inside .app-main on desktop and the window on mobile; a capturing listener sees both.
  useEffect(() => {
    let frame = 0;
    const compute = () => {
      frame = 0;
      setScrolled((topRef.current?.getBoundingClientRect().top ?? 0) < -window.innerHeight / 2);
      const now = Date.now();
      if (now < lockUntil.current) {
        // Scrolling started by a TOC click: keep the clicked entry until that scroll has been idle briefly.
        lockUntil.current = Math.max(lockUntil.current, now + 150);
        return;
      }
      const band = Math.min(160, window.innerHeight * 0.3);
      // The last section is too short to reach the top band: mark it once the end of the page is in view.
      const end = endRef.current?.getBoundingClientRect();
      let id: SectionId = end && end.top <= window.innerHeight ? SECTIONS[SECTIONS.length - 1].id : SECTIONS[0].id;
      if (id === SECTIONS[0].id) {
        for (const sec of SECTIONS) {
          const el = document.getElementById(sec.id);
          if (el && el.getBoundingClientRect().top <= band) id = sec.id;
        }
      }
      setActiveId(id);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(compute); };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => { document.removeEventListener('scroll', onScroll, { capture: true }); if (frame) cancelAnimationFrame(frame); };
  }, []);

  // A link to a section (/panduan#guide-share), on load or when the address changes, opens the page there.
  useEffect(() => {
    const toHash = () => {
      const sec = SECTIONS.find(s => `#${s.id}` === location.hash);
      if (!sec) return;
      lockUntil.current = Date.now() + 400;
      document.getElementById(sec.id)?.scrollIntoView({ block: 'start' });
      setActiveId(sec.id);
    };
    toHash();
    window.addEventListener('hashchange', toHash);
    return () => window.removeEventListener('hashchange', toHash);
  }, []);

  // The narrow-screen contents list closes like a menu: Escape or a tap elsewhere.
  useEffect(() => {
    const close = (e: Event) => {
      const jump = jumpRef.current;
      if (!jump?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Escape') return;
        jump.querySelector('summary')?.focus();
      } else if (jump.contains(e.target as Node)) return;
      jump.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, []);

  const behavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
  const scrollToSection = (id: SectionId) => {
    if (jumpRef.current) jumpRef.current.open = false;
    lockUntil.current = Date.now() + 400;
    // Replace, not push: Back leaves the page instead of stepping through every section visited.
    history.replaceState(history.state, '', `#${id}`);
    document.getElementById(id)?.scrollIntoView({ behavior: behavior(), block: 'start' });
    setActiveId(id);
  };
  const scrollToTop = () => {
    if (jumpRef.current) jumpRef.current.open = false;
    lockUntil.current = Date.now() + 400;
    history.replaceState(history.state, '', location.pathname);
    topRef.current?.scrollIntoView({ behavior: behavior(), block: 'start' });
    setActiveId(SECTIONS[0].id);
  };
  /** Link to a section of this page; without text it reads "bagian N", so the numbers follow the order above. */
  const to = (id: SectionId, text?: ReactNode) => (
    <a href={`#${id}`} onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); scrollToSection(id); }}>{text ?? `bagian ${sectionNo(id)}`}</a>
  );

  async function copyUrl(key: 'setup' | 'zip', value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      onNotify?.(`${label} disalin.`);
      window.setTimeout(() => setCopiedKey(k => (k === key ? null : k)), 2000);
    } catch {
      onNotify?.(`Gagal menyalin ${label.toLowerCase()}.`, 'error');
    }
  }

  const code = (label: string, text: string) => <CodeBlock label={label} onNotify={onNotify} code={text} />;

  const contents = SECTIONS.map(sec => (
    <button key={sec.id} type="button" className={activeId === sec.id ? 'on' : ''} aria-current={activeId === sec.id ? 'location' : undefined} onClick={() => scrollToSection(sec.id)}>{sec.label}</button>
  ));

  return <main className="adm-page doc-page" ref={topRef}>
    <div className="adm-doc">
    <PageTitle title="Panduan" subtitle="Rekam pengujian web, aplikasi Android, dan aplikasi desktop (Electron, macOS, Windows) lewat AI agent, terminal, atau CI/CD, lalu lihat video, langkah, dan laporannya di sini." />
    <p className="doc-viewer">Hanya ingin menonton rekaman yang dibagikan kepada Anda? Langsung ke {to('guide-results', 'Membaca hasil')} dan {to('guide-share', 'Berbagi & hak akses')}; bagian lain tidak perlu dibaca.</p>

    <div className="doc-paths">
      {PATHS.map(path => (
        <button key={path.target} type="button" className={`doc-path${path.badge ? ' is-recommended' : ''}`} onClick={() => scrollToSection(path.target)}>
          <span className="doc-path-top">
            <span className={`doc-path-icon tone-${path.tone}`} aria-hidden="true"><Icon name={path.icon} size={18} /></span>
            {path.badge && <span className="doc-path-badge">{path.badge}</span>}
          </span>
          <strong>{path.title}</strong>
          <small>{path.text}</small>
        </button>
      ))}
    </div>

    <div className="adm-doc-body">
      <section id="guide-start">
        <SectionTitle id="guide-start">Mulai cepat</SectionTitle>
        <p>Tiga langkah sampai rekaman pertama Anda muncul di Replay:</p>
        <ol className="doc-steps">
          <li><strong>Buat API key</strong> di <strong>Pengaturan → API keys</strong> dengan akses <em>Baca</em> + <em>Kelola</em>, lalu salin. Key hanya tampil sekali. {to('guide-api-key', 'Detail')}</li>
          <li><strong>Pasang kit</strong>: minta AI agent Anda mengikuti <code>{origin}/agent-setup.txt</code> ({to('guide-agent', 'dengan AI agent')}), atau unduh dan ekstrak sendiri ({to('guide-manual', 'manual')}).</li>
          <li><strong>Jalankan satu tes</strong>: minta agent menjalankannya, atau pakai perintah di {to('guide-manual')}.<br /><strong>Tanda berhasil:</strong> terminal mencetak <code>Replay: terunggah -&gt; &lt;tautan&gt;</code> untuk tiap tes, dan folder bernama repo Anda muncul di sidebar. Bila yang tercetak <code>Replay: disimpan -&gt; …</code>, URL atau API key belum terbaca.</li>
        </ol>
        <p>Panel <strong>Mulai di sini</strong> di sidebar menuntun langkah awal ini satu per satu. Bila sudah ditutup, tampilkan lagi dari <strong>Pengaturan</strong>.</p>
        <h3>Konsep dasar</h3>
        <div className="doc-glossary">
          {GLOSSARY.map(g => (
            <div key={g.term} className="doc-term">
              <span className="doc-term-icon" aria-hidden="true"><Icon name={g.icon} size={16} /></span>
              <h4>{g.term}</h4>
              <p>{g.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="guide-api-key">
        <SectionTitle id="guide-api-key">API key</SectionTitle>
        <p>API key dipakai agent, script, dan CI untuk mengakses Replay tanpa login. Buat di <strong>Pengaturan → API keys</strong>: isi nama (mis. <em>laptop kantor</em> atau <em>CI agent</em>), centang aksesnya, lalu klik <strong>Buat key</strong>. Key berbentuk <code>rk_…</code> dan <strong>hanya ditampilkan sekali</strong>, jadi salin saat itu juga.</p>
        <DocTable label="Scope API key" head={['Scope', 'Label di aplikasi', 'Mengizinkan']} rows={SCOPES.map(s => [<code key="s">{s.scope}</code>, s.ui, s.allows])} />
        <p>Untuk upload dari script atau CI cukup <code>read,write</code>. Tambahkan <code>share</code> hanya bila agent boleh membuat tautan publik atau membagikan akses. Key bertindak atas nama Anda: ia melihat folder yang sama dengan akun Anda.</p>
        <p>Key tidak punya masa berlaku; ia aktif sampai Anda mengklik <strong>Cabut</strong> di daftar key. Daftar itu menampilkan prefix dan waktu <em>Terakhir dipakai</em>, sehingga key yang bocor atau tidak terpakai mudah dikenali. Key tidak bisa dipakai untuk membuat key lain atau mengubah kata sandi.</p>
        <Callout tone="warn" icon="shield">Simpan key di secrets CI atau environment lokal. Jangan pernah menaruhnya di file yang ter-commit ke Git.</Callout>
      </section>

      <section id="guide-agent">
        <SectionTitle id="guide-agent">Dengan AI agent (paling mudah)</SectionTitle>
        <p>Berikan tautan di bawah ke AI coding agent Anda (Claude Code, Codex, Cursor, Windsurf, dll.) dan minta agent mengikutinya. Agent akan meminta API key, lalu menyiapkan semuanya.</p>
        <div className="adm-copy">
          <label htmlFor="guide-setup-url">Prompt setup Agent</label>
          <div className="adm-inline-row">
            <input id="guide-setup-url" className="ui-input adm-mono" readOnly value={`${origin}/agent-setup.txt`} onFocus={e => e.target.select()} />
            <div className="adm-doc-actions">
              <button type="button" className="ui-btn" onClick={() => copyUrl('setup', `${origin}/agent-setup.txt`, 'Tautan prompt')}>
                <Icon name={copiedKey === 'setup' ? 'check' : 'copy'} size={14} />
                {copiedKey === 'setup' ? 'Tersalin' : 'Salin'}
              </button>
              <a className="ui-btn" href="/agent-setup.txt" target="_blank" rel="noreferrer">Buka</a>
            </div>
          </div>
        </div>
        <p>Kit yang sama (petunjuk agent, script, dan contoh CI) juga tersedia sebagai zip:</p>
        <div className="adm-copy">
          <label htmlFor="guide-kit-url">Replay Agent Kit Zip</label>
          <div className="adm-inline-row">
            <input id="guide-kit-url" className="ui-input adm-mono" readOnly value={`${origin}/replay-agent-kit.zip`} onFocus={e => e.target.select()} />
            <div className="adm-doc-actions">
              <button type="button" className="ui-btn" onClick={() => copyUrl('zip', `${origin}/replay-agent-kit.zip`, 'Tautan zip')}>
                <Icon name={copiedKey === 'zip' ? 'check' : 'copy'} size={14} />
                {copiedKey === 'zip' ? 'Tersalin' : 'Salin'}
              </button>
              <a className="ui-btn" href="/replay-agent-kit.zip" download>Unduh</a>
            </div>
          </div>
        </div>
        <h3>Pilih jenis pengujian</h3>
        <p>Di awal setup, agent menanyakan apa yang mau diuji. Anda boleh memilih lebih dari satu, dan hanya yang dipilih yang dipasang.</p>
        <DocTable label="Jenis pengujian" head={['Pilihan', 'Yang dipasang']} rows={[
          [<strong key="w">Web</strong>, <>Skill <code>replay</code> dan Playwright.</>],
          [<strong key="m">Mobile (Android)</strong>, <>Skill <code>replay</code> + <code>replay-mobile</code>, Appium, ffmpeg, dan Android SDK. Emulator hanya bila Anda memilihnya.</>],
          [<strong key="d">Desktop</strong>, <>Skill <code>replay</code> + <code>replay-desktop</code>. Electron memakai Playwright; macOS dan Windows asli memakai Appium dan ffmpeg (macOS juga Xcode).</>],
        ]} />
        <h3>Yang dipasang agent</h3>
        <ul className="doc-list">
          <li><strong>MCP server</strong> <code>replay</code> di <code>{origin}/mcp</code> dengan header <code>Authorization: Bearer rk_…</code>.</li>
          <li><strong>Skill</strong> <code>skills/replay/</code>: <code>SKILL.md</code>, <code>VERSION</code>, dan folder <code>scripts/</code> (wrapper Playwright dan Appium beserta pembantunya), ditambah skill sesuai pilihan di atas.</li>
          <li><strong>Config Playwright</strong> (Web): video &amp; trace menyala saat <code>REPLAY_RECORD</code> aktif, plus <code>actionTimeout</code> (lihat {to('guide-manual')}).</li>
          <li><strong>Opsional</strong>: snippet rule untuk <code>AGENTS.md</code>/<code>CLAUDE.md</code> (agent otomatis memakai <code>get_failure_summary</code> saat tes gagal dan menyimpan dugaan penyebabnya) dan workflow GitHub Actions.</li>
        </ul>
        <p>Agent lalu memverifikasi koneksi dengan <code>list_projects</code> dan <code>get_storage_stats</code>, dan melaporkan hasilnya tanpa menampilkan API key lengkap. Setelah itu, minta agent menjalankan satu tes. Agent memberi tautan rekamannya, dan folder repo Anda muncul di sidebar.</p>
        <h3>Contoh perintah untuk agent</h3>
        <ul className="doc-prompts">
          {AGENT_PROMPTS.map(p => <li key={p}><Icon name="sparkles" size={14} /><span>{p.replace('<URL>', origin)}</span></li>)}
        </ul>
        <h3>Versi kit &amp; cara memperbarui</h3>
        <p>Bila wrapper mencetak <code>Replay: kit agen Anda sudah usang …</code>, minta agent “perbarui kit Replay”. Unggahan tetap berjalan dengan kit lama. Kit yang Anda ekstrak sendiri diperbarui dengan menjalankan lagi perintah unduh di {to('guide-manual')}. Di CI yang mengunduh kit setiap job, kit selalu terbaru.</p>
        <Faq q="Memperbarui skill agent secara manual">
          <p>Ganti <code>&lt;skill-dir&gt;</code> dengan folder skill agent Anda, mis. <code>~/.agents/skills/replay</code>. Salin seluruh isinya, bukan satu script saja, dan jangan hapus folder lama: <code>recordings/</code> di dalamnya berisi rekaman lokal.</p>
          {code('bash', `curl -fsSL "${origin}/replay-agent-kit.zip" -o /tmp/replay-agent-kit.zip
rm -rf /tmp/replay-agent-kit && unzip -oq /tmp/replay-agent-kit.zip -d /tmp/replay-agent-kit
cp -R /tmp/replay-agent-kit/skills/replay/. "<skill-dir>/"
[ -d "<skill-dir>-mobile" ] && cp -R /tmp/replay-agent-kit/skills/replay-mobile/. "<skill-dir>-mobile/"
[ -d "<skill-dir>-desktop" ] && cp -R /tmp/replay-agent-kit/skills/replay-desktop/. "<skill-dir>-desktop/"
rm -rf /tmp/replay-agent-kit /tmp/replay-agent-kit.zip`)}
          {code('powershell', `curl.exe -fsSL "${origin}/replay-agent-kit.zip" -o "$env:TEMP\\replay-agent-kit.zip"
Remove-Item "$env:TEMP\\replay-agent-kit" -Recurse -Force -ErrorAction SilentlyContinue
Expand-Archive "$env:TEMP\\replay-agent-kit.zip" "$env:TEMP\\replay-agent-kit"
Copy-Item "$env:TEMP\\replay-agent-kit\\skills\\replay\\*" "<skill-dir>" -Recurse -Force
if (Test-Path "<skill-dir>-mobile") { Copy-Item "$env:TEMP\\replay-agent-kit\\skills\\replay-mobile\\*" "<skill-dir>-mobile" -Recurse -Force }
if (Test-Path "<skill-dir>-desktop") { Copy-Item "$env:TEMP\\replay-agent-kit\\skills\\replay-desktop\\*" "<skill-dir>-desktop" -Recurse -Force }
Remove-Item "$env:TEMP\\replay-agent-kit", "$env:TEMP\\replay-agent-kit.zip" -Recurse -Force`)}
          <p>Versi kit terpasang ada di <code>VERSION</code>; versi terbaru dijawab oleh <code>GET /api/replay/kit-version</code> tanpa login.</p>
        </Faq>
      </section>

      <section id="guide-manual">
        <SectionTitle id="guide-manual">Menjalankan Playwright secara manual</SectionTitle>
        <p>Tanpa AI agent, dari terminal di root repo Anda. Butuh Node.js 20+, Python 3.9+, dan proyek Playwright, di macOS, Linux, atau Windows.</p>
        <h3>Langkah 1: unduh kit</h3>
        <p>Belum punya kit? Unduh dan ekstrak ke proyek Anda, lalu tambahkan <code>.replay-kit/</code> ke <code>.gitignore</code>:</p>
        {code('bash', `curl -fsSL "${origin}/replay-agent-kit.zip" -o kit.zip && unzip -oq kit.zip -d .replay-kit && rm kit.zip`)}
        <p>Di Windows (PowerShell):</p>
        {code('powershell', `curl.exe -fsSL "${origin}/replay-agent-kit.zip" -o kit.zip
Expand-Archive kit.zip .replay-kit -Force
Remove-Item kit.zip`)}
        <p>Semua perintah di halaman ini memakai folder <code>{KIT}</code>. Bila kit dipasang oleh agent, ganti dengan folder skill-nya, mis. <code>~/.agents/skills/replay</code>.</p>
        <h3>Langkah 2: siapkan config Playwright</h3>
        <p>Agar video &amp; trace terekam juga saat tes <strong>berhasil</strong>, atur <code>playwright.config.*</code> proyek Anda:</p>
        {code('playwright.config.ts', `expect: { timeout: 10_000 },
use: {
  actionTimeout: 10_000,      // klik/isi gagal setelah 10 detik
  navigationTimeout: 20_000,
  viewport: { width: 1280, height: 720 },
  // ukuran video = viewport; tanpa ini Playwright mengecilkan video agar muat 800x800 (blur)
  video: process.env.REPLAY_RECORD
    ? { mode: 'on', size: { width: 1280, height: 720 } }
    : 'retain-on-failure',
  trace: process.env.REPLAY_RECORD ? 'on' : 'on-first-retry',
}`)}
        <Callout tone="primary" icon="lightbulb"><code>actionTimeout</code> membuat tes yang gagal langsung berhenti di langkah bermasalah, bukan menunggu sampai seluruh timeout tes habis (video jadi tidak berisi menit-menit layar diam).</Callout>
        <h3>Langkah 3: jalankan</h3>
        {code('bash', `export REPLAY_URL="${origin}"
export REPLAY_API_KEY="rk_…"

node ${KIT}/scripts/run_playwright_replay.mjs \\
  --title "Uji checkout" \\
  --project-root "$PWD" \\
  -- tests/checkout.spec.ts --project=chromium`)}
        <p>Di Windows (PowerShell):</p>
        {code('powershell', `$env:REPLAY_URL = "${origin}"
$env:REPLAY_API_KEY = "rk_…"

node ${KIT}/scripts/run_playwright_replay.mjs --title "Uji checkout" --project-root . -- tests/checkout.spec.ts --project=chromium`)}
        <p>Hapus <code>--project=chromium</code> bila config Anda tidak punya project bernama itu. Wrapper mengimpor katalog skenario, menjalankan tes sambil merekam, lalu mengunggah hasilnya.</p>
        <h3>Langkah 4: periksa hasilnya</h3>
        <ul className="doc-list">
          <li><code>Replay: terunggah -&gt; &lt;tautan&gt;</code>: berhasil. Buka tautannya. Salinan lokal dihapus setelah server terbukti menyimpannya lengkap.</li>
          <li><code>Replay: disimpan -&gt; &lt;folder&gt;</code>: <code>REPLAY_URL</code> atau <code>REPLAY_API_KEY</code> belum terbaca, jadi hasilnya hanya ada di <code>recordings/</code> dalam folder kit.</li>
        </ul>
        <p>Sudah punya <code>report.json</code>? Unggah langsung (di Windows, ganti <code>python3</code> dengan <code>python</code> atau <code>py -3</code>, juga pada perintah lain di halaman ini):</p>
        {code('bash', `python3 ${KIT}/scripts/collect.py /path/ke/report.json /path/ke/repo "Judul pengujian"`)}
        <h3>Opsi wrapper</h3>
        <DocTable label="Opsi wrapper" head={['Opsi', 'Fungsi']} rows={RUNNER_FLAGS.map(([f, d]) => [<code key="f">{f}</code>, d])} />
        <p>Wrapper hanya menambahkan <code>--trace=on</code>, <code>--reporter=json</code>, dan <code>--output</code> bila Anda tidak memberikannya sendiri. Jangan ganti reporter ke selain <code>json</code>: tanpa report JSON tidak ada yang bisa diunggah. Kode keluar wrapper sama dengan kode keluar Playwright, jadi CI tetap merah saat tes gagal.</p>
        <h3>Environment</h3>
        <DocTable label="Environment variable" head={['Variabel', 'Isi']} rows={ENV_VARS.map(([v, d]) => [<code key="v">{v}</code>, d])} />
        <h3>Tips menulis tes</h3>
        <ul className="doc-list">
          <li>Bungkus tiap tahap dengan <code className="doc-wrap">await test.step('Login sebagai admin', async () =&gt; {'{ … }'})</code>. Judul step menjadi nama langkah di daftar <strong>Langkah</strong>, judul bagian di <strong>Panduan bergambar</strong>, dan langkah rencana di katalog skenario. Tanpa step, Replay menebak langkah dari aksi browser (<code>goto</code>/<code>click</code>/<code>fill</code>/<code>expect</code>) dengan nama yang kurang deskriptif.</li>
          <li>Panduan bergambar hanya terbentuk bila trace aktif (otomatis lewat wrapper).</li>
          <li>Rahasia disensor sebelum diunggah: field dan query param bernama <code>password</code>, <code>authorization</code>, <code>token</code>, <code>cookie</code>, <code>secret</code>, <code>api_key</code>, atau <code>session</code> menjadi <code>[disembunyikan]</code>, begitu juga teks <code>Bearer …</code>. Nilai yang diketik ke kolom rahasia (kata sandi, OTP, PIN, CVV, token, API key, …) tampil sebagai <code>••••</code> di Panduan bergambar dan ikut disensor di teks lain.</li>
        </ul>
        <Callout tone="bad" icon="alert">Video dan gambar merekam layar apa adanya. Jalankan di environment staging dengan data dummy, jangan di production.</Callout>
      </section>

      <section id="guide-results">
        <SectionTitle id="guide-results">Membaca hasil</SectionTitle>
        <h3>Halaman rekaman</h3>
        <p>Di atas pemutar ada dua tampilan: <strong>Video</strong> dan <strong>Panduan</strong> (langkah bergambar).</p>
        <DocTable label="Bagian halaman rekaman" head={['Bagian', 'Isi']} rows={[
          ['Video', <>Pemutar dengan satu timeline untuk langkah, request, dan error. Klik atau geser untuk pindah waktu.</>],
          ['Langkah', <>Daftar langkah tes dengan waktu dan penanda <em>Error</em>. Klik untuk melompat ke momen itu di video. Ikon balon membuka <strong>diskusi</strong>: pemilik menulis catatan, dan semua yang punya akses (dengan login) bisa membalas serta menyebut orang dengan <code>@</code>. Balasan tidak tampil di tautan publik.</>],
          ['Network', <>Hanya untuk web dan Electron. Request XHR/fetch dengan metode, path, dan status (4xx/5xx ditandai merah). Ikon mata membuka detail <em>Request payload</em> dan <em>Response body</em>.</>],
          ['Console', <>Hanya untuk web dan Electron. Log console browser; angka di tab menjadi merah bila ada error. Tombol <strong>Error</strong> menyaring hanya yang bermasalah, dan kolom cari tersedia di kedua tab.</>],
          ['Panduan', <>Langkah bergambar ala tutorial dengan sorotan elemen yang diklik, dikelompokkan per <code>test.step</code>. Tiap langkah punya <strong>Lihat di video</strong>; pemilik bisa menulis deskripsi. <strong>Ekspor</strong>: unduh sebagai skill <code>SKILL.md</code>, salin HTML/Markdown, atau simpan PDF.</>],
          ['Dugaan AI', <>Hanya di rekaman gagal: dugaan penyebab dari AI agent Anda, bisa keliru. Klik <strong>Bukti</strong> untuk melompat ke langkah, request, atau log-nya. Agent menawarkannya setelah mengunggah tes yang gagal. Belum ada? Pemilik bisa menekan <strong>Salin prompt analisis</strong> dan menempelkannya ke agent yang tersambung ke MCP Replay. Tidak tampil di tautan publik.</>],
          ['Riwayat', <>Tombol di kanan atas: berapa kali skenario ini dites, hasil tiap percobaan, dan kapan.</>],
          ['Daftar putar', <>Rekaman lain dari batch atau Skema yang sama, untuk diputar berurutan.</>],
        ]} />
        <h3>Kontrol video</h3>
        <ul className="doc-list">
          <li>Arahkan kursor ke timeline untuk melihat nama langkah, request, atau error di titik itu. Titik berwarna dengan angka menyembunyikan atau menampilkan penandanya.</li>
          <li><strong>Sorotan</strong> memberi kotak di elemen yang sedang diklik, bila rekaman punya Panduan bergambar.</li>
          <li>Pintasan keyboard: <kbd>Spasi</kbd> putar/jeda, <kbd>←</kbd> <kbd>→</kbd> langkah sebelumnya/berikutnya, <kbd>,</kbd> <kbd>.</kbd> frame, <kbd>&lt;</kbd> <kbd>&gt;</kbd> kecepatan, <kbd>F</kbd> layar penuh, <kbd>H</kbd> sorotan.</li>
        </ul>
        <h3>Daftar putar</h3>
        <ul className="doc-list">
          <li>Muncul bila rekaman dibuka dari tab <strong>Batch</strong> (urut waktu jalan) atau <strong>Skema</strong> (urut tabel Skema). Letaknya di atas Network/Console; di ponsel di bawah video; di layar penuh lewat tombol <strong>Daftar putar</strong>.</li>
          <li><strong>Putar otomatis</strong> (bawaan aktif) membuka rekaman berikutnya saat video selesai, <strong>Ulangi</strong> kembali ke awal, dan <strong>Hanya gagal</strong> memutar yang gagal saja.</li>
          <li>Skenario yang <em>Belum dijalankan</em> tampil abu-abu dan dilewati.</li>
        </ul>
        <h3>Tab folder: Skema | Rekaman | Batch | Tren</h3>
        <p>Tab yang terbuka ikut tersimpan di alamat halaman. Muat ulang tetap di tab yang sama, dan alamatnya bisa dikirim ke orang yang punya akses ke folder itu.</p>
        <ul className="doc-list">
          <li><strong>Skema</strong> (terbuka pertama): kartu <em>Tingkat keberhasilan</em>, <em>Total pengecekan</em>, <em>Berhasil</em>, <em>Gagal</em>, dan <em>Belum dijalankan</em>. Klik kartu status untuk menyaring tabel, klik lagi untuk melepas. Kolom <em>Cari skenario</em> mencari ID, nama, atau file. Buka baris untuk melihat <em>Langkah</em>, <em>Ekspektasi</em>, <em>Bukti</em> kegagalan, dan pratinjau video. Tombol <strong>Log</strong> membuka Riwayat; <strong>Buka replay</strong> membuka rekamannya.</li>
          <li><strong>Rekaman</strong>: semua rekaman folder dengan filter, pencarian, dan urutan. Yang gagal tampil lebih dulu, lalu yang terbaru. Arahkan kursor ke kartu sebentar untuk memutar pratinjau videonya.</li>
          <li><strong>Batch</strong>: satu baris per kali menjalankan tes, berisi waktu mulai dan selesai, jumlah Berhasil/Gagal, dan tingkat keberhasilan. Buka baris untuk daftar skenario yang dijalankan, atau klik <strong>Putar semua</strong> untuk memutar seluruh rekaman batch berurutan dari yang pertama. Rekaman tanpa info batch dikumpulkan di <em>Tanpa batch</em>.</li>
          <li><strong>Tren</strong>: tingkat keberhasilan per minggu selama 12 minggu terakhir, tes yang paling sering gagal, dan tes yang makin lambat. Klik tes yang gagal untuk membuka rekaman gagal terbarunya.</li>
        </ul>
        <h3>Arti status di Skema</h3>
        <DocTable label="Status skenario" head={['Status', 'Artinya']} rows={[
          [<span key="ok" className="ui-badge ui-badge-ok">Berhasil</span>, <>Percobaan terbaru lulus dan tidak ada yang gagal di {FLAKY_WINDOW} percobaan terakhir.</>],
          [<span key="bad" className="ui-badge ui-badge-bad">Gagal</span>, <>Percobaan terbaru gagal, <strong>atau</strong> flaky: terbaru lulus tetapi ada yang gagal di {FLAKY_WINDOW} percobaan terakhir (yang dilewati tidak dihitung).</>],
          [<span key="muted" className="ui-badge ui-badge-muted">Belum dijalankan</span>, <>Dilewati (<code>test.skip</code>) atau ada di katalog tapi belum pernah dijalankan. Tidak dihitung di tingkat keberhasilan.</>],
        ]} />
        <p><strong>Ekspor</strong> (tombol di tab Skema) mengunduh laporan dalam format <strong>PDF</strong>, <strong>Excel</strong> (.xlsx), <strong>CSV</strong>, atau <strong>Markdown</strong>, lengkap dengan skenario yang belum dijalankan. Di file ekspor, tes flaky ditulis terpisah sebagai <strong>Tidak stabil</strong>.</p>
        <h3>Ulangi tes yang gagal</h3>
        <p>Untuk tes web dan Electron, tombol <strong>Salin perintah: ulang yang gagal</strong> di tab Skema dan di tiap Batch menyalin perintah Playwright yang hanya menjalankan tes yang gagal. Untuk satu rekaman, pakai menu ⋯ → <strong>Salin perintah jalankan</strong>. Tempel di terminal proyek atau berikan ke AI agent.</p>
        <Callout tone="primary" icon="lightbulb">Perintah itu menjalankan Playwright biasa, jadi hasilnya <strong>tidak direkam</strong>. Agar terekam, pindahkan semua teks setelah <code>npx playwright test</code> ke belakang <code>--</code> pada perintah wrapper di {to('guide-manual')}, atau minta agent menjalankannya lewat Replay.</Callout>
        {timebox && <>
          <h3>Buat tugas di Timebox</h3>
          <p>Pada rekaman yang gagal, klik <strong>Buat tugas Timebox</strong>. Judul, langkah, error, dan tautan rekaman sudah terisi dan bisa diubah. Anda juga bisa memilih proyek, siapa yang ditugaskan, tenggat, dan poin (perkiraan jam). Kalau orang yang Anda pilih belum bisa membuka rekamannya, dialog itu memberi tahu dan pemilik folder bisa langsung membagikan folder atau rekaman itu saja. Hubungkan akun Timebox Anda sekali saja, dari dialog itu atau dari Pengaturan. Bisa lewat halaman izin Timebox, atau dengan <strong>Pakai API key</strong> yang Anda buat di Timebox (Settings → API keys, akses create dan read). Tanpa menghubungkan akun, pakai <strong>Salin untuk Timebox</strong> lalu tempel sendiri.</p>
          <p>Setelah Timebox terhubung, menu ⋯ di folder Anda punya <strong>Proyek Timebox</strong>: proyek yang langsung terpilih untuk tiap tugas dari folder itu, juga bagi orang yang Anda beri akses.</p>
        </>}
        <h3>Mengelola rekaman</h3>
        <p>Pemilik folder mengelola rekaman lewat menu ⋯:</p>
        <ul className="doc-list">
          <li><strong>Ubah nama</strong> dan <strong>Pindahkan ke folder</strong>.</li>
          <li><strong>Arsipkan</strong> menyembunyikan rekaman tanpa menghapusnya. Buka lewat ikon <strong>Arsip</strong> di kanan atas <strong>Semua rekaman</strong>, lalu pilih <strong>Keluarkan dari arsip</strong> untuk mengembalikannya.</li>
          <li><strong>Hapus rekaman</strong> memindahkannya ke <strong>Tempat sampah</strong>, yang dibuka lewat ikon di sebelah Arsip. Di sana rekaman bisa <strong>dipulihkan</strong> atau <strong>dihapus permanen</strong>, satu per satu atau semuanya sekaligus. Tautan publiknya langsung mati. Setelah 30 hari di Tempat sampah, rekaman dihapus permanen.</li>
          <li><strong>Hapus otomatis</strong>: menu ⋯ di folder Anda → <strong>Hapus otomatis</strong> memindahkan rekaman yang lebih lama dari batas pilihan Anda (30–365 hari) ke Tempat sampah. Rekaman di Arsip tidak ikut.</li>
        </ul>
      </section>

      <section id="guide-share">
        <SectionTitle id="guide-share">Berbagi &amp; hak akses</SectionTitle>
        <h3>Bagikan satu rekaman</h3>
        <p>Menu rekaman → <strong>Bagikan</strong>. Undang pengguna lewat email (baca-saja), atau buat tautan publik (pilihan <strong>Public link</strong>) dengan masa berlaku 1 hari, 7 hari, 30 hari, atau tanpa kedaluwarsa. Tautan baru menggantikan tautan publik sebelumnya; pilih <em>Tanpa tautan publik</em> untuk mematikannya.</p>
        <h3>Bagikan folder ke pengguna</h3>
        <p>Buka folder → <strong>Bagikan</strong> → isi email di <em>Bagikan ke pengguna (Private)</em>. Penerima mendapat akses baca-saja ke seluruh rekaman dan laporan folder.</p>
        <ul className="doc-list">
          <li><strong>Email belum terdaftar</strong> menerima email undangan registrasi. Setelah mendaftar, folder langsung muncul di akunnya, tidak perlu dibagikan ulang.</li>
          <li>Selama belum mendaftar, penerima berlabel <span className="ui-badge ui-badge-warn">Menunggu registrasi</span> dengan tombol <strong>Kirim ulang</strong> dan <strong>Batalkan</strong>. Penerima aktif bisa di-<strong>Cabut</strong>.</li>
          <li>Pemilik non-admin hanya bisa mengundang email baru bila mode pendaftaran <strong>Public</strong> dan email lolos allowlist domain (bila ada). Pada mode <strong>Private</strong>, minta admin mengundangnya. Undangan butuh layanan email yang sudah dikonfigurasi.</li>
        </ul>
        <h3>Tautan publik folder</h3>
        <p>Di dialog <strong>Bagikan</strong> folder, bagian <strong>Akses publik</strong> → pilih masa berlaku → <strong>Jadikan publik</strong>. Siapa pun dengan tautan bisa melihat folder tanpa login: tab Rekaman, Skema (dengan ekspor), dan Batch, serta membuka tiap rekaman. Satu folder punya satu tautan; <strong>Buat tautan baru</strong> mematikan yang lama, dan <strong>Jadikan privat</strong> mencabutnya.</p>
        <h3>Email saat ada tes gagal</h3>
        <p>Di sidebar, menu ⋯ folder → <strong>Notifikasi email</strong>: nyalakan, lalu tambahkan penerima. Klik kolomnya untuk mencari dari orang yang sudah punya akses dan email yang pernah Anda pakai di folder lain. Tiap batch yang punya tes gagal menghasilkan satu email, sekitar 10–15 menit setelah rekaman terakhirnya masuk; penerima di luar Replay mendapat tautan publik folder selama tautan itu aktif.</p>
        <h3>Siapa melihat apa</h3>
        <DocTable label="Hak akses" head={['Peran', 'Rekaman', 'Skema + katalog', 'Batch', 'Daftar putar', 'Kelola & import']} rows={ACCESS} />
        <p><em>Lengkap</em> berarti semua skenario folder, termasuk yang <strong>Belum dijalankan</strong> dari katalog. <em>Daftar putar</em> (Batch/Skema di halaman rekaman) hanya untuk akses tingkat folder, jadi penerima rekaman tidak pernah melihat rekaman lain di batch atau folder itu. Admin melihat folder semua pengguna. Riwayat penerima rekaman hanya berisi percobaan yang dibagikan kepadanya.</p>
        <Callout tone="warn" icon="shield">Tautan publik bisa diteruskan ke siapa saja. Pakai masa berlaku sesingkat mungkin dan hanya untuk rekaman dari data dummy.</Callout>
      </section>

      <section id="guide-mobile">
        <SectionTitle id="guide-mobile">Aplikasi mobile (Android)</SectionTitle>
        <p>Tes Appium untuk aplikasi Android (native, Flutter, React Native/Expo) direkam lewat <code>run_appium_replay.mjs</code> di kit yang sama. Hasilnya sama dengan web: video layar HP, langkah, Skema, dan Panduan bergambar.</p>
        <p>Yang dibutuhkan: Node.js 22.23.4+, 24.22.1+, atau 26.12.1+, Python 3.9+, <strong>ffmpeg</strong>, Android SDK, emulator atau HP Android, serta Appium 4 dan driver UiAutomator2 di folder tes Anda:</p>
        {code('bash', `npm i -D appium@4 appium-uiautomator2-driver webdriverio`)}
        <h3>Pilih perangkat</h3>
        <DocTable label="Perbandingan perangkat mobile" head={['Perangkat', 'Kelebihan', 'Kekurangan']} rows={MOBILE_DEVICES} />
        <p>Untuk mulai, pakai <strong>HP kabel</strong> bila punya HP Android, atau <strong>emulator</strong> bila tes mengosongkan data aplikasi. Agent menanyakannya setiap kali akan menguji; minta “simpan pilihan ini” bila tidak mau ditanya lagi untuk proyek tersebut.</p>
        <h3>Siapkan emulator</h3>
        <p>Cukup sekali. Butuh Android command-line tools dan Java 17. Untuk komputer Intel/AMD, ganti <code>arm64-v8a</code> dengan <code>x86_64</code>.</p>
        {code('bash', `sdkmanager "platform-tools" "emulator" "system-images;android-35;google_apis;arm64-v8a"
avdmanager create avd -n replay -k "system-images;android-35;google_apis;arm64-v8a" -d pixel_7`)}
        <p>Emulator tidak perlu dibuka dulu. Runner menyalakannya sendiri, dan emulator itu tidak boleh sedang terbuka.</p>
        <h3>Siapkan HP</h3>
        <p>Aktifkan <strong>Opsi pengembang</strong> dulu: buka Setelan → Tentang ponsel, lalu ketuk <strong>Nomor build</strong> 7 kali (di Xiaomi: <strong>Versi OS</strong> atau <strong>Versi MIUI</strong>).</p>
        <p><strong>Lewat kabel:</strong></p>
        <ol className="doc-list">
          <li>Di Opsi pengembang, nyalakan <strong>USB debugging</strong>.</li>
          <li>Sambungkan HP dengan kabel data, bukan kabel yang hanya mengisi daya.</li>
          <li>Buka kunci HP dan setujui permintaan yang muncul di layarnya.</li>
        </ol>
        <p><strong>Lewat Wi-Fi</strong> (Android 11 ke atas, HP dan komputer di Wi-Fi yang sama):</p>
        <ol className="doc-list">
          <li>Di Opsi pengembang, nyalakan dan buka <strong>Wireless debugging</strong>.</li>
          <li>Pilih <strong>Pair device with pairing code</strong>, lalu jalankan <code>adb pair</code> dengan alamat dan kode yang tampil. Bila memakai Android Studio, Anda juga bisa memindai QR dari Device Manager → <strong>Pair Devices Using Wi-Fi</strong>.</li>
          <li>Kembali ke halaman utama Wireless debugging, lalu jalankan <code>adb connect</code> dengan alamat di sana. Port-nya berbeda dari port pairing.</li>
        </ol>
        {code('bash', `adb pair 192.168.1.20:37123 123456   # alamat dan kode di jendela kode pairing
adb connect 192.168.1.20:41555       # alamat di halaman utama Wireless debugging`)}
        <p><strong>Xiaomi, Redmi, dan POCO</strong> (kabel maupun Wi-Fi): nyalakan juga <strong>Instal via USB</strong> dan <strong>USB debugging (Setelan keamanan)</strong>.</p>
        <p>Periksa hasilnya. Perangkat yang siap akan tampil di daftar:</p>
        {code('bash', `node ${KIT}/scripts/run_appium_replay.mjs --devices --project-root "$PWD"`)}
        <Callout tone="warn" icon="lock">Tes di HP berjalan di data asli. Bila tes memasang ulang atau mengosongkan aplikasi, pakai versi uji dengan <code>applicationId</code> lain supaya data di aplikasi asli tidak hilang. Nyalakan juga Jangan Ganggu agar notifikasi pribadi tidak ikut terekam.</Callout>
        <h3>Jalankan dan rekam</h3>
        {code('bash', `export REPLAY_URL="${origin}"
export REPLAY_API_KEY="rk_…"

node ${KIT}/scripts/run_appium_replay.mjs \\
  --title "Uji catat proyek" \\
  --project-root "$PWD" \\
  --device usb \\
  -- npm test`)}
        <DocTable label="Opsi runner mobile" head={['Opsi', 'Fungsi']} rows={MOBILE_FLAGS.map(([f, d]) => [<code key="f">{f}</code>, d])} />
        <h3>Menghubungkan tes</h3>
        <p>Sambungkan klien Appium ke alamat di <code>APPIUM_URL</code>, lalu laporkan judul, langkah, dan hasil tes. Cukup sekali di helper tes:</p>
        {code('javascript', `// perintah replay: hanya dikenal saat direkam (REPLAY_RECORD=1)
const lapor = (perintah, isi) => process.env.REPLAY_RECORD === '1' ? driver.execute('replay: ' + perintah, isi) : null;
await lapor('start', { title: 'Mencatat proyek baru', file: 'proyek.test.mjs' });
await lapor('step', { title: 'Isi data proyek' });
await lapor('expect', { text: "Teks 'Rumah Budi' terlihat" });
await lapor('end', { status: 'passed' }); // atau { status: 'failed', error: e.message }
await driver.deleteSession(); // di finally, setelah end`)}
        <p>Tanpa perintah itu, satu sesi Appium menjadi satu rekaman dan langkahnya diambil dari ketukan serta ketikan saja.</p>
        <ul className="doc-list">
          <li>Kolom rahasia (kata sandi, PIN, OTP, token, …) ditutup kotak abu-abu di video dan gambar. Yang ditutup hanya kolom yang diisi tes lewat <code>setValue</code>, <code>addValue</code>, atau <code>mobile: type</code>. Ketikan lewat <code>driver.keys</code>, tombol angka, dan rahasia yang tampil sebagai teks biasa tetap terlihat, jadi pakai data dummy.</li>
          <li>Sudah diuji di emulator dan HP Android; iOS belum diuji.</li>
          <li>Request network tidak terekam, dan katalog skenario tidak dibuat otomatis.</li>
          <li>Pada tes lebih dari 3 menit, posisi langkah di video hanya perkiraan.</li>
        </ul>
      </section>

      <section id="guide-desktop">
        <SectionTitle id="guide-desktop">Aplikasi desktop</SectionTitle>
        <p>Cara merekam tergantung pada jenis aplikasinya. Aplikasi macOS asli hanya bisa dites di Mac, dan aplikasi Windows asli hanya di Windows.</p>
        <DocTable label="Jenis aplikasi desktop" head={['Jenis', 'Alat', 'Status']} rows={[
          [<strong key="e">Electron</strong>, <>Playwright</>, <>Sudah diuji di macOS dan Windows. Linux belum diuji.</>],
          [<strong key="n">macOS asli</strong>, <>Appium + driver Mac2</>, <>Sudah diuji di macOS 15 (Apple silicon).</>],
          [<strong key="w">Windows asli</strong>, <>Appium + driver NovaWindows</>, <>Sudah diuji di Windows 10 (WinForms, WPF, Win32). Aplikasi Microsoft Store belum diuji.</>],
        ]} />
        <h3>Electron</h3>
        <p>Tes yang memakai <code>_electron.launch()</code> tidak perlu diubah. Siapkan Playwright 1.64 ke atas dan Chromium-nya, lalu jalankan dengan wrapper yang sama seperti tes web:</p>
        {code('bash', `npm i -D @playwright/test
npx playwright install chromium

node ${KIT}/scripts/run_playwright_replay.mjs \\
  --title "Uji aplikasi kasir" \\
  --project-root "$PWD" \\
  -- tests/kasir.spec.js`)}
        <ul className="doc-list">
          <li>Yang direkam hanya isi jendela aplikasi, bukan layar komputer. Menu aplikasi dan dialog milik sistem operasi tidak ikut.</li>
          <li>Kolom rahasia diblur sebelum rekaman mulai, sama seperti tes web.</li>
          <li>Bila aplikasi membuka beberapa jendela, video menampilkan jendela yang paling banyak dipakai tes. Langkah di jendela lain tetap ada di Panduan bergambar.</li>
          <li>Hapus <code>recordVideo</code> dari <code>electron.launch()</code> bila ada, karena video itu tidak menutup kolom rahasia sejak awal.</li>
        </ul>
        <h3>macOS asli</h3>
        <p>Yang dibutuhkan: macOS 14 ke atas, Node.js 22.23.4+, 24.22.1+, atau 26.12.1+, Xcode lengkap, ffmpeg, Appium 4, dan driver Mac2 di folder tes, serta izin <strong>Aksesibilitas</strong> dan <strong>Rekaman Layar</strong> di Pengaturan Sistem.</p>
        {code('bash', `npm i -D appium@4 appium-mac2-driver webdriverio

node ${KIT}/scripts/run_appium_replay.mjs \\
  --mac --allow-screen \\
  --title "Uji aplikasi kas" \\
  --project-root "$PWD" \\
  -- npm test`)}
        <p><code>--allow-screen</code> berarti Anda setuju layar Mac direkam selama tes. Yang direkam hanya jendela aplikasi yang dites; notifikasi dan aplikasi lain tidak ikut. Jangan memakai Mac selama tes, karena tes menggerakkan mouse dan mengetik sendiri.</p>
        <p>Isi kapabilitas <code>appium:bundleId</code>, dan hubungkan tes dengan perintah <code>replay: …</code> yang sama seperti di {to('guide-mobile')}. Request network tidak terekam.</p>
        <h3>Windows asli</h3>
        <p>Yang dibutuhkan: Windows 10 ke atas, Node.js 22.23.4+, 24.22.1+, atau 26.12.1+, ffmpeg, Appium 3, dan driver NovaWindows di folder tes. Jalankan dari PowerShell di desktop yang sedang masuk, bukan lewat SSH:</p>
        {code('powershell', `npm i -D appium@3 appium-novawindows-driver webdriverio

node ${KIT}/scripts/run_appium_replay.mjs --windows --allow-screen \`
  --title "Uji aplikasi kas" --project-root "$PWD" -- npm test`)}
        <p>Arti <code>--allow-screen</code> sama seperti di Mac: hanya jendela aplikasi yang dites yang direkam, dan PC tidak bisa dipakai selama tes. Isi kapabilitas <code>appium:app</code> dengan path lengkap file <code>.exe</code>.</p>
        <p>Video menampilkan semua jendela aplikasi, termasuk dialog dan jendela kedua. Bila aplikasi memakai jendela masuk yang terpisah, panggil <code>driver.switchToWindow(&apos;judul jendela&apos;)</code> setelah masuk.</p>
      </section>

      <section id="guide-import">
        <SectionTitle id="guide-import">Import skenario</SectionTitle>
        <p>Rekaman hanya mencatat tes yang dijalankan. Import skenario mengunggah <strong>daftar semua tes</strong> di repo ke folder, tanpa menjalankannya. Tab <strong>Skema</strong> lalu menampilkan cakupan lengkap (<strong>Berhasil</strong>, <strong>Gagal</strong>, dan <strong>Belum dijalankan</strong>), sehingga klien yang menerima folder tahu apa yang sudah dites dan apa yang belum.</p>
        <h3>Otomatis di wrapper</h3>
        <p>Sebelum tes berjalan, wrapper memanggil <code className="doc-wrap">playwright test --list --reporter=json</code> untuk <strong>semua</strong> tes (filter seperti file spec atau <code>--grep</code> diabaikan; hanya <code>-c/--config</code> dan <code>--project</code> yang ikut). Daftar itu diimpor ke folder yang sama dengan rekaman. Gagal mengambil daftar atau mengimpor hanya memberi peringatan; tes tetap dijalankan. Matikan dengan <code>--no-import</code>.</p>
        <h3>Manual</h3>
        {code('bash', `# ambil daftar tes sendiri lalu impor (cwd = root repo)
python3 ${KIT}/scripts/import_scenarios.py --run /abs/path/ke/repo \\
  [--runner "pnpm exec playwright"] [-c playwright.config.ts] [--project chromium] [--merge]

# dari file hasil: npx playwright test --list --reporter=json > list.json
python3 ${KIT}/scripts/import_scenarios.py list.json /abs/path/ke/repo [--merge]`)}
        <p>Lewat MCP: tool <code>import_scenarios</code> dengan <code>projectName</code> + <code>projectPath</code> (sama dengan unggahan rekaman) atau <code>projectId</code>, <code className="doc-wrap">scenarios: [{'{ title, file?, line?, langkah?, tags? }'}]</code>, dan <code>mode</code>. Judul harus persis format rekaman: <code>file › describe › nama tes</code>.</p>
        <h3>Import dari file .ts lewat halaman Replay</h3>
        <p>Tanpa kit atau API key: buka folder → tab <strong>Skema</strong> → <strong>Import skenario</strong>, lalu pilih satu atau beberapa file tes (<code>.ts</code>/<code>.js</code>) atau folder tesnya. Daftar skenario dan langkah <code>test.step</code> dipratinjau dulu sebelum disimpan. File dibaca di browser; tesnya tidak dijalankan dan kodenya tidak diunggah.</p>
        <ul className="doc-list">
          <li>Bila file ada di subfolder, pilih folder tes (<code>testDir</code>) atau root repo, supaya judulnya sama dengan judul rekaman.</li>
          <li>Judul dari konstanta atau perulangan atas daftar tetap ikut terbaca. Judul yang baru diketahui saat tes berjalan dilewati dan disebutkan barisnya; untuk itu pakai kit.</li>
          <li>Hasilnya masuk ke katalog yang sama dengan import dari kit. Saat runner kit dijalankan, katalog kembali mengikuti isi repo.</li>
        </ul>
        <h3>Replace vs merge</h3>
        <DocTable label="Mode import" head={['Mode', 'Perilaku']} rows={[
          [<code key="r">replace</code>, <>Bawaan. Katalog folder diganti seluruhnya: tes yang dihapus dari kode hilang dari katalog. Skenario yang punya rekaman tetap tampil dari rekamannya.</>],
          [<code key="m">merge</code>, <>Hanya menambah atau memperbarui skenario; yang lama tetap ada. Daftar kosong berarti tidak ada perubahan.</>],
        ]} />
        <h3>Pengaman</h3>
        <ul className="doc-list">
          <li>Hanya <strong>pemilik folder</strong> yang bisa mengimpor. Admin dan penerima akses mendapat 403.</li>
          <li>Daftar yang rusak tidak pernah menghapus katalog: script menolak hasil <code>--list</code> yang gagal (exit ≠ 0), berisi galat (mis. galat sintaks di spec), atau berisi 0 tes; server menolak <code>replace</code> dengan daftar kosong (400).</li>
          <li>Langkah rencana diambil dari judul <code>test.step('…')</code> literal di kode tes.</li>
          <li>Tanpa <code>REPLAY_URL</code>/<code>REPLAY_API_KEY</code>, daftarnya disimpan lokal ke <code>catalog.json</code>.</li>
        </ul>
      </section>

      <section id="guide-ci">
        <SectionTitle id="guide-ci">Otomatis dari CI/CD (tanpa AI agent)</SectionTitle>
        <p>Tambahkan dua <strong>GitHub Secrets</strong>, <code>REPLAY_URL</code> dan <code>REPLAY_API_KEY</code>, lalu simpan workflow ini sebagai <code>.github/workflows/replay-e2e.yml</code>:</p>
        {code('.github/workflows/replay-e2e.yml', `name: E2E with Replay
on:
  pull_request:
  push:
    branches: [main]

jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx playwright install --with-deps chromium

      - name: Unduh helper Replay
        run: |
          mkdir -p .replay-kit
          curl -fsSL "\${{ secrets.REPLAY_URL }}/replay-agent-kit.zip" -o /tmp/replay-agent-kit.zip
          unzip -oq /tmp/replay-agent-kit.zip -d .replay-kit

      - name: Jalankan tes Playwright & unggah ke Replay
        if: always()
        env:
          REPLAY_URL: \${{ secrets.REPLAY_URL }}
          REPLAY_API_KEY: \${{ secrets.REPLAY_API_KEY }}
        run: |
          node .replay-kit/skills/replay/scripts/run_playwright_replay.mjs \\
            --title "CI \${{ github.ref_name }} (\${{ github.sha }})" \\
            --project-root "\${{ github.workspace }}" \\
            -- tests/ --project=chromium`)}
        <ul className="doc-list">
          <li><code>if: always()</code> memastikan rekaman tetap terunggah saat tes gagal.</li>
          <li><strong>Satu batch per run CI</strong>: semua rekaman satu workflow run (termasuk shard matrix) memakai batch <code className="doc-wrap">gh-&lt;GITHUB_RUN_ID&gt;-&lt;GITHUB_RUN_ATTEMPT&gt;</code>; re-run menjadi batch baru. Label batch = isi <code>--title</code>.</li>
          <li><strong>Katalog ikut diimpor</strong> tiap run, jadi tab Skema menampilkan skenario yang belum dijalankan CI sebagai <em>Belum dijalankan</em>.</li>
          <li><code className="doc-wrap">--project-root "$&#123;&#123; github.workspace &#125;&#125;"</code> menjaga semua run masuk folder yang sama.</li>
        </ul>
        <p><strong>CI lain</strong> (GitLab, Jenkins, dll.): langkahnya sama. Setel <code>REPLAY_URL</code> dan <code>REPLAY_API_KEY</code> sebagai variabel rahasia, unduh dan ekstrak zip kit, lalu jalankan wrapper dengan <code>--project-root</code> berisi root repo.</p>
      </section>

      <section id="guide-api">
        <SectionTitle id="guide-api">MCP &amp; REST API</SectionTitle>
        <p>Kirim header <code>Authorization: Bearer rk_…</code> untuk REST API, atau daftarkan server MCP HTTP di <code>/mcp</code> secara manual:</p>
        {code('REST API & MCP', `# REST API
curl -H "Authorization: Bearer rk_…" ${origin}/api/replay/projects

# MCP client config
{
  "mcpServers": {
    "replay": {
      "url": "${origin}/mcp",
      "headers": { "Authorization": "Bearer rk_…" }
    }
  }
}`)}
        <h3>Referensi untuk developer</h3>
        <div className="doc-faqs">
        <Faq q="Daftar tool MCP">
        <DocTable label="Tool MCP" head={['Tool', 'Scope', 'Fungsi']} rows={MCP_TOOLS.map(([t, s, d]) => [<code key="t">{t}</code>, <code key="s">{s}</code>, d])} />
        </Faq>
        <Faq q="Endpoint REST utama">
        <DocTable label="Endpoint REST" head={['Endpoint', 'Scope', 'Fungsi']} rows={REST.map(([e, s, d]) => [<code key="e">{e}</code>, s === '—' ? '—' : <code key="s">{s}</code>, d])} />
        <p>Contoh import skenario lewat REST:</p>
        {code('bash', `curl -X POST ${origin}/api/replay/scenarios/import \\
  -H "Authorization: Bearer rk_…" -H "Content-Type: application/json" \\
  -d '{"projectName":"app","projectPath":"/abs/path/ke/app","mode":"merge",
       "scenarios":[{"title":"login.spec.ts › Masuk › email benar"}]}'`)}
          <p>Unggahan memakai URL PUT presigned dari <code>upload/init</code>: kirim <code>Content-Type</code> persis seperti <code>contentType</code> yang dikembalikan dan <strong>jangan</strong> kirim header <code>Authorization</code> ke URL itu. Detail unggah manual ada di <code>SKILL.md</code> bagian 2 di dalam kit.</p>
        </Faq>
        </div>
      </section>

      <section id="guide-faq">
        <SectionTitle id="guide-faq">Tips &amp; pemecahan masalah</SectionTitle>
        <div className="doc-faqs">
          <Faq q="Video terlihat blur atau kecil">
            <p>Isi <code>video.size</code> sama dengan <code>use.viewport</code> (mis. 1280×720). Tanpa <code>size</code>, Playwright mengecilkan video agar muat 800×800.</p>
          </Faq>
          <Faq q="Rekaman tidak punya video saat tes berhasil">
            <p>Config Anda kemungkinan masih <code>video: 'retain-on-failure'</code>. Pakai <code>mode: 'on'</code> saat <code>REPLAY_RECORD</code> aktif (lihat {to('guide-manual')}), dan jalankan lewat wrapper agar variabel itu disetel.</p>
          </Faq>
          <Faq q="Panduan bergambar kosong atau gambarnya hilang">
            <p>Panduan bergambar butuh trace (<code>--trace=on</code>, otomatis lewat wrapper). Bila langkah ada tapi gambarnya hilang, kit Anda kemungkinan usang. Perbarui kit ({to('guide-agent')}), lalu jalankan ulang tes. <code>collect.py</code> mencetak <code>Replay: N gambar panduan tidak tersimpan</code> bila ada gambar yang gagal diunggah.</p>
          </Faq>
          <Faq q="Rekaman dari repo yang sama masuk ke folder berbeda">
            <p>Folder ditentukan oleh pemilik + <code>projectPath</code>. Jalankan selalu dengan <code>--project-root</code> yang sama (root repo); di CI pakai <code>$&#123;&#123; github.workspace &#125;&#125;</code>. Folder yang dibuat manual dengan <em>Path proyek</em> juga otomatis menerima rekaman dari path itu.</p>
          </Faq>
          <Faq q="Kenapa skenario saya “Belum dijalankan”?">
            <p>Skenario itu ada di katalog tapi belum punya rekaman, atau tesnya di-<code>skip</code>. Bila sebenarnya sudah dijalankan, pastikan judulnya cocok: format <code>file › describe › nama tes</code> dan <code>projectPath</code> yang sama dengan rekaman. Status ini tidak memengaruhi tingkat keberhasilan.</p>
          </Faq>
          <Faq q="401/403 saat mengunggah">
            <p>Periksa <code>REPLAY_URL</code> dan <code>REPLAY_API_KEY</code>. Key mungkin sudah dicabut atau tidak punya scope <code>write</code>. Import ke folder milik orang lain juga ditolak (403).</p>
          </Faq>
          <Faq q="Batas dan kuota (ukuran unggahan, 429, undangan)">
            <ul className="doc-list">
              <li><strong>Per rekaman</strong>: video dan gambar ≤ 500 MB gabungan, tiap gambar ≤ 1 MB, dan maks 300 langkah bergambar. Event setelah yang ke-2.000 (langkah, network, console) tidak disimpan.</li>
              <li><strong>Penyimpanan</strong>: unggahan baru ditolak saat server hampir penuh (bawaan 9,5 GB). Cek di <strong>Pengaturan → Penyimpanan</strong>.</li>
              <li><strong>Import skenario</strong>: maks 2.000 skenario per import, judul 500 karakter (dicocokkan dengan 200 karakter pertama judul rekaman), dan 50 langkah rencana per skenario.</li>
              <li><strong>Undangan</strong> (non-admin): 20 yang tertunda, dan 3 per jam ke email yang sama.</li>
              <li><strong>“Terlalu banyak percobaan” (429)</strong>: batas per menit adalah login 10 per IP, import 30 per pengguna, dan undangan 10 per pengguna. Tunggu sekitar satu menit, lalu coba lagi.</li>
            </ul>
          </Faq>
          <Faq q="Mobile: HP tidak terdeteksi">
            <p>Jalankan <code>adb devices</code>. Bila tertulis <code>unauthorized</code>, buka kunci HP dan setujui permintaan USB debugging. Bila HP tidak muncul lewat kabel, coba kabel data lain dan pastikan USB debugging menyala. Bila tidak muncul lewat Wi-Fi, jalankan lagi <code>adb connect</code> dengan port terbaru dari halaman utama Wireless debugging.</p>
          </Faq>
          <Faq q="Mobile: muncul “ffmpeg tidak ditemukan”">
            <p>ffmpeg wajib ada karena dipakai untuk menutup kolom rahasia dan mengolah video. Pasang dengan <code>brew install ffmpeg</code> (macOS), <code>winget install -e --id Gyan.FFmpeg</code> (Windows), atau <code>apt install ffmpeg</code> (Linux), lalu buka terminal baru.</p>
          </Faq>
          <Faq q="Mobile: ada aplikasi Appium muncul di HP">
            <p>Appium memasang 3 aplikasi pembantu untuk mengendalikan layar, cukup sekali berapa pun jumlah tesnya. Runner menghapus yang dipasangnya setelah tes selesai. Bila ada yang tertinggal, runner mencetak namanya; hapus dengan <code>adb uninstall &lt;nama&gt;</code>.</p>
          </Faq>
          <Faq q="Mobile: aplikasi dipasang ulang di setiap tes">
            <p>Itu terjadi bila kapabilitas <code>appium:app</code> diisi di setiap sesi. Isi di sesi pertama saja. Sesi berikutnya cukup <code>appium:appPackage</code> dan <code>appium:appActivity</code>, sehingga Appium hanya mengosongkan datanya.</p>
          </Faq>
          <Faq q="Mobile: tes selesai tapi tidak ada rekaman">
            <p>Pesan “tidak ada sesi Appium yang terekam” berarti tes tersambung langsung ke server Appium, bukan lewat runner. Ubah klien Appium di tes agar memakai alamat dari <code>APPIUM_URL</code>.</p>
          </Faq>
          <Faq q="Desktop: tes Electron selesai tapi tanpa video">
            <p>Pastikan Playwright 1.64 ke atas dan <code>npx playwright install chromium</code> sudah dijalankan, karena perekam videonya ikut di sana. Runner mencetak alasannya di terminal, diawali <code>Replay:</code>.</p>
          </Faq>
          <Faq q="Desktop: muncul “tidak ada layar yang bisa direkam” di Windows">
            <p>Windows sedang terkunci, atau perintahnya dijalankan lewat SSH atau service. Buka kunci layarnya, lalu jalankan dari terminal di desktop pengguna yang sedang masuk.</p>
          </Faq>
          <Faq q="Bagaimana menjaga data tetap aman?">
            <p>Jalankan di staging dengan data dummy. Replay menyensor field rahasia di langkah, network, console, dan teks Panduan bergambar, tetapi video dan gambar merekam layar apa adanya. Jangan bagikan tautan publik untuk rekaman yang berisi data nyata.</p>
          </Faq>
        </div>
        <div ref={endRef} className="doc-end" aria-hidden="true" />
      </section>
    </div>
    {/* Narrow screens: floats at the bottom, in thumb reach; the list opens upwards. */}
    <nav className="doc-jump" aria-label="Di halaman ini">
      <details ref={jumpRef}>
        <summary aria-label={`Daftar isi: ${activeLabel}`}><Icon name="list" size={16} /><span>{activeLabel}</span><Icon name="chevron" size={14} /></summary>
        <div className="doc-jump-list">{contents}</div>
      </details>
      {scrolled && <button type="button" className="doc-top" onClick={scrollToTop} aria-label="Ke atas" title="Ke atas"><Icon name="arrow-right" size={16} /></button>}
    </nav>
    </div>

    <nav className="doc-toc" aria-label="Di halaman ini">
      <span className="doc-toc-head">Di halaman ini</span>
      {contents}
      <button type="button" className="doc-toc-top" onClick={scrollToTop}><Icon name="arrow-right" size={13} />Ke atas</button>
    </nav>
  </main>;
}
