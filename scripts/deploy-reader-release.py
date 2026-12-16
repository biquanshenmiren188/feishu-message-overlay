"""Verify, activate or roll back the reviewed reader and alarm static files.

Usage: python3 -B deploy-reader-release.py PREVIOUS [verify|activate|rollback]
For rollback run the archived script in this release's backup directory.
"""
from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys

STAGE = Path(__file__).resolve().parent
base = runpy.run_path(str(STAGE / 'deploy-bot-stability.py'))
builder = runpy.run_path(str(STAGE / 'prepare-reader-release.py'))
ROOT, CURRENT, FALLBACK = (base[k] for k in ('ROOT', 'CURRENT', 'FALLBACK'))
plain, digest, require, write_file = (base[k] for k in ('plain', 'digest', 'require', 'write_file'))
PWA, BOT, PAGE, BEFORE = (builder[k] for k in ('PWA', 'BOT', 'PAGE', 'BEFORE'))


def verify(root, pwa, hashes):
    for name, sha in hashes.items():
        path = pwa if name == PWA else root / name
        require(digest(plain(path)) == sha, 'File changed: ' + name)


def validate(plan, old, candidate):
    require(plan['before'] == BEFORE, 'Invalid baseline')
    for key, prefix, ext in [('css', 'robot-push/reader-geometry', '.css'),
                             ('app', 'robot-push/alarms/app', '.js'),
                             ('quote', 'robot-push/alarms/quote-display', '.js')]:
        name = plan[key]
        sha = plan['after'][name]
        require(re.fullmatch('[a-f0-9]{64}', sha) and name == prefix + '-' + sha[:16] + ext,
                'Wrong immutable asset')
        require(not os.path.lexists(old / name), 'Asset collision')
    require(set(plan['after']) == {BOT, PWA, PAGE, plan['css'], plan['app'], plan['quote']},
            'Unreviewed scope')
    verify(old, FALLBACK, BEFORE)
    verify(candidate, candidate / PWA, plan['after'])
    originals = {BOT: (old / BOT).read_bytes(), PWA: FALLBACK.read_bytes(), PAGE: (old / PAGE).read_bytes()}
    for name, expected in builder['entries'](originals, plan['css'], plan['app']).items():
        require((candidate / name).read_bytes() == expected, 'Unexpected entry changes')
    module = (candidate / plan['app']).read_bytes()
    require(module.count(b'./' + Path(plan['quote']).name.encode()) == 1, 'Stale quote dependency')


def untouched(old, new):
    count = 0
    for src in old.rglob('*'):
        name = src.relative_to(old)
        if str(name) in (BOT, PAGE):
            continue
        dst = new / name
        if src.is_symlink():
            require(dst.is_symlink() and os.readlink(src) == os.readlink(dst), 'Changed symlink')
        elif src.is_file():
            require(dst.samefile(src), 'Changed unrelated file: ' + str(name))
            count += 1
        elif src.is_dir():
            require(dst.is_dir(), 'Lost directory')
    return count


def publish(previous, action):
    require(action in ('verify', 'activate', 'rollback') and re.fullmatch('[a-zA-Z0-9_-]+', previous),
            'Bad release name or command')
    plan = json.loads(plain(STAGE / 'plan.json').read_bytes())
    require(all(re.fullmatch('[0-9a-f]{40}', plan[k]) for k in ('source', 'tree')), 'Invalid commit')
    label = '20261216-reader-alerts-' + plan['source'][:12]
    old = ROOT / 'releases' / previous
    new = ROOT / 'releases' / label
    backup = ROOT / 'backups' / label
    saved = backup / 'pwa-index.html'
    candidate = STAGE / 'radar'
    require(CURRENT.is_symlink() and old.resolve(strict=True) == old and old.is_dir(), 'Invalid baseline')
    if action == 'rollback':
        require(STAGE == backup and CURRENT.resolve() == new and
                plain(backup / 'previous').read_text().strip() == str(old), 'Release superseded')
        require(plan['before'] == BEFORE, 'Unknown base')
        verify(new, FALLBACK, plan['after'])
        verify(old, saved, BEFORE)
        write_file(saved, FALLBACK)
        base['swap'](old)
        verify(old, FALLBACK, BEFORE)
        print(json.dumps(dict(restored=previous, services=base['check_services']())))
        return
    require(CURRENT.resolve() == old and not any(os.path.lexists(f) for f in (backup, new)), 'Baseline moved')
    validate(plan, old, candidate)
    before = base['check_services']()
    if action == 'verify':
        print(json.dumps(dict(checked=previous, candidate=label, services=before)))
        return
    backup.mkdir(mode=0o700)
    shutil.copy2(FALLBACK, saved)
    for name in (*builder['TOOLS'], 'plan.json'):
        shutil.copy2(plain(STAGE / name), backup / name)
    (backup / 'previous').write_text(str(old) + '\n')
    subprocess.run(['cp', '-al', str(old), str(new)], check=True)
    for name in plan['after']:
        if name != PWA:
            write_file(candidate / name, new / name)
    preserved = untouched(old, new)
    verify(new, candidate / PWA, plan['after'])
    verify(old, saved, BEFORE)
    validate(plan, old, candidate)
    require(CURRENT.resolve() == old and before == base['check_services'](), 'Changed during staging')
    try:
        base['swap'](new)
        write_file(candidate / PWA, FALLBACK)
        require(CURRENT.resolve() == new, 'Cutover failed')
        verify(new, FALLBACK, plan['after'])
        require(before == base['check_services'](), 'A service changed during activation')
    except BaseException:
        if CURRENT.resolve() == new:
            try:
                write_file(saved, FALLBACK)
            finally:
                base['swap'](old)
        raise
    print(json.dumps(dict(active=label, source=plan['source'], previous=previous,
                          backup=str(backup), preservedFiles=preserved, services=before)))


if __name__ == '__main__':
    require(os.geteuid() == 0 and len(sys.argv) in (2, 3), 'Expected release basename and optional action')
    with ExitStack() as locks:
        for name in base['LOCKS']:
            handle = locks.enter_context(open(name, 'a'))
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        publish(sys.argv[1], sys.argv[2] if len(sys.argv) == 3 else 'verify')
