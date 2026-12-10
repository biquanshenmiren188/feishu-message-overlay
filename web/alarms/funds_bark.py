"""Owner-only Bark alerts derived from the WBTC loopback collector."""
import json
import os
import re
import time
import secrets
from datetime import datetime, timedelta, timezone
from urllib.request import urlopen

import site_tasks

URL = 'https://leida.shenmiren.work/radar/?panel=funds'
RESERVE_RULE = 'funds-reserve-balance'
LABELS = {'funds-refill': '火币 WBTC 新增补币', 'funds-withdraw': '火币 WBTC 恢复提现',
          'funds-withdraw-closed': '火币 WBTC 关闭提现', RESERVE_RULE: '火币调拨库余额提醒'}
SWITCH_DEFAULTS = {'funds-refill': True, 'funds-withdraw': True, 'funds-withdraw-closed': False}
PORTS = {'htx-wbtc': 19165}
RESERVE_ADDRESS = '0x29065a4c1f2f20d1e263930088890d6f49fe715a'


def owner():
    profile = os.environ.get('RADAR_FUNDS_PROFILE', '')
    return profile if re.fullmatch(r'(?:legacy|[0-9a-f]{32})', profile) else None


def initialize(store):
    with store.lock, store.db:
        store.db.execute("""UPDATE events SET status='cancelled',error='stUSDS 已停用'
            WHERE status IN ('queued','claimed','retry') AND
            (rule_id='funds-vault' OR (rule_id='test' AND json_extract(payload,'$.fundsTest')='funds-vault'))""")
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_modes (profile TEXT, rule TEXT, mode TEXT NOT NULL, PRIMARY KEY(profile,rule))')
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_refill_limits (profile TEXT PRIMARY KEY, units INTEGER NOT NULL)')
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_switches (profile TEXT, rule TEXT, enabled INTEGER NOT NULL, changed REAL NOT NULL, PRIMARY KEY(profile,rule))')
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_samples (profile TEXT, source TEXT, state TEXT NOT NULL, PRIMARY KEY(profile,source))')
        store.db.execute('''CREATE TABLE IF NOT EXISTS funds_reserve_alerts (
            profile TEXT PRIMARY KEY, enabled INTEGER NOT NULL, units INTEGER, changed REAL NOT NULL,
            site_since REAL, block INTEGER, block_hash TEXT, above INTEGER)''')


def enabled_at(store, profile, rule, at):
    if rule not in SWITCH_DEFAULTS:
        return True
    row = store.db.execute('SELECT enabled,changed FROM funds_switches WHERE profile=? AND rule=?', (profile,rule)).fetchone()
    return SWITCH_DEFAULTS[rule] if row is None else bool(row['enabled']) and at >= row['changed']


def delivery_mode(store, profile, rule):
    with store.lock:
        row = store.db.execute('SELECT mode FROM funds_modes WHERE profile=? AND rule=?', (profile,rule)).fetchone()
    configured = row[0] if row else site_tasks.bark_mode(rule)
    return 'critical' if configured == 'critical' else 'active'


def checked_mode(mode):
    if mode not in ('active', 'critical'):
        raise ValueError('请选择普通推送或持续强提醒')
    return mode


def save_mode(store, profile, rule, mode):
    store.db.execute('INSERT OR REPLACE INTO funds_modes VALUES (?,?,?)', (profile, rule, checked_mode(mode)))


def refill_limit(store, profile):
    row = store.db.execute('SELECT units FROM funds_refill_limits WHERE profile=?', (profile,)).fetchone()
    return row[0] if row else 0


def parse_wbtc(text):
    if not isinstance(text, str) or not re.fullmatch(r'[0-9]{1,8}(?:[.][0-9]{1,8})?', text):
        raise ValueError('请输入非负 WBTC 数量，最多 8 位小数')
    whole, _, fraction = text.partition('.')
    return int(whole) * 10**8 + int(fraction.ljust(8, '0'))


def format_wbtc(units):
    return f'{units // 10**8}.{units % 10**8:08d}'.rstrip('0').rstrip('.')


