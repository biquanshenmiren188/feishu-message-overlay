"""Rebuild only the inspected BOT/PWA reader and decision hooks.

Usage: python scripts/prepare-bot-stability.py BASELINE OUTPUT
BASELINE mirrors the active static tree plus the independent PWA public
index at push-test/index.html. All other static files stay in place.
"""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re

SOURCE = Path(__file__).resolve().parents[1] / "web/robot-push"
PUBLIC = "/radar/robot-push/"
RUNTIMES = {
    "bot": "e7e3a24ee2e11517135b48a600ab72e585c5a4b25a619d5935f94ec7610eefa4",
    "pwa": "96bb74262f5316527fb2ca8e9268d91c0ea66ba7c247d5c22b27b742c544ad25",
}
# The first rollout already contains the layout hooks. Re-point its imports
# only; applying the original minified-runtime edits a second time is unsafe.
STABLE_RUNTIMES = {
    "bot": "311457b3d41a6fc6eefaa45f910a87901a9ee57a5858f708c420547fd5f9413f",
    "pwa": "db7e89167af2a88f696aa875efb4b726491f7138e2e96dba98aa1bdfe626cde1",
}
STABLE_IMPORTS = {
    "feed-layout.js": "feed-layout-stable-d79c558d45b53139.js",
    "mobile-scroll.js": "mobile-scroll-stable-dde58b8cf5644925.js",
    "feed-policy.js": "feed-policy-stable-6697119ac1784901.js",
    "card-policy.js": "card-policy-stable-43c0e41d1866b761.js",
}
EXTRA_IMPORTS = {
    "pin-history.js": "pin-history-ss-08ad0b5bc00a329a.js",
    "bot-audio.js": "bot-audio-ss-15d6627515f23677.js",
}
PIN_RUNTIMES = {
    "bot": "f37a898ebade5359c40b20c08e09c829bbeb3a4f68a8bc5d976de9242573f094",
    "pwa": "43fa22264084472cf16d49e959fffdec31516fc9cb0d4d7d55dc95f50ccfa4b3",
}
RECOVERY_RUNTIMES = {
    "bot": "66439189a64ebd96757bb416850ea9a33cdb83d474b335aaa0a42b2e7d0791cb",
    "pwa": "c4b840367502c2e97d35d840cf794f3f82248dcb6d1656fd2791bd428b2c51a9",
}
RECOVERY_IMPORTS = {
    "feed-layout.js": "feed-layout-stable-d79c558d45b53139.js",
    "pin-history.js": "pin-history-stable-3c4407efcb135238.js",
}
# Bind to the same modules as the active three-zone runtime. In particular a
# second instance of bot-filters.js would have its own cache and event queue.
DEPENDENCIES = {
    "feed-zone.js": "feed-zone-ss-37965cdc861fa6a7.js",
    "bot-filters.js": "bot-filters-ss-644d5df6d0308aea.js",
    "feed-filters.js": "feed-filters-ss-beca87b94cd7b533.js",
    "card-manager.js": "card-manager-ss-0c876133ad121c93.js",
}
OLD_FEED = "feed-policy-ss-5d617ba621742b10.js"
OLD_CARDS = "card-policy-ss-cab49c3615e58ca9.js"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def replace(script, pairs):
    for old, new in pairs:
        if script.count(old) != 1:
            raise ValueError(f"Unexpected count {script.count(old)} for {old[:100]}")
        script = script.replace(old, new, 1)
    return script


