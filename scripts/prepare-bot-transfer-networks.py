"""Apply current transfer matrix and renderer to an already label-enabled BOT/PWA release."""
import hashlib
import re
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / 'web/robot-push'


def prepare(html, bundle, url):
    if bundle.count('BNBBEACONCHAINBEP2') != 1 or bundle.count('function transferTable(') != 1:
        raise ValueError('Unexpected transfer module baseline')
    matrix_start = bundle.rindex('function ', 0, bundle.index('BNBBEACONCHAINBEP2'))
    matrix_end = bundle.index('}}var ', bundle.index('supplementAt:', matrix_start)) + 2
    old = bundle[matrix_start:matrix_end]
    match = re.match(r'function (\w+)\(\w+,\w+,\w+=Date\.now\(\),\w+=\[\]\)', old)
    if not match or 'coin===' not in old or 'states.get(' not in old:
        raise ValueError('Unexpected transfer matrix signature')
    model = (SOURCE / 'basispulse-card-model.js').read_text(encoding='utf8').split('export function periodWarning')[0]
    matrix = (SOURCE / 'basispulse-transfers.js').read_text(encoding='utf8')
    matrix = matrix[matrix.index('export function transferCoin'):matrix.index('export function createRadarTransfers')]
    module = (model + '\n' + matrix).replace('export function ', 'function ')
    replacement = 'var ' + match[1] + '=(()=>{\n' + module + '\nreturn radarMatrix;})();'
    bundle = bundle[:matrix_start] + replacement + bundle[matrix_end:]
    card = (SOURCE / 'basispulse-card.js').read_text(encoding='utf8')
    renderer = card[card.index('function transferTable('):card.index('export function cardNode')].strip()
    a = bundle.index('function transferTable(')
    b = bundle.index('return section;\n}', a) + len('return section;\n}')
    bundle = bundle[:a] + renderer + bundle[b:]
    new_url = re.sub(r'-labels-[a-f0-9]{16}\.js$', '-networks-' + hashlib.sha256(bundle.encode()).hexdigest()[:16] + '.js', url)
    if new_url == url or url not in html:
        raise ValueError('Unexpected BOT entry URL')
    return html.replace(url,new_url), bundle, new_url
