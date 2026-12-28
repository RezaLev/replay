import React, { useState } from 'react';
import { Icon } from './icons.tsx';
import UiDialog from './UiDialog.tsx';
import { cleanCatalog } from '../shared/report/catalog.ts';
import { readSpecs, specFilesOfFolder, type SpecScenario, type SpecResult } from './specScenarios.ts';
import type { Project } from './types';

const MAX_FILE_BYTES = 1024 * 1024;
const CONFIG = /^playwright\.config\.[cm]?[jt]s$/;

/** Path inside the picked folder (without the folder itself), or just the name of a picked file. */
const pathOf = (f: File) => f.webkitRelativePath.split('/').slice(1).join('/') || f.name;

/** source: folder name, file name or "3 file tes"; files is only set for a folder. */
interface Picked { result: SpecResult; source: string; files?: number }

async function readPicked(picked: File[], folder: boolean, knownTitles: string[]): Promise<Picked> {
  let files = picked.map((file) => ({ path: pathOf(file), file }));
  if (folder) {
    const config = files.find((f) => CONFIG.test(f.path));
    files = specFilesOfFolder(files, await config?.file.text());
    if (!files.length) throw Error('Tidak ada file tes (.spec.ts atau .test.ts) di folder ini.');
  }
  const big = files.find((f) => f.file.size > MAX_FILE_BYTES);
  if (big) throw Error(`${big.path} lebih dari 1 MB.`);
  const result = readSpecs(await Promise.all(files.map(async (f) => ({ path: f.path, source: await f.file.text() }))), knownTitles);
  if (!result.scenarios.length && !result.skipped.length && !result.errors.length) throw Error('Tidak ada tes Playwright di file ini.');
  const checked = cleanCatalog(result.scenarios);
  if (!Array.isArray(checked)) throw Error(checked.error);
  const source = folder ? picked[0].webkitRelativePath.split('/')[0] : files.length === 1 ? files[0].path : `${files.length} file tes`;
  return { result, source, files: folder ? files.length : undefined };
}

/** Scenarios per file, titles without the file part. */
function byFile(scenarios: SpecScenario[]) {
  const groups = new Map<string, { name: string; line: number; langkah: number }[]>();
  for (const s of scenarios) {
    const name = s.title.startsWith(`${s.file} › `) ? s.title.slice(s.file.length + 3) : s.title;
    groups.set(s.file, [...(groups.get(s.file) ?? []), { name, line: s.line, langkah: s.langkah.length }]);
  }
  return [...groups];
}

