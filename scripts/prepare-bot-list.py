"""Add list view to the two independently bundled, verified channel-aware entries."""
import hashlib
import re
import runpy
from pathlib import Path

BASE = Path(__file__).resolve().parent
SOURCE = BASE.parent / 'web/robot-push'


def once(text, pattern, replacement):
    matches = list(re.finditer(pattern, text))
    if len(matches) != 1:
        raise ValueError('Unexpected number of matches for ' + pattern)
    m = matches[0]
    return text[:m.start()] + replacement(m) + text[m.end():]


def prepare(html, bundle, url):
    html, bundle, channel_url = runpy.run_path(str(BASE / 'prepare-bot-transfer-networks.py'))['prepare'](html, bundle, url)
    # Both installed entries build the original body before adding their desktop summary.
    # Return the original title on phones and skip the whole summary/dialog binding there.
    mobile_query = '(max-width: 640px), (max-width: 1199px) and (any-pointer: coarse)'
    full_title = f'matchMedia("{mobile_query}").matches'
    if full_title not in bundle:
        compact = (r'if\((?P<append>[\w$]+\.append\([\w$]+\)),!(?P<detail>[\w$]+)\)\{'
                   r'(?=let [\w$]+=[\w$]+\((?P<message>[\w$]+)\),[\w$]+=document\.createElement\("div"\);'
                   r'(?P<title>[\w$]+)\.textContent=[^;]+?className="mobile-summary")')
        bundle = once(bundle, compact, lambda m:
                      f'if({m["append"]},!{m["detail"]}&&{full_title})'
                      f'{{{m["title"]}.textContent={m["message"]}.title||{m["title"]}.textContent}}'
                      f'else if(!{m["detail"]}){{')
    # Use the source strategy builder for ordinary copy. Keep the installed GC and clipboard handlers.
    model = (SOURCE / 'basispulse-card-model.js').read_text(encoding='utf8')
    strategy = model[model.index('export function strategyCopy'):model.index('// Confirmed against')].strip()
    pattern = r'(?s)function ([\w$]+)\([\w$]+\)\{let [\w$]+=[\w$]+\.details\?\.legs\|\|\[\],\[[\w$]+,[\w$]+\]=[\w$]+,.*?ASTRO-QUICK-COPY:.*?null,2\)\}'
    if strategy[strategy.index('(data)'):] not in bundle:
        bundle = once(bundle, pattern, lambda m: strategy.replace('export function strategyCopy', 'function ' + m[1], 1))
    # Deduplicate the displayed notices in both the visual banner and its accessible label.
    notice_call = r'[\w$]+\([\w$]+,[\w$]+\.newsWarnings\)'
    notice_site = rf'(?<=\=)(?:{notice_call}|\[\.\.\.new Set\({notice_call}\)\])(?=,[\w$]+=[\w$]+\("div",[\w$]+\.length\?"bp-period-warning")'
    bundle = once(bundle, notice_site, lambda m: m[0] if m[0].startswith('[') else '[...new Set(' + m[0] + ')]')
    view = (SOURCE / 'basispulse-views.js').read_text(encoding='utf-8-sig').replace('export function', 'function', 1)
    css = (SOURCE / 'basispulse.css').read_text(encoding='utf8').split('/* Opportunity list and per-venue raw channels */')[1]
    marker = '/* Shared card list layout */'
    installed = bool(re.search(r'-list-[a-f0-9]{16}\.js$', url))
    if installed:
        if 'var radarDecorateView;\n' in bundle:
            # Retire the old per-card summary and its extra age update.
            bundle = once(bundle, r'var radarDecorateView;\n', lambda _: marker + '\n')
            bundle = once(bundle, r',radarDecorateView\([\w$]+,[\w$]+\)', lambda _: '')
            bundle = once(bundle, r'([\w$]+)\.listAge\.textContent=\1\.age\.textContent=', lambda m: m[1] + '.age.textContent=')
            bundle = once(bundle, r'radarDecorateView=createCardViews\(', lambda _: 'createCardViews(')
        bundle = once(bundle, re.escape(marker) + r'\n(?:/\*[^*]*\*/\n)?function createCardViews\([\s\S]*?\n}\n', lambda _: marker + '\n' + view)
        html = once(html, r'<style>\s*#basis-pane \{container-type:inline-size\}[^<]*</style>',
                    lambda _: '<style>' + css + '</style>')
    else:
        bundle = marker + '\n' + view + '\n' + bundle
        mount = re.search(r'([\w$]+)=[\w$]+\("section","bp-board"\)', bundle)
        if not mount:
            raise ValueError('Missing card board')
        bundle = once(bundle, r'[\w$]+\.append\(([\w$]+),(' + re.escape(mount[1]) + r'),[\w$]+\)',
                      lambda m: m[0] + ',createCardViews(' + m[2] + ',' + m[1] + ')')
        assert html.count('</head>') == 1
        html = html.replace('</head>', '<style>' + css + '</style></head>')
    new_url = re.sub(r'-networks-[a-f0-9]{16}\.js$', '-list-' + hashlib.sha256(bundle.encode()).hexdigest()[:16] + '.js', channel_url)
    assert new_url != channel_url
    return html.replace(channel_url, new_url), bundle, new_url
