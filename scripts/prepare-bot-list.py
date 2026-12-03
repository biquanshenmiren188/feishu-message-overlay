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
    # Use the source strategy builder for ordinary copy. Keep the installed GC and clipboard handlers.
    model = (SOURCE / 'basispulse-card-model.js').read_text(encoding='utf8')
    strategy = model[model.index('export function strategyCopy'):model.index('// Confirmed against')].strip()
    pattern = r'(?s)function ([\w$]+)\([\w$]+\)\{let [\w$]+=[\w$]+\.details\?\.legs\|\|\[\],\[[\w$]+,[\w$]+\]=[\w$]+,.*?ASTRO-QUICK-COPY:.*?null,2\)\}'
    if strategy[strategy.index('(data)'):] not in bundle:
        bundle = once(bundle, pattern, lambda m: strategy.replace('export function strategyCopy', 'function ' + m[1], 1))
    view = (SOURCE / 'basispulse-views.js').read_text(encoding='utf-8-sig').replace('export function', 'function', 1)
    css = (SOURCE / 'basispulse.css').read_text(encoding='utf8').split('/* Opportunity list and per-venue raw channels */')[1]
    if re.search(r'-list-[a-f0-9]{16}\.js$', url):
        # Update the existing renderer and its scoped CSS, retaining the live mount points.
        bundle = once(bundle, r'(?s)(?<=var radarDecorateView;\n)(?:/\*[^*]*\*/\n)?function createCardViews\(.*?card\.prepend\(summary\);\n  };\n}\n',
                      lambda _: view)
        html = once(html, r'<style>\s*#basis-pane \{container-type:inline-size\}[^<]*</style>',
                    lambda _: '<style>' + css + '</style>')
        new_url = re.sub(r'-networks-[a-f0-9]{16}\.js$', '-list-' + hashlib.sha256(bundle.encode()).hexdigest()[:16] + '.js', channel_url)
        return html.replace(channel_url, new_url), bundle, new_url
    bundle = 'var radarDecorateView;\n' + view + '\n' + bundle
    # Bind to the existing board and toolbar where the live renderer mounts them.
    mount = re.search(r'([\w$]+)=[\w$]+\("section","bp-board"\)', bundle)
    if not mount:
        raise ValueError('Missing card board')
    board = re.escape(mount[1])
    bundle = once(bundle, r'[\w$]+\.append\(([\w$]+),(' + board + r'),[\w$]+\)',
                  lambda m: m[0] + ',radarDecorateView=createCardViews(' + m[2] + ',' + m[1] + ')')
    bundle = once(bundle, r'([\w$]+\.decorate\(([\w$]+)\.card,[\w$]+\.data\))([;,])([\w$]+)&&\4\.card\.replaceWith',
                  lambda m: m[1] + ',radarDecorateView(' + m[2] + ',' + m[4] + ')' + m[3] + m[4] + '&&' + m[4] + '.card.replaceWith')
    bundle = once(bundle, r'\(([\w$]+)\.age\.textContent=([\w$]+)\)',
                  lambda m: '(' + m[1] + '.listAge.textContent=' + m[1] + '.age.textContent=' + m[2] + ')')
    bundle = once(bundle, r'\.filter\(([\w$]+)=>\1!==([\w$]+)\)\.map\(',
                  lambda m: '.filter(' + m[1] + '=>' + m[1] + '!==' + m[2] + '&&!' + m[1] + '.classList.contains("bp-row")).map(')
    new_url = re.sub(r'-networks-[a-f0-9]{16}\.js$', '-list-' + hashlib.sha256(bundle.encode()).hexdigest()[:16] + '.js', channel_url)
    assert new_url != channel_url and html.count('</head>') == 1
    return html.replace(channel_url,new_url).replace('</head>', '<style>'+css+'</style></head>'), bundle, new_url
