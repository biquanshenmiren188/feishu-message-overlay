"""Validate, activate or undo the narrowly scoped BOT static overlay on Linux.

Run from a trusted staging directory containing the builder's plan and radar/
tree. Pass the inspected release basename and source SHA. Default is check only.
"""
import argparse
from contextlib import ExitStack
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.error import HTTPError
from urllib.request import urlopen

ROOT = Path("/opt/funding-radar-web")
CURRENT = ROOT / "current"
FALLBACK = Path("/opt/radar-webpush-test/public/index.html")
LOCKS = ("/run/lock/funding-radar-web-deploy.lock", "/var/lib/funding-radar-storage/guard.lock")
SERVICES = ("nginx", "robot-push", "radar-webpush-test", "basispulse", "radar-alarms")
ENTRIES = {"bot": "robot-push/index.html", "pwa": "push-test/index.html"}
ASSET = re.compile(r"(?:(?:assets/nav-speed|performance-20261017)/bot-entry-runtime|"
                   r"robot-push/(?:feed-layout|mobile-scroll|policy-refresh|feed-policy|card-policy|"
                   r"pin-history|bot-tone-studio|bot-tone-sync|bot-filters|blocked-pushes|card-manager|"
                   r"rank-tones|bot-audio|bot-reader))"
                   r"-stable-([a-f0-9]{16})\.(js|css)")


def require(condition, description):
    if not condition:
        raise RuntimeError(description)


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def relative(url):
    require(re.fullmatch(r"/radar/[\w./-]+", url) and
            not any(p in ("", ".", "..") for p in url.split("/")[2:]), "Invalid static URL")
    return url[len("/radar/"):]


def plain(file):
    require(file.is_file() and file.resolve() == file, f"Expected regular file: {file}")
    return file