def patch_runtime(kind, script, urls):
    # Keep the installed card templates, zone selection, copy functions, audio
    # and reader clock intact. Both runtimes use the exact same new helpers.
    imports = ('import {createFeedLayout as setupBotLayout} from "' + urls["feed-layout.js"]
               + '";\nlet botLayout;\n')
    script = replace(script, [(PUBLIC+OLD_FEED, urls["feed-policy.js"])])
    if kind == "bot":
        imports += ('import {createCardPolicy as botCardPolicy} from "' + urls["card-policy.js"]
                    + '";\nimport * as botScroll from "' + urls["mobile-scroll.js"] + '";\n')
        pairs = [
            ('Q=$("pinned"),Et=SSZonePinHistory(',
             'Q=$("pinned"),botLayout=setupBotLayout(f,P,F,$("empty"),te),Et=SSZonePinHistory('),
            ('function xe(e=!1){if(!Ce.defer', 'function xe(e=!1){if(botLayout.holding)return;if(!Ce.defer'),
            ('function Gi(e,{audible:t=[],zoneChanged=false,', 'function Gi(e,{audible:t=[],zoneChanged=false,waiting=false,resetPosition=false,'),
            ('let s=new Set(O.messages.map(r=>r.id));for(let r of[...P.children])s.has(r.dataset.id)||r.remove();',
             'let s=botLayout.stage(O.messages,{zoneChanged,waiting,resetPosition});'),
            ('let s=new Map(O.messages.map(a=>[a.id,a]));if(P.replaceChildren(...n.map(a=>s.get(a)).filter(Boolean).map(a=>nn(a))),Ne=i,xe(!0),e)',
             'if(botLayout.draw(O.messages,nn),Ne=i,xe(!0),e&&!botLayout.holding)'),
            ('+e.delta)}else f.scrollTop=0}', '+e.delta)}}'),
            ('xe(t),Je(),fe(),le(),Qe?.update()', 'xe(t),botLayout.restore(),Je(),fe(),le(),Qe?.update()'),
            ('Qe?.setAtTail(i)', 'Qe?.setAtTail(!!t&&i)'),
            ('ge=null,Je(),document.hidden||re||K||J||_||ce', 'ge=null,Je(),botLayout.holding||document.hidden||re||K||J||_||ce'),
            ('Ce=typeof window>"u"?{defer:()=>!1,active:!1,inputRevision:0}:Si(window)', 'Ce=botScroll.mobileScrollGate'),
            ('bt=wn(ot,ze,{preserveViewport:ke,', 'bt=botCardPolicy(ot,ze,{preserveViewport:botScroll.preserveCardViewport,'),
            ('!e&&Dn(ne);let t=Date.now()', '!e&&botScroll.clearCardPlaceholders(ne);let t=Date.now()'),
            ('It(Ee.get(d.data.id)?.card,e)', 'botScroll.retireCardNode(Ee.get(d.data.id)?.card,e)'),
            ('It(c.card,e),Ee.delete(d)', 'botScroll.retireCardNode(c.card,e),Ee.delete(d)'),
            ('bt.summary(n))})}var bt,', 'bt.summary(n))},{waiting:bt.waiting(),reset:zoneChanged})}var bt,'),
            ('y&&y.card.replaceWith(w.card),y=w', 'y&&bt.updateCard(y,w),y=w'),
            ('[...s.children].filter(I=>I!==p', '[...(u.closest(".bp-card")||s).children].filter(I=>I!==p'),
        ]
        if script.count('return ke(ne,') != 4:
            raise ValueError("Unexpected BOT layout hooks")
        script = script.replace('return ke(ne,', 'return botScroll.preserveCardViewport(ne,')
    else:
        pairs = [
            (PUBLIC+OLD_CARDS, urls["card-policy.js"]),
            ('/radar/mobile-reading-20261101/mobile-scroll-257123247a4c6ae5.js', urls["mobile-scroll.js"]),
            ('H=y("pinned"),pinHistory=createPinHistory(',
             'H=y("pinned"),botLayout=setupBotLayout(o,Y,d,y("empty"),G),pinHistory=createPinHistory('),
            ('function qe(force=false){if(__radarScroll.defer', 'function qe(force=false){if(botLayout.holding)return;if(__radarScroll.defer'),
            ('function fn(batch,{audible=[],zoneChanged=false,', 'function fn(batch,{audible=[],zoneChanged=false,waiting=false,resetPosition=false,'),
            ('const allowed=new Set(N.messages.map(message=>message.id));\n for(const node of [...Y.children])if(!allowed.has(node.dataset.id))node.remove();',
             'const allowed=botLayout.stage(N.messages,{zoneChanged,waiting,resetPosition});'),
            ('const byId=new Map(N.messages.map(m=>[m.id,m]));\n  Y.replaceChildren(...ids.map(id=>byId.get(id)).filter(Boolean).map(m=>lt(m)));',
             'botLayout.draw(N.messages,lt);'),
            ('if(anchor){const retained=', 'if(anchor&&!botLayout.holding){const retained='),
            ('+anchor.delta;}else o.scrollTop=0;', '+anchor.delta;}'),
            ('qe(layoutChanged);Ke();oe();ge();', 'qe(layoutChanged);botLayout.restore();Ke();oe();ge();'),
            ('__entryPosition?.setAtTail(reached)', '__entryPosition?.setAtTail(!!latest&&reached)'),
            ('se=null;Ke();if(document.hidden||ee||O||j||z||re)', 'se=null;Ke();if(botLayout.holding||document.hidden||ee||O||j||z||re)'),
            ('__cardPolicy.summary(t))})}var __cardPolicy,', '__cardPolicy.summary(t))},{waiting:__cardPolicy.waiting(),reset:zoneChanged})}var __cardPolicy,'),
            ('u&&u.card.replaceWith(D.card),u=D', 'u&&__cardPolicy.updateCard(u,D),u=D'),
            ('[...r.children].filter(T=>T!==$', '[...(v.closest(".bp-card")||r).children].filter(T=>T!==$'),
        ]
    return imports + replace(script, pairs)