def reserve_settings(store, profile, value):
    required = {'enabled', 'thresholdWbtc'}
    if not isinstance(value, dict) or set(value) not in (required, required | {'mode'}) or type(value['enabled']) is not bool:
        raise ValueError('余额提醒设置无效')
    threshold = None if value['thresholdWbtc'] == '' else parse_wbtc(value['thresholdWbtc'])
    if threshold == 0 or (threshold is None and value['enabled']):
        raise ValueError('请输入大于 0 的调拨库余额阈值')
    if 'mode' in value:
        save_mode(store, profile, RESERVE_RULE, value['mode'])
    row = store.db.execute('SELECT enabled,units FROM funds_reserve_alerts WHERE profile=?', (profile,)).fetchone()
    if (value['enabled'], threshold) == (tuple(row) if row else (False, None)):
        return
    store.cancel(profile, RESERVE_RULE, '调拨库余额提醒设置已变更')
    # The next verified balance establishes the baseline; an unchanged save
    # must preserve an already observed crossing.
    store.db.execute('INSERT OR REPLACE INTO funds_reserve_alerts (profile,enabled,units,changed) VALUES (?,?,?,?)',
                     (profile, value['enabled'], threshold, time.time()))


def observe_reserve(store, profile, frame, now, since):
    chain = frame.get('chain')
    if frame.get('chainError') or not isinstance(chain, dict):
        return
    reserve = chain.get('reserve')
    block, block_hash, checked, timestamp = (chain.get(key) for key in ('block','hash','checked','time'))
    if (not isinstance(reserve, dict) or reserve.get('address') != RESERVE_ADDRESS
            or not isinstance(reserve.get('units'), str) or not re.fullmatch(r'[0-9]{1,78}', reserve['units'])
            or type(block) is not int or not 0 < block <= 2**53 - 1
            or not isinstance(block_hash, str) or not re.fullmatch(r'0x[0-9a-fA-F]{64}', block_hash)
            or type(checked) not in (int,float) or not -5 <= now - checked / 1000 <= 120
            or type(timestamp) not in (int,float) or not -5 <= now - timestamp <= 240 or timestamp < since):
        return
    units = int(reserve['units'])
    block_hash = block_hash.lower()
    row = store.db.execute('SELECT * FROM funds_reserve_alerts WHERE profile=? AND enabled=1 AND changed<=?',
                           (profile, checked / 1000)).fetchone()
    if row is None:
        return
    last = row['block']
    same_period = row['site_since'] == since and last is not None
    if same_period and (block < last or (block == last and block_hash == row['block_hash'])):
        return
    above = units >= row['units']
    store.db.execute('UPDATE funds_reserve_alerts SET site_since=?, block=?, block_hash=?, above=? WHERE profile=?',
                     (since, block, block_hash, above, profile))
    # A replacement canonical block at the same height resets the baseline.
    if not (same_period and block > last and above and not row['above']):
        return
    amount, minimum = format_wbtc(units), format_wbtc(row['units'])
    clock = datetime.fromtimestamp(timestamp, timezone(timedelta(hours=8))).strftime('%m/%d %H:%M:%S')
    payload = dict(title=f'火币调拨库余额达到 {minimum} WBTC',
                   body=f'当前 {amount} WBTC · 提醒阈值 {minimum} WBTC · 区块 #{block} · 北京时间 {clock}',
                   level='active', group='资金监控', url=URL)
    devices = store.db.execute('SELECT * FROM devices WHERE profile=?', (profile,)).fetchall()
    for device in devices or [None]:
        store.event(profile, RESERVE_RULE, payload, device, now)


def refill_still_qualifies(store, profile, payload):
    minimum = refill_limit(store, profile)
    if not minimum:
        return True
    if 'refillUnits' in payload:
        return payload['refillUnits'] >= minimum
    # Older queued alerts carry the exact amount as the first word in the body.
    try:
        return parse_wbtc(payload['body'].split(' ',1)[0]) >= minimum
    except (KeyError, ValueError):
        return False