def write_file(src, dst):
    """Replacement, never truncation. All unchanged release files are hard linked."""
    require(dst.parent.resolve() == dst.parent, "Unexpected destination link")
    st = plain(dst).stat() if dst.exists() else None
    with tempfile.NamedTemporaryFile(dir=dst.parent, delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(plain(src).read_bytes())
            f.flush()
            if st:
                os.fchown(f.fileno(), st.st_uid, st.st_gid)
            os.fchmod(f.fileno(), st.st_mode & 0o777 if st else 0o644)
            os.fsync(f.fileno())
            os.replace(temp, dst)
        finally:
            temp.unlink(missing_ok=True)


def swap(to):
    require(to.is_dir() and to.resolve().parent == ROOT / "releases", "Unknown release")
    link = ROOT / ("next-bot-" + str(os.getpid()))
    link.symlink_to(to)
    try:
        os.replace(link, CURRENT)
    finally:
        link.unlink(missing_ok=True)


def check_services():
    result = {}
    for service in SERVICES:
        pid = int(subprocess.check_output(["systemctl", "show", service, "-p", "MainPID", "--value"],
                                          text=True, timeout=5))
        require(pid > 0, "Service not running: " + service)
        result[service] = pid
    for endpoint, status in (("health", 200), ("message-decisions", 401), ("card-decisions", 401)):
        try:
            with urlopen("http://127.0.0.1:18885/radar/push-test/api/" + endpoint, timeout=5) as resp:
                code = resp.status
        except HTTPError as exc:
            code = exc.code
            exc.close()
        require(code == status, f"{endpoint}: {code}")
    return result


def validate(stage, plan, old):
    tones = plan.get("kind") == "tones"
    require(set(plan["entries"]) == set(ENTRIES) and len(plan["assets"]) == (13 if tones else 12), "Incorrect scope")
    if tones:
        expected = {"bot-filters", "bot-tone-sync", "bot-tone-studio", "rank-tones", "bot-audio", "bot-reader",
                    "pin-history", "feed-policy", "card-policy", "card-manager", "blocked-pushes"}
        require({Path(url).name.split("-stable-")[0] for url in plan["assets"] if url.startswith("/radar/robot-push/")} == expected,
                "Unexpected sound release assets")
        blocked, = (url for url in plan["assets"] if url.startswith("/radar/robot-push/blocked-pushes-stable-"))
    for url, sha in plan["dependencies"].items():
        require(digest(plain(old / relative(url))) == sha, "Dependency drift: " + url)
    for kind, path in ENTRIES.items():
        item = plan["entries"][kind]
        require(relative(item["path"]) == path, "Unexpected entry")
        previous = plain(old / path if kind == "bot" else FALLBACK)
        updated = plain(stage / "radar" / path)
        runtime = plain(old / relative(item["oldRuntime"]))
        require(digest(previous) == item["before"] and digest(runtime) == item["oldRuntimeSha"],
                f"Production changed: {kind}")
        rendered = previous.read_bytes().replace(item["oldRuntime"].encode(), item["newRuntime"].encode())
        if tones:
            rendered = rendered.replace(b"/radar/robot-push/blocked-pushes-ss-10aa026baf5946cf.js", blocked.encode())
        require(item["newRuntime"] in plan["assets"] and digest(updated) == item["after"] and
                rendered == updated.read_bytes(), f"Entry edits outside reviewed imports: {kind}")
    for url, sha in plan["assets"].items():
        name = relative(url)
        match = ASSET.fullmatch(name)
        require(match and (match[2] == 'css') == name.startswith('robot-push/bot-reader-stable-')
                and sha.startswith(match[1]) and
                digest(plain(stage / "radar" / name)) == sha, "Invalid artifact: " + name)
        dst = old / name
        require(dst.parent.resolve() == dst.parent and not dst.is_symlink(), "Unsafe destination")
        if dst.exists():
            require(digest(dst) == sha, "Immutable asset collision")


def preserved(old, new):
    count = 0
    for src in old.rglob("*"):
        rel = src.relative_to(old)
        if str(rel) == ENTRIES["bot"]:
            continue
        dst = new / rel
        if src.is_symlink():
            require(dst.is_symlink() and os.readlink(src) == os.readlink(dst), f"Changed link: {rel}")
        elif src.is_file():
            require(dst.samefile(src), f"Unexpected replacement: {rel}")
            count += 1
        elif src.is_dir():
            require(dst.is_dir(), f"Lost directory: {rel}")
    return count


def check_static(path, plan):
    for url, sha in plan["assets"].items():
        require(digest(plain(path / relative(url))) == sha, f"Asset mismatch: {url}")
    require(digest(plain(path / ENTRIES["bot"])) == plan["entries"]["bot"]["after"], "BOT entry mismatch")


def undo(old, new, backup, plan):
    require(CURRENT.resolve() == new and
            digest(FALLBACK) == plan["entries"]["pwa"]["after"], "Release superseded")
    check_static(new, plan)
    saved = plain(backup / "pwa-index.html")
    require((backup / "previous").read_text().strip() == str(old) and
            digest(saved) == plan["entries"]["pwa"]["before"] and
            digest(old / ENTRIES["bot"]) == plan["entries"]["bot"]["before"], "Unknown rollback source")
    write_file(saved, FALLBACK)
    swap(old)
    print(json.dumps({"restored": old.name, "services": check_services()}))


def publish(stage, source, previous, action):
    require(re.fullmatch("[0-9a-f]{40}", source) and
            re.fullmatch("[a-zA-Z0-9_-]+", previous), "Expected commit and release basename")
    tag = ("20261216-bot-tones-" if previous == "20261215-bot-recovery-271b01c5f03d" else "20261215-bot-recovery-") + source[:12]
    old = ROOT / "releases" / previous
    new = ROOT / "releases" / tag
    backup = ROOT / "backups" / tag
    require(CURRENT.is_symlink() and old.resolve() == old and old.is_dir(), "Unsafe baseline")
    if action == "rollback":
        return undo(old, new, backup, json.loads(plain(backup / "plan.json").read_bytes()))
    require(CURRENT.resolve() == old and not new.exists() and not backup.exists(), "Baseline moved or tag taken")
    plan = json.loads(plain(stage / "plan.json").read_bytes())
    validate(stage, plan, old)
    before = check_services()
    if action == "verify":
        print(json.dumps({"checked": old.name, "candidate": tag, "assets": len(plan["assets"]),
                          "services": before}))
        return
    require(action == "activate", "Unknown action")
    backup.mkdir(mode=0o700)
    shutil.copy2(FALLBACK, backup / "pwa-index.html")
    shutil.copy2(old / ENTRIES["bot"], backup / "bot-index.html")
    shutil.copy2(stage / "plan.json", backup / "plan.json")
    shutil.copy2(__file__, backup / "deploy-bot-stability.py")
    (backup / "previous").write_text(str(old) + "\n")
    (backup / "source").write_text(source + "\n")
    subprocess.run(["cp", "-al", str(old), str(new)], check=True)
    for url in plan["assets"]:
        name = relative(url)
        if not (new / name).exists():
            write_file(stage / "radar" / name, new / name)
    write_file(stage / "radar" / ENTRIES["bot"], new / ENTRIES["bot"])
    count = preserved(old, new)
    check_static(new, plan)
    validate(stage, plan, old)
    require(CURRENT.resolve() == old, "Current release moved")
    try:
        swap(new)
        write_file(stage / "radar" / ENTRIES["pwa"], FALLBACK)
        require(CURRENT.resolve() == new and digest(FALLBACK) == plan["entries"]["pwa"]["after"],
                "Release check failed")
        check_static(CURRENT.resolve(), plan)
        require(before == check_services(), "Service state changed during cutover")
    except BaseException:
        if CURRENT.resolve() == new:
            try:
                write_file(backup / "pwa-index.html", FALLBACK)
            finally:
                swap(old)
        raise
    print(json.dumps({"active": tag, "source": source, "previous": previous, "backup": str(backup),
                      "preservedFiles": count, "services": before}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source")
    parser.add_argument("previous")
    parser.add_argument("action", choices=("verify", "activate", "rollback"), nargs="?", default="verify")
    args = parser.parse_args()
    with ExitStack() as stack:
        for path in LOCKS:
            stream = stack.enter_context(open(path, "a"))
            fcntl.flock(stream, fcntl.LOCK_EX)
        publish(Path(__file__).resolve().parent, args.source, args.previous, args.action)
