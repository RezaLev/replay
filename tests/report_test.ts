import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, FLAKY_WINDOW } from '../shared/report/build.ts';
import { cleanCatalog, cleanCatalogMode } from '../shared/report/catalog.ts';
import { strFromU8, unzipSync } from 'fflate';
import { exportReport, rateText, toCsv, toMd, toXlsx } from '../shared/report/format.ts';
import type { SkemaInput } from '../shared/report/types.ts';

const run = (runId: string, title: string, status: string, startedAt: string, langkah: string[] = []): SkemaInput => ({
  runId, title, status, startedAt, duration: 1000, langkah, ekspektasi: [], bukti: null, hasSkema: langkah.length > 0,
});

test('buildReport: catalog scenarios without runs become "not run" rows (skipped, outside the success rate)', () => {
  const inputs = [
    run('r1', 'login.spec.ts › Login berhasil', 'passed', '2026-12-22T01:00:00Z', ['Buka halaman login']),
    run('r2', 'cart.spec.ts › Tambah barang', 'failed', '2026-12-22T02:00:00Z'),
  ];
  const catalog = [
    { title: 'login.spec.ts › Login berhasil', file: 'login.spec.ts', line: 3, langkah: ['Rencana login'] },
    { title: 'cart.spec.ts › Tambah barang', langkah: ['Rencana: klik Tambah'] },
    { title: 'cart.spec.ts › Keranjang › Hapus barang', file: 'cart.spec.ts', line: 20, langkah: ['Buka keranjang', 'Klik Hapus'] },
    { title: 'profil.spec.ts › Ubah foto', langkah: [] },
  ];
  const r = buildReport('p', 'Proyek', inputs, catalog, [], new Date('2026-12-23T00:00:00Z'));
  assert.deepEqual(r.summary, { total: 4, passed: 1, failed: 1, flaky: 0, skipped: 2, judged: 2, rate: 50 });
  assert.deepEqual(r.scenarios.map((s) => [s.id, s.name, s.hasil, Boolean(s.notRun)]), [
    ['ID-001', 'Tambah barang', 'failed', false],
    ['ID-002', 'Hapus barang', 'skipped', true],
    ['ID-003', 'Ubah foto', 'skipped', true],
    ['ID-004', 'Login berhasil', 'passed', false],
  ]);
  const hapus = r.scenarios[1];
  assert.equal(hapus.runId, '');
  assert.equal(hapus.file, 'cart.spec.ts');
  assert.deepEqual(hapus.langkah, ['Buka keranjang', 'Klik Hapus']);
  assert.deepEqual(hapus.ekspektasi, []);
  assert.equal(hapus.bukti, null);
  assert.equal(hapus.hasSkema, false);
  // Runs win: own skema steps are kept; a run without steps falls back to the planned ones.
  assert.deepEqual(r.scenarios[3].langkah, ['Buka halaman login']);
  assert.equal(r.scenarios[3].runId, 'r1');
  assert.deepEqual(r.scenarios[0].langkah, ['Rencana: klik Tambah']);
  assert.equal(r.scenarios[0].notRun, undefined);
});

test('buildReport: a run missing from the catalog still shows; no catalog = old behaviour', () => {
  const inputs = [run('r1', 'old.spec.ts › Dihapus dari kode', 'passed', '2026-12-20T00:00:00Z')];
  const withCatalog = buildReport('p', 'P', inputs, [{ title: 'new.spec.ts › Baru', langkah: [] }]);
  assert.deepEqual(withCatalog.scenarios.map((s) => s.name), ['Baru', 'Dihapus dari kode']);
  assert.equal(withCatalog.summary.rate, 100);
  const plain = buildReport('p', 'P', inputs);
  assert.deepEqual(plain.summary, { total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0, judged: 1, rate: 100 });
  // Only a catalog: every row is not run, nothing judged → rate shown as "—" (UI + exports).
  const only = buildReport('p', 'P', [], [{ title: 'a.spec.ts › A', langkah: [] }]);
  assert.deepEqual(only.summary, { total: 1, passed: 0, failed: 0, flaky: 0, skipped: 1, judged: 0, rate: 0 });
  assert.equal(rateText(only), '—');
  assert.equal(rateText(withCatalog), '100,0%');
  const md = new TextDecoder().decode(toMd(only));
  assert.match(md, /Tingkat keberhasilan: \*\*—\*\*/);
  assert.match(md, /Belum ada pengecekan yang dijalankan\./);
});

const T = 'a.spec.ts › A';
/** Statuses newest first, one hour apart; handed over oldest first so the sort matters. */
const attempts = (...statuses: string[]) =>
  statuses
    .map((status, i) => run(`r${i + 1}`, T, status, new Date(Date.parse('2026-12-22T12:00:00Z') - i * 3600_000).toISOString()))
    .reverse();
const only = (inputs: SkemaInput[]) => {
  const { scenarios, summary } = buildReport('p', 'P', inputs);
  assert.equal(scenarios.length, 1);
  return { hasil: scenarios[0].hasil, runId: scenarios[0].runId, summary };
};