def test_notice(store, profile, rule, mode=None):
    if not isinstance(rule,str) or rule not in LABELS:
        raise ValueError('未知的提醒类型')
    devices = store.db.execute('SELECT * FROM devices WHERE profile=?', (profile,)).fetchall()
    if not devices:
        raise ValueError('请先绑定 Bark 设备')
    selected = delivery_mode(store, profile, rule) if mode is None else mode
    now = time.time()
    recent = store.db.execute("""SELECT 1 FROM events WHERE profile=? AND rule_id='test' AND at>?
        AND json_extract(payload,'$.fundsTest')=? AND (? IS NULL OR json_extract(payload,'$.testMode')=?) LIMIT 1""",
        (profile, now-60, rule, selected if rule == RESERVE_RULE else None, selected)).fetchone()
    if recent:
        if rule == RESERVE_RULE:
            raise ValueError('同一种调拨库提醒方式每分钟可测试一次')
        raise ValueError('同一项提醒每分钟可测试一次')
    message = '这是手动测试消息。'
    if rule == 'funds-refill':
        amount = format_wbtc(refill_limit(store,profile) or 10**8)
        message = f'模拟单笔补币 {amount} WBTC。'
    elif rule == RESERVE_RULE:
        message = '这是一条调拨库余额测试提醒。'
    payload = dict(title='测试 · ' + LABELS[rule], body=message, group='资金监控测试',
                   level='active', url=URL, roundId=secrets.token_hex(16), fundsTest=rule,
                   testMode=selected)
    for device in devices:
        store.event(profile, 'test', payload, device, now)
    return {'queued': len(devices)}


def settings(store, value=None):
    profile = owner()
    if not profile:
        raise RuntimeError('未配置监控接收人')
    with store.lock, store.db:
        if isinstance(value, dict) and set(value) == {'test'}:
            return test_notice(store, profile, value['test'])
        if isinstance(value, dict) and set(value) == {'test','mode'} and value['test'] == RESERVE_RULE:
            return test_notice(store, profile, RESERVE_RULE, checked_mode(value['mode']))
        if isinstance(value, dict) and set(value) == {'minRefillWbtc'}:
            minimum = parse_wbtc(value['minRefillWbtc'])
            store.db.execute('INSERT OR REPLACE INTO funds_refill_limits VALUES (?,?)', (profile,minimum))
        elif isinstance(value, dict) and set(value) == {'reserveBalance'}:
            reserve_settings(store,profile,value['reserveBalance'])
        elif isinstance(value, dict) and set(value) == {'rule','mode'}:
            rule, mode = value['rule'], value['mode']
            if not isinstance(rule,str) or rule not in LABELS:
                raise ValueError('未知的 WBTC 提醒类型')
            save_mode(store, profile, rule, mode)
        elif isinstance(value, dict) and set(value) == {'rule','enabled'}:
            rule, enabled = value['rule'], value['enabled']
            if rule not in SWITCH_DEFAULTS or type(enabled) is not bool:
                raise ValueError('提醒开关无效')
            previous = store.db.execute('SELECT enabled FROM funds_switches WHERE profile=? AND rule=?', (profile,rule)).fetchone()
            if enabled != (bool(previous[0]) if previous else SWITCH_DEFAULTS[rule]):
                store.db.execute('INSERT OR REPLACE INTO funds_switches VALUES (?,?,?,?)', (profile, rule, enabled, time.time()))
                if not enabled:
                    store.cancel(profile, rule, '已关闭此 Bark 提醒')
        elif value is not None:
            raise ValueError('未知的 WBTC 提醒设置')
        devices = store.db.execute('SELECT COUNT(*) FROM devices WHERE profile=?', (profile,)).fetchone()[0]
        switches = SWITCH_DEFAULTS.copy()
        for rule, enabled in store.db.execute('SELECT rule,enabled FROM funds_switches WHERE profile=?', (profile,)):
            switches[rule] = bool(enabled)
        reserve = store.db.execute('SELECT enabled,units FROM funds_reserve_alerts WHERE profile=?', (profile,)).fetchone()
        return {'devices': devices, 'switches': switches,
                'reserveBalance': {'enabled': bool(reserve and reserve['enabled']),
                                   'thresholdWbtc': format_wbtc(reserve['units']) if reserve and reserve['units'] is not None else ''},
                'minRefillWbtc': format_wbtc(refill_limit(store,profile)),
                'modes': {rule:delivery_mode(store,profile,rule) for rule in LABELS}}


