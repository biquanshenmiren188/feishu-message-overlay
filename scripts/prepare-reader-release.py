"""Prepare a six-file static update from the audited web and PWA entries."""
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys

BOT = 'robot-push/index.html'
PWA = 'push-test/index.html'
ALARM = 'robot-push/alarms/'
PAGE = ALARM + 'index.html'
APP = ALARM + 'app.js'
QUOTE = ALARM + 'quote-display.js'
BEFORE = {
    BOT: '8078fe59de1aca3cc2f97b67b9fcd99c3e58e85623316f3dd74cf92ab2a51ee6',
    PWA: '6517bc6a9566b83dc4a2747c92c64b49f562e83dc53c889bbf7b1d593e394247',
    PAGE: 'aa01736c46c9127bdad27f55dd25f908571bdd300525ab9aceb83659fe141237',
    APP: '7ad5bfe83de723b0dfc0233487a91db4c384e7a199c5195222ea53d89831981f',
    QUOTE: 'cd25fb4891caae9c2d1201225df239d86544c41f342ae3d6b412be5f972bbcdb',
}
ANCHOR = b'<link rel="stylesheet" href="/radar/robot-push/bot-zone-ss-75687be2cae43d0b.css">'
TOOLS = ('deploy-bot-stability.py', 'prepare-reader-release.py', 'deploy-reader-release.py')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def replace_once(data, key, value):
    require(data.count(key) == 1, 'Entry drift: ' + key.decode())
    return data.replace(key, value)


def entries(previous, css, app):
    link = b'<link rel="stylesheet" href="/radar/' + css.encode() + b'">'
    return {
        BOT: replace_once(previous[BOT], ANCHOR, link + ANCHOR),
        PWA: replace_once(previous[PWA], ANCHOR, link + ANCHOR),
        PAGE: replace_once(previous[PAGE], b'src="app.js?v=20261127-levels"',
                           b'src="' + Path(app).name.encode() + b'"'),
    }


def prepare(baseline, stage):
    root = Path(__file__).resolve().parents[1]

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root).strip().decode()

    def source(name):
        return subprocess.check_output(['git', 'show', 'HEAD:web/' + name], cwd=root)

    require(not git('status', '--porcelain'), 'Build from a clean commit')
    previous = {name: (baseline / name).read_bytes() for name in BEFORE}
    require({k: digest(v) for k, v in previous.items()} == BEFORE, 'Baseline differs')
    files = {}

    def asset(stem, extension, data):
        name = stem + '-' + digest(data)[:16] + extension
        files[name] = data
        return name

    css = asset('robot-push/reader-geometry', '.css', source('robot-push/reader-geometry.css'))
    quote = asset(ALARM + 'quote-display', '.js', source(QUOTE))
    code = replace_once(source(APP), b'./quote-display.js?v=20261216-decisions',
                        b'./' + Path(quote).name.encode())
    app = asset(ALARM + 'app', '.js', code)
    files.update(entries(previous, css, app))
    stage.mkdir()
    for name, data in files.items():
        path = stage / 'radar' / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    for script in TOOLS:
        shutil.copyfile(Path(__file__).with_name(script), stage / script)
    plan = dict(source=git('rev-parse', 'HEAD'), tree=git('rev-parse', 'HEAD^{tree}'),
                before=BEFORE, after={k: digest(v) for k, v in files.items()},
                css=css, app=app, quote=quote)
    (stage / 'plan.json').write_text(json.dumps(plan, indent=2) + '\n', encoding='utf8')
    print(plan['source'], css, app, quote)


if __name__ == '__main__':
    prepare(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