const some = (list: string[]) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? `, dan ${list.length - 5} lainnya` : ''}`;

/** Import scenarios from Playwright test files. They are read in the browser: nothing runs, only titles and steps are sent. */
export default function ImportScenariosDialog({ project, knownTitles, onClose, onDone, onNotify }: {
  project: Project;
  /** Titles already in the folder, to find the path recordings use for a file. */
  knownTitles: string[];
  onClose: () => void;
  onDone: () => void;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}) {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const result = picked?.result;
  const scenarios = result?.scenarios ?? [];
  const steps = scenarios.reduce((n, s) => n + s.langkah.length, 0);

  async function pick(e: React.ChangeEvent<HTMLInputElement>, folder: boolean) {
    const input = e.target;
    const files = [...(input.files ?? [])];
    input.value = ''; // picking the same file again still reads it
    if (!files.length) return;
    setError('');
    setPicked(null);
    try {
      setPicked(await readPicked(files, folder, knownTitles));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File tidak terbaca.');
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!scenarios.length) return;
    setPending(true);
    setError('');
    try {
      const r = await fetch('/api/replay/scenarios/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, mode, scenarios }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || 'Gagal mengimpor skenario.');
      onNotify?.(`${d.imported} skenario diimpor${d.removed ? `, ${d.removed} dihapus dari katalog` : ''}.`);
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengimpor skenario.');
      setPending(false);
    }
  }

  const sources = (
    <>
      <label className="import-src">
        <input className="import-input" type="file" aria-label="Folder tes" {...{ webkitdirectory: '' }} onChange={e => pick(e, true)} disabled={pending} />
        <span className="import-src-icon"><Icon name="folder" size={18} /></span>
        <span className="import-src-text"><strong>Folder tes</strong><small>Subfolder ikut terbaca, judulnya sama dengan judul rekaman.</small></span>
        <span className="import-src-short">Pilih folder</span>
      </label>
      <label className="import-src">
        <input className="import-input" type="file" aria-label="File tes" multiple accept=".ts,.tsx,.mts,.cts,.js,.jsx,.mjs,.cjs" onChange={e => pick(e, false)} disabled={pending} />
        <span className="import-src-icon"><Icon name="file-code" size={18} /></span>
        <span className="import-src-text"><strong>File tes</strong><small>Satu atau beberapa file <code>.spec.ts</code> / <code>.test.ts</code>.</small></span>
        <span className="import-src-short">Pilih file</span>
      </label>
    </>
  );

  return (
    <UiDialog className="ui-dialog import-dialog" onClose={onClose} aria-label="Import skenario">
      <form onSubmit={submit}>
        <div className="ui-dialog-head">
          <div><span className="ui-dialog-eyebrow">Import skenario</span><h2>{project.name}</h2></div>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
        </div>
        <div className="ui-dialog-body">
          <p className="ui-dialog-text">Daftar tes Playwright masuk ke tab <strong>Skema</strong>. Tes yang belum punya rekaman tampil sebagai <strong>Belum dijalankan</strong>.</p>
          {picked ? (
            <div className="import-picked">
              <span className="import-src-icon is-done"><Icon name="check" size={16} /></span>
              <span className="import-picked-text">
                <strong title={picked.source}>{picked.source}</strong>
                <small>{picked.files ? `${picked.files} file · ` : ''}{scenarios.length} skenario · {steps} langkah</small>
              </span>
              <div className="import-picked-actions">{sources}</div>
            </div>
          ) : (
            <div className="import-sources">{sources}</div>
          )}
          {error && <p className="import-note is-bad" role="alert"><Icon name="circle-x" size={16} /><span>{error}</span></p>}
          {result && result.errors.length > 0 && <p className="import-note is-bad" role="alert"><Icon name="circle-x" size={16} /><span>Kode tidak terbaca: {some(result.errors)}</span></p>}
          {result && result.skipped.length > 0 && <p className="import-note is-warn"><Icon name="alert" size={16} /><span>Dilewati karena judulnya baru diketahui saat tes berjalan: {some(result.skipped)}</span></p>}
          {scenarios.length > 0 && (
            <>
              <section className="import-preview" aria-labelledby="import-found">
                <h3 id="import-found"><span role="status">{scenarios.length} skenario ditemukan</span></h3>
                <div className="import-list" role="group" tabIndex={0} aria-label="Pratinjau skenario">
                  {byFile(scenarios).map(([file, items]) => (
                    <div key={file} className="import-group">
                      <div className="import-file"><Icon name="file-code" size={14} /><span className="import-file-name">{file}</span><small>{items.length}</small></div>
                      <ul>
                        {items.map(s => (
                          <li key={s.name}>
                            <span>{s.name}</span>
                            {s.langkah > 0 && <small className="import-steps">{s.langkah} langkah</small>}
                            <small className="import-line">baris {s.line}</small>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>
              <fieldset className="import-mode">
                <legend>Skenario yang sudah ada di folder ini</legend>
                <div role="radiogroup" aria-label="Skenario yang sudah ada">
                  <label>
                    <input type="radio" name="importMode" checked={mode === 'merge'} onChange={() => setMode('merge')} />
                    <span><strong>Tambah dan perbarui</strong><small>Skenario lain di katalog tetap ada.</small></span>
                  </label>
                  <label className="is-replace">
                    <input type="radio" name="importMode" checked={mode === 'replace'} onChange={() => setMode('replace')} />
                    <span><strong>Ganti seluruh katalog</strong><small>Skenario yang tidak ada di sini dihapus. Rekaman tidak berubah.</small></span>
                  </label>
                </div>
              </fieldset>
            </>
          )}
        </div>
        <div className="ui-dialog-foot import-foot">
          <span className="import-privacy"><Icon name="lock" size={14} />Dibaca di browser, kode tidak diunggah.</span>
          <button type="button" className="ui-btn" onClick={onClose} disabled={pending}>Batal</button>
          <button className="ui-btn ui-btn-primary" disabled={pending || !scenarios.length}>{pending ? 'Mengimpor…' : scenarios.length ? `Import ${scenarios.length} skenario` : 'Import'}</button>
        </div>
      </form>
    </UiDialog>
  );
}
