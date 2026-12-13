"""Read the administrator's persistent switches. Existing installations default to on."""
import math
from pathlib import Path

ROOT = Path('/var/lib/radar-features')
SOURCES = {'wbtc-tbtc-price': ('alarm-price','quotes'), 'tbtc-price': ('alarm-price',), 'tbtc-large-sale': ('alarm-sale',),
           'tbtc-btc-deposit': ('alarm-deposit',), 'tbtc-mint': ('alarm-mint',),
           'tbtc-backed-mint': ('alarm-mint',)}


FUNDS = {'funds-vault': 'stusds-vault', 'funds-refill': 'htx-wbtc', 'funds-withdraw': 'htx-wbtc',
         'funds-withdraw-closed': 'htx-wbtc', 'funds-reserve-balance': 'htx-wbtc'}

def since(rule):
    start = 0.0
    for key in SOURCES[rule]:
        try:
            if (ROOT / (key + '.off')).exists():
                return math.inf
            start = max(start, (ROOT / key).stat().st_mtime)
        except FileNotFoundError:
            continue
        except OSError:
            return math.inf
    return start


def enabled_since(key):
    if (ROOT / (key + '.off')).exists():
        return math.inf
    try:
        return (ROOT / key).stat().st_mtime
    except FileNotFoundError:
        return math.inf if key == 'bot-bark' else 0


# The original critical mode used Bark's 30-second call parameter.
BARK_MODES = ('active', 'critical-once', 'critical')


def bark_mode(rule_id):
    key = FUNDS.get(rule_id) or ('bot-bark' if rule_id == 'bot-bark' else SOURCES.get(rule_id, ('price-alerts',))[0])
    try:
        mode = (ROOT / (key + '.mode')).read_text().strip()
        return mode if mode in BARK_MODES else 'active'
    except FileNotFoundError:
        return 'active' if key == 'bot-bark' or rule_id in FUNDS else 'critical'
