"""Build SS-zone candidates against the two deployed, independently bundled BOT entry points.

Inputs are bot.base.html/js and pwa.base.html/js copied from the same release.
Use the active /radar/robot-push/index.html and the independent fallback PWA HTML;
copy each entry's selected content-hashed bot-entry-runtime module alongside it.
The PWA's usual start_url is internally rewritten to the main BOT by nginx.
Outputs are an overlay with both pages and content-addressed changed assets plus a plan.
Run: python scripts/prepare-ss-zone.py INPUT_DIR OUTPUT_DIR
"""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re


SOURCE = Path(__file__).resolve().parents[1] / "web" / "robot-push"
PUBLIC = "/radar/robot-push/"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def once(text, needle, replacement):
    if text.count(needle) != 1:
        raise ValueError("Expected one live runtime anchor: " + needle)
    return text.replace(needle, replacement, 1)


def patch_runtime(kind, js, assets):
    # Both deployed bundles include newer copy/list/phone overlays. Preserve the
    # installed runtime, replacing just the source-level zone selector consumers.
    ss = "(window.RadarBotZone?.isSS()===true)"
    filter_rows = (".filter(c=>SSShowCards&&SSFiltersReady&&(String(c.data.strategy||'').trim().toUpperCase()==='SS')===" + ss
                   + "&&matchesBotCard(c.data,SSFilters))")
    if kind == "bot":
        render = "ze"
        get_element, context, buffer, opened_at = "$", "Y", "me", "ni"
        board, tools = "ne", "ot"
        fixed_tone_hint = "金十提示音（与本机软件相同），"
        start = "function ze(){let e=Ce.defer(ze);"
        target = "function ze(zoneChanged=false){let e=!zoneChanged&&Ce.defer(ze);"
        tick, default_empty = "n=en.tick(t),i=t-tn", "当前没有活跃机会"
        empty_status = "Ft.textContent=o?"
        js = "import {createFeedPolicy as SSZoneFeedPolicy} from " + json.dumps(assets["feed-policy.js"]) + ";\n" + js
        js = "import {createPinHistory as SSZonePinHistory} from " + json.dumps(assets["pin-history.js"]) + ";\n" + js
        pending = 'function Gi(e,{audible:t=[],emptyMessage:n="等待新的机器人消息"}={}){'
        immediate = ('clearTimeout(We);K=false;J=false;we=0;He=false;_=null;'
                     '$("detail-content").replaceChildren();$("message-detail").close();')
        js = once(js, pending, pending.replace("audible:t=[],", "audible:t=[],zoneChanged=false,")
                  + "if(zoneChanged){" + immediate + "}")
        js = once(js, "ct+=o.length,Z(),Qe.update()", "ct+=o.length,Z(null,zoneChanged),Qe.update()")
        js = once(js, "function Z(e=null){if(!Ce.defer(", "function Z(e=null,zoneChanged=false){if(zoneChanged||!Ce.defer(")
        js = once(js, "Kt=fn(Gi,{publicOnly:Pt})", "Kt=SSZoneFeedPolicy(Gi,{publicOnly:Pt})")
        js = once(js, "Et=hn({element:Q,renderCard:", "Et=SSZonePinHistory({element:Q,renderCard:")
        # This entry inlines card policy and management. Both must use the
        # same signed-in identity as the feed, including explicit sign-out.
        old_identity = '()=>{try{return localStorage.getItem("radar-settings-token")||localStorage.getItem("radar-test-token")||""}catch{return""}}'
        for declaration in ("qe=", "E=[],A=null,D="):
            js = once(js, declaration + old_identity, declaration + "botProfileToken")
    else:
        render = "Nt"
        get_element, context, buffer, opened_at = "y", "U", "ae", "Yn"
        board, tools = "Xe", "On"
        fixed_tone_hint = r"\u91D1\u5341\u63D0\u793A\u97F3\uFF08\u4E0E\u672C\u673A\u8F6F\u4EF6\u76F8\u540C\uFF09\uFF0C"
        start = "function Nt(){const __defer=__radarScroll.defer(Nt);"
        target = "function Nt(zoneChanged=false){const __defer=!zoneChanged&&__radarScroll.defer(Nt);"
        tick, default_empty = "t=Rn.tick(e),n=e-Fn", r"\u5F53\u524D\u6CA1\u6709\u6D3B\u8DC3\u673A\u4F1A"
        empty_status = "kt.textContent=i?"
        pending = "function fn(batch,{audible=[],emptyMessage='等待新的机器人消息'}={}){"
        immediate = ("clearTimeout(Pe);O=false;j=false;fe=0;Te=false;z=null;"
                     "y('detail-content').replaceChildren();y('message-detail').close();")
        js = once(js, pending, pending.replace("audible=[],", "audible=[],zoneChanged=false,")
                  + "if(zoneChanged){" + immediate + "}")
        js = once(js, "cn+=added.length;q();", "cn+=added.length;q(null,zoneChanged);")
        js = once(js, "function q(anchor=null){\n if(__radarScroll.defer(",
                  "function q(anchor=null,zoneChanged=false){\n if(!zoneChanged&&__radarScroll.defer(")
        js = once(js, "/radar/robot-push/feed-policy.js?v=20261028-1", assets["feed-policy.js"])
        js = once(js, "/radar/robot-push/pin-history.js?v=fa450c7c21a3", assets["pin-history.js"])
        js = once(js, "/radar/robot-push/card-policy.js?v=20261028-feed1", assets["card-policy.js"])
    # Keep the existing first-read, mute, active-zone and cooldown gates.
    # Only the buffer assigned to an eligible sound changes.
    buffer_assignment = f"let n={context}.createBufferSource();n.buffer={buffer},"
    fresh = f"e.filter(m=>m&&Date.parse(m.sentAt)>{opened_at})"
    js = once(js, buffer_assignment, f"let n={context}.createBufferSource();n.buffer=audibleBuffer({context},{fresh},{buffer}),")
    js = once(js, fixed_tone_hint, "")
    js = once(js, f"createCardViews({board},{tools})",
              f"createCardViews({board},{tools}),mountCardScale({board},{tools})")
    js = ("import {mountBotSoundSettings,audibleBuffer} from " + json.dumps(assets["bot-audio.js"]) + ";\n"
          "import {mountCardScale} from " + json.dumps(assets["card-scale.js"]) + ";\n"
          "import {mountBotFilters,getBotFilters,botFiltersReady,botProfileToken} from " + json.dumps(assets["bot-filters.js"]) + ";\n"
          "import {filterActive,matchesBotCard} from " + json.dumps(assets["feed-filters.js"]) + ";\n" + js)
    js += (f'\nmountBotSoundSettings({get_element}("sound"),()=>{context},()=>{buffer},'
           '"./notice.wav?v=20261003m");\n'
           'mountBotFilters(document.querySelector(".feed-pane-title"));\n')
    js = once(js, start, target)
    old, rest = tick.split(",", 1)
    js = once(js, tick, "SSShowCards=window.RadarBotZone?.current?.()!=='us-stocks',"
              "SSFilters=getBotFilters(),SSFiltersReady=botFiltersReady()," + old + filter_rows + "," + rest)
    js = once(js, empty_status + '"' + default_empty + '"',
              empty_status.replace("=", "=!SSFiltersReady?'正在读取当前推送码的筛选设置':")
              + "(filterActive(SSFilters)?'暂无符合筛选条件的机会':" + ss + "?'SS 专区暂无机会':'常规区暂无机会')")
    timer = "setInterval(()=>{document.hidden||" + render + "()},1e3)"
    js = once(js, timer, "window.addEventListener('radar-bot-zone-change',()=>" + render + "(true)),"
              "window.addEventListener('radar-bot-filters-changed',()=>{"
              "document.querySelector('dialog.bp-dialog[open]')?.close();" + render + "(true)})," + timer)
    # Both compact/full message templates call their bundled copy. Override
    # their two template call sites with the source module, leaving other assets intact.
    summary = "$n(e)" if kind == "bot" else "Xt(e)"
    js = once(js, summary + ".title", "SSZoneMobileSummary(e).title")
    js = once(js, "let l=" + summary + ",", "let l=SSZoneMobileSummary(e),")
    js = "import {mobileSummary as SSZoneMobileSummary} from " + json.dumps(assets["summary.js"]) + ";\n" + js
    return js


