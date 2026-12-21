#!/usr/bin/env python3
"""Build public/replay-agent-kit.zip deterministically from agent-kit/ and shared Python helpers."""
import io
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KIT_DIR = ROOT / 'agent-kit'
OUT_ZIP = ROOT / 'public' / 'replay-agent-kit.zip'
FIXED_DATE = (2026, 1, 1, 0, 0, 0)

EXTRA_FILES = [
    (ROOT / 'scripts' / 'collect.py', 'skills/replay/scripts/collect.py', 0o755),
    (ROOT / 'scripts' / 'trace_capture.py', 'skills/replay/scripts/trace_capture.py', 0o644),
    (ROOT / 'scripts' / 'guide_boxes.mjs', 'skills/replay/scripts/guide_boxes.mjs', 0o644),
    (ROOT / 'scripts' / 'localize.py', 'skills/replay/scripts/localize.py', 0o644),
]


def build_zip(out_path: Path = OUT_ZIP) -> Path:
    entries: list[tuple[str, bytes, int]] = []
    for file_path in sorted(KIT_DIR.rglob('*')):
        if not file_path.is_file() or file_path.name == '.DS_Store':
            continue
        rel = file_path.relative_to(KIT_DIR).as_posix()
        mode = 0o755 if file_path.suffix in ('.mjs', '.py', '.sh') else 0o644
        entries.append((rel, file_path.read_bytes(), mode))

    for src, arcname, mode in EXTRA_FILES:
        entries.append((arcname, src.read_bytes(), mode))

    entries.sort(key=lambda item: item[0])

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, data, mode in entries:
            info = zipfile.ZipInfo(arcname, date_time=FIXED_DATE)
            info.external_attr = (mode & 0xFFFF) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, data)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    new_bytes = buf.getvalue()
    if not out_path.exists() or out_path.read_bytes() != new_bytes:
        out_path.write_bytes(new_bytes)
    return out_path


if __name__ == '__main__':
    target = build_zip()
    print(f'Built {target.relative_to(ROOT)} ({target.stat().st_size} bytes)')