def build(inputs, output):
    plan = {"entries": {}, "assets": {}, "dependencies": {}}
    urls = {}
    for name in ("feed-color.js", "card-oi.js"):
        plan["dependencies"][PUBLIC + name] = sha((inputs / "robot-push" / name).read_bytes())
    for name, deployed in DEPENDENCIES.items():
        digest = sha((inputs / "robot-push" / deployed).read_bytes())
        if digest[:16] not in deployed:
            raise ValueError("Dependent module changed: " + deployed)
        urls[name] = PUBLIC + deployed
        plan["dependencies"][urls[name]] = digest

    def asset(name, raw, directory=PUBLIC, suffix=".js"):
        digest = sha(raw)
        url = directory + name + "-stable-" + digest[:16] + suffix
        dest = output / url.lstrip("/")
        dest.parent.mkdir(exist_ok=True, parents=True)
        dest.write_bytes(raw)
        plan["assets"][url] = digest
        return url

    urls["bot-reader.css"] = asset("bot-reader", (SOURCE/"bot-reader.css").read_bytes(), suffix=".css")
    for filename in ("policy-refresh.js", "feed-layout.js", "mobile-scroll.js", "feed-policy.js", "card-policy.js",
                     "pin-history.js", "bot-tone-studio.js", "rank-tones.js", "bot-audio.js"):
        src = (SOURCE/filename).read_text(encoding="utf-8")
        if filename == "card-policy.js":
            src = replace(src, [(PUBLIC+"bot-reader.css", urls["bot-reader.css"])])
        for old, url in urls.items():
            src = re.sub(r"(['\"])\./" + re.escape(old) + r"(?:\?[^'\"]*)?\1", lambda m: m[1]+url+m[1], src)
        urls[filename] = asset(Path(filename).stem, src.encode())

    for kind, base in [("bot", "robot-push"), ("pwa", "push-test")]:
        rel = base + "/index.html"
        html = (inputs/rel).read_bytes()
        old, = re.findall(r'<script[^>]+src="(/radar/[^"]*/bot-entry-runtime-[^"]+\.js)"', html.decode())
        if '..' in PurePosixPath(old).parts:
            raise ValueError(old)
        runtime = (inputs/old.removeprefix("/radar/")).read_bytes()
        if html.count(old.encode()) != (2 if kind == "bot" else 1):
            raise ValueError("Unreviewed runtime " + old)
        recovery = sha(runtime) == RECOVERY_RUNTIMES[kind]
        pinned = sha(runtime) == PIN_RUNTIMES[kind]
        if pinned:
            new = replace(runtime.decode(), [(PUBLIC+"feed-layout-stable-c5d3db118f5b27f7.js", urls["feed-layout.js"])])
        elif recovery:
            new = replace(runtime.decode(), [(PUBLIC + filename, urls[key])
                                             for key, filename in RECOVERY_IMPORTS.items()])
        elif sha(runtime) == STABLE_RUNTIMES[kind]:
            new = replace(runtime.decode(), [(PUBLIC + filename, urls[key])
                                             for key, filename in STABLE_IMPORTS.items()])
        elif sha(runtime) == RUNTIMES[kind]:
            new = patch_runtime(kind, runtime.decode(), urls)
        else:
            raise ValueError("Unreviewed runtime " + old)
        if not (recovery or pinned):
            declaration, policy = (("function ze(zoneChanged=false){", "bt") if kind == "bot" else
                                   ("function Nt(zoneChanged=false){", "__cardPolicy"))
            new = replace(new, [(PUBLIC+filename, urls[key]) for key, filename in EXTRA_IMPORTS.items()] +
                          [(declaration, declaration+"if("+policy+".showSnapshot(zoneChanged))return;")])
        pin = 'SSZonePinHistory({element:Q,' if kind == 'bot' else 'createPinHistory({element:H,'
        if not pinned:
            new = replace(new, [(pin, pin+'resizePin:botLayout.resizePin,')])
        layout, refresh = (('setupBotLayout(f,P,F,$("empty"),te)', 'fe(),le()') if kind == 'bot'
                           else ('setupBotLayout(o,Y,d,y("empty"),G)', 'oe(),ge()'))
        resize = ('Ze="",xe(!0),' if kind == 'bot' else 'ct="",qe(!0),')
        new = replace(new, [(layout, layout[:-1]+',()=>{'+refresh+'})'),
                            (resize+refresh+'}))}', resize+'botLayout.afterResize(),'+refresh+'}))}')])
        url = asset("bot-entry-runtime", new.encode(), old.rsplit('/',1)[0]+'/')
        page = html.replace(old.encode(), url.encode())
        dest = output / "radar" / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(page)
        plan["entries"][kind] = dict(path="/radar/"+rel, before=sha(html), after=sha(page),
                                     oldRuntime=old, oldRuntimeSha=sha(runtime), newRuntime=url)
    (output/"plan.json").write_text(json.dumps(plan, indent=2)+"\n", encoding="utf-8")
    return plan


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.inputs, args.output)["entries"], indent=2))