def observe(store, feature, frame, now):
    profile = owner()
    if feature not in PORTS:
        return
    since = site_tasks.enabled_since(feature)
    if not profile or now < since:
        return
    with store.lock, store.db:
        observe_reserve(store, profile, frame, now, since)
        def advance(source, stamp, state):
            row = store.db.execute('SELECT state FROM funds_samples WHERE profile=? AND source=?', (profile, source)).fetchone()
            previous = json.loads(row[0]) if row else {}
            if previous.get('since') != since:
                previous = {}
            if stamp <= previous.get('stamp', 0):
                return None
            state.update(stamp=stamp, since=since)
            store.db.execute('INSERT OR REPLACE INTO funds_samples VALUES (?,?,?)', (profile, source, json.dumps(state)))
            return previous

        def notify(rule, title, body, observed_at, **details):
            if not enabled_at(store, profile, rule, observed_at):
                return
            devices = store.db.execute('SELECT * FROM devices WHERE profile=?', (profile,)).fetchall()
            payload = dict(title=title, body=body, level='active', group='资金监控', url=URL, **details)
            for device in devices or [None]:
                store.event(profile, rule, payload, device, now)

        channel = frame.get('channel') or {}
        checked = channel.get('checked', 0) / 1000
        status = channel.get('withdraw')
        if not frame.get('channelError') and -5 <= now - checked <= 120 and checked >= since and status in ('prohibited', 'allowed'):
            previous = advance('withdraw', checked, {'status': status})
            if previous and previous['status'] == 'prohibited' and status == 'allowed':
                notify('funds-withdraw', '火币已恢复 WBTC 提现', 'HTX 官方接口显示 BTC 的 ERC-20 提现通道已开放。', checked)
            elif previous and previous['status'] == 'allowed' and status == 'prohibited':
                notify('funds-withdraw-closed', '火币已关闭 WBTC 提现', 'HTX 官方接口显示 BTC 的 ERC-20 提现通道已关闭。', checked)
        chain = frame.get('chain') or {}
        checked = chain.get('checked', 0) / 1000
        if frame.get('chainError') or not -5 <= now - checked <= 120 or not -5 <= now - chain.get('time', 0) <= 240 or chain['time'] < since:
            return
        def refill_events(events, previous, title, destination, *, journal=False):
            if not previous:
                return
            seen = set()
            for event in reversed(events):
                tx = event['tx'].lower()
                key = (tx, event['index']) if journal else tx
                if previous['time'] < event['time'] <= chain['time'] and re.fullmatch(r'0x[0-9a-f]{64}', tx) and key not in seen:
                    seen.add(key)
                    units = int(event['units'])
                    if units > 0 and units >= refill_limit(store,profile):
                        amount = format_wbtc(units)
                        clock = datetime.fromtimestamp(event['time'], timezone(timedelta(hours=8))).strftime('%m/%d %H:%M:%S')
                        route = destination
                        heading = title
                        if journal:
                            heading = {'distribution':'火币分发转出','return':'火币内部回流','internal':'火币内部调拨'}[event['kind']]
                            route = ' → '.join(event[k][:6]+'…'+event[k][-4:] for k in ('from','to'))
                        notify('funds-refill', f'{heading} {amount} WBTC', f'{amount} WBTC · {route} · 北京时间 {clock} · 交易 {tx}', event['time'], refillUnits=units)

        previous = advance('refill', chain['block'], {'time': chain['time']})
        refill_events(chain['events'], previous, '火币中转补币', '中转地址 0x663d…5826')
        for source, title, destination in (
            ('upstream', '火币上游到账', '上游资金钱包 0x2906…715a'),
            ('allocation', '火币上游已拨款', '上游 0x2906…715a → 拨款地址 0x8fca…90b8'),
        ):
            events = chain.get(source + 'Events')
            if not isinstance(events, list):
                continue
            cursor = advance(source, chain['block'], {'time': chain['time']})
            if cursor is not None:
                refill_events(events, cursor or previous, title, destination)

        journal = chain.get('journal')
        if isinstance(journal, list):
            cursor = advance('wbtc-flow-journal', chain['block'], {'time': chain['time']})
            extra = [e for e in journal if e.get('kind') in ('return','internal','distribution')]
            refill_events(extra, cursor, '', '', journal=True)


def watch(store):
    if not owner():
        return
    due = dict.fromkeys(PORTS, 0)
    while True:
        for feature, port in PORTS.items():
            now = time.time()
            if now < due[feature] or now < site_tasks.enabled_since(feature):
                continue
            due[feature] = now + 5
            try:
                with urlopen(f'http://127.0.0.1:{port}/status', timeout=1) as response:
                    frame = json.load(response)
                observe(store, feature, frame, time.time())
            except (OSError, ValueError, KeyError, TypeError):
                continue
        time.sleep(1)
