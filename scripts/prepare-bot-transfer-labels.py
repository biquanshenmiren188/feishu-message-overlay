"""Build BOT/PWA card assets from their deployed HTML and bundles, retaining other live edits."""
import hashlib
import re
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / 'web/robot-push'


def prepare(html, bundle, url):
    card = (SOURCE / 'basispulse-card.js').read_text(encoding='utf8')
    renderer = card[card.index('function transferTable('):card.index('export function cardNode')].strip()
    sheet = (SOURCE / 'basispulse.css').read_text(encoding='utf8')
    css = sheet[sheet.index('/* Compact deposit and withdrawal labels'):].strip()
    # These independently minified entries call the same source renderer with different aliases.
    start = re.search(r'let (\w+)=(\w+)\("section","bp-transfer"\),\w+=\2\("div","bp-transfer-heading"\)', bundle)
    if not start or bundle.count('"bp-transfer-heading"') != 1:
        raise ValueError('Expected exactly one legacy card renderer')
    stop = bundle.index(';let ', bundle.index('.append(' + start[1] + ');', start.end()))
    old = bundle[start.start():stop]
    fields = re.search(r'of (\w+)\.rows\).*?"th","",(\w+)\(\w+\.exchange\)', old)
    clock = re.search(r'\$\{(\w+)\(\w+\.supplementAt\)\}', old)
    parent = re.search(r',(\w+)\.append\(' + start[1] + r'\)$', old)
    if not (fields and clock and parent):
        raise ValueError('Live card renderer no longer matches source')
    replacement = f'{parent[1]}.append(({renderer})({fields[1]}, {start[2]}, {fields[2]}, {clock[1]}))'
    new = bundle[:start.start()] + replacement + bundle[stop:]
    suffix = hashlib.sha256(new.encode()).hexdigest()[:16]
    new_url = url[:-3] + '-labels-' + suffix + '.js'
    if html.count('</head>') != 1 or url not in html:
        raise ValueError('Missing BOT HTML entry')
    return html.replace(url, new_url).replace('</head>', '<style>' + css + '</style></head>'), new, new_url
