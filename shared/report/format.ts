import { zipSync, strToU8 } from 'fflate';
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import type { Hasil, ReportData, ReportFormat } from './types.ts';
import { LOGO_PNG } from './logo.ts';
import { percentText } from '../percent.ts';

export const LABEL: Record<Hasil, string> = { passed: 'Berhasil', failed: 'Gagal', flaky: 'Tidak stabil', skipped: 'Belum dijalankan' };
const HEAD = ['ID', 'Skenario', 'Langkah', 'Ekspektasi', 'Hasil'];
const plain = (s: string) => s.replace(/\*\*/g, '');
const numbered = (a: string[]) => (a.length ? a.map((x, i) => `${i + 1}. ${x}`).join('\n') : '—');
const stamp = (iso: string) => iso.slice(0, 16).replace('T', ' ');
/** Last columns of the spreadsheet formats (CSV, Excel); appended so the columns before them keep their place. */
const SHEET_HEAD = [...HEAD, 'Bukti', 'Pertama tercatat'];
const wibDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' });
/** YYYY-MM-DD in WIB, the same day the Skema tab shows. */
const firstSeen = (iso?: string | null) => (iso ? wibDay.format(new Date(iso)) : '—');
const cells = (d: ReportData) =>
  d.scenarios.map((s) => [s.id, s.name, numbered(s.langkah), numbered(s.ekspektasi), LABEL[s.hasil]]);
const verdict = (d: ReportData) =>
  d.summary.failed || d.summary.flaky
    ? 'Ada pengecekan yang perlu diperiksa.'
    : judged(d) ? 'Semua pengecekan berjalan lancar.' : 'Belum ada pengecekan yang dijalankan.';
/** Rows counted in the success rate (older ReportData without `judged`: derive it). */
const judged = (d: ReportData) => d.summary.judged ?? d.summary.passed + d.summary.failed + d.summary.flaky;
/** "50,0%", or "—" when nothing was judged (e.g. a folder with only not-run catalog scenarios). */
export const rateText = (d: ReportData) => (judged(d) ? percentText(d.summary.rate) : '—');

export function toCsv(d: ReportData): Uint8Array {
  const q = (v: string) => {
    const t = /^[=+\-@]/.test(v) ? `'${v}` : v;
    return `"${t.replace(/"/g, '""')}"`;
  };
  const lines = [SHEET_HEAD.map(q).join(',')];
  d.scenarios.forEach((s, i) => lines.push([...cells(d)[i].map(plain), s.bukti ?? '—', firstSeen(s.firstSeenAt)].map(q).join(',')));
  return strToU8('﻿' + lines.join('\r\n') + '\r\n');
}

export function toMd(d: ReportData): Uint8Array {
  const esc = (v: string) => v.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
  const m = d.summary;
  const out = [
    '# Laporan Hasil Pengujian', '', `**${d.projectName}**`, '', `Dibuat pada: ${stamp(d.generatedAt)}`, '',
    '## Ringkasan', '',
    `- Total pengecekan: **${m.total}**`, `- Tingkat keberhasilan: **${rateText(d)}**`,
    `- Berhasil: **${m.passed}**`, `- Gagal: **${m.failed}**`, `- Tidak stabil: **${m.flaky}**`, `- Belum dijalankan: **${m.skipped}**`, '',
    `**${verdict(d)}**`, '', '## Skenario pengujian', '',
    `| ${HEAD.join(' | ')} |`, `|${HEAD.map(() => '---').join('|')}|`,
    ...cells(d).map((r) => `| ${r.map(esc).join(' | ')} |`),
  ];
  const ev = d.scenarios.filter((s) => s.bukti);
  if (ev.length) out.push('', '## Bukti kegagalan', '', ...ev.map((s) => `- **${s.id}** ${s.name}: ${s.bukti}`));
  return strToU8(out.join('\n') + '\n');
}

const xml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const col = (i: number) => String.fromCharCode(65 + i);

export function toXlsx(d: ReportData): Uint8Array {
  const rows = [SHEET_HEAD, ...d.scenarios.map((s, i) => [...cells(d)[i].map(plain), s.bukti ?? '—', firstSeen(s.firstSeenAt)])];
  const sheetRows = rows
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => `<c r="${col(ci)}${ri + 1}" t="inlineStr" s="${ri ? 1 : 2}"><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join('')}</row>`)
    .join('');
  const widths = [9, 34, 52, 52, 14, 44, 16];
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Skenario pengujian" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    'xl/styles.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'),
    'xl/worksheets/sheet1.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheetRows}</sheetData><autoFilter ref="A1:G${rows.length}"/></worksheet>`),
  };
  return zipSync(files);
}

