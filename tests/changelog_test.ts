import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inlineParts, parseChangelog } from '../src/releases.ts';
import { parseRoute, routePath } from '../src/routes.ts';
import { KIT_VERSION } from '../shared/kitVersion.ts';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const releases = parseChangelog(read('CHANGELOG.md'));

test('the version is the same in package.json, package-lock.json and the top of CHANGELOG.md', () => {
  const { version } = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.deepEqual([lock.version, lock.packages[''].version, releases[0].version], [version, version, version]);
});

test('every "## " heading is a release, newest first, with notes', () => {
  assert.equal(releases.length, read('CHANGELOG.md').match(/^## /gm)?.length);
  const order = releases.map((r) => r.version.split('.').reduce((n, x) => n * 1000 + Number(x), 0));
  assert.deepEqual(order, [...new Set(order)].sort((a, b) => b - a));
  for (const [i, r] of releases.entries()) {
    assert.ok(r.blocks.length, r.version);
    assert.ok(Number.isFinite(Date.parse(r.date)) && (!i || r.date <= releases[i - 1].date), r.version);
  }
});

test('the newest kit named in the changelog is the kit being shipped', () => {
  assert.equal(releases.find((r) => r.kit)?.kit, KIT_VERSION);
});

test('parses lists, paragraphs, bold and code', () => {
  const [r] = parseChangelog('# X\n\nintro\n\n## 1.2.0 (2026-01-02): Judul\n\nKit `0123456789ab`\n\n- a\n- b\n\nTeks\n');
  assert.deepEqual(r, { version: '1.2.0', date: '2026-01-02', title: 'Judul', kit: '0123456789ab', blocks: [{ type: 'list', items: ['a', 'b'] }, { type: 'text', text: 'Teks' }] });
  assert.deepEqual(inlineParts('**A `b`:** pakai `x*y`').map((p) => [p.kind, p.text]), [['bold', 'A `b`:'], ['text', ' pakai '], ['code', 'x*y']]);
});

test('/changelog is a route', () => {
  assert.deepEqual(parseRoute('/changelog/'), { view: 'changelog' });
  assert.equal(routePath({ view: 'changelog' }), '/changelog');
});
