"""Install only Windows history decisions on the shared rule service.

Use a verified Git source and file manifest. Keep the receiver, site and
other daemons running. Rollback uses this script in the protected backup.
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
UNCHANGED = (BOT, "nginx", "radar-push-center", "radar-bot-recheck", "radar-alarms", "basispulse")
BEFORE = {
    WEB+"/desktop_history.py": None,
    WEB+"/desktop_rules.py": "6b8833a30dee2a85fc1d30718284f07d77d57a6221daa3efa1cf0c4320ad4f1b",
    WEB+"/desktop_binding.py": "c1f847d04deecae7d07186c907405248084fe41df0fcdaa36f6a2c9ef66f84ad",
}
BRIDGE = {
    WEB+"/server.py": "08347e4ac36e9cd8a1705776f00d863f848731baf6ef031c7f1d4813db67679e",
    WEB+"/signals.py": "ff808a0a0979e74a04309b2c0cc012775741e02af7958f5539c4761d40787ab2",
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
        require(name==WEB+"/desktop_history.py", "Unexpected rollback path")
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
    backup=BACKUPS/("20261216-desktop-history-"+source[:12])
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
    pids={unit:pid(unit) for unit in (WEB,)+UNCHANGED}
    if action=="verify":
        print(json.dumps(dict(checked=source,services=pids)))
        return
    if not rollback:
        require(action=="activate","Unsupported operation")
        backup.mkdir(mode=0o700)
        shutil.copy2(manifest,backup/"manifest.json")
        shutil.copy2(Path(__file__).resolve(),backup/"deploy-desktop-history.py")
        for name,digest in old.items():
            if digest:
                (backup/name).parent.mkdir(parents=True,exist_ok=True)
                shutil.copy2(ROOT/name,backup/name)
        check(backup,old)
    else:
        recovery=Path(tempfile.mkdtemp(prefix="before-rollback-",dir=backup))
        for name in old:
            (recovery/name).parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(ROOT/name,recovery/name)
        check(recovery,old)
    # Validate every baseline before swapping. The newly imported module
    # goes first during activation and is removed last during rollback.
    changed=[]
    restarted=False
    try:
        for name in reversed(list(BEFORE)) if rollback else BEFORE:
            check(ROOT,{name:old[name]})
            replace(backup if rollback else stage,name,new[name])
            changed.append(name)
        check(ROOT,new)
        restarted=True
        restart(WEB)
        for unit in UNCHANGED:
            require(pid(unit)==pids[unit],"Concurrent change: "+unit)
        for unit in (WEB,BOT):
            health(unit)
    except BaseException:
        # Restore only files actually swapped. A failed rollback also restores
        # its starting version, without touching any profile or rule files.
        if changed:
            for name in reversed(changed):
                check(ROOT,{name:new[name]})
                replace(recovery if rollback else backup,name,old[name])
            check(ROOT,old)
            if restarted:
                restart(WEB)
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