def build(inputs, output):
    plan = {"assets": {}, "entries": {}}
    urls = {}

    def asset(filename, raw, directory=PUBLIC):
        p = PurePosixPath(filename)
        key = directory + p.stem + "-ss-" + sha(raw)[:16] + p.suffix
        dest = output / key.removeprefix("/")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(raw)
        plan["assets"][key] = sha(raw)
        return key

    names = ["bot-zone.css", "bot-zone.js", "feed-filters.js", "bot-filters.js", "feed-zone.js", "summary.js", "pin-history.js", "feed-policy.js",
             "blocked-pushes.js", "rank-tones.js", "bot-audio.js", "card-scale.js", "card-manager.js", "card-policy.js"]
    for name in names:
        src = (SOURCE/name).read_text(encoding="utf-8")
        # Keep immutable graphs: if a patched module imports another patched
        # module, give it that generation's exact URL.
        for old, url in urls.items():
            pattern = r"""(["'])(?:\./|/radar/robot-push/)""" + re.escape(old) + r"""(?:\?[^'"]*)?\1"""
            src = re.sub(pattern, lambda m: m[1] + url + m[1], src)
        urls[name] = asset(name, src.encode())
    for kind in ("bot", "pwa"):
        page_bytes = (inputs/(kind + ".base.html")).read_bytes()
        old_js = (inputs/(kind + ".base.js")).read_bytes()
        page = page_bytes.decode()
        script_url, = re.findall(r'<script[^>]+src="([^"]*/bot-entry-runtime-[^"]+\.js)"', page)
        if sha(old_js)[:16] not in PurePosixPath(script_url).name:
            raise ValueError("Unexpected live runtime hash")
        js = patch_runtime(kind, old_js.decode(), urls)
        new_url = asset(PurePosixPath(script_url).name, js.encode(), script_url.rsplit("/",1)[0]+"/")
        if page.count(script_url) != (2 if kind == "bot" else 1):
            raise ValueError("Unexpected preload/script references")
        page = page.replace(script_url, new_url)
        old_blocked, = re.findall(r'<script[^>]+src="([^"]*/blocked-pushes[^"]*\.js(?:\?[^"]*)?)"', page)
        page = once(page, old_blocked, urls["blocked-pushes.js"])
        toolbar = ('<link rel="stylesheet" href="' + urls["bot-zone.css"]
                   + '"><script defer src="' + urls["bot-zone.js"] + '"></script>')
        page = once(page, "</head>", toolbar + "</head>")
        href = "/radar/" + ("robot-push" if kind == "bot" else "push-test") + "/index.html"
        dest = output/href.removeprefix("/")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(page.encode())
        plan["entries"][kind] = dict(path=href, before=sha(page_bytes), after=sha(page.encode()),
                                     oldRuntime=script_url, oldRuntimeSha=sha(old_js), newRuntime=new_url)
    (output/"plan.json").write_text(json.dumps(plan, indent=2) + "\n", encoding="utf-8")
    return plan


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.inputs, args.output)
