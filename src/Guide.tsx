import { useState } from 'react';
import './styles/admin.css';
import { Icon } from './icons.tsx';
import { PageTitle } from './TopBar.tsx';

interface GuideProps {
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

export default function Guide({ onNotify }: GuideProps) {
  const origin = typeof location !== 'undefined' ? location.origin : 'http://127.0.0.1:5173';
  const [copiedKey, setCopiedKey] = useState<'setup' | 'zip' | null>(null);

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

  return <main className="adm-page adm-doc">
    <PageTitle title="Panduan" subtitle="Rekam pengujian Playwright — secara manual, lewat AI agent, atau otomatis dari CI/CD — lalu analisa video, timeline, network, dan console-nya di sini." />

    <div className="adm-doc-body">
      <section>
        <h2>1. Persiapan: API key</h2>
        <p>Buat API key di <strong>Profil &amp; pengaturan → API keys</strong> dengan scope minimal <code>read,write</code> (<code>share</code> hanya jika perlu membuat link publik). Key berbentuk <code>rk_…</code> dan hanya ditampilkan sekali — simpan di tempat aman, jangan commit ke Git.</p>
      </section>

      <section>
        <h2>2. Dengan AI agent (paling mudah)</h2>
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

      <section>
        <h2>3. Menjalankan Playwright secara manual</h2>
        <p>Set environment lalu jalankan wrapper — ia menyetel <code>REPLAY_RECORD=1</code> dan <code>--trace=on</code>, lalu mengunggah hasilnya:</p>
        <pre className="adm-pre">{`export REPLAY_URL="${origin}"
export REPLAY_API_KEY="rk_…"

node <skill-dir>/scripts/run_playwright_replay.mjs \\
  --title "Uji checkout" \\
  --project-root "$PWD" \\
  -- tests/checkout.spec.ts --project=chromium`}</pre>
        <p>Agar video &amp; trace terekam juga saat tes <strong>lulus</strong>, atur <code>playwright.config.*</code> proyek Anda:</p>
        <pre className="adm-pre">{`expect: { timeout: 10_000 },
use: {
  actionTimeout: 10_000,      // klik/isi gagal setelah 10 detik
  navigationTimeout: 20_000,
  viewport: { width: 1280, height: 720 },
  // ukuran video = viewport; tanpa ini Playwright mengecilkan video agar muat 800x800 (blur)
  video: process.env.REPLAY_RECORD
    ? { mode: 'on', size: { width: 1280, height: 720 } }
    : 'retain-on-failure',
  trace: process.env.REPLAY_RECORD ? 'on' : 'on-first-retry',
}`}</pre>
        <p><code>actionTimeout</code> membuat tes yang gagal langsung berhenti di langkah bermasalah, bukan menunggu sampai seluruh timeout tes habis (video jadi tidak berisi menit-menit layar diam).</p>
      </section>

      <section>
        <h2>4. Otomatis dari CI/CD (tanpa AI agent)</h2>
        <p>Tambahkan dua <strong>GitHub Secrets</strong> — <code>REPLAY_URL</code> dan <code>REPLAY_API_KEY</code> — lalu pakai workflow ini di <code>.github/workflows/replay-e2e.yml</code>:</p>
        <pre className="adm-pre">{`name: E2E with Replay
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
          -- tests/`}</pre>
        <p><code>if: always()</code> memastikan rekaman tetap terunggah saat tes gagal. Panduan lengkap (GitLab CI, troubleshooting, keamanan) ada di <code>docs/playwright-cicd.md</code> pada repository.</p>
      </section>

      <section>
        <h2>5. Menganalisa rekaman</h2>
        <p>Setiap rekaman berisi video yang tersinkron dengan <strong>timeline langkah</strong>, tab <strong>Network</strong> (request XHR/fetch + payload), dan <strong>Console</strong>. Untuk tes gagal, agent MCP bisa langsung memanggil <code>get_failure_summary</code> untuk ringkasan error tanpa membuka video.</p>
        <p className="adm-muted">Catatan: video merekam layar apa adanya — jalankan di environment staging dengan data dummy, jangan di production.</p>
      </section>

      <section>
        <h2>6. REST API &amp; konfigurasi MCP manual</h2>
        <p>Kirim header <code>Authorization: Bearer …</code> untuk REST API, atau daftarkan server MCP HTTP di <code>/mcp</code> secara manual:</p>
        <pre className="adm-pre">{`# REST API
curl -H "Authorization: Bearer rk_…" ${origin}/api/replay/projects

# MCP client config
{
  "mcpServers": {
    "replay": {
      "url": "${origin}/mcp",
      "headers": { "Authorization": "Bearer rk_…" }
    }
  }
}`}</pre>
      </section>
    </div>
  </main>;
}
