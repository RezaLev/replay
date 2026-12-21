import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GuideData } from '../shared/guide.ts';
import { guideHtml, guideMarkdown, guideSkill, guideZoom, highlightGeometry, skillName } from '../src/guideExport.ts';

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