test('buildReport: flaky looks at the 5 newest attempts, the latest included', () => {
  assert.equal(FLAKY_WINDOW, 5);
  const [p, f] = ['passed', 'failed'];
  assert.equal(only(attempts(p, f)).hasil, 'flaky');
  assert.equal(only(attempts(p, f, p, p, p, p)).hasil, 'flaky'); // position 2
  assert.equal(only(attempts(p, p, p, p, f, p)).hasil, 'flaky'); // position 5
  const old = only(attempts(p, p, p, p, p, f, f)); // position 6 and older
  assert.deepEqual([old.hasil, old.runId, old.summary.rate], ['passed', 'r1', 100]);
  assert.equal(only(attempts(f, p, p, p, p, p)).hasil, 'failed');
  assert.equal(only(attempts(p, p, 'unknown')).hasil, 'flaky'); // unknown is never a pass
  // Every export writes the same status.
  const text = (inputs: SkemaInput[], to: typeof toCsv) => new TextDecoder().decode(to(buildReport('p', 'P', inputs)));
  assert.match(text(attempts(p, p, p, p, f), toCsv), /"Tidak stabil"/);
  assert.match(text(attempts(p, p, p, p, p, f), toCsv), /"Berhasil"/);
  assert.match(text(attempts(p, p, p, p, f), toMd), /- Tidak stabil: \*\*1\*\*/);
  assert.match(text(attempts(p, p, p, p, p, f), toMd), /- Tidak stabil: \*\*0\*\*/);
});

test('buildReport: skipped attempts do not use up the flaky window; a skipped latest stays "not run"', () => {
  const [p, f, s] = ['passed', 'failed', 'skipped'];
  assert.equal(only(attempts(p, s, p, s, p, s, p, f)).hasil, 'flaky'); // 8th attempt, 5th that ran
  assert.equal(only(attempts(p, s, p, s, p, s, p, p, f)).hasil, 'passed'); // 6th that ran
  assert.equal(only(attempts(p, s, s, s, s, s)).hasil, 'passed');
  assert.equal(only(attempts(s, f, p)).hasil, 'skipped');
});

test('buildReport: attempts are ordered by instant, whatever their UTC offset', () => {
  // As text the failed one (+07:00, 03:00 UTC) sorts newest, but the passed one ran an hour later.
  const flaky = only([run('f', T, 'failed', '2026-12-22T10:00:00+07:00'), run('p', T, 'passed', '2026-12-22T04:00:00Z')]);
  assert.deepEqual([flaky.hasil, flaky.runId], ['flaky', 'p']);
  // Text order would put this failure (21:00 UTC the day before) inside the window; it is the 6th.
  const passes = [0, 1, 2, 3, 4].map((h) => run(`p${h}`, T, 'passed', `2026-12-22T0${h}:00:00.000Z`));
  assert.equal(only([run('f', T, 'failed', '2026-12-22T04:00:00+07:00'), ...passes]).hasil, 'passed');
  // Text order would drop this failure (04:30 UTC) out of the window; it is the 2nd.
  assert.equal(only([...passes, run('f', T, 'failed', '2026-12-21T23:30:00-05:00'), run('p5', T, 'passed', '2026-12-22T05:00:00Z')]).hasil, 'flaky');
});

test('buildReport: attempts without a readable start count as the oldest, then keep the order they came in', () => {
  const undated = (id: string, status: string, startedAt?: string | null) => ({ ...run(id, T, status, ''), startedAt });
  const dated = (n: number) => attempts(...Array<string>(n).fill('passed'));
  assert.equal(only([undated('f', 'failed'), ...dated(5)]).hasil, 'passed');
  assert.equal(only([undated('f', 'failed', null), ...dated(4)]).hasil, 'flaky');
  assert.equal(only([undated('f', 'failed', 'rusak'), ...dated(1)]).runId, 'r1');
  assert.deepEqual([only([undated('a', 'passed'), undated('b', 'failed', null)])].map((r) => [r.runId, r.hasil]), [['a', 'flaky']]);
  assert.deepEqual([only([undated('b', 'failed', null), undated('a', 'passed')])].map((r) => [r.runId, r.hasil]), [['b', 'failed']]);
});

test('exports carry not-run rows as "Belum dijalankan" with their planned steps', async () => {
  const r = buildReport('p', 'P', [run('r1', 'a.spec.ts › Jalan', 'passed', '2026-12-22T00:00:00Z')], [
    { title: 'a.spec.ts › Belum', langkah: ['Langkah rencana'] },
  ]);
  const csv = new TextDecoder().decode(toCsv(r));
  assert.match(csv, /"ID-001","Belum","1\. Langkah rencana","—","Belum dijalankan","—"/);
  const md = new TextDecoder().decode(toMd(r));
  assert.match(md, /- Belum dijalankan: \*\*1\*\*/);
  for (const f of ['pdf', 'xlsx'] as const) assert.ok((await exportReport(r, f)).body.byteLength > 100);
});

