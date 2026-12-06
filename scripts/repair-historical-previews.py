"""Repair the copied BOT preview entry documents in a staged radar release.

Run against a staging directory containing robot-push/ before publishing it.
Each historical bundle owns its own source-entry.js and relative imports.
"""
import argparse
import os
import shutil
import tempfile
from pathlib import Path


PREVIEWS = (
    "push-traffic-v2-20261009",
    "web-session-20261011",
    "web-session-gc-okx-20261014",
    "web-session-gc-button-20261015",
    "web-session-gc-one-leg-20261015",
    "web-session-unicode-copy-20261015",
    "web-session-fs-gc-20261016",
)
BROKEN = b'src="./push-traffic-20261009/source-entry.js?'
LOCAL = b'src="./source-entry.js?'


def repair(staging_root):
    changes = {}
    for name in PREVIEWS:
        directory = staging_root / "robot-push" / name
        index = directory / "index.html"
        if not (directory / "source-entry.js").is_file():
            raise ValueError(f"Missing historical entry module in {directory}")
        html = index.read_bytes()
        if html.count(BROKEN) + html.count(LOCAL) != 1:
            raise ValueError(f"Unrecognized entry document: {index}")
        if BROKEN in html:
            changes[index] = html.replace(BROKEN, LOCAL)

    for index, content in changes.items():
        # Staged releases share hard links with the previous release.
        fd, name = tempfile.mkstemp(dir=index.parent)
        replacement = Path(name)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(content)
            shutil.copymode(index, replacement)
            os.replace(replacement, index)
        finally:
            replacement.unlink(missing_ok=True)
    return len(changes)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("staging_root", type=Path)
    args = parser.parse_args()
    print(f"Updated {repair(args.staging_root)} preview entries")
