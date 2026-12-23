import { useEffect, useRef, useState, type ReactNode } from 'react';
import './styles/admin.css';
import { Icon, type IconName } from './icons.tsx';
import { PageTitle } from './TopBar.tsx';

const SECTIONS = [
  { id: 'guide-api-key', label: 'Persiapan: API key' },
  { id: 'guide-agent', label: 'Dengan AI agent' },
  { id: 'guide-manual', label: 'Playwright manual' },
  { id: 'guide-ci', label: 'Otomatis dari CI/CD' },
  { id: 'guide-analyze', label: 'Menganalisa rekaman' },
  { id: 'guide-api', label: 'REST API & MCP' },
];

const PATHS: { icon: IconName; tone: string; title: string; text: string; target: string; badge?: string }[] = [
  { icon: 'bot', tone: 'primary', title: 'AI agent', text: 'Claude Code, Codex, Cursor — setup otomatis.', target: 'guide-agent', badge: 'Paling mudah' },
  { icon: 'terminal', tone: 'info', title: 'Manual', text: 'Jalankan wrapper dari terminal Anda.', target: 'guide-manual' },
  { icon: 'git-branch', tone: 'warn', title: 'CI/CD', text: 'Rekam setiap push & pull request.', target: 'guide-ci' },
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

function SectionTitle({ n, children }: { n: number; children: ReactNode }) {
  return <h2><span className="doc-num" aria-hidden="true">{n}</span><span className="sr-only">{n}. </span>{children}</h2>;
}

interface GuideProps {
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

export default function Guide({ onNotify }: GuideProps) {
  const origin = typeof location !== 'undefined' ? location.origin : 'http://127.0.0.1:5173';
  const [copiedKey, setCopiedKey] = useState<'setup' | 'zip' | null>(null);
  const [activeId, setActiveId] = useState(SECTIONS[0].id);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Highlight the table-of-contents entry for the section nearest the top of the reading area.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !bodyRef.current) return;
    const seen = new Map<string, number>();
    const io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.isIntersecting) seen.set(e.target.id, e.boundingClientRect.top); else seen.delete(e.target.id);
      }
      const first = SECTIONS.find(sec => seen.has(sec.id));
      if (first) setActiveId(first.id);
    }, { rootMargin: '0px 0px -60% 0px' });
    bodyRef.current.querySelectorAll('section[id]').forEach(el => io.observe(el));
    return () => io.disconnect();
  }, []);

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    setActiveId(id);
  };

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

  return <main className="adm-page doc-page">
    <div className="adm-doc">
    <PageTitle title="Panduan" subtitle="Rekam pengujian Playwright — secara manual, lewat AI agent, atau otomatis dari CI/CD — lalu analisa video, timeline, network, dan console-nya di sini." />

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

    <div className="adm-doc-body" ref={bodyRef}>
      <section id="guide-api-key">
        <SectionTitle n={1}>Persiapan: API key</SectionTitle>
        <p>Buat API key di <strong>Profil &amp; pengaturan → API keys</strong> dengan scope minimal <code>read,write</code> (<code>share</code> hanya jika perlu membuat link publik). Key berbentuk <code>rk_…</code> dan hanya ditampilkan sekali.</p>
        <p className="doc-callout tone-warn"><Icon name="shield" size={16} /><span>Simpan key di tempat aman dan jangan pernah commit ke Git.</span></p>
      </section>

      <section id="guide-agent">
        <SectionTitle n={2}>Dengan AI agent (paling mudah)</SectionTitle>
        <p>Bagikan tautan prompt setup di bawah ke AI coding agent Anda (Claude Code, Codex, Cursor, dll.). Agent akan memasang skill Replay, mendaftarkan MCP server <code>/mcp</code>, dan mengonfigurasi proyek Anda otomatis.</p>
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
        <p>Starter kit (skill + script + contoh CI) juga tersedia sebagai zip:</p>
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
      </section>

      <section id="guide-manual">
        <SectionTitle n={3}>Menjalankan Playwright secara manual</SectionTitle>
        <p>Set environment lalu jalankan wrapper — ia menyetel <code>REPLAY_RECORD=1</code> dan <code>--trace=on</code>, lalu mengunggah hasilnya:</p>
        <CodeBlock label="bash" onNotify={onNotify} code={`export REPLAY_URL="${origin}"
export REPLAY_API_KEY="rk_…"

node <skill-dir>/scripts/run_playwright_replay.mjs \\
  --title "Uji checkout" \\
  --project-root "$PWD" \\
  -- tests/checkout.spec.ts --project=chromium`} />
        <p>Agar video &amp; trace terekam juga saat tes <strong>berhasil</strong>, atur <code>playwright.config.*</code> proyek Anda:</p>
        <CodeBlock label="playwright.config.ts" onNotify={onNotify} code={`expect: { timeout: 10_000 },
use: {
  actionTimeout: 10_000,      // klik/isi gagal setelah 10 detik
  navigationTimeout: 20_000,
  viewport: { width: 1280, height: 720 },
  // ukuran video = viewport; tanpa ini Playwright mengecilkan video agar muat 800x800 (blur)
  video: process.env.REPLAY_RECORD
    ? { mode: 'on', size: { width: 1280, height: 720 } }
    : 'retain-on-failure',
  trace: process.env.REPLAY_RECORD ? 'on' : 'on-first-retry',
}`} />
        <p className="doc-callout tone-primary"><Icon name="lightbulb" size={16} /><span><code>actionTimeout</code> membuat tes yang gagal langsung berhenti di langkah bermasalah, bukan menunggu sampai seluruh timeout tes habis (video jadi tidak berisi menit-menit layar diam).</span></p>
      </section>

      <section id="guide-ci">
        <SectionTitle n={4}>Otomatis dari CI/CD (tanpa AI agent)</SectionTitle>
        <p>Tambahkan dua <strong>GitHub Secrets</strong> — <code>REPLAY_URL</code> dan <code>REPLAY_API_KEY</code> — lalu pakai workflow ini di <code>.github/workflows/replay-e2e.yml</code>:</p>
        <CodeBlock label=".github/workflows/replay-e2e.yml" onNotify={onNotify} code={`name: E2E with Replay
on: [push, pull_request]

jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - name: Unduh helper Replay
        run: |
          mkdir -p .replay-kit
          curl -fsSL "\${{ secrets.REPLAY_URL }}/replay-agent-kit.zip" -o /tmp/k.zip
          unzip -oq /tmp/k.zip -d .replay-kit
      - name: Tes & unggah ke Replay
        if: always()
        env:
          REPLAY_URL: \${{ secrets.REPLAY_URL }}
          REPLAY_API_KEY: \${{ secrets.REPLAY_API_KEY }}
        run: node .replay-kit/skills/replay/scripts/run_playwright_replay.mjs \\
          --title "CI \${{ github.ref_name }}" --project-root "\${{ github.workspace }}" \\
          -- tests/`} />
        <p><code>if: always()</code> memastikan rekaman tetap terunggah saat tes gagal. Panduan lengkap (GitLab CI, troubleshooting, keamanan) ada di <code>docs/playwright-cicd.md</code> pada repository.</p>
      </section>

      <section id="guide-analyze">
        <SectionTitle n={5}>Menganalisa rekaman</SectionTitle>
        <p>Setiap rekaman berisi video yang tersinkron dengan <strong>timeline langkah</strong>, tab <strong>Network</strong> (request XHR/fetch + payload), dan <strong>Console</strong>. Untuk tes gagal, agent MCP bisa langsung memanggil <code>get_failure_summary</code> untuk ringkasan error tanpa membuka video.</p>
        <p className="doc-callout tone-bad"><Icon name="alert" size={16} /><span>Video merekam layar apa adanya — jalankan di environment staging dengan data dummy, jangan di production.</span></p>
      </section>

      <section id="guide-api">
        <SectionTitle n={6}>REST API &amp; konfigurasi MCP manual</SectionTitle>
        <p>Kirim header <code>Authorization: Bearer …</code> untuk REST API, atau daftarkan server MCP HTTP di <code>/mcp</code> secara manual:</p>
        <CodeBlock label="REST API & MCP" onNotify={onNotify} code={`# REST API
curl -H "Authorization: Bearer rk_…" ${origin}/api/replay/projects

# MCP client config
{
  "mcpServers": {
    "replay": {
      "url": "${origin}/mcp",
      "headers": { "Authorization": "Bearer rk_…" }
    }
  }
}`} />
      </section>
    </div>
    </div>

    <nav className="doc-toc" aria-label="Di halaman ini">
      <span className="doc-toc-head">Di halaman ini</span>
      {SECTIONS.map(sec => (
        <button key={sec.id} type="button" className={activeId === sec.id ? 'on' : ''} aria-current={activeId === sec.id ? 'location' : undefined} onClick={() => scrollToSection(sec.id)}>{sec.label}</button>
      ))}
    </nav>
  </main>;
}