test('buildReport: firstSeenAt is the earliest sighting of the title, null without one', () => {
  const long = `a.spec.ts › ${'x'.repeat(300)}`;
  const r = buildReport(
    'p', 'P',
    [run('r1', 'a.spec.ts › A', 'passed', '2026-12-22T00:00:00Z'), run('r2', long, 'passed', '2026-12-22T00:00:00Z')],
    [{ title: 'a.spec.ts › Belum', langkah: [] }, { title: 'a.spec.ts › Tanpa tanggal', langkah: [] }],
    [
      { title: 'a.spec.ts › A', at: '2026-12-21T00:00:00.000Z' },
      { title: 'a.spec.ts › A', at: '2026-12-21T05:00:00+07:00' }, // = 20 Dec 22:00 UTC: earlier, although it sorts later as text
      { title: 'a.spec.ts › Belum', at: '2026-12-23T18:00:00.000Z' },
      { title: long.slice(0, 200), at: '2026-12-19T00:00:00.000Z' }, // imports cut titles, local runs do not
      { title: 'a.spec.ts › Tanpa tanggal', at: null },
      { title: 'a.spec.ts › Tanpa tanggal', at: 'rusak' },
    ],
  );
  const seen = Object.fromEntries(r.scenarios.map((s) => [s.name.slice(0, 13), s.firstSeenAt]));
  assert.deepEqual(seen, {
    A: '2026-12-20T22:00:00.000Z', Belum: '2026-12-23T18:00:00.000Z', 'Tanpa tanggal': null, xxxxxxxxxxxxx: '2026-12-19T00:00:00.000Z',
  });

  // CSV and Excel get it as an extra last column (the day in WIB); the PDF and Markdown tables keep their layout.
  const [head, ...lines] = new TextDecoder().decode(toCsv(r)).trim().split('\r\n');
  assert.ok(head.endsWith('"ID","Skenario","Langkah","Ekspektasi","Hasil","Bukti","Pertama tercatat"'));
  assert.ok(lines.find((l) => l.includes('"Belum"'))!.endsWith('"—","2026-12-24"'));
  assert.ok(lines.find((l) => l.includes('"Tanpa tanggal"'))!.endsWith('"—","—"'));
  const sheet = strFromU8(unzipSync(toXlsx(r))['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /<c r="G1"[^>]*><is><t[^>]*>Pertama tercatat</);
  assert.match(sheet, /<autoFilter ref="A1:G5"/);
  assert.match(new TextDecoder().decode(toMd(r)), /\| ID \| Skenario \| Langkah \| Ekspektasi \| Hasil \|\n/);
});

test('cleanCatalog validates limits, trims, dedupes by title and cuts titles like uploads do', () => {
  const ok = cleanCatalog([
    { title: '  a.spec.ts › A  ', file: 'a.spec.ts', line: 4, langkah: ['x', ' '], tags: ['@smoke'] },
    { title: 'a.spec.ts › A', file: 'other' },
    { title: 'b.spec.ts › B' },
  ]);
  assert.ok(Array.isArray(ok));
  assert.deepEqual(ok, [
    { title: 'a.spec.ts › A', file: 'a.spec.ts', line: 4, langkah: ['x'], tags: ['@smoke'] },
    { title: 'b.spec.ts › B', file: '', line: null, langkah: [], tags: [] },
  ]);
  const long = cleanCatalog([{ title: 'x'.repeat(450) }]);
  assert.ok(Array.isArray(long) && long[0].title.length === 200);
  const bad = (v: unknown) => {
    const r = cleanCatalog(v);
    assert.ok(!Array.isArray(r), JSON.stringify(v).slice(0, 80));
  };
  bad('x');
  bad(Array.from({ length: 2001 }, (_, i) => ({ title: `t${i}` })));
  bad([{ title: '' }]);
  bad([{ title: 'x'.repeat(501) }]);
  bad([{ title: 't', file: 'f'.repeat(301) }]);
  bad([{ title: 't', langkah: Array(51).fill('s') }]);
  bad([{ title: 't', langkah: ['s'.repeat(301)] }]);
  bad([{ title: 't', tags: Array(21).fill('s') }]);
  bad([{ title: 't', tags: ['s'.repeat(61)] }]);
  bad([{ title: 't', line: 1.5 }]);
  assert.equal(cleanCatalogMode(undefined), 'replace');
  assert.equal(cleanCatalogMode('merge'), 'merge');
  assert.equal(cleanCatalogMode('wipe'), null);
});

test('buildReport matches long catalog titles to uncut run titles (local dev runs keep the full title)', () => {
  const long = `a.spec.ts › ${'x'.repeat(300)}`;
  const catalog = cleanCatalog([{ title: long, langkah: ['rencana'] }]);
  assert.ok(Array.isArray(catalog));
  const r = buildReport('p', 'P', [run('r1', long, 'passed', '2026-12-22T00:00:00Z')], catalog);
  assert.equal(r.scenarios.length, 1);
  assert.equal(r.scenarios[0].runId, 'r1');
  assert.deepEqual(r.scenarios[0].langkah, ['rencana']);
});
