"""Activate the two pre-validated static entries, preserving the previous release for rollback."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

WEB = Path('/opt/funding-radar-web')
CURRENT = WEB / 'current'
FALLBACK = Path('/opt/radar-webpush-test/public/index.html')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def replace_file(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            os.chmod(temp, path.stat().st_mode & 0o777)
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def switch(path):
    link = WEB / ('next-' + path.name)
    link.symlink_to(path)
    os.replace(link, CURRENT)


def activate(stage):
    plan = json.loads((stage / 'plan.json').read_text())
    with open('/var/lib/funding-radar-storage/guard.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        old = CURRENT.resolve()
        assert str(old) == plan['base'] and old.parent == WEB / 'releases'
        new = old.parent / ('bot-transfer-' + plan['commit'][:12] + '-' + stage.name[-8:])
        entries = plan['entries']
        assert [e['key'] for e in entries] == ['bot', 'pwa']
        for e, expected in zip(entries, [old / 'robot-push/index.html', FALLBACK]):
            assert Path(e['entry']) == expected and digest(expected) == e['htmlhash']
            for field in ('url','new'):
                assert e[field].startswith('/radar/') and '..' not in Path(e[field]).parts
            assert digest(old / e['url'][7:]) == e['jshash']
            for ext in ('html','js'):
                assert digest(stage / (e['key']+'.'+ext)) == e[ext]
        subprocess.run(['cp','-al',str(old),str(new)], check=True)
        for e in entries:
            dest = new / e['new'][7:]
            if e['new'] == e['url']:
                # CSS-only releases reuse the immutable runtime in the hard-linked tree.
                assert digest(dest) == e['js']
                continue
            assert not dest.exists()
            dest.write_bytes((stage / (e['key']+'.js')).read_bytes())
            dest.chmod(0o644)
        replace_file(new / 'robot-push/index.html', (stage / 'bot.html').read_bytes())
        backup = WEB / 'backups' / new.name
        backup.mkdir(mode=0o700)
        shutil.copy2(FALLBACK, backup / 'pwa-index.html')
        shutil.copy2(stage / 'plan.json', backup / 'plan.json')
        assert CURRENT.resolve() == old
        switch(new)
        try:
            replace_file(FALLBACK,(stage/'pwa.html').read_bytes())
            for e in entries:
                page = CURRENT / 'robot-push/index.html' if e['key']=='bot' else FALLBACK
                assert digest(page) == e['html'] and digest(CURRENT / e['new'][7:]) == e['js']
        except BaseException:
            replace_file(FALLBACK,(backup/'pwa-index.html').read_bytes())
            switch(old)
            raise
        print(str(new))


if __name__ == '__main__':
    activate(Path(sys.argv[1]).resolve())
