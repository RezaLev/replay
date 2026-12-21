import base64
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import collect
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
            meta = json.loads((run_dirs[0] / 'run.json').read_text())
            self.assertEqual(meta['status'], 'passed')
            self.assertTrue(meta['video'].endswith('video.webm'))
            self.assertTrue((run_dirs[0] / 'video.webm').exists())
            self.assertTrue(meta['videoStart'])
            # simulate user annotation and custom folder rename then recollect
            meta['annotations'] = {'0': 'perhatian di sini'}
            (run_dirs[0] / 'run.json').write_text(json.dumps(meta))
            proj_file = run_dirs[0].parent / 'project.json'
            proj_data = json.loads(proj_file.read_text())
            proj_data['name'] = 'Folder Kustom'
            proj_file.write_text(json.dumps(proj_data))
            collect.collect(report_path, project, 'Judul', root=root)
            meta2 = json.loads((run_dirs[0] / 'run.json').read_text())
            self.assertEqual(meta2['annotations'], {'0': 'perhatian di sini'})
            self.assertEqual(json.loads(proj_file.read_text())['name'], 'Folder Kustom')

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
            meta = json.loads((run_dir / 'run.json').read_text())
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
                    'mcp/mcp-config.example.json',
                    'ci/github-actions-replay.yml',
                    'rules/AGENTS-replay-snippet.md',
                ):
                    self.assertIn(required, names)


class LocalizeTest(unittest.TestCase):
    def test_actions(self):
        self.assertEqual(localize.localize_action('Navigate', {'url': '/login'}), 'Buka halaman /login')
        self.assertEqual(localize.localize_action('Click', {'locator': "getByRole('button', { name: /sign in|log in/i })"}),
                         'Klik tombol **sign in / log in**')
        self.assertEqual(localize.localize_action('Fill "a@b.c"', {'locator': "locator('input[name=\"email\"]')", 'value': 'a@b.c'}),
                         "Isi kolom **email** dengan 'a@b.c'")

    def test_password_is_masked(self):
        text = localize.localize_action('Fill "hunter2"', {'locator': "locator('input[name=\"password\"]')", 'value': 'hunter2'})
        self.assertNotIn('hunter2', text)
        self.assertIn(localize.MASK, text)

    def test_expect(self):
        self.assertEqual(localize.localize_expect('toHaveURL', {}, '/dashboard/'), 'Alamat halaman sesuai /dashboard/')
        self.assertEqual(localize.localize_expect('toBeVisible', {'locator': "getByRole('heading', { name: /x/i })"}),
                         'Judul **x** terlihat di layar')
        self.assertEqual(localize.matcher_arg("  await expect(page).toHaveURL(/dashboard/)", 'toHaveURL'), '/dashboard/')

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


def make_guide_trace(path):
    """Synthetic trace: goto, fill email, fill password, click (slow actionability), a hidden hook click."""
    def jpg(tag): return b'\xff\xd8\xff' + tag + b'\xff\xd9'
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
        self.assertEqual(email['image'], '001.jpg'); self.assertEqual(imgs['001.jpg'], b'\xff\xd8\xff1\xff\xd9')
        self.assertEqual(imgs['002.jpg'], b'\xff\xd8\xff1\xff\xd9')
        self.assertEqual(imgs['003.jpg'], b'\xff\xd8\xff3\xff\xd9')  # f3@1600 <= performing@1650; f4@1700 is after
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

    def test_guide_payload_drops_images_over_budget(self):
        guide = {'v': 1, 'steps': [{'n': 1, 'image': '001.jpg'}, {'n': 2, 'image': '002.jpg'}]}
        big = b'x' * (4 * 1024 * 1024)
        out = collect.guide_payload(guide, {'001.jpg': big, '002.jpg': big})
        self.assertEqual(list(out['images']), ['001.jpg'])
        self.assertIsNone(out['steps'][1]['image'])
        self.assertEqual(guide['steps'][1]['image'], '002.jpg')  # input not mutated


if __name__ == '__main__':
    unittest.main()
