/**
 * Records the short clips for the "Mulai di sini" panel: public/getting-started/NN.webm (one per step).
 * Re-run after UI changes. Needs a running Replay (npm run dev) with at least one folder of recordings:
 *
 *   REPLAY_EMAIL=… REPLAY_PASSWORD=… node scripts/getting_started_videos.ts [baseUrl]
 *
 * Needs ffmpeg to cut the blank page at the start. Bump `?v=` in src/GettingStarted.tsx afterwards.
 * The signed-in email and folder path are replaced on screen, because the clips ship to every user.
 * ponytail: clips are committed as static assets (~1 MB each); move to R2 if they grow.
 */
import { chromium, type Page } from '@playwright/test';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { trimBlankStart } from './trim_blank_start.ts';

const base = process.argv[2] || 'http://127.0.0.1:5180';
const email = process.env.REPLAY_EMAIL;
const password = process.env.REPLAY_PASSWORD;
if (!email || !password) throw Error('Set REPLAY_EMAIL and REPLAY_PASSWORD.');
const out = path.resolve(import.meta.dirname, '..', 'public', 'getting-started');
const tmp = path.join(out, '.tmp');
const size = { width: 1100, height: 650 };

// Headless video has no cursor: draw a dot that follows the mouse and shrinks on click.
// Also swap personal details (email, local folder path) for neutral text.
const SETUP = (mail: string, folderPath: string) => `
addEventListener('DOMContentLoaded', () => {
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;z-index:2147483647;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgb(109 59 245/.35);border:2px solid #6D3BF5;pointer-events:none;transition:transform .15s;left:-50px;top:-50px';
  document.body.appendChild(d);
  addEventListener('mousemove', e => { d.style.left = e.clientX + 'px'; d.style.top = e.clientY + 'px'; }, true);
  addEventListener('mousedown', () => { d.style.transform = 'scale(.6)'; }, true);
  addEventListener('mouseup', () => { d.style.transform = ''; }, true);
  const swap = [[${JSON.stringify(mail)}, 'anda@perusahaan.com'], [${JSON.stringify(folderPath)}, '/home/anda/proyek-web']];
  const clean = () => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      for (const [a, b] of swap) if (a && n.nodeValue.includes(a)) n.nodeValue = n.nodeValue.split(a).join(b);
      if (/rk_[A-Za-z0-9]{3}/.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(/rk_[A-Za-z0-9_-]+/g, 'rk_••••••'); // API key prefixes
    }
    for (const el of document.querySelectorAll('[data-tip], [title]')) for (const [a, b] of swap) for (const k of ['data-tip', 'title']) { const v = el.getAttribute(k); if (v && a && v.includes(a)) el.setAttribute(k, v.split(a).join(b)); }
  };
  clean();
  new MutationObserver(clean).observe(document.body, { subtree: true, childList: true, characterData: true });
});`;

const wait = (page: Page, ms: number) => page.waitForTimeout(ms);
async function glide(page: Page, selector: string) {
  const box = await page.locator(selector).first().boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 25 });
  await wait(page, 300);
}
async function click(page: Page, selector: string) {
  await glide(page, selector);
  await page.locator(selector).first().click();
  await wait(page, 700);
}
async function scrollTo(page: Page, id: string) {
  await page.evaluate(i => document.getElementById(i)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), id);
  await wait(page, 1500);
}
const has = async (page: Page, selector: string) => (await page.locator(selector).count()) > 0;

const browser = await chromium.launch();
const probe = await browser.newContext({ baseURL: base });
const login = await probe.request.post('/api/auth/login', { data: { email, password } });
if (!login.ok()) throw Error(`Login gagal (${login.status()}).`);
const state = await probe.storageState();
const projects: { id: string; path: string; runs: { id: string; status: string; eventCount?: number }[] }[] = await (await probe.request.get('/api/replay/projects')).json();
await probe.close();
const folder = [...projects].filter(p => p.runs.length).sort((a, b) => b.runs.length - a.runs.length)[0];
if (!folder) throw Error('Butuh minimal satu folder berisi rekaman.');
// Richest passed recording (most steps/network/console), so the player clip has something to show.
const showcase = [...folder.runs].filter(r => r.status === 'passed').sort((a, b) => (b.eventCount || 0) - (a.eventCount || 0))[0] || folder.runs[0];

const clips: [string, (page: Page) => Promise<void>][] = [
  ['01', async page => { // API key
    await page.goto('/settings'); await wait(page, 800);
    await scrollTo(page, 'settings-api-keys');
    await click(page, '.set-keyform input');
    await page.keyboard.type('CI GitHub Actions', { delay: 60 }); await wait(page, 500);
    await glide(page, '.set-keyform button'); await wait(page, 1500);
  }],
  ['02', async page => { // first run: install the kit through an AI agent
    await page.goto('/panduan'); await wait(page, 1500);
    await scrollTo(page, 'guide-agent');
    if (await has(page, '#guide-setup-url')) await glide(page, '#guide-setup-url');
    await wait(page, 1000);
    await scrollTo(page, 'guide-manual'); await wait(page, 1000);
  }],
  ['03', async page => { // player
    await page.goto(`/recordings/${folder.id}/${showcase.id}`); await wait(page, 1500);
    await page.evaluate(() => document.querySelector('video')?.play()); await wait(page, 3000);
    for (const name of ['Network', 'Console']) {
      const tab = page.getByRole('tab', { name: new RegExp(name, 'i') });
      if (await tab.count()) { await glide(page, `[role=tab]:has-text("${name}")`); await tab.first().click(); await wait(page, 1500); }
    }
  }],
  ['04', async page => { // skema
    await page.goto(`/folders/${folder.id}`); await wait(page, 1500);
    await click(page, '.report-toggle'); await wait(page, 1500);
    if (await has(page, '.report-rerun')) { await glide(page, '.report-rerun'); await wait(page, 1000); }
    await click(page, '.export-btn'); await wait(page, 1000);
    await page.keyboard.press('Escape'); await wait(page, 400);
  }],
  ['05', async page => { // CI
    await page.goto('/panduan'); await wait(page, 1500);
    await scrollTo(page, 'guide-ci'); await wait(page, 1200);
    await page.mouse.wheel(0, 320); await wait(page, 1500);
  }],
  ['06', async page => { // share
    await page.goto(`/folders/${folder.id}`); await wait(page, 1500);
    const share = page.getByRole('button', { name: /^Bagikan$/ }).first();
    if (await share.count()) { await glide(page, 'button:has-text("Bagikan")'); await share.click(); await wait(page, 2500); }
    await page.keyboard.press('Escape'); await wait(page, 600);
  }],
];

rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
for (const [name, act] of clips) {
  const context = await browser.newContext({ baseURL: base, storageState: state, viewport: size, recordVideo: { dir: tmp, size } });
  await context.addInitScript(SETUP(email, folder.path));
  await context.addInitScript(() => { try { localStorage.setItem('replay.gs.mode', 'closed'); } catch { /* storage off */ } });
  const page = await context.newPage();
  await act(page);
  await wait(page, 500);
  await context.close();
  await page.video()!.saveAs(path.join(out, `${name}.webm`));
  trimBlankStart(path.join(out, `${name}.webm`));
  console.log(`getting-started/${name}.webm`);
}
await browser.close();
rmSync(tmp, { recursive: true, force: true });
