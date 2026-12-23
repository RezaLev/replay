import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GuideData } from '../shared/guide.ts';
import { guideHtml, guideMarkdown, guideSections, guideSkill, guideZoom, highlightGeometry, isLinkableUrl, skillName } from '../src/guideExport.ts';
import { cleanGuide } from '../shared/guide.ts';

const guide: GuideData = {
  v: 1,
  steps: [
    { n: 1, text: 'Buka halaman /login', action: 'goto', waktu: '2026-12-18T03:00:00.000Z', url: 'https://app.test/login', pageTitle: 'Masuk', image: '001.webp', viewport: { w: 1280, h: 720 }, box: null, point: null },
    { n: 2, text: "Isi kolom Email dengan 'a@b.c'", action: 'fill', waktu: '', url: 'https://app.test/login', pageTitle: 'Masuk', image: '002.webp', viewport: { w: 1280, h: 720 }, box: { x: 100, y: 200, w: 300, h: 40 }, point: null },
    { n: 3, text: 'Klik tombol <Masuk>', action: 'click', waktu: '', url: 'https://app.test/', pageTitle: 'Beranda', image: null, viewport: { w: 1280, h: 720 }, box: null, point: { x: 640, y: 360 } },
  ],
};
const notes = { 1: 'Pakai email kantor.\nBukan email pribadi.' };
const meta = { title: 'Alur login: admin & user', project: 'replay-rbac', sourceUrl: 'https://replay.test/recordings/p/r#panduan' };

test('skillName follows the Agent Skills name rules', () => {
  assert.equal(skillName('Alur login: admin & user'), 'alur-login-admin-user');
  assert.equal(skillName('Rékaman ÜJI 2'), 'rekaman-uji-2');
  assert.equal(skillName('!!!'), 'panduan-replay');
  assert.equal(skillName('a'.repeat(50) + ' ' + 'b'.repeat(50)), 'a'.repeat(50)); // cut at the word boundary
  assert.equal(skillName('x'.repeat(80)).length, 64); // one long word: hard cut
  assert.equal(skillName('replay multi user rbac ui alur lengkap admin kelola user private share'), 'replay-multi-user-rbac-ui-alur-lengkap-admin-kelola-user-private');
});

