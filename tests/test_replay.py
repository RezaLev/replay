import base64
import contextlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import zipfile
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import collect
import collect_mobile
import trace_capture
import localize
import build_kit


def make_trace(path):
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('0-trace.trace', '\n'.join([
            json.dumps({'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 50_000}),
            json.dumps({'type': 'screencast-frame', 'pageId': 'p1', 'timestamp': 100}),
            json.dumps({'type': 'console', 'pageId': 'p1', 'messageType': 'error', 'text': 'boom', 'time': 200}),
        ]))
        z.writestr('test.trace', '\n'.join([
            json.dumps({'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 50_000}),
            json.dumps({'type': 'before', 'method': 'test.step', 'title': 'Login', 'startTime': 300}),
        ]))
        z.writestr('0-trace.network', '\n'.join([
            json.dumps({'snapshot': {'_resourceType': 'fetch', 'pageref': 'p1', 'startedDateTime': '2026-01-01T00:00:00.000Z',
                                     'request': {'method': 'GET', 'url': 'http://x.test/api', 'postData': None},
                                     'response': {'status': 200, 'content': {'mimeType': 'application/json', 'text': '{"ok":true}'}}}}),
            json.dumps({'snapshot': {'_resourceType': 'document', 'pageref': 'p1', 'startedDateTime': '2026-01-01T00:00:00.000Z',
                                     'request': {'method': 'GET', 'url': 'http://x.test/'}, 'response': {'status': 200}}}),
        ]))


class TraceCaptureTest(unittest.TestCase):
    def test_capture_extracts_events_and_video_start(self):
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'
            make_trace(trace)
            result = trace_capture.capture(trace)
        kinds = {(e.get('type'), e.get('metode'), e.get('langkah')) for e in result['events']}
        self.assertIn(('console', None, None), kinds)
        self.assertIn((None, None, 'Login'), kinds)
        self.assertIn((None, 'GET', None), kinds)
        self.assertTrue(result['videoStart'])
        network = [e for e in result['events'] if e.get('metode')]
        self.assertEqual(len(network), 1)  # document request filtered out
        self.assertEqual(network[0]['response'], {'ok': True})

    def test_body_reads_playwright_sha1_resources(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'trace.zip'
            with zipfile.ZipFile(path, 'w') as z:
                z.writestr('resources/aaa.json', json.dumps({'email': 'a@b.test', 'password': 'rahasia'}))
                z.writestr('resources/bbb.json', json.dumps({'ok': True}))
            with zipfile.ZipFile(path) as z:
                req = trace_capture.body(z, {'mimeType': 'application/json', 'text': '', '_sha1': 'aaa.json'})
                res = trace_capture.body(z, {'mimeType': 'application/json; charset=utf-8', 'size': 11, '_sha1': 'bbb.json'})
                self.assertEqual(req['email'], 'a@b.test')
                self.assertNotEqual(req['password'], 'rahasia')
                self.assertEqual(res, {'ok': True})
                self.assertIsNone(trace_capture.body(z, {'mimeType': 'application/json', 'size': -1}))
                self.assertEqual(trace_capture.body(z, {'mimeType': 'text/html', '_sha1': 'bbb.json'}), '[Konten non-JSON tidak disertakan]')

    def test_scrub_hides_secrets(self):
        value = trace_capture.scrub({'password': 'rahasia', 'nested': {'api_key': 'x', 'ok': 1}})
        self.assertEqual(value['password'], '[disembunyikan]')
        self.assertEqual(value['nested']['api_key'], '[disembunyikan]')
        self.assertEqual(value['nested']['ok'], 1)

    def test_capture_falls_back_to_playwright_actions_without_test_step(self):
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'
            with zipfile.ZipFile(trace, 'w') as z:
                z.writestr('0-trace.trace', '\n'.join([
                    json.dumps({'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 50_000}),
                    json.dumps({'type': 'screencast-frame', 'pageId': 'p1', 'timestamp': 100}),
                    json.dumps({'type': 'before', 'apiName': 'page.goto', 'title': 'Navigate to "/login"', 'startTime': 150, 'params': {'url': 'http://app.test/login'}}),
                    json.dumps({'type': 'before', 'apiName': 'locator.fill', 'title': 'Fill "secret_pw" locator(\'#pw\')', 'startTime': 250, 'params': {'selector': '#pw', 'value': 'secret_pw'}}),
                    json.dumps({'type': 'before', 'apiName': 'locator.click', 'title': 'Click button[type=submit]', 'startTime': 350, 'params': {'selector': 'button[type=submit]'}}),
                ]))
                z.writestr('test.trace', json.dumps({'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 50_000}))
            result = trace_capture.capture(trace)
        self.assertFalse(result['hasExplicitSteps'])
        steps = [e for e in result['events'] if e.get('langkah')]
        self.assertEqual(len(steps), 3)
        self.assertTrue(all(s.get('perkiraan') for s in steps))
        self.assertEqual(steps[1]['langkah'], 'Isi #pw')
        self.assertNotIn('secret_pw', json.dumps(steps))


class CollectTest(unittest.TestCase):
    def test_collect_writes_run_and_preserves_annotations(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / 'recordings'
            project = Path(d) / 'my-project'
            project.mkdir()
            evidence = Path(d) / 'report'
            evidence.mkdir()
            trace = evidence / 'trace.zip'
            make_trace(trace)
            video = evidence / 'video.webm'
            video.write_bytes(b'fake')
            timeline = {'events': [{'langkah': 'Langkah A', 'waktu': '2026-01-01T00:00:00Z'}]}
            report = {
                'suites': [{'title': 'suite', 'specs': [{'title': 'spec', 'tests': [{
                    'projectName': 'chromium',
                    'results': [{'status': 'passed', 'startTime': '2026-01-01T00:00:00Z', 'duration': 1200,
                                 'steps': [{'title': 'Langkah A', 'duration': 500}],
                                 'attachments': [
                                     {'name': 'trace', 'path': str(trace)},
                                     {'name': 'video', 'contentType': 'video/webm', 'path': str(video)},
                                     {'name': 'Replay timeline', 'contentType': 'application/json',
                                      'body': base64.b64encode(json.dumps(timeline).encode()).decode()},
                                 ]}]}]}]}],
            }
            report_path = evidence / 'report.json'
            report_path.write_text(json.dumps(report))
            count = collect.collect(report_path, project, 'Judul', root=root)
            self.assertEqual(count, 1)
            runs = list((root / collect.hashlib.sha256(str(project.resolve()).encode()).hexdigest()[:16]).iterdir())
            run_dirs = [p for p in runs if p.is_dir() and len(p.name) == 20]
            self.assertEqual(len(run_dirs), 1)
            meta = json.loads((run_dirs[0] / 'run.json').read_text(encoding='utf-8'))
            self.assertEqual(meta['status'], 'passed')
            self.assertTrue(meta['video'].endswith('video.webm'))
            self.assertTrue((run_dirs[0] / 'video.webm').exists())
            self.assertTrue(meta['videoStart'])
            # simulate user annotation and custom folder rename then recollect
            meta['annotations'] = {'0': 'perhatian di sini'}
            (run_dirs[0] / 'run.json').write_text(json.dumps(meta))
            proj_file = run_dirs[0].parent / 'project.json'
            proj_data = json.loads(proj_file.read_text(encoding='utf-8'))
            proj_data['name'] = 'Folder Kustom'
            proj_file.write_text(json.dumps(proj_data))
            collect.collect(report_path, project, 'Judul', root=root)
            meta2 = json.loads((run_dirs[0] / 'run.json').read_text(encoding='utf-8'))
            self.assertEqual(meta2['annotations'], {'0': 'perhatian di sini'})
            self.assertEqual(json.loads(proj_file.read_text(encoding='utf-8'))['name'], 'Folder Kustom')

    def test_collect_prefers_replay_timeline_over_inferred_trace_actions(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / 'recordings'
            project = Path(d) / 'my-project'
            project.mkdir()
            evidence = Path(d) / 'report'
            evidence.mkdir()
            trace = evidence / 'trace.zip'
            with zipfile.ZipFile(trace, 'w') as z:
                z.writestr('0-trace.trace', '\n'.join([
                    json.dumps({'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 50_000}),
                    json.dumps({'type': 'screencast-frame', 'pageId': 'p1', 'timestamp': 100}),
                    json.dumps({'type': 'before', 'apiName': 'page.goto', 'title': 'Navigate to "/"', 'startTime': 150}),
                ]))
                z.writestr('test.trace', json.dumps({'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 50_000}))
            timeline = {'events': [{'langkah': 'Langkah Eksplisit', 'waktu': '2026-01-01T00:00:00Z'}]}
            report = {
                'suites': [{'title': 's', 'specs': [{'title': 't', 'tests': [{
                    'projectName': 'chromium',
                    'results': [{'status': 'passed', 'startTime': '2026-01-01T00:00:00Z', 'duration': 500,
                                 'attachments': [
                                     {'name': 'trace', 'path': str(trace)},
                                     {'name': 'Replay timeline', 'contentType': 'application/json',
                                      'body': base64.b64encode(json.dumps(timeline).encode()).decode()},
                                 ]}]}]}]}],
            }
            report_path = evidence / 'report.json'
            report_path.write_text(json.dumps(report))
            collect.collect(report_path, project, 'Judul', root=root)
            proj_id = collect.hashlib.sha256(str(project.resolve()).encode()).hexdigest()[:16]
            run_dir = next(p for p in (root / proj_id).iterdir() if p.is_dir())
            meta = json.loads((run_dir / 'run.json').read_text(encoding='utf-8'))
            step_names = [e['langkah'] for e in meta['events'] if e.get('langkah')]
            self.assertEqual(step_names, ['Langkah Eksplisit'])


class BuildKitTest(unittest.TestCase):
    def test_build_zip_contains_complete_starter_kit(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / 'replay-agent-kit.zip'
            build_kit.build_zip(out)
            self.assertTrue(out.is_file())
            with zipfile.ZipFile(out, 'r') as zf:
                names = set(zf.namelist())
                for required in (
                    'README.md',
                    'skills/replay/SKILL.md',
                    'skills/replay/scripts/collect.py',
                    'skills/replay/scripts/trace_capture.py',
                    'skills/replay/scripts/localize.py',
                    'skills/replay/scripts/run_playwright_replay.mjs',
                    'skills/replay-mobile/SKILL.md',
                    'skills/replay/scripts/device_choice.mjs',
                    'skills/replay/scripts/mac_camera.mjs',
                    'skills/replay/scripts/mac_camera.swift',
                    'skills/replay/scripts/win_camera.mjs',
                    'skills/replay/scripts/win_camera.cs',
                    'skills/replay-desktop/SKILL.md',
                    'skills/replay/scripts/record_electron.cjs',
                    'mcp/mcp-config.example.json',
                    'ci/github-actions-replay.yml',
                    'rules/AGENTS-replay-snippet.md',
                ):
                    self.assertIn(required, names)
                skill = zf.read('skills/replay/SKILL.md').decode()
            self.assertIn('guideUploadUrls', skill)  # MCP path carries Panduan images via presigned URLs

    def test_agent_setup_lists_every_script_in_the_zip(self):
        setup = (Path(build_kit.ROOT) / 'public' / 'agent-setup.txt').read_text(encoding='utf-8')
        scripts = [p.name for p in (Path(build_kit.KIT_DIR) / 'skills/replay/scripts').iterdir() if p.is_file()]
        for name in [Path(arcname).name for _, arcname, _ in build_kit.EXTRA_FILES] + scripts:
            self.assertIn(name, setup)

    def test_setup_asks_what_to_test_and_mobile_asks_the_device(self):
        setup = (Path(build_kit.ROOT) / 'public' / 'agent-setup.txt').read_text(encoding='utf-8')
        self.assertLess(setup.index('mau menguji apa? (wajib)'), setup.index('## Langkah 1'))  # before anything is installed
        mobile = (Path(build_kit.KIT_DIR) / 'skills/replay-mobile/SKILL.md').read_text(encoding='utf-8')
        for option in ('--device emulator', '--device wireless', '--device usb', '--save-device', '--forget-device', '--devices'):
            self.assertIn(option, mobile)

    def test_setup_offers_desktop_and_asks_before_recording_the_screen(self):
        root, kit = Path(build_kit.ROOT), Path(build_kit.KIT_DIR)
        setup = (root / 'public' / 'agent-setup.txt').read_text(encoding='utf-8')
        desktop = (kit / 'skills/replay-desktop/SKILL.md').read_text(encoding='utf-8')
        self.assertNotIn('belum tersedia', setup)
        self.assertIn('**Electron**, **macOS asli**, atau **Windows asli**?', setup)
        for doc in (setup, desktop, (root / 'README.md').read_text(encoding='utf-8'), (root / 'src/Guide.tsx').read_text(encoding='utf-8')):
            self.assertNotIn('belum diuji di aplikasi sungguhan', doc); self.assertIn('--allow-screen', doc)
        runner = (kit / 'skills/replay/scripts/run_appium_replay.mjs').read_text(encoding='utf-8')
        for option in ('--mac', '--windows', '--allow-screen'):
            self.assertIn(option, desktop); self.assertIn(option, runner)


class LocalizeTest(unittest.TestCase):
    def test_actions(self):
        self.assertEqual(localize.localize_action('Navigate', {'url': '/login'}), 'Buka halaman /login')
        self.assertEqual(localize.localize_action('Click', {'locator': "getByRole('button', { name: /sign in|log in/i })"}),
                         'Klik tombol **sign in / log in**')
        self.assertEqual(localize.localize_action('Fill "a@b.c"', {'locator': "locator('input[name=\"email\"]')", 'value': 'a@b.c'}),
                         "Isi kolom **email** dengan 'a@b.c'")

    def test_regex_names_read_as_text(self):
        for regex, text in {
            r'/RBIA( \d+)?/': 'RBIA', r'/^RBIA(?:\s+\d+)?$/i': 'RBIA', r'/^Langkah /': 'Langkah',
            r'/Log pengujian|Buka replay/': 'Log pengujian / Buka replay', r'/^(Simpan|Kirim data)$/': 'Simpan / Kirim data',
            r'/(sign|log) in/i': 'sign/log in', r'/Halaman \d+ dari \d{1,3}/': 'Halaman … dari …',
            r'/^Hapus .* folder.*$/': 'Hapus … folder', r'/Hapus [^/]+ folder/': 'Hapus … folder', r'/[\s\S]*Selesai/': 'Selesai',
            r'/Log\s*in/': 'Log in', r'/log[ -]in/': 'log in', r'/[Ss]impan/': 'Simpan', r'/186[.,]000/': '186.000', r'/files?\b/': 'file',
            r'/Rp 3.000 \(lunas\)\?/': 'Rp 3.000 (lunas)?', r'/a\/b \+ c/': 'a/b + c', r'/Simpan(?! semua)/': 'Simpan',
            r'/(?<nama>Budi|Ani|)Simpan/': 'Simpan', r'/caf\u00e9/': 'café', r'/\+/': '+',
            r'/^\d+$/': r'/^\d+$/', '/.*/': '/.*/',  # nothing readable: the pattern itself
        }.items():
            self.assertEqual(localize._clean(regex), text, regex)
        for junk in ('/(/', '/)/', '/[/', '/a(b|/', '/x{/', '/(?/', '/*/', '/\\/', '//'):
            self.assertTrue(localize._clean(junk), junk)  # odd input: no crash, never an empty name
        self.assertEqual(localize.localize_action('Click', {'locator': "getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /RBIA( \\d+)?/ })"}),
                         'Klik tautan **RBIA** di navigasi **Main**')
        # commas, quotes, parentheses and slashes inside a regex are not locator syntax
        for loc, text in {
            "getByText(/Halo, Budi/)": "teks 'Halo, Budi'", "getByText(/it's ok/).first()": "teks 'it's ok' pertama",
            r"getByRole('row', { name: /a \(b/ }).getByRole('button', { name: /Hapus [^/]+ ini/, exact: true })": 'tombol **Hapus … ini** pada baris **a (b**',
            "locator('a/b, c').getByText('x/y')": "teks 'x/y'",
        }.items():
            self.assertEqual(localize.describe_locator(loc)[0], text)

    def test_password_is_masked(self):
        text = localize.localize_action('Fill "hunter2"', {'locator': "locator('input[name=\"password\"]')", 'value': 'hunter2'})
        self.assertNotIn('hunter2', text)
        self.assertIn(localize.MASK, text)

    def test_typed_text_is_its_own_sentence_and_masked_in_secret_fields(self):
        # pressSequentially/type show up as 'Type "x"' — not as "Tekan tombol ''"
        self.assertEqual(localize.localize_action('Type "sandi"', {'locator': "getByRole('searchbox', { name: 'Cari' })", 'text': 'sandi'}),
                         "Ketik 'sandi' di searchbox **Cari**")
        self.assertEqual(localize.localize_action('Press sequentially "abc"', {'locator': "getByRole('textbox', { name: 'Kode' })"}),
                         "Ketik 'abc' di kolom isian **Kode**")
        text = localize.localize_action('Type "hunter2"', {'locator': "locator('input[name=\"password\"]')", 'text': 'hunter2'})
        self.assertNotIn('hunter2', text)
        self.assertIn(localize.MASK, text)

    def test_expect(self):
        self.assertEqual(localize.localize_expect('toHaveURL', {}, '/dashboard/'), 'Alamat halaman sesuai /dashboard/')
        self.assertEqual(localize.localize_expect('toBeVisible', {'locator': "getByRole('heading', { name: /x/i })"}),
                         'Judul **x** terlihat di layar')
        self.assertEqual(localize.matcher_arg("  await expect(page).toHaveURL(/dashboard/)", 'toHaveURL'), '/dashboard/')

    def test_expect_filter_and_source_fallback(self):
        loc = "getByTestId('item').filter({ hasText: 'My first item' })"
        self.assertEqual(localize.localize_expect('toBeVisible', {'locator': loc}),
                         "Elemen **item** yang memuat teks 'My first item' terlihat di layar")
        self.assertEqual(localize.localize_expect('toHaveCount', {'locator': loc}, '0'),
                         "Jumlah elemen **item** yang memuat teks 'My first item' adalah 0")
        self.assertEqual(localize.localize_expect('toBeVisible', {'locator': "getByRole('button').first()"}),
                         'Tombol pertama terlihat di layar')
        # no locator in the trace -> read it from the spec line
        self.assertEqual(localize.localize_expect('toBeVisible', {}, '', "  await expect(page.getByText('No items yet.')).toBeVisible()"),
                         "Teks 'No items yet.' terlihat di layar")
        self.assertEqual(localize.localize_expect('toBeVisible', {}, '', """  await expect.soft(page.locator('input[name="username"]')).toBeVisible();"""),
                         'Kolom **username** terlihat di layar')

    def test_plain_error(self):
        self.assertEqual(localize.plain_error('Expected: "a"\nReceived: "b"'), 'Diharapkan "a", tetapi yang tampil "b"')
        self.assertIsNone(localize.plain_error(''))


class SkemaTest(unittest.TestCase):
    def test_collect_writes_skema_json(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            trace = d / 'trace.zip'
            with zipfile.ZipFile(trace, 'w') as z:
                z.writestr('test.trace', '\n'.join([
                    json.dumps({'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 0}),
                    json.dumps({'type': 'before', 'callId': 'c1', 'method': 'pw:api', 'title': 'Navigate', 'params': {'url': '/login'}, 'startTime': 10}),
                    json.dumps({'type': 'before', 'callId': 'c2', 'method': 'expect', 'title': 'Expect "toBeVisible"',
                                'params': {'locator': "getByText('Hi')"}, 'startTime': 20}),
                ]))
            report = d / 'report.json'
            report.write_text(json.dumps({'suites': [{'title': 'a.spec.ts', 'specs': [{'title': 'ok', 'tests': [{
                'projectName': 'chromium', 'results': [{'status': 'passed', 'startTime': '2026-01-01T00:00:00Z', 'duration': 5,
                                                         'attachments': [{'name': 'trace', 'contentType': 'application/zip', 'path': str(trace)}]}]}]}]}]}))
            root = d / 'rec'
            self.assertEqual(collect.collect(report, d, 'T', root=root), 1)
            skema = json.loads(next(root.glob('*/*/skema.json')).read_text(encoding='utf-8'))
            self.assertEqual(skema['langkah'], ['Buka halaman /login'])
            self.assertEqual(skema['ekspektasi'], ["Teks 'Hi' terlihat di layar"])
            self.assertIsNone(skema['bukti'])


def fake_jpg(tag):
    """Stand-in for a painted screencast JPEG: big enough not to count as a blank (flat) frame."""
    return b'\xff\xd8\xff' + tag + bytes(range(256)) * 40 + b'\xff\xd9'


def make_guide_trace(path):
    """Synthetic trace: goto, fill email, fill password, click (slow actionability), a hidden hook click."""
    jpg = fake_jpg
    ctx = {'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 1000, 'options': {'viewport': {'width': 1280, 'height': 800}}}
    snap = lambda cid, url: {'type': 'frame-snapshot', 'snapshot': {'callId': cid, 'phase': 'before', 'pageId': 'p1', 'frameUrl': url, 'isMainFrame': True, 'viewport': {'width': 1280, 'height': 800}}}
    ctx_lines = [
        ctx,
        {'type': 'screencast-frame', 'pageId': 'p1', 'file': 'screencast/f1.jpeg', 'width': 1280, 'height': 800, 'timestamp': 1100},
        {'type': 'before', 'callId': 'c0', 'class': 'Frame', 'method': 'click', 'startTime': 1090, 'params': {'selector': '#hook'}},
        {'type': 'before', 'callId': 'c1', 'class': 'Frame', 'method': 'fill', 'startTime': 1200, 'params': {'selector': 'x', 'value': 'rahasia@x.test'}},
        snap('c1', 'http://app.test/login?token=abc'),
        {'type': 'log', 'callId': 'c1', 'time': 1210, 'message': 'attempting fill action'},
        {'type': 'input', 'callId': 'c1', 'box': {'x': 10, 'y': 20, 'width': 300, 'height': 40}},
        {'type': 'before', 'callId': 'c2', 'class': 'Frame', 'method': 'fill', 'startTime': 1300, 'params': {'selector': 'y', 'value': 'sandi-super'}},
        {'type': 'log', 'callId': 'c2', 'time': 1310, 'message': 'attempting fill action'},
        {'type': 'input', 'callId': 'c2', 'box': {'x': 10, 'y': 80, 'width': 300, 'height': 40}},
        {'type': 'screencast-frame', 'pageId': 'p1', 'file': 'screencast/f2.jpeg', 'width': 1280, 'height': 800, 'timestamp': 1400},
        {'type': 'before', 'callId': 'c3', 'class': 'Frame', 'method': 'click', 'startTime': 1500, 'params': {'selector': 'b'}},
        snap('c3', 'http://app.test/login'),
        {'type': 'log', 'callId': 'c3', 'time': 1505, 'message': 'attempting click action'},
        {'type': 'screencast-frame', 'pageId': 'p1', 'file': 'screencast/f3.jpeg', 'width': 1280, 'height': 800, 'timestamp': 1600},
        {'type': 'input', 'callId': 'c3', 'point': {'x': 160, 'y': 150}, 'box': {'x': 10, 'y': 140, 'width': 300, 'height': 20}},
        {'type': 'log', 'callId': 'c3', 'time': 1650, 'message': '  performing click action'},
        {'type': 'screencast-frame', 'pageId': 'p1', 'file': 'screencast/f4.jpeg', 'width': 1280, 'height': 800, 'timestamp': 1700},
    ]
    test_lines = [
        ctx,
        {'type': 'before', 'callId': 'h', 'method': 'hook', 'title': 'Before Hooks', 'startTime': 1000},
        {'type': 'before', 'callId': 'c0', 'parentId': 'h', 'method': 'pw:api', 'title': 'Click', 'params': {'locator': "locator('#hook')"}, 'startTime': 1090},
        {'type': 'before', 'callId': 'c1', 'method': 'pw:api', 'title': 'Fill "rahasia@x.test"', 'params': {'locator': "getByLabel('Email')", 'value': 'rahasia@x.test'}, 'startTime': 1200},
        {'type': 'before', 'callId': 'c2', 'method': 'pw:api', 'title': 'Fill "sandi-super"', 'params': {'locator': "getByLabel('Kata sandi')", 'value': 'sandi-super'}, 'startTime': 1300},
        {'type': 'before', 'callId': 'c3', 'method': 'pw:api', 'title': 'Click', 'params': {'locator': "getByRole('button', { name: 'Masuk' })"}, 'startTime': 1500},
    ]
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('0-trace.trace', '\n'.join(json.dumps(x) for x in ctx_lines))
        z.writestr('test.trace', '\n'.join(json.dumps(x) for x in test_lines))
        for i in range(1, 5): z.writestr(f'screencast/f{i}.jpeg', jpg(str(i).encode()))


class GuideTest(unittest.TestCase):
    def test_guide_steps_frames_boxes_and_no_leaks(self):
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'
            make_guide_trace(trace)
            result = trace_capture.capture(trace)
        g = result['guide']; imgs = result['guideImages']
        self.assertEqual(g['v'], 1)
        self.assertEqual([s['action'] for s in g['steps']], ['fill', 'fill', 'click'])  # hook click skipped
        self.assertEqual([s['n'] for s in g['steps']], [1, 2, 3])
        email, pw, click = g['steps']
        self.assertEqual(email['box'], {'x': 10, 'y': 20, 'w': 300, 'h': 40})
        self.assertIsNone(email['point'])
        self.assertEqual(click['point'], {'x': 160, 'y': 150})
        self.assertEqual(click['viewport'], {'w': 1280, 'h': 800})
        self.assertEqual(email['url'], 'http://app.test/login?token=%5Bdisembunyikan%5D')
        self.assertTrue(email['waktu'].endswith('Z'))
        # frame choice: last frame at/before the moment the action is performed (not before.startTime)
        self.assertEqual(email['image'], '001.jpg'); self.assertEqual(imgs['001.jpg'], fake_jpg(b'1'))
        self.assertEqual(imgs['002.jpg'], fake_jpg(b'1'))
        self.assertEqual(imgs['003.jpg'], fake_jpg(b'3'))  # f3@1600 <= performing@1650; f4@1700 is after
        self.assertEqual(click['text'], 'Klik tombol Masuk')
        blob = json.dumps(g, ensure_ascii=False)
        self.assertNotIn('sandi-super', blob); self.assertNotIn('abc', blob)
        self.assertIn('Isi kolom Kata sandi', pw['text'])

    def test_collect_writes_guide_files_and_cleans_stale(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d); trace = d / 'trace.zip'; make_guide_trace(trace)
            report = d / 'report.json'
            report.write_text(json.dumps({'suites': [{'title': 'a', 'specs': [{'title': 'ok', 'tests': [{
                'projectName': 'chromium', 'results': [{'status': 'passed', 'startTime': '2026-01-01T00:00:00Z', 'duration': 5,
                                                         'attachments': [{'name': 'trace', 'path': str(trace)}]}]}]}]}]}))
            root = d / 'rec'
            collect.collect(report, d, 'T', root=root)
            run = next(root.glob('*/*/guide.json')).parent
            (run / 'guide' / '099.jpg').write_bytes(b'stale')
            guide = json.loads((run / 'guide.json').read_text(encoding='utf-8'))
            self.assertNotIn('images', guide)
            self.assertEqual(sorted(p.name for p in (run / 'guide').iterdir()), ['001.jpg', '002.jpg', '003.jpg', '099.jpg'])
            collect.collect(report, d, 'T', root=root)
            self.assertEqual(sorted(p.name for p in (run / 'guide').iterdir()), ['001.jpg', '002.jpg', '003.jpg'])

    def test_write_guide_accepts_webp_and_cleans_both_extensions(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d); (folder / 'guide').mkdir()
            for n in ('001.jpg', '002.webp', '003.webp'): (folder / 'guide' / n).write_bytes(b'stale')
            guide = {'v': 1, 'steps': [{'n': 1, 'image': '001.webp'}, {'n': 2, 'image': '002.jpg'}]}
            collect.write_guide(folder, guide, {'001.webp': b'W', '002.jpg': b'J', 'evil.webp': b'x', '010.png': b'x'})
            self.assertEqual(sorted(p.name for p in (folder / 'guide').iterdir()), ['001.webp', '002.jpg'])

    def test_guide_payload_mixed_extensions_and_sizes(self):
        guide = {'v': 1, 'steps': [{'n': 1, 'image': '001.webp'}, {'n': 2, 'image': '002.jpg'}, {'n': 3, 'image': '003.webp'}]}
        out = collect.guide_payload(guide, {'001.webp': b'x' * (5 * 1024 * 1024), '002.jpg': b'x' * (2 * 1024 * 1024), '003.webp': b'y' * 1000})
        self.assertEqual(sorted(out['images']), ['001.webp', '003.webp'])  # 002 over budget, later small image still fits
        self.assertIsNone(out['steps'][1]['image'])

    def test_guide_payload_drops_images_over_budget(self):
        guide = {'v': 1, 'steps': [{'n': 1, 'image': '001.jpg'}, {'n': 2, 'image': '002.jpg'}]}
        big = b'x' * (4 * 1024 * 1024)
        out = collect.guide_payload(guide, {'001.jpg': big, '002.jpg': big})
        self.assertEqual(list(out['images']), ['001.jpg'])
        self.assertIsNone(out['steps'][1]['image'])
        self.assertEqual(guide['steps'][1]['image'], '002.jpg')  # input not mutated


def make_modern_trace(path, with_box=False):
    """Playwright >= 1.58 style: input events only reference an `input@<callId>` DOM snapshot (no box)."""
    ctx = {'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 1000, 'options': {'viewport': {'width': 1280, 'height': 720}}}
    html = ['HTML', {}, ['HEAD', {}, ['LINK', {'rel': 'stylesheet', 'href': '/a.css'}]], ['BODY', {}, ['INPUT', {'__playwright_target__': ''}]]]
    snap = lambda cid: {'type': 'frame-snapshot', 'snapshot': {'callId': cid, 'snapshotName': f'input@{cid}', 'pageId': 'p1', 'frameId': 'f1', 'frameUrl': 'http://app.test/login',
                        'isMainFrame': True, 'html': html, 'viewport': {'width': 1280, 'height': 720}, 'timestamp': 1210, 'resourceOverrides': []}}
    lines = [
        ctx,
        {'type': 'screencast-frame', 'pageId': 'p1', 'file': 'screencast/f1.jpeg', 'width': 800, 'height': 450, 'timestamp': 1100},
        {'type': 'before', 'callId': 'c1', 'class': 'Frame', 'method': 'fill', 'startTime': 1200, 'params': {'selector': 'x', 'value': 'v'}},
        {'type': 'log', 'callId': 'c1', 'time': 1210, 'message': 'attempting fill action'},
        snap('c1'),
        {'type': 'input', 'callId': 'c1', 'inputSnapshot': 'input@c1', **({'box': {'x': 1, 'y': 2, 'width': 3, 'height': 4}} if with_box else {})},
        {'type': 'before', 'callId': 'c2', 'class': 'Frame', 'method': 'click', 'startTime': 1300, 'params': {'selector': 'b'}},
        {'type': 'log', 'callId': 'c2', 'time': 1310, 'message': 'attempting click action'},
        snap('c2'),
        {'type': 'input', 'callId': 'c2', 'inputSnapshot': 'input@c2'},
    ]
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('0-trace.trace', '\n'.join(json.dumps(x) for x in lines))
        z.writestr('0-trace.network', json.dumps({'type': 'resource-snapshot', 'snapshot': {'_resourceType': 'stylesheet', '_monotonicTime': 1005, '_frameref': 'f1',
            'request': {'method': 'GET', 'url': 'http://app.test/a.css'}, 'response': {'status': 200, 'content': {'mimeType': 'text/css', '_sha1': 'abc.css'}}}}))
        z.writestr('resources/abc.css', b'input{width:10px}')
        z.writestr('screencast/f1.jpeg', fake_jpg(b'1'))


class FakeNode:
    """Stands in for `node guide_boxes.mjs`: records the job and answers with canned boxes."""
    def __init__(self, boxes=None, exc=None, stdout=None, images=None, prints=None):
        self.boxes, self.exc, self.stdout, self.calls, self.job, self.images = boxes, exc, stdout, 0, None, images or {}
        self.prints = prints or {}  # id -> thumbnail bytes (guide_boxes.mjs "prints", base64 on the wire)

    def __call__(self, cmd, **kw):
        self.calls += 1; self.kw = kw; self.cmd = cmd
        if self.exc: raise self.exc
        self.job = json.loads(Path(cmd[2]).read_text(encoding='utf-8'))
        self.resource_files = sorted(p.name for p in Path(self.job['resourcesDir']).iterdir())
        paths = {}
        for k, data in self.images.items():  # image bytes the "renderer" wrote into the job's imagesDir
            p = Path(self.job['imagesDir']); p.mkdir(exist_ok=True); (p / f'{k}.webp').write_bytes(data); paths[k] = str(p / f'{k}.webp')
        out = self.stdout if self.stdout is not None else json.dumps({'boxes': self.boxes, 'images': paths,
                                                                      'prints': {k: base64.b64encode(v).decode() for k, v in self.prints.items()}})
        return subprocess.CompletedProcess(cmd, 0, stdout=out, stderr='')


def _screenrecord(path, first_frame_ms, device_ahead_ms, size='360x800', seconds=2):
    """An mp4 like Android's screenrecord writes: with the device time of its frames at the end."""
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=white:s={size}:d={seconds}:r=30', '-pix_fmt', 'yuv420p', str(path)], check=True)
    boot = 5_000_000_000
    offset = int((first_frame_ms + device_ahead_ms) * 1e6) - boot
    path.write_bytes(path.read_bytes() + b'#VV1NSC0PET1ME2#' + struct.pack('<IQIQ', 2, offset, 1, boot))


class MobileTest(unittest.TestCase):
    T0 = 1_798_507_600_000

    def test_step_texts(self):
        edit, view = 'android.widget.EditText', 'android.view.ViewGroup'
        for action, text in (
            ({'kind': 'click', 'box': {}, 'el': {'cls': view, 'desc': '\uf1b1, Proyek'}}, 'Ketuk **Proyek**'),
            ({'kind': 'click', 'el': {'cls': 'android.widget.Button', 'desc': 'Simpan'}}, 'Ketuk tombol **Simpan**'),
            ({'kind': 'click', 'el': {'cls': 'android.widget.TextView', 'text': 'Network'}}, 'Ketuk **Network**'),
            ({'kind': 'click', 'el': {'cls': view}, 'locator': {'using': '-android uiautomator', 'value': 'new UiSelector().textContains("Budi")'}}, 'Ketuk **Budi**'),
            ({'kind': 'click', 'el': {'cls': view}, 'locator': {'using': 'xpath', 'value': '//*[@content-desc="Hapus"]'}}, 'Ketuk **Hapus**'),
            ({'kind': 'fill', 'value': 'Rumah', 'el': {'cls': edit, 'text': 'Misal: x', 'hint': 'Misal: x', 'above': 'Nama Proyek *'}}, "Isi kolom **Nama Proyek** dengan 'Rumah'"),
            ({'kind': 'fill', 'value': 'Rumah', 'el': {'cls': edit, 'hint': 'Cari proyek...'}}, "Isi kolom **Cari proyek** dengan 'Rumah'"),
            ({'kind': 'fill', 'value': '1234', 'secret': True, 'el': {'cls': edit, 'hint': 'PIN'}}, f"Isi kolom **PIN** dengan '{localize.MASK}'"),
            ({'kind': 'fill', 'value': 'a', 'el': {'cls': 'XCUIElementTypeTextField', 'desc': 'Email'}}, "Isi kolom **Email** dengan 'a'"),
            ({'kind': 'swipe', 'from': {'x': 5, 'y': 900}, 'to': {'x': 9, 'y': 100}}, 'Geser layar ke atas'),
            ({'kind': 'swipe', 'direction': 'left'}, 'Geser layar ke kiri'),
            ({'kind': 'click', 'from': {'x': 1, 'y': 2}}, 'Ketuk layar'),
            ({'kind': 'back'}, 'Tekan tombol **Kembali** di HP'), ({'kind': 'key', 'value': '66'}, 'Tekan tombol **Enter**'),
            ({'kind': 'find', 'locator': {'using': 'accessibility id', 'value': 'Lunas'}}, '**Lunas** tidak ditemukan di layar'),
        ):
            self.assertEqual(collect_mobile.action_text(action), text)

    def test_clear_before_fill_and_repeated_tries_are_left_out(self):
        box = {'x': 1, 'y': 1, 'w': 1, 'h': 1}
        acts = [{'kind': 'clear', 'box': box}, {'kind': 'fill', 'box': box}, {'kind': 'click', 'failed': True}, {'kind': 'click'}, {'kind': 'clear', 'box': box}]
        self.assertEqual([a['kind'] for a in collect_mobile.tidy_actions(acts)], ['fill', 'click', 'clear'])

    def test_proxy_uses_the_same_secret_pattern(self):
        js = (Path(build_kit.KIT_DIR) / 'skills/replay/scripts/appium_proxy.mjs').read_text(encoding='utf-8')
        self.assertIn(f'SECRET = /{localize.SECRET_EL.pattern}/i;', js)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'butuh ffmpeg')
    def test_recording_with_video_steps_and_covered_secret(self):
        t = self.T0; secret = {'x': 20, 'y': 100, 'w': 300, 'h': 40}
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / 'in' / '001'; src.mkdir(parents=True)
            _screenrecord(src / 'video.mp4', t + 100, -850)
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=white:s=360x800', '-frames:v', '1', str(src / '001.png')], check=True)
            shutil.copy(src / '001.png', src / '002.png')
            vp = {'w': 360, 'h': 800}
            raw = {'title': 'Masuk', 'file': 'masuk.test.mjs', 'status': 'failed', 'error': 'element ("x") still not displayed after 3000ms', 'startedAt': t, 'recStart': t + 400,
                   'clockOffset': -850, 'endedAt': t + 4100, 'steps': [{'t': t + 200, 'title': 'Isi PIN 4321'}], 'expects': [{'t': t, 'text': 'Halaman terbuka'}],
                   'actions': [{'kind': 'fill', 't': t + 1100, 'seen': t + 600, 'value': '4321', 'secret': True, 'el': {'cls': 'android.widget.EditText', 'hint': 'PIN'}, 'box': secret, 'viewport': vp, 'image': '001.png', 'masks': [secret], 'step': 1},
                               {'kind': 'find', 't': t + 3100, 'failed': True, 'locator': {'using': 'accessibility id', 'value': 'Beranda'}, 'viewport': vp, 'image': '002.png', 'masks': [], 'step': 1}],
                   'masks': [{'from': t + 600, 'to': t + 1600, 'box': secret}], 'logs': [{'t': t + 1200, 'level': 'error', 'message': 'gagal 4321'}]}
            (src / 'raw.json').write_text(json.dumps(raw), encoding='utf-8')
            with contextlib.redirect_stderr(io.StringIO()), unittest.mock.patch.dict(os.environ):
                os.environ.pop('REPLAY_URL', None)
                self.assertEqual(collect_mobile.collect_mobile(src.parent, Path(d) / 'app', 'Uji', root=Path(d) / 'rec'), 1)
            run = next((Path(d) / 'rec').glob('*/*/run.json')).parent
            meta, guide, skema = (json.loads((run / f).read_text(encoding='utf-8')) for f in ('run.json', 'guide.json', 'skema.json'))
            # the first frame's own time, not the moment recording was asked for
            self.assertEqual((meta['videoStart'], meta['approximate']), (trace_capture.iso(t + 100), False))
            self.assertEqual((meta['title'], meta['status'], meta['duration']), ('masuk.test.mjs › Masuk', 'failed', 4100))
            self.assertNotIn('4321', json.dumps([meta, guide, skema]))
            self.assertEqual(skema['bukti'], 'Beranda tidak ditemukan di layar (3 detik)')
            self.assertEqual(skema['ekspektasi'], ['Halaman terbuka'])
            fill, miss = guide['steps']
            self.assertEqual((fill['image'], fill['outline'], fill['group']), ('001.jpg', 500, f'Isi PIN {localize.MASK}'))
            self.assertTrue(miss['failed'])
            info = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=duration', '-of', 'csv=p=0', str(run / 'video.mp4')], capture_output=True, text=True).stdout
            self.assertAlmostEqual(float(info), 4.0, delta=.1)  # the still end of the test is in the video too

            def grey(file, at=None):
                """Brightness of the middle of the secret field."""
                seek = ['-ss', str(at)] if at is not None else []
                return subprocess.run(['ffmpeg', '-v', 'error', *seek, '-i', str(file), '-frames:v', '1', '-vf', 'crop=20:10:160:115,scale=1:1,format=gray', '-f', 'rawvideo', '-'], capture_output=True).stdout[0]
            self.assertLess(grey(run / 'video.mp4', 1.0), 200)
            self.assertGreater(grey(run / 'video.mp4', 3.0), 230)
            self.assertLess(grey(run / 'guide' / '001.jpg'), 200)

    def test_mac_step_texts(self):
        for action, text in (
            ({'kind': 'click', 'el': {'cls': 'XCUIElementTypeButton', 'desc': 'Masuk'}}, 'Klik tombol **Masuk**'),
            ({'kind': 'click', 'el': {'cls': 'XCUIElementTypeMenuItem', 'desc': 'Simpan sebagai...'}}, 'Klik menu **Simpan sebagai...**'),
            ({'kind': 'click', 'el': {'cls': 'XCUIElementTypePopUpButton', 'text': 'IDR'}}, 'Klik pilihan **IDR**'),
            ({'kind': 'rightclick', 'el': {'cls': 'XCUIElementTypeStaticText', 'text': 'Nota 1'}}, 'Klik kanan **Nota 1**'),
            ({'kind': 'click', 'from': {'x': 1, 'y': 2}}, 'Klik layar'), ({'kind': 'scroll'}, 'Gulir layar'), ({'kind': 'key', 'value': 'Cmd+s'}, 'Tekan tombol **Cmd+s**'),
        ):
            self.assertEqual(collect_mobile.action_text(action, True), text)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'butuh ffmpeg')
    def test_mac_recording_covers_other_apps_and_ends_with_the_last_look(self):
        t = self.T0; whole = {'x': 0, 'y': 0, 'w': 1e5, 'h': 1e5}; box = {'x': 100, 'y': 100, 'w': 60, 'h': 30}; vp = {'w': 400, 'h': 300}
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / 'in' / '001'; src.mkdir(parents=True)
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=white:s=800x600:d=6:r=15', '-pix_fmt', 'yuv420p', str(src / 'video.mp4')], check=True)
            raw = {'platform': 'mac', 'viewport': vp, 'title': 'Masuk', 'status': 'passed', 'startedAt': t + 400, 'recStart': t + 200, 'clockOffset': None, 'endedAt': t + 5200,
                   'steps': [], 'expects': [], 'logs': [], 'masks': [{'from': t + 2200, 'to': t + 3200, 'box': whole}],
                   'actions': [{'kind': 'click', 't': t + 1500, 'seen': t + 1000, 'el': {'cls': 'XCUIElementTypeButton', 'desc': 'Masuk'}, 'box': box, 'viewport': vp, 'step': 0},
                               {'kind': 'click', 't': t + 4500, 'seen': t + 4000, 'el': {'cls': 'XCUIElementTypeButton', 'desc': 'Simpan'}, 'box': box, 'viewport': vp, 'inVideo': False, 'step': 0}]}
            (src / 'raw.json').write_text(json.dumps(raw), encoding='utf-8')
            with contextlib.redirect_stderr(io.StringIO()), unittest.mock.patch.dict(os.environ):
                os.environ.pop('REPLAY_URL', None)
                collect_mobile.collect_mobile(src.parent, Path(d) / 'app', 'Uji', root=Path(d) / 'rec')
            run = next((Path(d) / 'rec').glob('*/*/run.json')).parent
            meta, guide = (json.loads((run / f).read_text(encoding='utf-8')) for f in ('run.json', 'guide.json'))
            self.assertEqual((meta['videoStart'], meta['approximate']), (trace_capture.iso(t + 200), False))
            one, two = guide['steps']
            self.assertEqual((one['outline'], one.get('inVideo'), two.get('outline'), two['inVideo']), (500, None, None, False))
            def pixel(at, x=350, y=20):
                out = subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(at), '-i', str(run / 'video.mp4'), '-frames:v', '1', '-vf', f'scale=400:300,crop=4:4:{x}:{y},scale=1:1,format=rgb24', '-f', 'rawvideo', '-'], capture_output=True).stdout
                return tuple(out[:3])
            self.assertGreater(min(pixel(1.0)), 230)
            for at in (1.95, 2.5, 3.0): self.assertLess(max(pixel(at)), 200)
            self.assertGreater(min(pixel(3.6)), 230)
            self.assertLess(pixel(1.1, 95, 110)[1], 160)    # the outline sits left of the button ...
            self.assertGreater(min(pixel(4.1, 95, 110)), 230)  # ... but not for a step in another window
            info = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=duration', '-of', 'csv=p=0', str(run / 'video.mp4')], capture_output=True, text=True).stdout
            self.assertAlmostEqual(float(info), 5.0, delta=.1)

    def test_windows_step_texts(self):
        for action, text in (
            ({'kind': 'click', 'el': {'cls': 'Button', 'desc': 'Masuk'}}, 'Klik tombol **Masuk**'),
            ({'kind': 'fill', 'value': 'x', 'el': {'cls': 'Edit', 'desc': '', 'above': 'Jumlah:', 'id': 'txt1'}}, "Isi kolom **Jumlah** dengan 'x'"),
            ({'kind': 'click', 'el': {'cls': 'ComboBox', 'desc': '', 'above': 'Kategori'}, 'locator': {'using': 'accessibility id', 'value': 'cb1'}}, 'Klik pilihan **Kategori**'),
            ({'kind': 'click', 'el': {'cls': 'ListItem', 'desc': 'Perjalanan'}}, 'Klik **Perjalanan**'),
            ({'kind': 'click', 'el': {'cls': 'Text', 'desc': 'Nota 1'}}, 'Klik **Nota 1**'),
            ({'kind': 'click', 'el': {'cls': 'TabItem', 'desc': 'Laporan'}}, 'Klik tab **Laporan**'),
            ({'kind': 'key', 'value': 'Ctrl+S'}, 'Tekan tombol **Ctrl+S**'),
        ):
            self.assertEqual(collect_mobile.action_text(action, True), text)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'butuh ffmpeg')
    def test_windows_video_is_cut_to_the_windows_of_the_app(self):
        t = self.T0; vp = {'w': 200, 'h': 100}
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / 'in' / '001'; src.mkdir(parents=True)
            # a 640x360 monitor: black, with the app's white window at 100,50
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=640x360:d=3:r=15,drawbox=100:50:400:200:white:fill', '-pix_fmt', 'yuv420p', str(src / 'video.mp4')], check=True)
            raw = {'platform': 'windows', 'viewport': {'w': 640, 'h': 360}, 'crop': {'x': 100, 'y': 50, 'w': 400, 'h': 200}, 'title': 'Isi', 'status': 'passed', 'startedAt': t, 'recStart': t, 'clockOffset': None, 'endedAt': t + 3000,
                   'steps': [], 'expects': [], 'logs': [], 'masks': [{'from': t + 1500, 'to': t + 2500, 'box': {'x': 300, 'y': 200, 'w': 60, 'h': 20}}],
                   'actions': [{'kind': 'click', 't': t + 1000, 'seen': t + 500, 'el': {'cls': 'Button', 'desc': 'Simpan'}, 'box': {'x': 20, 'y': 30, 'w': 60, 'h': 20}, 'videoBox': {'x': 320, 'y': 130, 'w': 60, 'h': 20}, 'viewport': vp, 'step': 0}]}
            (src / 'raw.json').write_text(json.dumps(raw), encoding='utf-8')
            with contextlib.redirect_stderr(io.StringIO()), unittest.mock.patch.dict(os.environ):
                os.environ.pop('REPLAY_URL', None)
                collect_mobile.collect_mobile(src.parent, Path(d) / 'app', 'Uji', root=Path(d) / 'rec')
            run = next((Path(d) / 'rec').glob('*/*/run.json')).parent
            step = json.loads((run / 'guide.json').read_text(encoding='utf-8'))['steps'][0]
            self.assertEqual((step['box'], step['viewport']), ({'x': 20, 'y': 30, 'w': 60, 'h': 20}, vp))  # in the picture of its window
            self.assertEqual((step['videoBox'], step['videoViewport']), ({'x': 220, 'y': 80, 'w': 60, 'h': 20}, {'w': 400, 'h': 200}))  # in the video
            def pixel(at, x, y):
                return tuple(subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(at), '-i', str(run / 'video.mp4'), '-frames:v', '1', '-vf', f'crop=2:2:{x}:{y},scale=1:1,format=rgb24', '-f', 'rawvideo', '-'], capture_output=True).stdout[:3])
            info = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', str(run / 'video.mp4')], capture_output=True, text=True).stdout.strip()
            self.assertEqual(info, '400,200')
            self.assertGreater(min(pixel(.2, 4, 4)), 230)
            self.assertLess(pixel(.8, 216, 90)[1], 160)  # the outline, left of the button
            self.assertGreater(min(pixel(1.3, 216, 90)), 230)
            self.assertLess(max(pixel(2.0, 230, 160)), 200)  # the cover

    def test_without_ffmpeg_the_raw_video_is_never_kept(self):
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.dict(os.environ, {'PATH': ''}):
            os.environ.pop('REPLAY_URL', None)
            src = Path(d) / 'in' / '001'; src.mkdir(parents=True)
            (src / 'video.mp4').write_bytes(b'x')
            (src / 'raw.json').write_text(json.dumps({'title': 'a', 'startedAt': 1, 'endedAt': 2, 'recStart': 1, 'actions': []}), encoding='utf-8')
            with contextlib.redirect_stderr(io.StringIO()):
                collect_mobile.collect_mobile(src.parent, Path(d) / 'app', 'Uji', root=Path(d) / 'rec')
            run = next((Path(d) / 'rec').glob('*/*/run.json'))
            self.assertFalse((run.parent / 'video.mp4').exists())
            self.assertIsNone(json.loads(run.read_text(encoding='utf-8'))['video'])


class ElectronTest(unittest.TestCase):
    W0 = 1_700_000_000_000

    def trace(self, path, clicks):
        """A trace with a click per (pageId, ms since the start)."""
        lines = [{'type': 'context-options', 'wallTime': self.W0, 'monotonicTime': 1000, 'options': {}}]
        for i, (page, at) in enumerate(clicks):
            lines += [{'type': 'before', 'callId': f'c{i}', 'class': 'Frame', 'method': 'click', 'startTime': 1000 + at, 'params': {'selector': f'text=T{i}'}},
                      {'type': 'frame-snapshot', 'snapshot': {'callId': f'c{i}', 'pageId': page, 'frameId': 'f', 'snapshotName': f'before@c{i}', 'timestamp': 1000 + at, 'frameUrl': 'file:///x/index.html', 'html': ['HTML', {}]}}]
        def request(name, at):
            return {'snapshot': {'_resourceType': 'fetch', 'pageref': 'utama', 'startedDateTime': trace_capture.iso(self.W0 + at), 'request': {'method': 'GET', 'url': f'http://x.test/{name}'}, 'response': {'status': 200, 'content': {'mimeType': 'application/json', 'text': '{}'}}}}
        with zipfile.ZipFile(path, 'w') as z:
            z.writestr('0-trace.trace', '\n'.join(map(json.dumps, lines)))
            z.writestr('0-trace.network', '\n'.join(map(json.dumps, [request('lama', -5000), request('baru', 100)])))
            z.writestr('1-trace.network', json.dumps(request('baru', 100)))

    def window(self, page, start, end, file='v'):
        return {'page': page, 'start': self.W0 + start, 'end': self.W0 + end, 'file': file}

    def test_video_is_of_the_window_the_test_used(self):
        with tempfile.TemporaryDirectory() as d:
            t = Path(d) / 't.zip'; self.trace(t, [('splash', 100), ('utama', 2000), ('utama', 3000)])
            splash, main, idle = self.window('splash', 0, 1000), self.window('utama', 1000, 4000), self.window('latar', 0, 9000)
            with zipfile.ZipFile(t) as z:
                self.assertIs(trace_capture.main_window(z, [splash, main, idle]), main)
                # the same window filmed again after the test (Playwright reopens its trace for afterAll)
                self.assertIs(trace_capture.main_window(z, [self.window('utama', 6000, 6100), main]), main)
            self.trace(t, [])
            with zipfile.ZipFile(t) as z: self.assertIs(trace_capture.main_window(z, [splash, idle]), idle)

    def test_requests_of_earlier_tests_and_repeats_are_left_out(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {'REPLAY_GUIDE_BOXES': '0'}):
            t = Path(d) / 't.zip'; self.trace(t, [('utama', 2000)])
            out = trace_capture.capture(t, d, [self.window('utama', 50, 4000, 'utama.webm')])
            self.assertEqual((out['videoFile'], out['videoStart']), ('utama.webm', trace_capture.iso(self.W0 + 50)))
            self.assertEqual([e['url'].rsplit('/', 1)[-1] for e in out['events'] if e.get('metode')], ['baru'])
            web = trace_capture.capture(t, d)  # a browser test: as before
            self.assertNotIn('videoFile', web)
            self.assertEqual(len([e for e in web['events'] if e.get('metode')]), 3)

    def test_page_address_does_not_tell_where_the_project_is(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(trace_capture.page_address((Path(d) / 'ruang kas/index.html').as_uri() + '#/masuk', d), 'ruang kas/index.html#/masuk')
        self.assertEqual(trace_capture.page_address('file:///Users/sari/App.app/index.html', '/lain'), 'index.html')
        self.assertEqual(trace_capture.page_address('http://x.test/a'), 'http://x.test/a')
        self.assertIsNone(trace_capture.page_address(None))

    def test_window_videos_must_lie_in_the_results_folder(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d).resolve(); (root / 'hasil').mkdir(); (root / 'hasil/a.webm').write_bytes(b'x'); (root / 'luar.webm').write_bytes(b'x')
            rows = [{'page': 'p', 'start': 1, 'end': 2, 'file': str(root / f)} for f in ('hasil/a.webm', 'luar.webm', 'hasil/tidak-ada.webm')]
            att = lambda body: {'attachments': [{'name': 'electron-windows', 'body': base64.b64encode(body).decode()}]}
            self.assertEqual([Path(w['file']).name for w in collect.electron_windows(att(json.dumps(rows).encode()), root / 'hasil')], ['a.webm'])
            self.assertEqual(collect.electron_windows(att(b'bukan json'), root), [])


class GuideBoxesTest(unittest.TestCase):
    def run_guide(self, fake, env=None, with_box=False):
        import os
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'; make_modern_trace(trace, with_box)
            old = {k: os.environ.get(k) for k in ('REPLAY_GUIDE_BOXES',)}
            os.environ.pop('REPLAY_GUIDE_BOXES', None); os.environ.update(env or {})
            try:
                with mock.patch.object(trace_capture.subprocess, 'run', fake), mock.patch.object(trace_capture.shutil, 'which', return_value='/usr/bin/node'):
                    return trace_capture.capture(trace, d)['guide']['steps']
            finally:
                for k, v in old.items():
                    os.environ.pop(k, None)
                    if v is not None: os.environ[k] = v

    def test_missing_boxes_are_measured_and_click_gets_centre_point(self):
        fake = FakeNode({'c1': {'x': 10, 'y': 20, 'w': 300, 'h': 40}, 'c2': {'x': 100, 'y': 200, 'w': 50, 'h': 20}})
        fill, click = self.run_guide(fake)
        self.assertEqual(fill['box'], {'x': 10, 'y': 20, 'w': 300, 'h': 40}); self.assertIsNone(fill['point'])  # fill: no pointer
        self.assertEqual(click['box'], {'x': 100, 'y': 200, 'w': 50, 'h': 20}); self.assertEqual(click['point'], {'x': 125, 'y': 210})
        self.assertEqual(fake.calls, 1)
        self.assertEqual([t['callId'] for t in fake.job['targets']], ['c1', 'c2'])
        self.assertEqual(fake.job['targets'][0]['frameId'], 'f1')
        self.assertEqual(fake.resource_files, ['abc.css'])  # stylesheet extracted from the trace for the renderer
        self.assertEqual(fake.job['resources'][0]['url'], 'http://app.test/a.css')
        self.assertEqual(fake.kw['timeout'], trace_capture.GUIDE_BOX_TIMEOUT)

    def test_every_step_is_rendered_and_recorded_box_kept_for_screencast_fallback(self):
        # c1 has a recorded box and no rendered image -> recorded box + screencast jpg; c2 rendered -> measured box + webp
        webp = b'RIFF\x04\x00\x00\x00WEBPVP8 ab'
        fake = FakeNode({'c1': {'x': 9, 'y': 9, 'w': 9, 'h': 9}, 'c2': {'x': 1, 'y': 1, 'w': 2, 'h': 2}}, images={'c2': webp})
        fill, click = self.run_guide(fake, with_box=True)
        self.assertEqual([t['callId'] for t in fake.job['targets']], ['c1', 'c2'])
        self.assertEqual(fill['box'], {'x': 1, 'y': 2, 'w': 3, 'h': 4})  # recorded box kept with the screencast image
        self.assertEqual(fill['image'], '001.jpg')
        self.assertEqual(click['image'], '002.webp'); self.assertEqual(click['box'], {'x': 1, 'y': 1, 'w': 2, 'h': 2})

    def test_rendered_image_wins_and_uses_measured_box_over_recorded(self):
        webp = b'RIFF\x04\x00\x00\x00WEBPVP8 ab'
        fake = FakeNode({'c1': {'x': 9, 'y': 8, 'w': 7, 'h': 6}, 'c2': {'x': 1, 'y': 1, 'w': 2, 'h': 2}}, images={'c1': webp, 'c2': webp})
        fill, click = self.run_guide(fake, with_box=True)
        self.assertEqual(fill['image'], '001.webp'); self.assertEqual(fill['box'], {'x': 9, 'y': 8, 'w': 7, 'h': 6})  # not the recorded {1,2,3,4}
        self.assertEqual(fill['viewport'], {'w': 1280, 'h': 720})
        self.assertEqual(click['image'], '002.webp')

    def test_render_without_target_box_keeps_recorded_box(self):
        webp = b'RIFF\x04\x00\x00\x00WEBPVP8 ab'
        fake = FakeNode({'c1': None, 'c2': None}, images={'c1': webp})
        fill, click = self.run_guide(fake, with_box=True)
        self.assertEqual(fill['image'], '001.webp'); self.assertEqual(fill['box'], {'x': 1, 'y': 2, 'w': 3, 'h': 4})

    def test_invalid_rendered_images_fall_back_to_screencast(self):
        fake = FakeNode({'c1': None}, images={'c1': b'not a webp', 'c2': b'RIFF\x04\x00\x00\x00WEBPVP8 ' + b'x' * (1100 * 1024)})
        steps = self.run_guide(fake)
        self.assertEqual([s['image'] for s in steps], ['001.jpg', '002.jpg'])

    def test_failures_leave_boxes_null(self):
        for fake in (FakeNode(exc=subprocess.TimeoutExpired('node', 60)), FakeNode(exc=OSError('no node')),
                     FakeNode(stdout='not json'), FakeNode(stdout='{"boxes":{"c1":{"x":"a"},"c2":null}}')):
            steps = self.run_guide(fake)
            self.assertEqual([s['box'] for s in steps], [None, None])
            self.assertEqual([s['point'] for s in steps], [None, None])
            self.assertEqual(len(steps), 2)  # guide itself still produced

    def test_env_disables_measuring(self):
        fake = FakeNode({'c1': {'x': 1, 'y': 1, 'w': 1, 'h': 1}})
        steps = self.run_guide(fake, env={'REPLAY_GUIDE_BOXES': '0'})
        self.assertEqual(fake.calls, 0); self.assertEqual([s['box'] for s in steps], [None, None])
        self.assertEqual([s['image'] for s in steps], ['001.jpg', '002.jpg'])  # everything stays screencast

    def test_no_node_means_unchanged_behaviour(self):
        fake = FakeNode({'c1': {'x': 1, 'y': 1, 'w': 1, 'h': 1}})
        import os
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'; make_modern_trace(trace)
            with mock.patch.object(trace_capture.subprocess, 'run', fake), mock.patch.object(trace_capture.shutil, 'which', return_value=None):
                steps = trace_capture.capture(trace, d)['guide']['steps']
        self.assertEqual(fake.calls, 0); self.assertTrue(all(s['box'] is None for s in steps))

    def test_kit_ships_guide_boxes_next_to_collect(self):
        with tempfile.TemporaryDirectory() as d:
            out = build_kit.build_zip(Path(d) / 'kit.zip')
            names = zipfile.ZipFile(out).namelist()
        self.assertIn('skills/replay/scripts/guide_boxes.mjs', names); self.assertIn('skills/replay/scripts/collect.py', names)


class UploadUserAgentTest(unittest.TestCase):
    def test_upload_sends_custom_user_agent(self):
        # Cloudflare blocks the default 'Python-urllib' UA with error 1010.
        seen = []
        class Resp(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        def fake_urlopen(req, timeout=None):
            seen.append((req.full_url, req.get_header('User-agent')))
            if req.full_url.endswith('/init'):
                return Resp(json.dumps({'uploadToken': 't', 'uploadUrl': 'https://r2.example/put'}).encode())
            return Resp(b'{}')
        with tempfile.TemporaryDirectory() as d, mock.patch('urllib.request.urlopen', fake_urlopen):
            video = Path(d) / 'video.webm'; video.write_bytes(b'x')
            collect.upload_remote('https://replay.example', 'rk_x', {'name': 'p', 'path': '/p'}, {'id': 'r', 'title': 't'}, video)
        self.assertEqual([u for u, _ in seen], ['https://replay.example/api/replay/upload/init', 'https://r2.example/put', 'https://replay.example/api/replay/upload/commit'])
        self.assertTrue(all(ua == collect.USER_AGENT for _, ua in seen))


class BatchTest(unittest.TestCase):
    def test_new_batch_id_uses_github_run_or_uuid(self):
        self.assertEqual(collect.new_batch_id({'GITHUB_ACTIONS': 'true', 'GITHUB_RUN_ID': '123456', 'GITHUB_RUN_ATTEMPT': '2'}), 'gh-123456-2')
        self.assertEqual(collect.new_batch_id({'GITHUB_ACTIONS': 'true', 'GITHUB_RUN_ID': '99'}), 'gh-99-1')
        a, b = collect.new_batch_id({}), collect.new_batch_id({})
        self.assertRegex(a, r'^[0-9a-f]{32}$'); self.assertNotEqual(a, b)

    def test_one_batch_per_collect_call_and_sent_on_upload_init(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            def report(name):
                p = d / name / 'report.json'; p.parent.mkdir()
                p.write_text(json.dumps({'suites': [{'title': 'a.spec.ts', 'specs': [
                    {'title': t, 'tests': [{'projectName': 'chromium', 'results': [{'status': 'passed', 'startTime': '2026-01-01T00:00:00Z', 'duration': 5}]}]}
                    for t in ('satu', 'dua')]}]}))
                return p
            root = d / 'rec'
            err = io.StringIO()
            with mock.patch.dict(collect.os.environ, {}, clear=True), mock.patch('sys.stderr', err):
                collect.collect(report('r1'), d, 'Regresi pagi', root=root)
                collect.collect(report('r2'), d, 'Regresi sore', root=root)
            saved = [line.split(' -> ', 1)[1] for line in err.getvalue().splitlines() if line.startswith('Replay: disimpan -> ')]
            self.assertEqual(sorted(saved), sorted(str(p.parent) for p in root.glob('*/*/run.json')))  # local mode prints each folder
            metas = [json.loads(p.read_text(encoding='utf-8')) for p in root.glob('*/*/run.json')]
            by_label = {}
            for m in metas: by_label.setdefault(m['batchLabel'], set()).add(m['batchId'])
            self.assertEqual(sorted(by_label), ['Regresi pagi', 'Regresi sore'])
            self.assertTrue(all(len(ids) == 1 for ids in by_label.values()))
            self.assertNotEqual(by_label['Regresi pagi'], by_label['Regresi sore'])

        bodies = []
        class Resp(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        def fake_urlopen(req, timeout=None):
            bodies.append(json.loads(req.data or b'{}'))
            return Resp(json.dumps({'uploadToken': 't', 'uploadUrl': None}).encode())
        with mock.patch('urllib.request.urlopen', fake_urlopen):
            collect.upload_remote('https://replay.example', 'rk_x', {'name': 'p', 'path': '/p'},
                                  {'id': 'r', 'title': 't', 'batchId': 'gh-1-1', 'batchLabel': 'CI'}, None)
        self.assertEqual((bodies[0]['batchId'], bodies[0]['batchLabel']), ('gh-1-1', 'CI'))


class DropUploadedTest(unittest.TestCase):
    """An installed kit deletes the local copy only when the server's reply proves it has the whole recording."""
    REPLY = {'ok': True, 'url': '/recordings/p/r', 'eventCount': 1, 'hasVideo': True, 'guideSteps': 2, 'guideImages': 1, 'skema': True}

    def save(self, reply=None, version='abc', env=None, notes=None, fail=False, **drop):
        """Run save_run against a fake server; returns (local copy still there, stderr)."""
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d) / 'p' / 'r'; folder.mkdir(parents=True)
            (folder.parent / 'project.json').write_text('{}'); (folder / 'video.webm').write_bytes(b'v')
            if notes: (folder / 'run.json').write_text(json.dumps({'annotations': notes}))
            other = folder.parent / 'lain'; other.mkdir()
            reply = {**self.REPLY, **(reply or {})}
            for k in drop.get('without', ()): reply.pop(k)
            upload = mock.Mock(side_effect=collect.urllib.error.URLError('boom') if fail else None, return_value=reply)
            meta = {'id': 'r', 'title': 't', 'events': [{'langkah': 'a'}]}
            guide = {'v': 1, 'steps': [{'n': 1, 'text': 'a', 'image': '001.webp'}, {'n': 2, 'text': 'b', 'image': None}]}
            err = io.StringIO()
            env = {'REPLAY_URL': 'https://replay.example', 'REPLAY_API_KEY': 'rk_x', **(env or {})}
            with mock.patch.dict(collect.os.environ, env, clear=True), mock.patch('sys.stderr', err), \
                    mock.patch.object(collect, 'upload_remote', upload), mock.patch.object(collect, 'kit_version', lambda: version):
                collect.save_run(folder, {'name': 'p', 'path': '/p'}, meta, {'langkah': ['a'], 'ekspektasi': []}, guide, {'001.webp': b'x'}, 'video.webm')
            self.assertTrue(other.is_dir() and (folder.parent / 'project.json').is_file())  # never more than its own folder
            return folder.is_dir(), err.getvalue()

    def test_complete_upload_removes_the_local_copy(self):
        kept, err = self.save()
        self.assertFalse(kept); self.assertIn('terunggah -> https://replay.example/recordings/p/r', err)

    def test_failed_tests_on_the_server_end_with_one_offer_to_analyse(self):
        meta = lambda status: {'id': 'r', 'title': status, 'status': status, 'events': []}
        def run(statuses, env, fail=False):
            err = io.StringIO()
            upload = mock.Mock(side_effect=collect.urllib.error.URLError('boom') if fail else None, return_value=self.REPLY)
            with tempfile.TemporaryDirectory() as d, mock.patch.dict(collect.os.environ, env, clear=True), mock.patch('sys.stderr', err), \
                    mock.patch.object(collect, 'upload_remote', upload), mock.patch.object(collect, 'FAILED_UPLOADS', []):
                for s in statuses: collect.save_run(Path(d), {'name': 'p', 'path': '/p'}, meta(s), {}, None, {}, None)
                collect.offer_analysis()
            return err.getvalue().count('Tawarkan ke pengguna'), err.getvalue()
        server = {'REPLAY_URL': 'https://replay.example', 'REPLAY_API_KEY': 'rk_x'}
        count, err = run(['failed', 'passed', 'timedOut'], server)
        self.assertEqual(count, 1); self.assertIn('2 rekaman tes gagal', err)
        for statuses, env, fail in ((['passed'], server, False), (['failed'], {**server, 'CI': 'true'}, False), (['failed'], {}, False), (['failed'], server, True)):
            self.assertEqual(run(statuses, env, fail)[0], 0, (statuses, env, fail))

    def test_incomplete_or_unproven_upload_keeps_it_and_says_why(self):
        for reply, why in (({'hasVideo': False}, 'video'), ({'eventCount': 0}, 'log'), ({'skema': False}, 'skema'), ({'guideSteps': 1}, 'langkah panduan'),
                           ({'guideImages': 0}, 'gambar panduan'), ({'guideMissingImages': ['001.webp']}, 'gambar panduan'), ({'ok': False}, 'jawaban server')):
            kept, err = self.save(reply)
            self.assertTrue(kept, reply); self.assertIn(f'belum terbukti ada di server: {why} ->', err)
        for field in self.REPLY:  # an older server that does not report a field proves nothing
            self.assertTrue(self.save(without=(field,))[0], field)

    def test_failed_upload_notes_opt_out_and_repo_keep_it(self):
        self.assertTrue(self.save(fail=True)[0])
        self.assertTrue(self.save(notes={'0': 'penting'})[0])
        self.assertTrue(self.save(env={'REPLAY_KEEP_LOCAL': '1'})[0])
        self.assertFalse(self.save(env={'REPLAY_KEEP_LOCAL': '0'})[0])
        self.assertTrue(self.save(version=None)[0])  # run from the repo: recordings/ is the app's library

    def test_deletion_error_does_not_break_the_upload(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(collect, 'kit_version', lambda: 'abc'), \
                mock.patch.dict(collect.os.environ, {}, clear=True), mock.patch('sys.stderr', io.StringIO()) as err, \
                mock.patch.object(collect.shutil, 'rmtree', side_effect=PermissionError('dipakai')):
            self.assertFalse(collect.drop_uploaded(Path(d), {'ok': True, 'url': '/x', 'eventCount': 0}, {}, None))
            self.assertIn('gagal dihapus (dipakai)', err.getvalue())


class GuideUploadTest(unittest.TestCase):
    GUIDE = {'v': 1, 'steps': [{'n': 1, 'text': 'a', 'image': '001.webp'}, {'n': 2, 'text': 'b', 'image': '002.jpg'},
                               {'n': 3, 'text': 'c', 'image': '003.webp'}, {'n': 4, 'text': 'd', 'image': None}]}
    IMAGES = {'001.webp': b'RIFF0000WEBP', '002.jpg': b'\xff\xd8' + b'x' * (1100 * 1024), '003.webp': b'RIFF1111WEBP'}

    def run_upload(self, init_extra, fail=(), video_path=None):
        calls = []
        class Resp(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        def fake_urlopen(req, timeout=None):
            calls.append(req)
            if req.full_url.endswith('/init'):
                return Resp(json.dumps({'uploadToken': 't', 'uploadUrl': None, **init_extra}).encode())
            if req.full_url in fail: raise collect.urllib.error.URLError('boom')
            return Resp(json.dumps({'ok': True, 'guideSteps': 4}).encode())
        meta = {'id': 'r', 'title': 't', 'guide': self.GUIDE, 'guideImages': self.IMAGES}
        with mock.patch('urllib.request.urlopen', fake_urlopen), mock.patch('sys.stderr', io.StringIO()):
            collect.upload_remote('https://replay.example', 'rk_x', {'name': 'p', 'path': '/p'}, meta, video_path)
        return calls

    def test_presigned_guide_images_are_put_and_commit_carries_steps_only(self):
        urls = {'001.webp': 'https://r2.example/g1', '003.webp': 'https://r2.example/g3'}
        calls = self.run_upload({'guideUploadUrls': urls}, fail={'https://r2.example/g3'})
        init = json.loads(calls[0].data)
        self.assertEqual(init['guideImages'], ['001.webp', '003.webp'])  # 002 is over the 1 MB per-image limit
        puts = sorted((c for c in calls if c.get_method() == 'PUT'), key=lambda c: c.full_url)  # images go up side by side
        self.assertEqual([c.full_url for c in puts], ['https://r2.example/g1', 'https://r2.example/g3'])
        self.assertEqual(puts[0].get_header('Content-type'), 'image/webp')
        self.assertIsNone(puts[0].get_header('Authorization'))
        self.assertEqual(puts[0].data, self.IMAGES['001.webp'])
        commit = json.loads(calls[-1].data)
        self.assertNotIn('images', commit['guide'])
        self.assertEqual([s['image'] for s in commit['guide']['steps']], ['001.webp', None, None, None])  # failed PUT -> null
        self.assertEqual(self.GUIDE['steps'][0]['image'], '001.webp')  # input not mutated

    def test_sizes_are_declared_and_returned_content_types_are_sent_exactly(self):
        with tempfile.TemporaryDirectory() as tmp:
            video = Path(tmp) / 'video.webm'; video.write_bytes(b'\x1aE\xdf\xa3' + b'v' * 96)
            uploads = {'001.webp': {'url': 'https://r2.example/new1', 'contentType': 'image/webp', 'bytes': 12},
                       '003.webp': {'url': 'https://r2.example/new3', 'contentType': 'image/webp'}}
            calls = self.run_upload({'uploadUrl': 'https://r2.example/v', 'contentType': 'video/webm',
                                     'guideUploadUrls': {'001.webp': 'https://r2.example/old1', '003.webp': 'https://r2.example/old3'},
                                     'guideUploads': uploads}, video_path=video)
        init = json.loads(calls[0].data)
        self.assertEqual(init['videoBytes'], 100)
        self.assertEqual(init['guideImageBytes'], {'001.webp': len(self.IMAGES['001.webp']), '003.webp': len(self.IMAGES['003.webp'])})
        puts = [c for c in calls if c.get_method() == 'PUT']; puts[1:] = sorted(puts[1:], key=lambda c: c.full_url)
        self.assertEqual([c.full_url for c in puts], ['https://r2.example/v', 'https://r2.example/new1', 'https://r2.example/new3'])
        self.assertEqual([c.get_header('Content-type') for c in puts], ['video/webm', 'image/webp', 'image/webp'])
        self.assertEqual(len(puts[0].data), 100)

    def test_images_get_what_the_video_leaves_of_the_limit(self):
        names = lambda left: collect.guide_upload_names(self.GUIDE, self.IMAGES, collect.RECORDING_MAX - left)
        self.assertEqual(names(24), ['001.webp', '003.webp']); self.assertEqual(names(23), ['001.webp']); self.assertEqual(names(0), [])

    def test_older_server_without_guide_upload_urls_falls_back_to_inline_base64(self):
        calls = self.run_upload({})
        self.assertEqual([c.full_url for c in calls], ['https://replay.example/api/replay/upload/init', 'https://replay.example/api/replay/upload/commit'])
        commit = json.loads(calls[-1].data)
        self.assertEqual(sorted(commit['guide']['images']), ['001.webp', '002.jpg', '003.webp'])
        self.assertEqual(base64.b64decode(commit['guide']['images']['001.webp']), self.IMAGES['001.webp'])

    def test_no_guide_sends_no_guide_images(self):
        bodies = []
        class Resp(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        def fake_urlopen(req, timeout=None):
            bodies.append(json.loads(req.data)); return Resp(json.dumps({'uploadToken': 't', 'guideUploadUrls': {}}).encode())
        with mock.patch('urllib.request.urlopen', fake_urlopen):
            collect.upload_remote('https://replay.example', 'rk_x', {'name': 'p', 'path': '/p'}, {'id': 'r', 'title': 't'}, None)
        self.assertNotIn('guideImages', bodies[0]); self.assertIsNone(bodies[1]['guide'])


if __name__ == '__main__':
    unittest.main()


def make_retry_trace(path):
    """Synthetic trace of a test that: opens a page (first frame still blank), opens a row menu inside
    expect(...).toPass() where attempt 1 fails, swallows one failing click (try/catch), fills a password
    (#pw is type=password only in the DOM snapshot), its confirmation and a note repeating the same value,
    then fails on the last click (the test's failure)."""
    ctx = {'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 1000, 'options': {'viewport': {'width': 1280, 'height': 720}}}
    blank = b'\xff\xd8\xff' + b'\x00' * 200 + b'\xff\xd9'
    calls = []  # (cid, parent, method(test), title, params, class, ctxmethod, ctxparams, start, end, err)
    t = [2000]

    def call(cid, parent, title, params, method, cparams, dur=40, err=False):
        start = t[0]; t[0] += dur + 10
        calls.append((cid, parent, title, params, method, cparams, start, start + dur, err))
    loc = lambda s: {'locator': s}
    call('g0', 's1', 'Navigate', {'url': 'http://127.0.0.1:3100/app'}, 'goto', {'url': 'http://127.0.0.1:3100/app'}, dur=100)
    call('h1', 'tp', 'Hover', loc("getByRole('button', { name: 'Baris 1', exact: true })"), 'hover', {'selector': 'a'})
    call('c1', 'tp', 'Click', loc("getByRole('button', { name: 'Kelola Baris' })"), 'click', {'selector': 'b'})
    call('m1', 'tp', 'Click', loc("getByRole('menuitem', { name: 'Bagikan' })"), 'click', {'selector': 'c'}, dur=2000, err=True)
    call('h2', 'tp', 'Hover', loc("getByRole('button', { name: 'Baris 1', exact: true })"), 'hover', {'selector': 'a'})
    call('c2', 'tp', 'Click', loc("getByRole('button', { name: 'Kelola Baris' })"), 'click', {'selector': 'b'})
    call('m2', 'tp', 'Click', loc("getByRole('menuitem', { name: 'Bagikan' })"), 'click', {'selector': 'c'})
    call('k1', 's1', 'Click', loc("getByRole('button', { name: 'Opsional' })"), 'click', {'selector': 'k'}, err=True)
    call('f1', 's2', 'Fill "Rahasia-123"', {'locator': "locator('#pw')", 'value': 'Rahasia-123'}, 'fill', {'selector': '#pw', 'value': 'Rahasia-123'})
    call('f2', 's2', 'Fill "Rahasia-123"', {'locator': "locator('#ulang')", 'value': 'Rahasia-123'}, 'fill', {'selector': '#ulang', 'value': 'Rahasia-123'})
    call('f3', 's2', 'Fill "kata: Rahasia-123"', {'locator': "getByLabel('Catatan')", 'value': 'kata: Rahasia-123'}, 'fill', {'selector': 'n', 'value': 'kata: Rahasia-123'})
    call('x1', 's2', 'Click', loc("getByRole('dialog', { name: 'Masuk' }).getByRole('button', { name: 'Kirim' })"), 'click', {'selector': 'x'}, err=True)
    test_lines = [ctx,
        {'type': 'before', 'callId': 's1', 'method': 'test.step', 'title': 'Buka menu baris', 'startTime': 1990},
        {'type': 'before', 'callId': 'tp', 'parentId': 's1', 'method': 'expect', 'title': 'Expect "toPass"', 'startTime': 2140}]
    ctx_lines = [ctx]
    frame = 0

    def add_frame(ts, data):
        nonlocal frame
        frame += 1; name = f'screencast/f{frame}.jpeg'
        ctx_lines.append({'type': 'screencast-frame', 'pageId': 'p1', 'file': name, 'width': 1280, 'height': 720, 'timestamp': ts})
        frames[name] = data
    frames = {}
    add_frame(1995, blank)  # about:blank before the navigation
    for cid, parent, title, params, method, cparams, start, end, err in calls:
        if cid == 'f1':
            test_lines.append({'type': 'after', 'callId': 's1', 'endTime': start - 5})
            test_lines.append({'type': 'before', 'callId': 's2', 'method': 'test.step', 'title': 'Masuk dengan Rahasia-123', 'startTime': start - 4})
        test_lines.append({'type': 'before', 'callId': cid, 'parentId': parent, 'method': 'pw:api', 'title': title, 'params': params, 'startTime': start})
        test_lines.append({'type': 'after', 'callId': cid, 'endTime': end, **({'error': {'message': 'Timeout'}} if err else {})})
        if cid == 'm2':
            test_lines.append({'type': 'after', 'callId': 'tp', 'endTime': end + 1})
        cls = 'Frame'
        ctx_lines.append({'type': 'before', 'callId': cid, 'class': cls, 'method': method, 'startTime': start, 'params': cparams})
        if method == 'goto':
            add_frame(start + 30, blank)  # still blank while loading
            add_frame(end + 5, fake_jpg(b'loaded'))
        else:
            add_frame(start + 12, fake_jpg(cid.encode()))  # painted once the action ran
            ctx_lines.append({'type': 'log', 'callId': cid, 'time': start + 10, 'message': f'  performing {method} action'})
            if cid in ('f1', 'f2'):
                html = ['HTML', {}, ['BODY', {}, ['LABEL', {'for': cid}, 'Sandi baru' if cid == 'f1' else 'Ulangi'],
                                    ['INPUT', {'__playwright_target__': '', 'id': cid, 'type': 'password'}]]]
                ctx_lines.append({'type': 'frame-snapshot', 'snapshot': {'callId': cid, 'phase': 'action', 'pageId': 'p1', 'frameId': 'fr1', 'frameUrl': 'http://127.0.0.1:3100/app',
                                  'isMainFrame': True, 'html': html, 'timestamp': start + 9, 'viewport': {'width': 1280, 'height': 720}}})
        ctx_lines.append({'type': 'after', 'callId': cid, 'endTime': end, **({'error': {'message': 'Timeout'}} if err else {})})
    test_lines.append({'type': 'after', 'callId': 's2', 'endTime': t[0], 'error': {'message': 'Timeout'}})
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('0-trace.trace', '\n'.join(json.dumps(x) for x in ctx_lines))
        z.writestr('test.trace', '\n'.join(json.dumps(x) for x in test_lines))
        for name, data in frames.items(): z.writestr(name, data)


class GuideQualityTest(unittest.TestCase):
    def capture(self, maker=make_retry_trace):
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'; maker(trace)
            with mock.patch.object(trace_capture.shutil, 'which', return_value=None):
                return trace_capture.capture(trace, d)

    def test_failed_retry_attempts_and_caught_failures_are_dropped_final_failure_kept(self):
        steps = self.capture()['guide']['steps']
        texts = [s['text'] for s in steps]
        self.assertEqual(texts[:3], ['Buka halaman /app', 'Klik tombol Kelola Baris', 'Klik menu Bagikan'])  # one attempt, hover merged
        self.assertEqual(sum(t == 'Klik menu Bagikan' for t in texts), 1)
        self.assertNotIn('Klik tombol Opsional', texts)  # caught failure
        self.assertEqual(texts[-1], 'Klik tombol Kirim di dialog Masuk')
        self.assertTrue(steps[-1]['failed'])
        self.assertTrue(all('failed' not in s for s in steps[:-1]))
        self.assertFalse(any(s['action'] == 'hover' for s in steps))

    def test_skema_drops_failed_attempts_too(self):
        r = self.capture()
        self.assertEqual(r['skema']['langkah'], ['Buka menu baris', f'Masuk dengan {localize.MASK}'])

    def test_goto_skips_blank_frames(self):
        steps, imgs = (lambda r: (r['guide']['steps'], r['guideImages']))(self.capture())
        self.assertEqual(steps[0]['action'], 'goto')
        self.assertEqual(imgs[steps[0]['image']], fake_jpg(b'loaded'))
        for name, data in imgs.items():
            self.assertGreater(len(data), 1000, name)  # no flat frame anywhere

    def test_text_typed_key_by_key_into_a_secret_field_is_masked(self):
        """pressSequentially() is recorded as `type` with `text` instead of `value`."""
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'
            line = {'type': 'before', 'callId': 'c1', 'method': 'type', 'params': {'selector': 'input[name=password]', 'text': 'Rahasia-123'}}
            with zipfile.ZipFile(trace, 'w') as z: z.writestr('0-trace.trace', json.dumps(line))
            with zipfile.ZipFile(trace) as z: self.assertEqual(trace_capture.secret_values(z, {}), ['Rahasia-123'])

    def secrets_of(self, *lines):
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'
            with zipfile.ZipFile(trace, 'w') as z: z.writestr('0-trace.trace', '\n'.join(json.dumps(x) for x in lines))
            with zipfile.ZipFile(trace) as z: return trace_capture.secret_values(z, {})

    def test_card_fields_of_requests_are_hidden_by_name(self):
        hidden = '[disembunyikan]'
        for key in ('card_exp_month', 'card_exp_year', 'cardNumber', 'card_number', 'card_cvv', 'cvv', 'cvc2', 'expMonth', 'expiry_year', 'expiration-month'):
            self.assertEqual(trace_capture.scrub({key: '12'}), {key: hidden}, key)
        self.assertNotIn('2030', trace_capture.scrub('https://api.test/v2/token?card_exp_year=2030&x=1'))
        for key in ('expiry_time', 'expiry', 'expires_in', 'masked_card', 'card_type', 'save_card', 'credit_card', 'card_note', 'export_year'):
            self.assertEqual(trace_capture.scrub({key: '12'}), {key: '12'}, key)

    def test_server_hides_the_same_field_names(self):
        ts = (Path(trace_capture.__file__).parents[1] / 'workers/lib/types.ts').read_text(encoding='utf-8')
        self.assertIn(f'SECRET_KEY_RE = /{trace_capture.SECRET.pattern}/i;', ts)

    def test_card_number_and_expiry_are_secret(self):
        for name in ('input[autocomplete="cc-number"]', '#card-expiry', 'internal:label="Card number"i', "getByLabel('Nomor kartu')", '#cardNumber'):
            self.assertTrue(localize.SECRET_EL.search(name), name)
        for name in ('.product-card', '#card-note', "getByRole('button', { name: 'Kartu kredit' })", '#discard-number', '#account'):
            self.assertFalse(localize.SECRET_EL.search(name), name)
        text = trace_capture._guide_text('fill', 'Type "4811111111111114"', {'locator': 'locator(\'input[autocomplete="cc-number"]\')', 'text': '4811111111111114'}, '', {'method': 'type'})
        self.assertNotIn('4811', text)

    def test_keyboard_typing_is_secret_when_a_secret_field_receives_it(self):
        def snap(cid, *inputs):
            return {'type': 'frame-snapshot', 'snapshot': {'callId': cid, 'phase': 'after', 'frameId': 'f1', 'html': ['HTML', {}, ['BODY', {}, *(['INPUT', a] for a in inputs)]]}}
        click = lambda sel: {'type': 'before', 'callId': 'c1', 'class': 'Frame', 'method': 'click', 'params': {'selector': sel}}
        typed = {'type': 'before', 'callId': 'c2', 'class': 'Page', 'method': 'keyboardType', 'params': {'text': 'Rahasia-123'}}
        self.assertEqual(self.secrets_of(click('#password'), typed), ['Rahasia-123'])
        # the clicked element is a password input according to the DOM only
        self.assertEqual(self.secrets_of(click('#x'), snap('c1', {'id': 'x', 'type': 'password', '__playwright_target__': ''}), typed), ['Rahasia-123'])
        # focus moved with Tab: the field that holds the text decides
        self.assertEqual(self.secrets_of(click('#email'), typed, snap('c2', {'type': 'password', '__playwright_value_': 'Rahasia-123'})), ['Rahasia-123'])
        self.assertEqual(self.secrets_of(click('#note'), typed, snap('c2', {'type': 'password', '__playwright_value_': 'lain'}, {'id': 'note', '__playwright_value_': 'Rahasia-123'})), [])

    def test_short_secrets_do_not_mask_parts_of_other_values(self):
        m = localize.MASK; red = lambda v, *s: trace_capture._redact(v, list(s))
        self.assertEqual(red('HP 081234567890, kartu 1230', '123'), 'HP 081234567890, kartu 1230')
        self.assertEqual(red('{"cvv":"123"} cvv=123&x=1 Type "123"', '123'), f'{{"cvv":"{m}"}} cvv={m}&x=1 Type "{m}"')
        self.assertEqual(red({'waktu': '2026-12-24T23:59:31.760Z', 'langkah': 'PIN 2026'}, '2026'), {'waktu': '2026-12-24T23:59:31.760Z', 'langkah': f'PIN {m}'})
        self.assertEqual(red('abcd abcdef', 'abcd'), f'{m} abcdef')
        self.assertEqual(red('kartu 4811 1111 1111 1114 / 4811111111111114', '4811111111111114'), f'kartu {m} / {m}')
        self.assertEqual(red('xRahasia-123y', 'Rahasia-123'), f'x{m}y')

    def test_mask_script_uses_the_same_secret_pattern(self):
        js = (Path(trace_capture.__file__).parent / 'mask_secrets.js').read_text(encoding='utf-8')
        self.assertIn(f'const SECRET = /{localize.SECRET_EL.pattern}/i;', js)

    def test_secret_typed_in_plain_sight_is_noticed(self):
        def shown(**attrs):
            out = []
            with tempfile.TemporaryDirectory() as d:
                trace = Path(d) / 'trace.zip'
                lines = [{'type': 'context-options', 'wallTime': 5000, 'monotonicTime': 1000},
                         {'type': 'before', 'callId': 'c1', 'class': 'Frame', 'method': 'type', 'startTime': 1200, 'params': {'selector': '#card-number', 'text': '4811111111111114'}},
                         {'type': 'frame-snapshot', 'snapshot': {'callId': 'c1', 'phase': 'after', 'frameId': 'f', 'html': ['HTML', {}, ['BODY', {}, ['INPUT', {'__playwright_target__': '', **attrs}]]]}}]
                with zipfile.ZipFile(trace, 'w') as z: z.writestr('0-trace.trace', '\n'.join(json.dumps(x) for x in lines))
                with zipfile.ZipFile(trace) as z: trace_capture.secret_values(z, {}, out)
            return out
        self.assertEqual(shown(type='tel'), [5200])
        self.assertEqual(shown(type='password'), [])
        self.assertEqual(shown(type='tel', style='-webkit-text-security: disc !important;'), [])

    def test_field_hidden_while_recording_is_secret_in_texts_too(self):
        def values(**attrs):
            with tempfile.TemporaryDirectory() as d:
                trace = Path(d) / 'trace.zip'
                lines = [{'type': 'before', 'callId': 'c1', 'class': 'Frame', 'method': 'type', 'startTime': 1, 'params': {'selector': '#n', 'text': '4811111111111114'}},
                         {'type': 'frame-snapshot', 'snapshot': {'callId': 'c1', 'phase': 'after', 'frameId': 'f', 'html': ['HTML', {}, ['BODY', {}, ['INPUT', {'__playwright_target__': '', 'id': 'n', **attrs}]]]}}]
                with zipfile.ZipFile(trace, 'w') as z: z.writestr('0-trace.trace', '\n'.join(json.dumps(x) for x in lines))
                with zipfile.ZipFile(trace) as z: return trace_capture.secret_values(z, {})
        self.assertEqual(values(), [])
        self.assertEqual(values(autocomplete='cc-number'), ['4811111111111114'])
        self.assertEqual(values(style='-webkit-text-security: disc !important;'), ['4811111111111114'])  # e.g. a wrapping <label>

    def test_video_box_is_where_the_video_shows_the_target(self):
        vp = {'w': 1280, 'h': 720}; box = lambda y: {'x': 10, 'y': y, 'w': 100, 'h': 20}
        pick = lambda rec, raw=None, after=None: trace_capture._video_box({'_rec': rec, '_raw': raw, '_after': after}, vp)
        self.assertEqual(pick(box(300), box(100)), (box(300), False))
        self.assertEqual(pick(box(900), box(100)), (box(100), False))
        self.assertEqual(pick(box(900), box(900), box(350)), (box(350), True))   # fill() scrolled while focusing
        self.assertEqual(pick(box(900), box(900), box(900)), (None, False))
        self.assertEqual(pick(None), (None, False))

    def test_placeholder_example_is_not_a_field_name(self):
        def label(**attrs):
            html = ['HTML', {}, ['BODY', {}, ['INPUT', {'__playwright_target__': 'c', **attrs}]]]
            trace_capture._NODE_CACHE.clear()
            return trace_capture._snapshot_target([{'html': html}], 0)[1]
        self.assertIsNone(label(placeholder='1234 1234 1234 1234'))
        self.assertEqual(label(placeholder='Nomor kartu'), 'Nomor kartu')

    def test_guide_pictures_are_rendered_from_masked_snapshots(self):
        m = localize.MASK; ref = [[1, 3]]
        html = ['HTML', {}, ['STYLE', {}, 'a{width:4811111111111114px}'], ['BODY', {}, ref,
                ['INPUT', {'id': 'x', '__playwright_value_': '4811 1111 1111 1114'}], ['INPUT', {'autocomplete': 'cc-exp', '__playwright_value_': '12/30'}],
                ['INPUT', {'id': 'nama', '__playwright_value_': 'Sari'}], ['P', {}, 'Kartu 4811111111111114']]]
        got = trace_capture._mask_frames({'f': [{'html': html, 'viewport': 1}]}, ['4811111111111114'])['f'][0]
        self.assertEqual(got, {'viewport': 1, 'html': ['HTML', {}, ['STYLE', {}, 'a{width:4811111111111114px}'], ['BODY', {}, ref,
                ['INPUT', {'id': 'x', '__playwright_value_': m}], ['INPUT', {'autocomplete': 'cc-exp', '__playwright_value_': m}],
                ['INPUT', {'id': 'nama', '__playwright_value_': 'Sari'}], ['P', {}, f'Kartu {m}']]]})

    def test_unreadable_trace_is_reported_without_its_content(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d).resolve() / 'trace.zip'; make_trace(p); err = io.StringIO()
            with mock.patch.object(collect, 'capture', side_effect=TypeError('isi-rahasia')), mock.patch('sys.stderr', err):
                self.assertIsNone(collect.read_trace({'attachments': [{'name': 'trace', 'path': str(p)}]}, p.parent))
            self.assertIn('gagal dibaca', err.getvalue()); self.assertIn('TypeError', err.getvalue())
            self.assertNotIn('isi-rahasia', err.getvalue())

    def test_secrets_masked_by_dom_type_repeated_value_and_everywhere(self):
        r = self.capture()
        steps = r['guide']['steps']
        self.assertIn("Isi kolom Sandi baru dengan '••••'", [s['text'] for s in steps])
        self.assertIn("Isi kolom Ulangi dengan '••••'", [s['text'] for s in steps])
        self.assertIn("Isi kolom Catatan dengan 'kata: ••••'", [s['text'] for s in steps])
        blob = json.dumps({k: r[k] for k in ('guide', 'events', 'skema')}, ensure_ascii=False)
        self.assertNotIn('Rahasia-123', blob)
        self.assertEqual(r['secretValues'], ['Rahasia-123'])

    def test_steps_carry_their_test_step_group(self):
        steps = self.capture()['guide']['steps']
        self.assertEqual(steps[0]['group'], 'Buka menu baris')
        self.assertEqual(steps[-1]['group'], f'Masuk dengan {localize.MASK}')
        self.assertTrue(all('inVideo' not in s for s in steps))  # single page = the video page

    def test_video_start_comes_from_first_context_not_first_file(self):
        def maker(path):
            def ctx_file(wall, page, frame_ts, cid, start):
                return '\n'.join(json.dumps(x) for x in [
                    {'type': 'context-options', 'wallTime': wall, 'monotonicTime': 1000},
                    {'type': 'screencast-frame', 'pageId': page, 'file': f'screencast/{page}.jpeg', 'width': 1280, 'height': 720, 'timestamp': frame_ts},
                    {'type': 'before', 'callId': cid, 'class': 'Frame', 'method': 'click', 'startTime': start, 'params': {'selector': 'b'}},
                    {'type': 'frame-snapshot', 'snapshot': {'callId': cid, 'phase': 'before', 'pageId': page, 'frameUrl': 'http://app.test/', 'isMainFrame': True}},
                    {'type': 'after', 'callId': cid, 'endTime': start + 10}])
            with zipfile.ZipFile(path, 'w') as z:
                # 0-trace sorts first but is the context the test opened later (guest window)
                z.writestr('0-trace.trace', ctx_file(1_700_000_005_000, 'guest', 1100, 'cg', 1200))
                z.writestr('1-trace.trace', ctx_file(1_700_000_000_000, 'owner', 1050, 'co', 1100))
                z.writestr('screencast/guest.jpeg', fake_jpg(b'g')); z.writestr('screencast/owner.jpeg', fake_jpg(b'o'))
        r = self.capture(maker)
        self.assertEqual(r['videoStart'], trace_capture.iso(1_700_000_000_000 - 1000 + 1050))
        by_text = {s['waktu']: s for s in r['guide']['steps']}
        owner, guest = sorted(by_text.values(), key=lambda s: s['waktu'])
        self.assertNotIn('inVideo', owner)
        self.assertIs(guest['inVideo'], False)

    def test_blank_frame_detection(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / 'z.zip'
            with zipfile.ZipFile(p, 'w') as z:
                z.writestr('a.jpeg', b'\xff\xd8' + b'\x00' * 3000); z.writestr('b.jpeg', fake_jpg(b'x'))
            with zipfile.ZipFile(p) as z:
                self.assertTrue(trace_capture._blank_frame(z, (0, 'a.jpeg', 1280, 720)))
                self.assertFalse(trace_capture._blank_frame(z, (0, 'b.jpeg', 640, 360)))
                self.assertTrue(trace_capture._blank_frame(z, (0, 'missing.jpeg', 1280, 720)))


def sized_jpg(w, h, tag=b''):
    """JPEG-shaped bytes with a real SOF0 header (w x h) and enough payload not to count as a blank frame."""
    sof = b'\xff\xc0' + (17).to_bytes(2, 'big') + b'\x08' + h.to_bytes(2, 'big') + w.to_bytes(2, 'big') + b'\x03' + b'\x01\x22\x00\x02\x11\x01\x03\x11\x01'
    app0 = b'\xff\xe0' + (16).to_bytes(2, 'big') + b'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00'
    return b'\xff\xd8' + app0 + sof + b'\xff\xda' + tag + bytes(range(256)) * 40 + b'\xff\xd9'


def make_highlight_trace(path):
    """c1: click that scrolls its target into view (scroll offsets differ before/at the action) and removes it;
    c2: click on a settled target that stays. Screencast frames carry frameSwapWallTime (wall clock)."""
    W = 1_700_000_000_000; base = W - 1000
    ctx = {'type': 'context-options', 'wallTime': W, 'monotonicTime': 1000, 'options': {'viewport': {'width': 1280, 'height': 900}}}
    def snap(cid, phase, html, name=None):
        return {'type': 'frame-snapshot', 'snapshot': {'callId': cid, 'phase': phase, 'pageId': 'p1', 'frameId': 'f1', 'frameUrl': 'http://app.test/',
                'isMainFrame': True, 'html': html, 'viewport': {'width': 1280, 'height': 900}, 'timestamp': 0, **({'snapshotName': name} if name else {})}}
    frame = lambda n, mono, swap: {'type': 'screencast-frame', 'pageId': 'p1', 'file': f'screencast/f{n}.jpeg', 'width': 1280, 'height': 900,
                                   'timestamp': mono, 'frameSwapWallTime': base + swap}
    btn = ['BUTTON', {'id': 'b'}]; tgt = ['BUTTON', {'id': 'b', '__playwright_target__': ''}]
    lines = [
        ctx,
        frame(1, 1100, 1098),
        {'type': 'before', 'callId': 'c1', 'class': 'Frame', 'method': 'click', 'startTime': 1200, 'params': {'selector': '#b'}},
        snap('c1', 'before', ['HTML', {}, ['BODY', {}, btn]]),
        {'type': 'log', 'callId': 'c1', 'time': 1210, 'message': 'attempting click action'},
        {'type': 'log', 'callId': 'c1', 'time': 1290, 'message': '  scrolling into view if needed'},
        {'type': 'log', 'callId': 'c1', 'time': 1300, 'message': '  done scrolling'},
        snap('c1', 'action', ['HTML', {'__playwright_scroll_top_': '900'}, ['BODY', {}, tgt]], 'input@c1'),
        {'type': 'input', 'callId': 'c1', 'inputSnapshot': 'input@c1', 'point': {'x': 50, 'y': 60}, 'box': {'x': 10, 'y': 40, 'width': 80, 'height': 40}},
        {'type': 'log', 'callId': 'c1', 'time': 1305, 'message': '  performing click action'},
        frame(2, 1299, 1296),   # painted before the scroll finished: not the first frame with the target in view
        frame(3, 1330, 1326),
        {'type': 'after', 'callId': 'c1', 'endTime': 1340},
        snap('c1', 'after', ['HTML', {'__playwright_scroll_top_': '900'}, ['BODY', {}]]),  # target removed
        frame(4, 1360, 1355),
        {'type': 'before', 'callId': 'c2', 'class': 'Frame', 'method': 'click', 'startTime': 2000, 'params': {'selector': '#c'}},
        snap('c2', 'before', ['HTML', {'__playwright_scroll_top_': '900'}, ['BODY', {}, ['A', {'id': 'c'}]]]),
        {'type': 'log', 'callId': 'c2', 'time': 2010, 'message': 'attempting click action'},
        {'type': 'log', 'callId': 'c2', 'time': 2011, 'message': '  element is visible, enabled and stable'},
        {'type': 'log', 'callId': 'c2', 'time': 2012, 'message': '  done scrolling'},
        snap('c2', 'action', ['HTML', {'__playwright_scroll_top_': '900'}, ['BODY', {}, ['A', {'id': 'c', '__playwright_target__': ''}]]], 'input@c2'),
        {'type': 'input', 'callId': 'c2', 'inputSnapshot': 'input@c2', 'point': {'x': 5, 'y': 5}, 'box': {'x': 0, 'y': 0, 'width': 10, 'height': 10}},
        {'type': 'log', 'callId': 'c2', 'time': 2015, 'message': '  performing click action'},
        {'type': 'after', 'callId': 'c2', 'endTime': 2020},
        snap('c2', 'after', ['HTML', {'__playwright_scroll_top_': '900'}, ['BODY', {}, ['A', {'id': 'c', '__playwright_target__': ''}]]]),
        frame(5, 2040, 2036),
    ]
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('0-trace.trace', '\n'.join(json.dumps(x) for x in lines))
        for i in range(1, 6): z.writestr(f'screencast/f{i}.jpeg', sized_jpg(640, 450, str(i).encode()))
    return base


class HighlightTimingTest(unittest.TestCase):
    """GuideStep.frame / boxFrom / boxUntil: what the Player needs to put the video highlight on the right frames."""
    def capture(self):
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'; base = make_highlight_trace(trace)
            with mock.patch.object(trace_capture.shutil, 'which', return_value=None):  # no node: recorded boxes only
                return base, trace_capture.capture(trace, d)

    def test_scrolled_and_removed_target(self):
        base, r = self.capture()
        c1, c2 = r['guide']['steps']
        self.assertEqual(c1['waktu'], trace_capture.iso(base + 1305))  # the moment the click reached the page
        self.assertEqual(c1['frame'], {'w': 640, 'h': 450})  # screencast frame px (video draws it top-left, padded)
        # scrolled into view: the box is right from the first frame painted after "done scrolling" (f3, not f2)
        self.assertEqual(c1['boxFrom'], trace_capture.iso(base + 1326))
        # the click removed its target: the highlight ends with the first frame after the call (f4)
        self.assertEqual(c1['boxUntil'], trace_capture.iso(base + 1355))
        self.assertEqual(r['videoStart'], trace_capture.iso(base + 1100))

    def test_settled_target_that_stays_keeps_the_plain_window(self):
        _, r = self.capture()
        c2 = r['guide']['steps'][1]
        self.assertNotIn('boxFrom', c2); self.assertNotIn('boxUntil', c2)
        self.assertEqual(c2['frame'], {'w': 640, 'h': 450})

    def test_rerendered_target_counts_as_still_there(self):
        snaps = [{'html': ['HTML', {}, ['BODY', {}, ['BUTTON', {'id': 'save', 'class': 'a', '__playwright_target__': ''}]]]},
                 {'html': ['HTML', {}, ['BODY', {}, ['BUTTON', {'id': 'save', 'class': 'a busy', 'disabled': ''}]]]},
                 {'html': ['HTML', {}, ['BODY', {}, ['BUTTON', {'id': 'other'}]]]},
                 {'html': ['HTML', {}, ['BODY', {}, [[3, 0]]]]}]  # back-reference to the first snapshot's button
        ident = trace_capture._target_identity(snaps, 0)
        self.assertEqual(ident, ('BUTTON', (('id', 'save'),)))
        self.assertTrue(trace_capture._target_still_there(snaps, 1, ident))   # same id, new node (no marker)
        self.assertFalse(trace_capture._target_still_there(snaps, 2, ident))  # removed
        self.assertTrue(trace_capture._target_still_there(snaps, 3, ident))   # unchanged subtree, marker via reference

    def test_jpeg_size(self):
        self.assertEqual(trace_capture._jpeg_size(sized_jpg(1280, 720)), (1280, 720))
        self.assertIsNone(trace_capture._jpeg_size(fake_jpg(b'x')))
        self.assertIsNone(trace_capture._jpeg_size(b''))


class LocatorTextTest(unittest.TestCase):
    def d(self, loc):
        return localize.describe_locator(loc)[0].replace('**', '')

    def test_chained_locators_describe_the_target_with_context(self):
        dlg = "getByRole('dialog', { name: 'Bagikan folder' })"
        self.assertEqual(self.d(dlg + ".getByRole('button', { name: 'Bagikan' })"), 'tombol Bagikan di dialog Bagikan folder')
        self.assertEqual(self.d(dlg + ".getByLabel('Email penerima')"), 'kolom Email penerima di dialog Bagikan folder')
        self.assertEqual(self.d(dlg + ".locator('.private-share-row').filter({ hasText: 'a@b.test' }).getByRole('button', { name: 'Kirim ulang' })"),
                         'tombol Kirim ulang pada baris a@b.test di dialog Bagikan folder')
        self.assertEqual(self.d("locator('.share-row', { hasText: 'Budi' }).getByRole('button', { name: 'Cabut' })"), 'tombol Cabut pada baris Budi')
        self.assertEqual(self.d("getByRole('row', { name: 'Budi' }).getByRole('checkbox')"), 'kotak centang pada baris Budi')
        self.assertEqual(self.d("getByText('Bayar dengan kartu').first()"), "teks 'Bayar dengan kartu' pertama")
        self.assertEqual(self.d("getByRole('tab', { name: /^Rekaman/ })"), 'tab Rekaman')

    def test_filter_and_position_modifiers_narrow_their_own_segment(self):
        self.assertEqual(self.d("getByRole('button', { name: 'Hapus' }).first()"), 'tombol Hapus pertama')
        self.assertEqual(self.d("getByRole('row').filter({ hasText: 'Budi' })"), "baris yang memuat teks 'Budi'")
        self.assertEqual(self.d("getByTestId('item').filter({ hasText: 'a' }).filter({ hasNotText: 'b' }).nth(-1)"),
                         "elemen item terakhir yang memuat teks 'a' dan tidak memuat teks 'b'")
        # modifiers on an ancestor stay with the ancestor's context, the target keeps its own
        self.assertEqual(self.d("getByRole('dialog', { name: 'Bagikan folder' }).getByRole('row').filter({ hasText: /Budi/i }).nth(1)"
                                ".getByRole('button', { name: 'Cabut' }).last()"),
                         'tombol Cabut terakhir pada baris Budi ke-2 di dialog Bagikan folder')

    def test_playwright_titles_use_the_same_rule(self):
        loc = "getByRole('dialog', { name: 'Bagikan folder' }).getByRole('button', { name: 'Bagikan' })"
        self.assertEqual(localize.localize_action('Click', {'locator': loc}), 'Klik tombol **Bagikan** di dialog **Bagikan folder**')
        self.assertEqual(localize.localize_expect('toBeVisible', {'locator': loc}), 'Tombol **Bagikan** di dialog **Bagikan folder** terlihat di layar')

    def test_secret_fields_widened(self):
        for loc in ("locator('#auth-confirm')", "getByLabel('Ulangi kata sandi')", "getByPlaceholder('Kode OTP')", "locator('#pwd')",
                    "getByLabel('PIN')", "locator('input[name=passcode]')", "getByLabel('API key')"):
            self.assertTrue(localize.describe_locator(loc)[1], loc)
        for loc in ("getByLabel('Email')", "getByRole('button', { name: 'Spinner' })", "getByLabel('Pinned')", "getByLabel('Passport')"):
            self.assertFalse(localize.describe_locator(loc)[1], loc)
        text = localize.localize_action('Fill "x-secret-1"', {'locator': "locator('#auth-confirm')", 'value': 'x-secret-1'})
        self.assertEqual(text, f"Isi elemen **#auth-confirm** dengan '{localize.MASK}'")

    def test_loopback_origins_are_stripped_from_step_text(self):
        self.assertEqual(localize.localize_action('Navigate', {'url': 'http://127.0.0.1:3100/login?mode=invite'}), 'Buka halaman /login?mode=invite')
        self.assertEqual(localize.localize_action('Navigate', {'url': 'http://localhost:5173'}), 'Buka halaman /')
        self.assertEqual(localize.localize_action('Navigate', {'url': 'http://192.168.1.5/x'}), 'Buka halaman /x')
        self.assertEqual(localize.localize_action('Navigate', {'url': 'https://app.example.com/x'}), 'Buka halaman https://app.example.com/x')
        self.assertEqual(localize.localize_action('Reload', {}), 'Muat ulang halaman')


def make_nav_trace(path, second_page=False):
    """goto /login, then a fill on the loaded page (or, with second_page, on another page/popup)."""
    ctx = {'type': 'context-options', 'wallTime': 1_700_000_000_000, 'monotonicTime': 1000,
           'options': {'viewport': {'width': 1024, 'height': 640}, 'isMobile': False, 'hasTouch': True, 'colorScheme': 'dark', 'deviceScaleFactor': 3}}
    html = ['HTML', {}, ['BODY', {}, ['INPUT', {'__playwright_target__': ''}]]]
    def snap(cid, page, ts, name=None):
        return {'type': 'frame-snapshot', 'snapshot': {'callId': cid, 'snapshotName': name, 'phase': 'before' if cid else None, 'pageId': page, 'frameId': 'f-' + page, 'frameUrl': 'http://app.test/login',
                'isMainFrame': True, 'html': html, 'timestamp': ts, 'resourceOverrides': []}}
    p2 = 'p2' if second_page else 'p1'
    lines = [
        ctx,
        {'type': 'before', 'callId': 'c0', 'class': 'Frame', 'method': 'goto', 'startTime': 1100, 'params': {'url': 'http://app.test/login'}},
        snap('c0', 'p1', 1100, 'before@c0'),
        {'type': 'screencast-frame', 'pageId': 'p1', 'file': 'screencast/a.jpeg', 'width': 1024, 'height': 640, 'timestamp': 1160},
        {'type': 'after', 'callId': 'c0', 'endTime': 1150},
        snap(None, 'p1', 1170),
        {'type': 'screencast-frame', 'pageId': p2, 'file': 'screencast/b.jpeg', 'width': 1024, 'height': 640, 'timestamp': 1190},
        {'type': 'before', 'callId': 'c1', 'class': 'Frame', 'method': 'fill', 'startTime': 1200, 'params': {'selector': 'x', 'value': 'v'}},
        {'type': 'log', 'callId': 'c1', 'time': 1210, 'message': 'attempting fill action'},
        snap('c1', p2, 1210, 'input@c1'),
        {'type': 'input', 'callId': 'c1', 'inputSnapshot': 'input@c1'},
    ]
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('0-trace.trace', '\n'.join(json.dumps(x) for x in lines))
        z.writestr('screencast/a.jpeg', fake_jpg(b'a')); z.writestr('screencast/b.jpeg', fake_jpg(b'b'))


WEBP = b'RIFF\x04\x00\x00\x00WEBPVP8 ab'
PAGE = bytes((x * 7) % 256 for x in range(trace_capture.PRINT_PIXELS))  # a busy picture


class NavImageTest(unittest.TestCase):
    """A navigation's picture is dropped when the next step on that page shows the same picture (or it shows only a loading page)."""
    def run_nav(self, fake, second_page=False):
        with tempfile.TemporaryDirectory() as d:
            trace = Path(d) / 'trace.zip'; make_nav_trace(trace, second_page)
            with mock.patch.object(trace_capture.subprocess, 'run', fake), mock.patch.object(trace_capture.shutil, 'which', return_value='/usr/bin/node'):
                return trace_capture.capture(trace, d)['guide']['steps']

    def test_same_picture_as_next_step_drops_navigation_image(self):
        near = bytearray(PAGE); near[0] ^= 0xff  # a hover-revealed button: a pixel or two
        fake = FakeNode({'c0': None, 'c1': {'x': 1, 'y': 1, 'w': 5, 'h': 5}}, images={'c0': WEBP, 'c1': WEBP}, prints={'c0': PAGE, 'c1': bytes(near)})
        goto, fill = self.run_nav(fake)
        self.assertEqual(goto['action'], 'goto'); self.assertEqual(goto['text'], 'Buka halaman http://app.test/login')
        self.assertIsNone(goto['image']); self.assertEqual(fill['image'], '002.webp')

    def test_different_picture_keeps_navigation_image(self):
        other = bytes(255 - x for x in PAGE)
        fake = FakeNode({'c0': None, 'c1': None}, images={'c0': WEBP, 'c1': WEBP}, prints={'c0': PAGE, 'c1': other})
        goto, fill = self.run_nav(fake)
        self.assertEqual(goto['image'], '001.webp'); self.assertEqual(fill['image'], '002.webp')

    def test_loading_page_picture_is_dropped(self):
        spinner = bytearray([250] * trace_capture.PRINT_PIXELS); spinner[100:110] = b'\x40' * 10  # blank page + spinner
        fake = FakeNode({'c0': None, 'c1': None}, images={'c0': WEBP, 'c1': WEBP}, prints={'c0': bytes(spinner), 'c1': PAGE})
        goto, _ = self.run_nav(fake)
        self.assertIsNone(goto['image'])

    def test_next_step_on_another_page_keeps_navigation_image(self):
        fake = FakeNode({'c0': None, 'c1': None}, images={'c0': WEBP, 'c1': WEBP}, prints={'c0': PAGE, 'c1': PAGE})
        goto, fill = self.run_nav(fake, second_page=True)
        self.assertEqual(goto['image'], '001.webp')

    def test_next_step_without_picture_keeps_navigation_image(self):
        fake = FakeNode({'c0': None, 'c1': None}, images={'c0': WEBP}, prints={'c0': PAGE})
        goto, fill = self.run_nav(fake)
        self.assertEqual(goto['image'], '001.webp'); self.assertEqual(fill['image'], '002.jpg')  # screencast fallback

    def test_without_prints_nothing_is_dropped(self):
        # older renderer (no "prints") or bad thumbnails: keep the image rather than guess
        fake = FakeNode({'c0': None, 'c1': None}, images={'c0': WEBP, 'c1': WEBP}, prints={'c0': b'short', 'c1': b'short'})
        goto, _ = self.run_nav(fake)
        self.assertEqual(goto['image'], '001.webp')

    def test_same_screencast_frame_drops_navigation_image(self):
        steps = [{'action': 'goto', '_page': 'p', '_cid': 'a', 'ref': 'r1'}, {'action': 'fill', '_page': 'p', '_cid': 'b', 'ref': 'r1'}]
        trace_capture._drop_repeated_nav_images(steps, {})
        self.assertTrue(steps[0].get('_noimg'))
        steps = [{'action': 'goto', '_page': 'p', '_cid': 'a', 'ref': 'r1'}, {'action': 'fill', '_page': 'p', '_cid': 'b', 'ref': 'r2'}]
        trace_capture._drop_repeated_nav_images(steps, {})
        self.assertFalse(steps[0].get('_noimg'))

    def test_render_uses_recorded_context_options(self):
        fake = FakeNode({'c0': None, 'c1': None})
        self.run_nav(fake)
        ctx = fake.job['targets'][0]['context']
        self.assertEqual(ctx, {'viewport': {'width': 1024, 'height': 640}, 'isMobile': False, 'hasTouch': True, 'colorScheme': 'dark'})
        self.assertTrue(all(t.get('context') == ctx for t in fake.job['targets']))

    def test_render_viewport_falls_back_to_context_viewport(self):
        # the snapshots carry no viewport: the image covers the context's viewport, not a hard-coded 1280x720
        fake = FakeNode({'c0': None, 'c1': None}, images={'c1': WEBP})
        _, fill = self.run_nav(fake)
        self.assertEqual(fill['viewport'], {'w': 1024, 'h': 640})

    def test_picture_helpers(self):
        self.assertTrue(trace_capture._same_picture(PAGE, PAGE))
        self.assertFalse(trace_capture._same_picture(PAGE, bytes(255 - x for x in PAGE)))
        self.assertFalse(trace_capture._same_picture(PAGE, None)); self.assertFalse(trace_capture._same_picture(PAGE, PAGE[:-1]))
        self.assertTrue(trace_capture._flat_picture(bytes([255] * trace_capture.PRINT_PIXELS)))
        self.assertFalse(trace_capture._flat_picture(PAGE)); self.assertFalse(trace_capture._flat_picture(None))
        self.assertEqual(trace_capture._render_context({'viewport': None, 'colorScheme': 'evil', 'reducedMotion': 'reduce', 'isMobile': 'yes'}), {'reducedMotion': 'reduce'})


class KitVersionTest(unittest.TestCase):
    def build(self, d, name='kit.zip'):
        out = build_kit.build_zip(Path(d) / name, Path(d) / 'kitVersion.ts')
        with zipfile.ZipFile(out) as zf:
            return zf.read(build_kit.VERSION_ARC).decode().strip(), (Path(d) / 'kitVersion.ts').read_text(encoding='utf-8'), out.read_bytes()

    def test_version_is_a_content_hash_shipped_in_the_kit_and_the_server_constant(self):
        with tempfile.TemporaryDirectory() as d:
            v, ts, data = self.build(d)
            self.assertRegex(v, r'^[0-9a-f]{12}$')
            self.assertIn(f"export const KIT_VERSION = '{v}';", ts)
            v2, _, data2 = self.build(d, 'again.zip')
            self.assertEqual((v, data), (v2, data2))  # deterministic
        # the committed server constant matches the committed kit (run scripts/build_kit.py after changing the kit)
        committed = (Path(build_kit.ROOT) / 'shared' / 'kitVersion.ts').read_text(encoding='utf-8')
        self.assertIn(f"'{v}'", committed)
        with zipfile.ZipFile(build_kit.OUT_ZIP) as zf:
            self.assertEqual(zf.read(build_kit.VERSION_ARC).decode().strip(), v)

    def test_version_changes_with_any_kit_file(self):
        base = [('a.txt', b'1', 0o644), ('b.py', b'2', 0o755)]
        v = build_kit.kit_version(base)
        self.assertEqual(v, build_kit.kit_version(list(reversed(base))))
        self.assertNotEqual(v, build_kit.kit_version([('a.txt', b'1!', 0o644), base[1]]))
        self.assertNotEqual(v, build_kit.kit_version([base[0], ('b.py', b'2', 0o644)]))

    def test_collect_reads_installed_version(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / 'VERSION').write_text('abc123\n')
            self.assertEqual(collect.kit_version(Path(d) / 'VERSION'), 'abc123')
            self.assertIsNone(collect.kit_version(Path(d) / 'missing'))

    def test_warning_only_when_server_ships_another_version(self):
        collect._KIT_WARNED.clear()
        out = io.StringIO()
        self.assertFalse(collect.warn_old_kit('v1', 'https://r.example/', local='v1', out=out))
        self.assertFalse(collect.warn_old_kit(None, 'https://r.example', local='v1', out=out))  # older server: no field
        self.assertFalse(collect.warn_old_kit('v2', 'https://r.example', local=None, out=out))  # repo copy: no VERSION file
        self.assertEqual(out.getvalue(), '')
        self.assertTrue(collect.warn_old_kit('v2', 'https://r.example/', local='v1', out=out))
        msg = out.getvalue()
        self.assertIn('kit agen Anda sudah usang', msg); self.assertIn('v1', msg); self.assertIn('v2', msg)
        self.assertRegex(msg, r'curl(\.exe)? -fsSL "https://r\.example/replay-agent-kit\.zip"')
        self.assertFalse(collect.warn_old_kit('v2', 'https://r.example', local='v1', out=out))  # once per run

    def test_outdated_kit_never_blocks_the_upload(self):
        collect._KIT_WARNED.clear()
        seen = []
        class Resp(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        def fake_urlopen(req, timeout=None):
            seen.append(req.full_url)
            if req.full_url.endswith('/init'): return Resp(json.dumps({'uploadToken': 't', 'uploadUrl': None, 'kitVersion': 'new'}).encode())
            return Resp(b'{"url": "/recordings/x/y"}')
        err = io.StringIO()
        with mock.patch('urllib.request.urlopen', fake_urlopen), mock.patch.object(collect, 'kit_version', return_value='old'), mock.patch.object(collect.sys, 'stderr', err):
            res = collect.upload_remote('https://replay.example', 'rk_x', {'name': 'p', 'path': '/p'}, {'id': 'r', 'title': 't'}, None)
        self.assertEqual(res, {'url': '/recordings/x/y'})
        self.assertEqual(seen[-1], 'https://replay.example/api/replay/upload/commit')
        self.assertIn('sudah usang', err.getvalue())

    def test_docs_explain_updating(self):
        skill = (Path(build_kit.ROOT) / 'agent-kit' / 'skills' / 'replay' / 'SKILL.md').read_text(encoding='utf-8')
        setup = (Path(build_kit.ROOT) / 'public' / 'agent-setup.txt').read_text(encoding='utf-8')
        for doc in (skill, setup):
            self.assertIn('VERSION', doc); self.assertIn('kitVersion', doc); self.assertIn('/api/replay/kit-version', doc)
            self.assertIn('<skill-dir>/recordings/', doc)  # local recordings live in the skill folder: an update must keep them
            self.assertNotRegex(doc, r'(rm -rf|Remove-Item) "<skill-dir>"')


import import_scenarios

SPEC_SOURCE = '''import { test } from '@playwright/test';

test.describe('Masuk', () => {
  test('Login berhasil', { tag: '@smoke' }, async ({ page }) => {
    await test.step('Buka halaman "login"', async () => {});
    // await test.step('Dikomentari', async () => {});
    /* await test.step('Blok komentar', async () => {}); */
    await test.step("Isi email", async () => {
      await test.step(`Ketik ${'user'}`, async () => {});
      await test.step(`Langkah \\`bertingkat\\``, async () => {});
    });
    const t = 'dinamis'; await test.step(t, async () => {});
    await expect(page.getByText('}')).toBeVisible(); // ) } in strings do not end the test
    await test.step('Terakhir', async () => {});
  });
});

test('Kedua', async () => {
  await test.step('Milik tes kedua', async () => {});
});
'''


def list_report(root_dir, projects=('chromium', 'firefox'), results=False):
    """Playwright JSON (--list shape: same suites/specs/tests as a run report) for login.spec.ts + cart.spec.ts."""
    def tests():
        return [{'projectName': p, 'results': [{'status': 'passed'}] if results else []} for p in projects]
    return {
        'config': {'rootDir': str(root_dir), 'projects': [{'name': p, 'testDir': str(root_dir)} for p in projects]},
        'suites': [
            {'title': 'login.spec.ts', 'file': 'login.spec.ts', 'specs': [
                {'title': 'Kedua', 'file': 'login.spec.ts', 'line': SPEC_SOURCE.split('\n').index("test('Kedua', async () => {") + 1, 'column': 1, 'tags': [], 'tests': tests()}],
             'suites': [{'title': 'Masuk', 'file': 'login.spec.ts', 'specs': [
                 {'title': 'Login berhasil', 'file': 'login.spec.ts', 'line': 4, 'column': 3, 'tags': ['smoke'], 'tests': tests()}]}]},
            {'title': 'cart.spec.ts', 'file': 'cart.spec.ts', 'specs': [
                {'title': 'Tambah barang', 'file': 'cart.spec.ts', 'line': 1, 'column': 1, 'tests': tests()}]},
            # Some reports repeat a file suite per project: the same titles must still collapse.
            {'title': 'cart.spec.ts', 'file': 'cart.spec.ts', 'specs': [
                {'title': 'Tambah barang', 'file': 'cart.spec.ts', 'line': 1, 'column': 1, 'tests': tests()}]},
        ],
    }


class ImportScenariosTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name) / 'shop'; (self.repo / 'e2e').mkdir(parents=True)
        (self.repo / 'e2e' / 'login.spec.ts').write_text(SPEC_SOURCE, encoding='utf-8')
        self.rec = Path(self.tmp.name) / 'recordings'

    def test_titles_equal_walk_titles_and_dedupe_across_projects(self):
        data = list_report(self.repo / 'e2e')
        got = [s['title'] for s in import_scenarios.scenarios_from_list(data, self.repo)]
        run_titles = [t for suite in list_report(self.repo / 'e2e', results=True)['suites'] for t, _ in collect.walk(suite)]
        self.assertEqual(got, list(dict.fromkeys(run_titles)))
        self.assertEqual(got, ['login.spec.ts › Kedua', 'login.spec.ts › Masuk › Login berhasil', 'cart.spec.ts › Tambah barang'])

    def test_planned_steps_from_test_step_literals_within_the_test(self):
        steps = {s['title']: s for s in import_scenarios.scenarios_from_list(list_report(self.repo / 'e2e'), self.repo)}
        login = steps['login.spec.ts › Masuk › Login berhasil']
        self.assertEqual(login['langkah'], ['Buka halaman "login"', 'Isi email', 'Langkah `bertingkat`', 'Terakhir'])
        self.assertEqual((login['file'], login['line'], login['tags']), ('login.spec.ts', 4, ['smoke']))
        self.assertEqual(steps['login.spec.ts › Kedua']['langkah'], ['Milik tes kedua'])
        self.assertEqual(steps['cart.spec.ts › Tambah barang']['langkah'], [])  # source file missing: no steps, still listed
        self.assertEqual(import_scenarios.planned_steps(SPEC_SOURCE, 999), [])
        many = 'test("x", async () => {\n' + ''.join(f"  await test.step('s{i}', async () => {{}});\n" for i in range(80)) + '});\n'
        self.assertEqual(len(import_scenarios.planned_steps(many, 1)), import_scenarios.MAX_STEPS)
        long = "test('x', async () => { await test.step('" + 'a' * 400 + "', async () => {}); });"
        self.assertEqual(len(import_scenarios.planned_steps(long, 1)[0]), import_scenarios.MAX_STEP)

    def test_upload_payload_shape_headers_and_folder_like_collect(self):
        seen = []
        class Resp(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        def fake_urlopen(req, timeout=None):
            seen.append((req.full_url, req.get_header('Authorization'), req.get_header('User-agent'), json.loads(req.data)))
            return Resp(json.dumps({'projectId': 'abc', 'url': '/folders/abc', 'imported': 3, 'removed': 1}).encode())
        err = io.StringIO()
        env = {'REPLAY_URL': 'https://replay.example/', 'REPLAY_API_KEY': 'rk_x'}
        with mock.patch('urllib.request.urlopen', fake_urlopen):
            res = import_scenarios.import_scenarios(list_report(self.repo / 'e2e'), self.repo, 'merge', root=self.rec, env=env, out=err)
        self.assertEqual(res['imported'], 3)
        url, authz, ua, body = seen[0]
        self.assertEqual((url, authz, ua), ('https://replay.example/api/replay/scenarios/import', 'Bearer rk_x', collect.USER_AGENT))
        meta, _ = collect.local_project(self.repo, self.rec)
        self.assertEqual({k: body[k] for k in ('projectName', 'projectPath', 'mode')}, {'projectName': 'shop', 'projectPath': str(self.repo.resolve()), 'mode': 'merge'})
        self.assertEqual(meta['path'], body['projectPath'])
        self.assertEqual(set(body['scenarios'][0]), {'title', 'file', 'line', 'langkah', 'tags'})
        self.assertIn('3 skenario diimpor -> https://replay.example/folders/abc (1 dihapus dari katalog)', err.getvalue())

    def test_local_mode_writes_catalog_json_replace_and_merge(self):
        data = list_report(self.repo / 'e2e')
        out = io.StringIO()
        res = import_scenarios.import_scenarios(data, self.repo, root=self.rec, env={}, out=out)
        path = Path(res['local'])
        self.assertEqual(path, self.rec / collect.local_project(self.repo, self.rec)[0]['id'] / 'catalog.json')
        self.assertEqual(len(json.loads(path.read_text(encoding='utf-8'))['scenarios']), 3)
        self.assertIn('disimpan lokal', out.getvalue())
        data['suites'] = data['suites'][:1]
        import_scenarios.import_scenarios(data, self.repo, 'merge', root=self.rec, env={}, out=io.StringIO())
        self.assertEqual(len(json.loads(path.read_text(encoding='utf-8'))['scenarios']), 3)
        res = import_scenarios.import_scenarios(data, self.repo, root=self.rec, env={}, out=io.StringIO())
        self.assertEqual((res['imported'], res['removed']), (2, 1))
        self.assertEqual([s['title'] for s in json.loads(path.read_text(encoding='utf-8'))['scenarios']], ['login.spec.ts › Kedua', 'login.spec.ts › Masuk › Login berhasil'])

    def test_broken_or_empty_lists_are_never_imported(self):
        uploads = []
        env = {'REPLAY_URL': 'https://replay.example', 'REPLAY_API_KEY': 'rk_x'}
        broken = {'suites': [], 'errors': [{'message': 'Error: No tests found'}]}
        empty = {'suites': [], 'errors': []}
        with mock.patch.object(import_scenarios, 'upload', lambda *a: uploads.append(a)):
            for data, msg in ((broken, 'No tests found'), (empty, 'tidak ada skenario')):
                with self.assertRaises(ValueError) as ctx:
                    import_scenarios.import_scenarios(data, self.repo, root=self.rec, env=env, out=io.StringIO())
                self.assertIn(msg, str(ctx.exception)); self.assertIn('katalog tidak diubah', str(ctx.exception))
            # errors next to suites (one spec broken, others fine): still refused, a replace would drop that spec.
            partial = {**list_report(self.repo / 'e2e'), 'errors': [{'message': 'SyntaxError: x'}]}
            with self.assertRaises(ValueError):
                import_scenarios.import_scenarios(partial, self.repo, root=self.rec, env=env, out=io.StringIO())
        self.assertEqual(uploads, [])
        self.assertFalse(self.rec.exists())
        # The CLI exits non-zero for a list file with errors.
        bad = Path(self.tmp.name) / 'bad.json'; bad.write_text(json.dumps(broken))
        with mock.patch.object(sys, 'stderr', io.StringIO()) as err:
            self.assertEqual(import_scenarios.main([str(bad), str(self.repo)]), 1)
        self.assertIn('import skenario gagal', err.getvalue())
        # --run: a failing `playwright test --list` (exit 1) is refused even when it wrote JSON.
        fake = Path(self.tmp.name) / 'fail_pw.py'
        fake.write_text('import json, os, sys\n'
                        'open(os.environ["PLAYWRIGHT_JSON_OUTPUT_NAME"], "w").write(json.dumps({"suites": [], "errors": [{"message": "SyntaxError"}]}))\n'
                        'sys.exit(1)\n', encoding='utf-8')
        with self.assertRaises(ValueError) as ctx:
            import_scenarios.list_tests(self.repo, f'{sys.executable} {fake}')
        self.assertIn('exit 1', str(ctx.exception))

    def test_long_titles_are_cut_to_the_run_title_length_and_limits_warn(self):
        long = 'x' * 600
        data = {'suites': [{'title': 'a.spec.ts', 'specs': [{'title': long, 'file': 'a.spec.ts', 'line': 1, 'tests': [{}]}]}]}
        err = io.StringIO()
        got = import_scenarios.scenarios_from_list(data, self.repo, err)
        self.assertEqual(got[0]['title'], f'a.spec.ts › {long}'[:200])
        self.assertIn('dipotong ke 200', err.getvalue())
        many = {'suites': [{'title': 'a.spec.ts', 'specs': [{'title': f't{i}', 'file': 'a.spec.ts', 'line': 1, 'tests': [{}]} for i in range(2005)]}]}
        err = io.StringIO()
        self.assertEqual(len(import_scenarios.scenarios_from_list(many, self.repo, err)), import_scenarios.MAX_SCENARIOS)
        self.assertIn('2005 skenario ditemukan; hanya 2000 pertama', err.getvalue())

    def test_runtime_step_titles_and_regex_literals(self):
        src = (
            "test('x', async ({ page }) => {\n"
            "  await page.getByText(/[)}]+/).click();\n"
            "  await page.getByText(/it's \\/ ok/i).click();\n"
            "  const half = total / 2 / 1;\n"
            "  for (const n of [1, 2]) await test.step('loop step ' + n, async () => {});\n"
            "  await test.step(`dinamis ${n}`, async () => {});\n"
            "  await test.step('Asli', async () => {});\n"
            "});\n"
            "test('y', async () => { await test.step('Milik y', async () => {}); });\n"
        )
        self.assertEqual(import_scenarios.planned_steps(src, 1), ['Asli'])
        self.assertEqual(import_scenarios.planned_steps(src, 9), ['Milik y'])
        for junk in ('test(', "test('x', () => { /[", 'test(`', "test('a', () => { const r = /'/; "):
            import_scenarios.planned_steps(junk, 1)  # unbalanced / odd input: no crash

    def test_run_mode_lists_tests_with_runner_and_config(self):
        fake = Path(self.tmp.name) / 'fake_pw.py'
        log = Path(self.tmp.name) / 'args.json'
        listing = Path(self.tmp.name) / 'listing.json'; listing.write_text(json.dumps(list_report(self.repo / 'e2e')))
        fake.write_text(
            'import json, os, shutil, sys\n'
            f'open({str(log)!r}, "w").write(json.dumps({{"args": sys.argv[1:], "cwd": os.getcwd()}}))\n'
            f'shutil.copyfile({str(listing)!r}, os.environ["PLAYWRIGHT_JSON_OUTPUT_NAME"])\n',
            encoding='utf-8')
        data = import_scenarios.list_tests(self.repo, f'{sys.executable} {fake}', ['-c', 'pw.config.ts'])
        self.assertEqual(len(data['suites']), 3)
        called = json.loads(log.read_text(encoding='utf-8'))
        self.assertEqual(called['args'], ['test', '--list', '--reporter=json', '-c', 'pw.config.ts'])
        self.assertEqual(Path(called['cwd']).resolve(), self.repo.resolve())
        with self.assertRaises(ValueError):
            import_scenarios.list_tests(self.repo, f'{sys.executable} -c "print(1)"')


FAKE_PLAYWRIGHT = '''import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as f: f.write(json.dumps(args) + "\\n")
if "--list" in args:
    if os.environ.get("FAKE_LIST_FAIL"): sys.exit(1)
    if os.environ.get("FAKE_LIST_BROKEN"):  # spec with a syntax error: JSON is written, no suites, errors, exit 1
        open(os.environ["PLAYWRIGHT_JSON_OUTPUT_NAME"], "w").write(json.dumps({"suites": [], "errors": [{"message": "SyntaxError: Unexpected token"}]}))
        sys.exit(1)
    open(os.environ["PLAYWRIGHT_JSON_OUTPUT_NAME"], "w").write(os.environ["FAKE_LIST"])
    sys.exit(0)
open(os.environ["PLAYWRIGHT_JSON_OUTPUT_NAME"], "w").write(json.dumps({"suites": []}))
sys.exit(int(os.environ.get("FAKE_TEST_EXIT", "0")))
'''


class RunnerImportTest(unittest.TestCase):
    """run_playwright_replay.mjs imports the catalog (all tests, config/project args only) before running tests."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name)
        build_kit.build_zip(d / 'kit.zip')
        with zipfile.ZipFile(d / 'kit.zip') as zf: zf.extractall(d / 'kit')
        self.skill = d / 'kit' / 'skills' / 'replay'
        self.repo = d / 'shop'; (self.repo / 'e2e').mkdir(parents=True)
        (self.repo / 'e2e' / 'login.spec.ts').write_text(SPEC_SOURCE, encoding='utf-8')
        (d / 'fake_pw.py').write_text(FAKE_PLAYWRIGHT, encoding='utf-8')
        self.log = d / 'log.jsonl'

    def run_runner(self, *args, **env):
        full_env = {k: v for k, v in os.environ.items() if k not in ('REPLAY_URL', 'REPLAY_API_KEY')}
        full_env.update({'FAKE_LOG': str(self.log), 'FAKE_LIST': json.dumps(list_report(self.repo / 'e2e')), **env})
        res = subprocess.run(['node', str(self.skill / 'scripts' / 'run_playwright_replay.mjs'), '--runner', f'{sys.executable} {Path(self.tmp.name) / "fake_pw.py"}',
                              '--project-root', str(self.repo), *args], cwd=self.repo, capture_output=True, text=True, encoding='utf-8', env=full_env, timeout=120)
        calls = [json.loads(l) for l in self.log.read_text(encoding='utf-8').splitlines()] if self.log.exists() else []
        return res, calls

    def catalog(self):
        pid = collect.hashlib.sha256(str(self.repo.resolve()).encode()).hexdigest()[:16]
        p = self.skill / 'recordings' / pid / 'catalog.json'
        return json.loads(p.read_text(encoding='utf-8')) if p.exists() else None

    def test_imports_all_tests_before_running_and_keeps_only_config_args(self):
        res, calls = self.run_runner('--', 'e2e/login.spec.ts', '--grep', 'Login', '-c', 'pw.config.ts', '--project=chromium')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(calls[0], ['test', '--list', '--reporter=json', '-c', 'pw.config.ts', '--project=chromium'])
        self.assertEqual(calls[1][0], 'test'); self.assertIn('e2e/login.spec.ts', calls[1]); self.assertIn('--grep', calls[1])
        self.assertEqual(len(self.catalog()['scenarios']), 3)

    def test_no_import_flag_and_failed_listing_never_block_the_run(self):
        res, calls = self.run_runner('--no-import', '--', 'e2e/login.spec.ts')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(len(calls), 1); self.assertNotIn('--list', calls[0]); self.assertIsNone(self.catalog())
        self.log.unlink()
        res, calls = self.run_runner('--', 'e2e/login.spec.ts', FAKE_LIST_FAIL='1', FAKE_TEST_EXIT='3')
        self.assertEqual(res.returncode, 3)
        self.assertEqual(len(calls), 2)
        self.assertIn('import skenario dilewati', res.stderr)

    def test_broken_listing_keeps_the_existing_catalog(self):
        self.run_runner('--', 'e2e/login.spec.ts')
        self.assertEqual(len(self.catalog()['scenarios']), 3)
        res, calls = self.run_runner('--', 'e2e/login.spec.ts', FAKE_LIST_BROKEN='1')
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn('katalog tidak diubah', res.stderr)
        self.assertEqual(len(self.catalog()['scenarios']), 3)
