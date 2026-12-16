"""Build an immutable BOT + PWA upgrade against the reviewed stable runtime."""
import argparse
import hashlib
import json
import re
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "web/robot-push"
PUBLIC = "/radar/robot-push/"
ENTRIES = {
    "bot": ("robot-push", "4195f9a3c235af3dd7354496f2caac7a2450c56119f71dc0e6167971da7dd226",
            "assets/nav-speed", "38ba337d40ce16a61f28010a949f747cd5fd4965592f67c73c4de0eb0cc567f7"),
    "pwa": ("push-test", "7216a6fee32d5ec9ea43fa1ad7cdb69a0bd249a20b7fe6e085d36e2910a4167c",
            "performance-20261017", "b2a26e72c4ab6d9211a4fbdec5d61586c2186e6626813daa583ce00a972d4f30"),
}
PREVIOUS = {
    "bot-reader": "bot-reader-stable-07d99882d51c33de.css",
    "bot-filters": "bot-filters-ss-644d5df6d0308aea.js",
    "bot-tone-studio": "bot-tone-studio-stable-7b22063546873037.js",
    "rank-tones": "rank-tones-stable-c3aec2362d7d369d.js",
    "bot-audio": "bot-audio-stable-43f5a8fe319e72b7.js",
    "blocked-pushes": "blocked-pushes-ss-10aa026baf5946cf.js",
    "card-manager": "card-manager-ss-0c876133ad121c93.js",
    "card-policy": "card-policy-stable-9a03f036b61d7f7c.js",
    "feed-policy": "feed-policy-stable-4141ec9818a946a6.js",
    "pin-history": "pin-history-stable-70f2ad7bf2192046.js",
}

def sha(data):
    return hashlib.sha256(data).hexdigest()

def build(inputs, output):
    plan = dict(kind="tones", entries={}, dependencies={}, assets={})
    urls = {}

    def previous(url):
        raw = (inputs / url.removeprefix("/radar/")).read_bytes()
        digest = sha(raw)
        if digest[:16] not in url:
            raise ValueError("Unexpected dependency: " + url)
        plan["dependencies"][url] = digest
        return raw

    def asset(name, raw, directory=PUBLIC, suffix=".js"):
        digest = sha(raw)
        url = directory + name + "-stable-" + digest[:16] + suffix
        path = output / url.lstrip("/")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        plan["assets"][url] = digest
        urls[name] = url
        return url

    old = {name: previous(PUBLIC + file) for name, file in PREVIOUS.items()}

    def relink(raw):
        updated = raw
        for name, url in urls.items():
            if name in PREVIOUS:
                updated = updated.replace((PUBLIC + PREVIOUS[name]).encode(), url.encode())
        if raw == updated or any(file.encode() in updated for file in PREVIOUS.values()):
            raise ValueError("Missing or stale dependency")
        return updated

    asset("bot-reader", (SOURCE / "bot-reader.css").read_text(encoding="utf-8").encode(), suffix=".css")
    for name in ("bot-filters", "bot-tone-studio", "bot-tone-sync", "rank-tones", "bot-audio"):
        src = (SOURCE / (name+".js")).read_text(encoding="utf-8")
        src = re.sub(r"from '\./([a-z-]+)\.js'", lambda m: "from '" + urls[m[1]] + "'", src)
        if re.search(r"""from ['"]\.""", src):
            raise ValueError("Unversioned import in " + name)
        asset(name, src.encode())
    for name in ("blocked-pushes", "card-manager", "card-policy", "feed-policy", "pin-history"):
        asset(name, relink(old[name]))
    for kind, (base, expected, directory, runtime_sha) in ENTRIES.items():
        rel = base + "/index.html"
        html = (inputs / rel).read_bytes()
        folder = "/radar/" + directory + "/"
        runtime_url = folder+"bot-entry-runtime-stable-"+runtime_sha[:16]+".js"
        runtime = previous(runtime_url)
        if sha(html) != expected or sha(runtime) != runtime_sha:
            raise ValueError("Unreviewed entry: " + kind)
        new_url = asset("bot-entry-runtime", relink(runtime), folder)
        page = relink(html).replace(runtime_url.encode(), new_url.encode())
        if page.count(new_url.encode()) != (2 if kind == "bot" else 1):
            raise ValueError("Entry no longer references the expected runtime")
        dest = output / "radar" / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(page)
        plan["entries"][kind] = dict(path="/radar/"+rel, before=sha(html), after=sha(page),
            oldRuntime=runtime_url, oldRuntimeSha=runtime_sha, newRuntime=new_url)
    (output/"plan.json").write_text(json.dumps(plan,indent=2)+"\n",encoding="utf-8")
    return plan

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs",type=Path)
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.inputs,args.output)["entries"],indent=2))