test('SKILL.md has valid front matter, start URL, grouped steps and notes', () => {
  const md = guideSkill(guide, notes, meta);
  const [, front] = md.split('---\n');
  assert.match(front, /^name: alur-login-admin-user\n/);
  const desc = JSON.parse(front.match(/^description: (.*)$/m)![1]);
  assert.match(desc, /"Alur login: admin & user" di app\.test/);
  assert.match(md, /- Buka https:\/\/app\.test\/login/);
  assert.match(md, /### Halaman: Masuk \(https:\/\/app\.test\/login\)\n\n1\. Buka halaman \/login\n2\. Isi kolom Email/);
  assert.match(md, /\n   Catatan: Pakai email kantor\.\n   Bukan email pribadi\./);
  assert.match(md, /### Halaman: Beranda \(https:\/\/app\.test\/\)\n\n3\. Klik tombol <Masuk>/);
  assert.match(md, /Sumber: https:\/\/replay\.test\/recordings\/p\/r#panduan\n$/);
});

test('Markdown keeps descriptions inside their list item and adds the title', () => {
  const md = guideMarkdown(guide, notes, meta);
  assert.equal(md, "# Alur login: admin & user\n\n1. Buka halaman /login\n2. Isi kolom Email dengan 'a@b.c'\n\n   Pakai email kantor.\n   Bukan email pribadi.\n\n3. Klik tombol <Masuk>");
});

test('HTML escapes text and places each image with its step', () => {
  const html = guideHtml(guide, notes, meta, ['data:image/jpeg;base64,AAA', null, null]);
  assert.match(html, /Alur login: admin &amp; user/);
  assert.match(html, /Klik tombol &lt;Masuk&gt;/);
  assert.match(html, /Isi kolom Email dengan &#39;a@b\.c&#39;/);
  assert.equal((html.match(/<img /g) || []).length, 1);
  assert.ok(html.indexOf('data:image/jpeg;base64,AAA') > html.indexOf('Buka halaman /login'));
  assert.ok(html.indexOf('data:image/jpeg;base64,AAA') < html.indexOf('Isi kolom Email'));
  assert.match(html, /white-space:pre-line">Pakai email kantor\./);
});

test('highlight geometry and zoom match the on-screen rules', () => {
  assert.deepEqual(highlightGeometry(guide.steps[1]), { box: { x: 96, y: 196, w: 308, h: 48 }, point: null, ring: false });
  assert.deepEqual(highlightGeometry(guide.steps[2]), { box: null, point: { x: 640, y: 360 }, ring: true });
  assert.equal(guideZoom(guide.steps[0]), null); // goto: no zoom
  assert.equal(guideZoom(guide.steps[1]), null); // 300px-wide field already fills enough
  const small = guideZoom({ ...guide.steps[1], box: { x: 1200, y: 20, w: 60, h: 30 } })!;
  assert.equal(small.z, 1.8);
  assert.equal(small.left, 1280 - 1280 / 1.8); // clamped to the right edge
  assert.equal(small.top, 0);
});

test('only public, unmasked http(s) page URLs are linkable', () => {
  assert.equal(isLinkableUrl('https://app.test/login'), true);
  for (const u of ['http://127.0.0.1:3100/', 'http://localhost:5173/x', 'http://[::1]/', 'http://10.1.2.3/', 'http://172.20.0.1/', 'http://192.168.0.9/',
    'http://printer.local/', 'https://app.test/login?token=%5Bdisembunyikan%5D', 'https://app.test/?t=[disembunyikan]', 'javascript:alert(1)', null, '']) {
    assert.equal(isLinkableUrl(u), false, String(u));
  }
  assert.equal(isLinkableUrl('http://172.32.0.1/'), true);
});

test('steps with a test.step group are sectioned by it; skill shows no dead local URL', () => {
  const local: GuideData = { v: 1, steps: [
    { ...guide.steps[0], url: 'http://127.0.0.1:3100/login?mode=invite&token=%5Bdisembunyikan%5D', group: 'Masuk' },
    { ...guide.steps[1], url: 'http://127.0.0.1:3100/', group: 'Masuk' },
    { ...guide.steps[2], url: 'http://127.0.0.1:3100/', group: 'Buka folder' },
  ] };
  const secs = guideSections(local);
  assert.deepEqual(secs.map(s => [s.title, s.steps.length, s.group]), [['Masuk', 2, true], ['Buka folder', 1, true]]);
  assert.deepEqual(guideSections(guide).map(s => s.title), ['Masuk', 'Beranda']); // no groups: by page, as before
  const md = guideSkill(local, {}, meta);
  assert.doesNotMatch(md, /127\.0\.0\.1:3100\/login/);
  assert.match(md, /- Buka halaman \/login\?mode=invite&token=\[disembunyikan\] di aplikasi yang diuji/);
  assert.match(md, /### Masuk \(\/login\?mode=invite&token=\[disembunyikan\]\)/);
});

test('cleanGuide keeps group / inVideo / failed and drops other values', () => {
  const g = cleanGuide({ steps: [
    { text: 'a', action: 'click', group: 'Langkah 1', inVideo: false, failed: true },
    { text: 'b', action: 'click', group: '', inVideo: true, failed: 'yes' },
  ] })!;
  assert.equal(g.steps[0].group, 'Langkah 1'); assert.equal(g.steps[0].inVideo, false); assert.equal(g.steps[0].failed, true);
  assert.equal('group' in g.steps[1], false); assert.equal('inVideo' in g.steps[1], false); assert.equal('failed' in g.steps[1], false);
});
