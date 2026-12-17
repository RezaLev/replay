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

    def test_scrub_hides_secrets(self):
        value = trace_capture.scrub({'password': 'rahasia', 'nested': {'api_key': 'x', 'ok': 1}})
        self.assertEqual(value['password'], '[disembunyikan]')
        self.assertEqual(value['nested']['api_key'], '[disembunyikan]')
        self.assertEqual(value['nested']['ok'], 1)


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
                    'skills/replay/scripts/run_playwright_replay.mjs',
                    'mcp/mcp-config.example.json',
                    'ci/github-actions-replay.yml',
                    'rules/AGENTS-replay-snippet.md',
                ):
                    self.assertIn(required, names)


if __name__ == '__main__':
    unittest.main()
