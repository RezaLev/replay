import test from 'node:test';
import assert from 'node:assert/strict';
import { readSpecs, specFilesOfFolder } from '../src/specScenarios.ts';

const read = (source: string, path = 'a.spec.ts', known: string[] = []) => readSpecs([{ path, source }], known);
const titles = (source: string, path?: string) => read(source, path).scenarios.map((s) => s.title);

test('describe nesting, modifiers, details argument and steps', () => {
  const r = read(`
    import { test, expect, type Page } from '@playwright/test';
    test.describe.configure({ mode: 'serial' });
    test.describe('Login', { tag: '@auth' }, () => {
      test.beforeEach(async ({ page }) => { await test.step('Bukan langkah tes', async () => {}); });
      test.describe(() => { test.only('email benar', { tag: '@smoke' }, async ({ page }) => {
        test.skip(process.env.CI === '1', 'alasan');
        await test.step('Buka  halaman', async () => { await test.step('Isi "email"', async () => {}); });
        // await test.step('komentar', async () => {});
        const re = /test.step('regex', x)/;
        await test.step(\`Klik \${process.env.X}\`, async () => {});
      }); });
      test.describe.parallel('Dalam', () => { test.fixme('belum', async () => {}); });
    });
    test.skip(({ browserName }) => browserName === 'webkit', 'tidak didukung');
  `);
  assert.deepEqual(r, {
    scenarios: [
      { title: 'a.spec.ts › Login › email benar', file: 'a.spec.ts', line: 6, langkah: ['Buka halaman', 'Isi "email"'] },
      { title: 'a.spec.ts › Login › Dalam › belum', file: 'a.spec.ts', line: 13, langkah: [] },
    ],
    skipped: [], errors: [],
  });
});

test('renamed and extended test functions', () => {
  assert.deepEqual(titles(`
    import { test as base } from '@playwright/test';
    import { test as setup, authTest } from './fixtures';
    export const admin = base.extend<{ x: number }>({ x: 1 });
    setup('siapkan', async () => {}); authTest('masuk', async () => {}); admin('kelola', async () => {});
    lain('bukan tes', async () => {});
  `), ['siapkan', 'masuk', 'kelola'].map((t) => `a.spec.ts › ${t}`));
});

test('titles from constants and loops over literal lists; runtime titles are reported, not guessed', () => {
  const r = read(`
    import { test } from '@playwright/test';
    const area = 'Bayar', cards = [{ name: 'Visa', ok: true }, { name: 'BCA', ok: false }] as const;
    test.describe(area + ' kartu', () => {
      for (const { name, ok } of cards) test(\`\${name}: \${ok}\`, async () => {});
      ['a', 'b'].forEach((x, i) => { test(\`\${i + 1} \${x}\`, async () => {}); });
      [1, 2].forEach((n) => test(\`ke-\${n}\`, async () => { for (const s of ['x', 'y']) await test.step('langkah ' + s, async () => {}); }));
    });
    for (const user of loadUsers()) test(\`user \${user}\`, async () => {});
    function buat(area: string) { test(area, async () => {}); }
    test.describe(process.env.NAMA!, () => { test('di dalam', async () => {}); });
  `);
  assert.deepEqual(r.scenarios.map((s) => s.title), ['Visa: true', 'BCA: false', '1 a', '2 b', 'ke-1', 'ke-2'].map((t) => `a.spec.ts › Bayar kartu › ${t}`));
  assert.deepEqual(r.scenarios[5].langkah, ['langkah x', 'langkah y']);
  assert.deepEqual(r.skipped, ['a.spec.ts:9', 'a.spec.ts:10', 'a.spec.ts:11']);
});

test('tsx, plain js and broken files', () => {
  assert.deepEqual(titles("test('komponen', async ({ mount }) => { await mount(<App<string> a={1} />); });", 'b.spec.tsx'), ['b.spec.tsx › komponen']);
  assert.deepEqual(titles("const { test } = require('@playwright/test'); test('cjs', async () => {});", 'c.spec.js'), ['c.spec.js › cjs']);
  assert.deepEqual(readSpecs([{ path: 'x.spec.ts', source: "test('a', () => {\n  ((" }, { path: 'y.spec.ts', source: "test('b', () => {});" }]).scenarios.map((s) => s.title), ['y.spec.ts › b']);
  assert.match(read("test('a', () => {\n  ((").errors[0], /^a\.spec\.ts:\d/);
});

test('the path of existing recordings is used when the file has a test in common with it', () => {
  const source = "test('masuk', async () => {}); test('keluar', async () => {});";
  const at = (path: string, known: string[]) => read(source, path, known).scenarios.map((s) => s.title);
  assert.deepEqual(at('login.spec.ts', ['auth/login.spec.ts › masuk', 'lain/login.spec.ts › beda']), ['auth/login.spec.ts › masuk', 'auth/login.spec.ts › keluar']);
  assert.deepEqual(at('e2e/login.spec.ts', ['login.spec.ts › masuk']), ['login.spec.ts › masuk', 'login.spec.ts › keluar']);
  // no test in common, or two equally good candidates: keep the path as picked
  assert.equal(at('auth/login.spec.ts', ['login.spec.ts › beda'])[0], 'auth/login.spec.ts › masuk');
  assert.equal(at('login.spec.ts', ['a/login.spec.ts › masuk', 'b/login.spec.ts › masuk'])[0], 'login.spec.ts › masuk');
});

test('a picked folder: only test files, relative to testDir of playwright.config', () => {
  const files = ['playwright.config.ts', 'e2e/a.spec.ts', 'e2e/sub/b.test.tsx', 'e2e/util.ts', 'src/c.test.ts', 'node_modules/x/d.spec.ts'].map((path) => ({ path }));
  const paths = (config?: string) => specFilesOfFolder(files, config).map((f) => f.path);
  assert.deepEqual(paths("export default defineConfig({ testDir: './e2e/' })"), ['a.spec.ts', 'sub/b.test.tsx']);
  assert.deepEqual(paths(), ['e2e/a.spec.ts', 'e2e/sub/b.test.tsx', 'src/c.test.ts']);
});
