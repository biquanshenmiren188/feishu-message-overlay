"""Deploy only the personal BOT tone API and signed desktop control adapter.

Run with a reviewed source SHA and a manifest produced from that commit.
The temporary stage contains only these four Python files, never account state.
"""
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

ROOT = Path("/opt")
BACKUPS = ROOT / "funding-radar-web/backups"
LOCKS = ("/run/lock/funding-radar-web-deploy.lock", "/var/lib/funding-radar-storage/guard.lock")
WEB = "radar-webpush-test"
BOT = "robot-push"
UNCHANGED = ("nginx", "radar-push-center", "radar-bot-recheck", "radar-alarms", "basispulse")
BEFORE = {
    WEB+"/bot_tones.py": None,
    WEB+"/desktop_binding.py": "69cce2900cfa9c22397ffc6b4ddd0fc577174341b1c4ad8ddb5f1e78ee042918",
    WEB+"/server.py": "aaf2d7ff9fb6e1676574a3da0d4bce9c6366747e7707084c349e9cde1c77afd0",
    BOT+"/coin_control.py": "ed09a371f3875962f3c032ed01b76ea4f0c23c5079f8cf9e179009fe8815a135",
}
BRIDGE = {
    BOT+"/server.py": "c8089b82a9ef35cfa60313c95ba394a869114b4bf8224f6af54da58fa37479e0",
    BOT+"/desktop_binding.py": "b7eeca031769b185664899c0487fba846390e85eae5c20caf2277d4a23189789",
}

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def check(root, versions):
    for name, digest in versions.items():
        target = root/name
        require(target.resolve()==target and not target.is_symlink(), "Unexpected path "+name)
        if digest is None:
            require(not target.exists(), "Unexpected existing file "+name)
            continue
        require(target.is_file() and target.stat().st_size<2**20, "Expected source "+name)
        raw = target.read_bytes()
        require(hashlib.sha256(raw).hexdigest()==digest, "Source drift "+name)
        compile(raw,name,"exec")

def replace(root, name, digest):
    target=ROOT/name
    if digest is None:
        require(name==WEB+"/bot_tones.py", "Unexpected rollback path")
        target.unlink(missing_ok=True)
        return
    with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as stream:
        temp=Path(stream.name)
        try:
            data=(root/name).read_bytes()
            require(hashlib.sha256(data).hexdigest()==digest, "Changed file "+name)
            stream.write(data)
            stream.flush()
            os.fchmod(stream.fileno(),0o644)
            os.fsync(stream.fileno())
            os.replace(temp,target)
        finally:
            temp.unlink(missing_ok=True)

def pid(service):
    result=int(subprocess.check_output(["systemctl","show",service,"-p","MainPID","--value"],timeout=6,text=True))
    require(result>0,"Inactive "+service)
    return result

def health(service):
    if service==BOT:
        with urlopen("http://127.0.0.1:18883/health",timeout=4) as response:
            require(json.load(response).get("ready"),"Receiver unavailable")
    else:
        for path, expected in (("health",200),("bot-tones",401),("message-decisions",401),("card-decisions",401)):
            try:
                with urlopen("http://127.0.0.1:18885/radar/push-test/api/"+path,timeout=4) as response:
                    status=response.status
                    if expected==200:
                        require(json.load(response).get("ok"),"Push service not ready")
            except HTTPError as exc:
                status=exc.code
                exc.close()
            require(status==expected,"Unexpected response at "+path)

def restart(service):
    # A failed activation can leave the unit stopped. The recovery path must
    # also be able to bring the reviewed previous version back from that state.
    before=int(subprocess.check_output(["systemctl","show",service,"-p","MainPID","--value"],timeout=6,text=True))
    subprocess.run(["systemctl","restart",service],check=True,timeout=100)
    end=time.monotonic()+35
    while True:
        try:
            require(pid(service)!=before,"Service did not restart")
            health(service)
            return
        except (OSError,RuntimeError,ValueError):
            if time.monotonic()>=end:
                raise
            time.sleep(.4)

def deploy(stage, source, action):
    require(re.fullmatch("[0-9a-f]{40}",source),"Expected a full source SHA")
    require(BACKUPS.resolve()==BACKUPS and BACKUPS.is_dir(),"Invalid backup directory")
    backup=BACKUPS/("20261216-bot-tones-api-"+source[:12])
    manifest=(backup if action=="rollback" else stage)/"manifest.json"
    require(manifest.resolve()==manifest,"Unexpected manifest path")
    m=json.loads(manifest.read_bytes())
    after=m["hashes"]
    require(m["source"]==source and set(after)==set(BEFORE) and
            all(re.fullmatch("[a-f0-9]{64}",v) for v in after.values()),"Invalid scope")
    rollback=action=="rollback"
    old,new=(after,BEFORE) if rollback else (BEFORE,after)
    check(ROOT,BRIDGE)
    check(ROOT,old)
    check(backup if rollback else stage,new)
    for service in (WEB,BOT):
        health(service)
    pids={unit:pid(unit) for unit in (WEB,BOT)+UNCHANGED}
    if action=="verify":
        print(json.dumps(dict(checked=source,services=pids)))
        return
    if not rollback:
        require(action=="activate","Unsupported operation")
        backup.mkdir(mode=0o700)
        shutil.copy2(manifest,backup/"manifest.json")
        for name,digest in old.items():
            if digest:
                (backup/name).parent.mkdir(parents=True,exist_ok=True)
                shutil.copy2(ROOT/name,backup/name)
        check(backup,old)
    changed=[]
    try:
        for service in ((BOT,WEB) if rollback else (WEB,BOT)):
            changed.append(service)
            # Keep the existing desktop receiver online while the push API
            # comes back, and verify the latter before restarting the former.
            for name,digest in new.items():
                if name.startswith(service+"/"):
                    check(ROOT,{name:old[name]})
                    replace(backup if rollback else stage,name,digest)
            restart(service)
        check(ROOT,new)
        for unit in UNCHANGED:
            require(pid(unit)==pids[unit],"Concurrent change: "+unit)
        for unit in (WEB,BOT):
            health(unit)
    except BaseException:
        if not rollback:
            errors=[]
            for service in reversed(changed):
                for name,digest in old.items():
                    if name.startswith(service+"/"):
                        replace(backup,name,digest)
                try:
                    restart(service)
                except Exception:
                    errors.append(service)
            check(ROOT,old)
            require(not errors,"Source restored; check services: "+str(errors))
        raise
    print(json.dumps(dict(action=action,source=source,backup=str(backup),unchanged=len(UNCHANGED),
                          active={unit:pid(unit) for unit in (WEB,BOT)})))

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source")
    parser.add_argument("action",choices=("verify","activate","rollback"),nargs="?",default="verify")
    args=parser.parse_args()
    with ExitStack() as locks:
        for path in LOCKS:
            stream=locks.enter_context(open(path,"a"))
            fcntl.flock(stream,fcntl.LOCK_EX)
        deploy(Path(__file__).resolve().parent,args.source,args.action)
