"""Install or roll back the BOT rule relay on the inspected Linux host.

Stage the service, Python files, pinned pure-Python wheel, this script and
rule-recheck.nginx together. 'verify' uses a throwaway loopback server,
the real upstream is only read during activation with an invalid dummy token.
"""
import argparse
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time

ROOT = Path('/opt/funding-radar-web')
DEST = Path('/opt/radar-bot-recheck')
UNIT = Path('/etc/systemd/system/radar-bot-recheck.service')
SITE = Path('/etc/nginx/snippets/radar-webpush-test.conf')
SITE_BEFORE = 'c248f8cde5117849f5b0e893e6c5325f88cd8dbf3da7b59b6dd581fc96873eb4'
WHEEL = 'websockets-16.0-py3-none-any.whl'
WHEEL_SHA = '1637db62fad1dc833276dded54215f2c7fa46912301a24bd94d45d46a011ceec'
ROUTE = '/radar/push-test/api/rule-recheck'
ORIGIN = 'https://leida.shenmiren.work'
PROCESSES = ('nginx', 'robot-push', 'radar-webpush-test', 'basispulse', 'radar-alarms')
STAGE = Path(__file__).resolve().parent
FILES = ('rule_recheck.py', WHEEL)
PYTHON = ('/usr/bin/python3', '-B', '-S')


def check(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def run(*args, **kwargs):
    return subprocess.check_output(args, timeout=20, text=True, **kwargs).strip()


def running():
    pids = {name: int(run('systemctl', 'show', '-p', 'MainPID', '--value', name)) for name in PROCESSES}
    check(all(pid > 0 for pid in pids.values()), 'Original service down')
    return pids


def write(target, data, mode=0o644):
    check(not target.is_symlink(), 'Unexpected symlink')
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as handle:
        handle.write(data)
        handle.flush()
        os.fchmod(handle.fileno(), mode)
        os.fsync(handle.fileno())
    os.replace(handle.name, target)


def normal_file(path):
    check(path.is_file() and not path.is_symlink(), f'Expected regular file {path.name}')
    return path.read_bytes()


def install_files(stage):
    return {UNIT: normal_file(stage / UNIT.name),
            **{DEST / name: normal_file(stage / name) for name in FILES}}


def loopback_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def verify(stage):
    check(sha256(normal_file(stage / WHEEL)).hexdigest() == WHEEL_SHA, 'Wheel changed')
    check(sha256(normal_file(SITE)).hexdigest() == SITE_BEFORE, 'Unexpected nginx configuration')
    check(not os.path.lexists(DEST) and not os.path.lexists(UNIT), 'Relay already installed')
    check(run('systemctl', 'show', '-p', 'LoadState', '--value', UNIT.name) == 'not-found',
          'Existing service with this name')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 18897))
    run('nginx', '-t')
    run('systemd-analyze', 'verify', str(stage / UNIT.name))
    run(*PYTHON, '-m', 'unittest', 'rule_recheck_test', cwd=stage,
        env={'PYTHONPATH': str(stage / WHEEL), 'LANG': 'C.UTF-8'})
    # Validate the complete proxy handshake, the origin filter and the
    # unchanged, independently authenticated upstream contract on loopback.
    isolated_check(stage)
    return normal_file(SITE), normal_file(stage / 'rule-recheck.nginx').rstrip() + b'\n\n'


def check_reply(port, expected):
    from websockets.sync.client import connect
    from websockets.exceptions import InvalidStatus
    url = f'ws://127.0.0.1:{port}' + ROUTE
    opts = dict(open_timeout=2, close_timeout=0.4, proxy=None)
    try:
        with connect(url, origin='https://untrusted.invalid', **opts):
            raise RuntimeError('Unexpected origin accepted')
    except InvalidStatus as exc:
        check(exc.response.status_code == 403, 'Invalid origin status')
    for channel in ('feed', 'cards'):
        with connect(url, origin=ORIGIN, **opts) as ws:
            ws.send(json.dumps({'channel': channel, 'token': 'synthetic-1'}))
            packet = json.loads(ws.recv(timeout=3))
            check(packet.get('status') == expected, 'Unexpected rule status')
            if expected == 401:
                check(packet == {'status': 401}, 'Unexpected error data')
            else:
                flag = 'desktopEnabled' if channel == 'feed' else 'cardsEnabled'
                check(packet['data'][flag] is True, 'Wrong response type')


def ready(port, proc=None):
    for _ in range(60):
        if proc and proc.poll() is not None:
            raise RuntimeError('Fixture stopped early')
        try:
            with socket.create_connection(('127.0.0.1', port), 0.1):
                return
        except OSError:
            time.sleep(0.05)
    raise RuntimeError('No loopback listener')


