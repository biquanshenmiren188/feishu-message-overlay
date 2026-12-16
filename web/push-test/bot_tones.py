"""Per-code portable BOT sounds. No paths, audio, filters or device switches."""
import copy
import re

TONES = frozenset(('default', 'tri-tone', 'glass', 'mallet', 'echo', 'chime', 'pulse', 'rise',
                   'desk', 'bright', 'tap', 'drop', 'triple', 'steps', 'swap', 'long'))
RANK = re.compile(r'(?:R(?:0|[1-9][0-9]{0,31})\+?|band4|band6|band10)')

def checked_tones(value):
    if not isinstance(value, dict) or set(value) != {'picks', 'volume'}:
        raise ValueError('请检查铃声设置')
    picks, volume = value['picks'], value['volume']
    if (type(volume) is not int or not 0 <= volume <= 100 or not isinstance(picks, dict)
            or len(picks) > 64 or any(not isinstance(key, str) or not RANK.fullmatch(key)
                or not isinstance(tone, str) or tone not in TONES for key, tone in picks.items())):
        raise ValueError('只支持内置铃声、有效等级和 0–100% 的音量')
    return dict(picks=dict(picks), volume=volume)


def _snapshot(state):
    return dict(protocol=1, revision=state.get('botToneRevision', 0),
                tones=copy.deepcopy(state.get('botTones')))


def read(account):
    with account.lock:
        return _snapshot(account.state)


def change(account, raw, *, from_web=False):
    if (not isinstance(raw, dict) or type(raw.get('revision')) is not int
            or raw['revision'] < 0 or 'tones' not in raw):
        raise ValueError('铃声请求无效')
    first = raw['revision'] == 0
    if first:
        if not from_web or set(raw) != {'revision', 'tones', 'adopt'} or raw['adopt'] is not True:
            raise ValueError('请先在网页铃声设置中确认沿用')
    elif set(raw) != {'revision', 'tones'}:
        raise ValueError('铃声字段无效')
    value = checked_tones(raw['tones'])
    with account.lock:
        state = account.state
        current = state.get('botToneRevision', 0)
        previous = state.get('botTones')
        if not from_web and not current:
            raise ValueError('请先在网页铃声设置中确认沿用')
        if previous == value:
            return _snapshot(state)
        if current != raw['revision']:
            return dict(_snapshot(state), conflict=True)
        old = {k: state[k] for k in ('botTones', 'botToneRevision') if k in state}
        state['botTones'], state['botToneRevision'] = value, current + 1
        try:
            account.save()
        except Exception:
            for field in ('botTones', 'botToneRevision'):
                if field in old:
                    state[field] = old[field]
                else:
                    state.pop(field, None)
            raise
        return _snapshot(state)