export async function toPdf(d: ReportData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  // Characters Helvetica (WinAnsi) can't encode become '?'; line breaks are kept so wrap() can split on them.
  const safe = (t: string) => [...plain(t)].map((c) => { if (c === '\n') return c; try { font.encodeText(c); return c; } catch { return '?'; } }).join('');
  const W = 595, H = 842, M = 36, size = 8, lead = 10.5;
  const ratios = [0.08, 0.22, 0.31, 0.28, 0.11];
  const widths = ratios.map((r) => r * (W - 2 * M));
  const wrap = (t: string, w: number, f: PDFFont) => {
    const out: string[] = [];
    for (const para of safe(t).split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const next = line ? `${line} ${word}` : word;
        if (f.widthOfTextAtSize(next, size) <= w - 6 || !line) line = next;
        else { out.push(line); line = word; }
      }
      out.push(line);
    }
    return out;
  };
  let page = doc.addPage([W, H]);
  let y = H - M;
  const INK = rgb(0.1, 0.1, 0.12), MUTED = rgb(0.42, 0.42, 0.47), LINE = rgb(0.86, 0.86, 0.89), PRIMARY = rgb(0.43, 0.23, 0.96);
  const text = (t: string, x: number, yy: number, f = font, s = size, color = INK) => page.drawText(safe(t), { x, y: yy, size: s, font: f, color });
  const header = () => {
    page.drawRectangle({ x: M, y: y - 14, width: W - 2 * M, height: 14, color: rgb(0.96, 0.96, 0.98) });
    let x = M;
    HEAD.forEach((h, i) => { text(h, x + 3, y - 10, bold); x += widths[i]; });
    y -= 14;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: rgb(0.2, 0.2, 0.2) });
    y -= 4;
  };
  const fresh = () => { page = doc.addPage([W, H]); y = H - M; header(); };
  const m = d.summary;
  // Brand row: logo + name top-left, generation time top-right.
  page.drawImage(await doc.embedPng(LOGO_PNG), { x: M, y: y - 16, width: 16, height: 16 });
  text('Replay', M + 21, y - 12, bold, 10);
  const made = `Dibuat ${stamp(d.generatedAt)}`;
  text(made, W - M - font.widthOfTextAtSize(made, 8), y - 12, font, 8, MUTED);
  y -= 50;
  // Title, then the folder as its subtitle.
  text('Laporan Hasil Pengujian', M, y, bold, 20); y -= 18;
  text(d.projectName, M, y, font, 11, MUTED); y -= 14;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.2, color: PRIMARY }); y -= 24;
  // Summary: one row of stat boxes, then the verdict.
  text('Ringkasan', M, y, bold, 12); y -= 10;
  const stats: [string, string][] = [['Total', `${m.total}`], ['Keberhasilan', rateText(d)], ['Berhasil', `${m.passed}`], ['Gagal', `${m.failed}`], ['Tidak stabil', `${m.flaky}`], ['Belum dijalankan', `${m.skipped}`]];
  const bw = (W - 2 * M) / stats.length;
  stats.forEach(([label, value], i) => {
    const x = M + i * bw;
    page.drawRectangle({ x: x + (i ? 3 : 0), y: y - 40, width: bw - 3, height: 40, borderColor: LINE, borderWidth: 0.8 });
    text(label, x + (i ? 3 : 0) + 8, y - 13, font, 7.5, MUTED);
    text(value, x + (i ? 3 : 0) + 8, y - 32, bold, 14);
  });
  y -= 56;
  text(verdict(d), M, y, bold, 9.5, m.failed || m.flaky ? rgb(0.78, 0.16, 0.16) : INK); y -= 28;
  text('Skenario pengujian', M, y, bold, 12); y -= 10;
  header();
  for (const row of cells(d)) {
    const cols = row.map((c, i) => wrap(c, widths[i], font));
    const n = Math.max(...cols.map((c) => c.length));
    for (let li = 0; li < n; li++) {
      if (y < M + lead) fresh();
      let x = M;
      cols.forEach((c, i) => { if (c[li]) text(c[li], x + 3, y - 8); x += widths[i]; });
      y -= lead;
    }
    y -= 2;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.3, color: rgb(0.7, 0.7, 0.7) });
    y -= 4;
  }
  const ev = d.scenarios.filter((s) => s.bukti);
  if (ev.length) {
    if (y < M + 40) fresh();
    y -= 18; text('Bukti kegagalan', M, y, bold, 12); y -= 16;
    for (const s of ev) for (const l of wrap(`${s.id} ${s.name}: ${s.bukti}`, W - 2 * M, font)) { if (y < M) fresh(); text(l, M, y); y -= lead; }
  }
  doc.getPages().forEach((p, i, a) => {
    p.drawText(safe(`Replay · Laporan Hasil Pengujian · ${d.projectName}`), { x: M, y: 18, size: 7, font, color: MUTED });
    p.drawText(`Halaman ${i + 1} / ${a.length}`, { x: W - M - 50, y: 18, size: 7, font, color: MUTED });
  });
  return doc.save();
}

const TYPES: Record<ReportFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
};

export const isFormat = (f: string): f is ReportFormat => f in TYPES;

export async function exportReport(d: ReportData, format: ReportFormat) {
  const body = format === 'pdf' ? await toPdf(d) : format === 'xlsx' ? toXlsx(d) : format === 'csv' ? toCsv(d) : toMd(d);
  const t = d.generatedAt.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return { body, contentType: TYPES[format], filename: `test-report-${t}-uat-id.${format}` };
}