def isolated_check(stage):
    from contextlib import ExitStack
    # This subprocess only has the test reader, not the live profile service.
    fixture = """
import asyncio, sys, threading, rule_recheck as relay
from rule_recheck_test import FakeReader, ThreadingHTTPServer
with ThreadingHTTPServer(('127.0.0.1',0), FakeReader) as http:
    http.requests, http.code, http.body = [], 200, None
    threading.Thread(target=http.serve_forever, daemon=True).start()
    relay.UPSTREAM = http.server_address
    relay.LISTEN = ('127.0.0.1', int(sys.argv[1]))
    asyncio.run(relay.main())
"""
    def stop(child):
        child.terminate()
        child.wait(timeout=5)

    with tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
        back = loopback_port()
        service = subprocess.Popen([*PYTHON, '-c', fixture, str(back)], cwd=stage,
                                   env={'PYTHONPATH': str(stage / WHEEL), 'LANG': 'C.UTF-8'})
        cleanup.callback(stop, service)
        ready(back, service)
        front = loopback_port()
        conf = Path(temp) / 'nginx.conf'
        snippet = (stage / 'rule-recheck.nginx').read_text().replace(':18897;', f':{back};')
        conf.write_text(f"""daemon off;
master_process off;
pid {temp}/pid;
error_log stderr error;
events {{ worker_connections 64; }}
http {{
  access_log off;
  limit_conn_zone $binary_remote_addr zone=funding_conn:1m;
  server {{
    listen 127.0.0.1:{front};
    {snippet}
  }}
}}""")
        nginx = subprocess.Popen(['nginx', '-p', temp, '-c', str(conf)])
        cleanup.callback(stop, nginx)
        ready(front, nginx)
        check_reply(front, 200)

def reload_nginx():
    run('nginx', '-t')
    run('systemctl', 'reload', 'nginx')
    run('systemctl', 'is-active', '--quiet', 'nginx')


def rollback(backup, expected, old_site, new_site):
    check(sha256(old_site).hexdigest() == SITE_BEFORE, 'Invalid rollback target')
    current = normal_file(SITE)
    check(current in (new_site, old_site), 'Changed nginx snippet, refusing to overwrite')
    for target, content in expected.items():
        if os.path.lexists(target):
            check(normal_file(target) == content, f'Changed installation {target.name}')
    if current != old_site:
        write(SITE, old_site)
        reload_nginx()
    if UNIT.exists():
        run('systemctl', 'disable', '--now', UNIT.name)
        UNIT.unlink()
        run('systemctl', 'daemon-reload')
    for path in expected:
        path.unlink(missing_ok=True)
    if DEST.exists():
        DEST.rmdir()
    check(normal_file(SITE) == old_site, 'Nginx restore failed')
    print('restored', backup.name, flush=True)


def deploy(source, action):
    check(re.fullmatch('[0-9a-f]{40}', source), 'Invalid commit')
    backup = ROOT / 'backups' / ('20261215-bot-recheck-' + source[:12])
    baseline = running()
    if action == 'rollback':
        check(normal_file(backup / 'source').decode() == source, 'Different rollback source')
        rollback(backup, install_files(backup), normal_file(backup / 'before.conf'),
                 normal_file(backup / 'after.conf'))
        check(running() == baseline, 'Existing service changed')
        return
    check(not backup.exists(), 'Backup already exists')
    check(sha256(normal_file(STAGE / WHEEL)).hexdigest() == WHEEL_SHA, 'Invalid dependency')
    sys.path.insert(0, str(STAGE / WHEEL))
    old, addition = verify(STAGE)
    new = addition + old
    files = install_files(STAGE)
    check(running() == baseline, 'Original service changed during verification')
    if action == 'verify':
        print('Loopback relay + nginx + contracts OK, production unchanged', flush=True)
        return
    backup.mkdir(mode=0o700)
    for name in ('deploy-bot-recheck.py', 'rule-recheck.nginx', UNIT.name,
                 'rule_recheck_test.py', *FILES):
        write(backup / name, normal_file(STAGE / name), 0o600)
    write(backup / 'source', source.encode(), 0o600)
    write(backup / 'before.conf', old, 0o600)
    write(backup / 'after.conf', new, 0o600)
    digests = {p.name: sha256(normal_file(p)).hexdigest() for p in backup.iterdir()}
    write(backup / 'sha256.json', json.dumps(digests, sort_keys=True).encode(), 0o600)
    DEST.mkdir(mode=0o755)
    try:
        DEST.chmod(0o755)
        for target, data in files.items():
            check(not os.path.lexists(target), 'Installation target exists')
            write(target, data)
        run('systemctl', 'daemon-reload')
        run('systemctl', 'enable', '--now', UNIT.name)
        ready(18897)
        check_reply(18897, 401)
        check(normal_file(SITE) == old, 'Site changed during staging')
        write(SITE, new)
        reload_nginx()
        run('systemctl', 'is-active', '--quiet', UNIT.name)
        check(normal_file(SITE) == new, 'Unexpected nginx file')
        check(running() == baseline, 'Original service changed')
        check_reply(18897, 401)
    except BaseException:
        rollback(backup, files, old, new)
        raise
    print(json.dumps({'backup': str(backup), 'original': baseline,
                      'relay': 'active', 'nginx': sha256(new).hexdigest()}))


if __name__ == '__main__':
    args = argparse.ArgumentParser()
    args.add_argument('source')
    args.add_argument('action', choices=('verify', 'activate', 'rollback'), default='verify', nargs='?')
    parsed = args.parse_args()
    with open('/run/lock/funding-radar-web-deploy.lock', 'a') as guard:
        fcntl.flock(guard, fcntl.LOCK_EX)
        deploy(parsed.source, parsed.action)
