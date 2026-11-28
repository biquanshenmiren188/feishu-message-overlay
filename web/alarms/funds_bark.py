"""Owner-only Bark alerts derived from the two existing loopback collectors."""
import json
import os
import re
import time
import secrets
from datetime import datetime
from urllib.request import urlopen

import site_tasks

URL = 'https://leida.shenmiren.work/radar/?panel=funds'
LABELS = {'funds-vault': 'stUSDS 可提额度', 'funds-refill': '火币 WBTC 新增补币', 'funds-withdraw': '火币 WBTC 恢复提现'}
SWITCHES = ('funds-refill', 'funds-withdraw')
PORTS = {'stusds-vault': 19166, 'htx-wbtc': 19165}


def owner():
    profile = os.environ.get('RADAR_FUNDS_PROFILE', '')
    return profile if re.fullmatch(r'(?:legacy|[0-9a-f]{32})', profile) else None


def initialize(store):
    with store.lock, store.db:
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_settings (profile TEXT PRIMARY KEY, wan INTEGER NOT NULL)')
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_modes (profile TEXT, rule TEXT, mode TEXT NOT NULL, PRIMARY KEY(profile,rule))')
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_refill_limits (profile TEXT PRIMARY KEY, units INTEGER NOT NULL)')
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_switches (profile TEXT, rule TEXT, enabled INTEGER NOT NULL, changed REAL NOT NULL, PRIMARY KEY(profile,rule))')
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_samples (profile TEXT, source TEXT, state TEXT NOT NULL, PRIMARY KEY(profile,source))')


def enabled_at(store, profile, rule, at):
    if rule not in SWITCHES:
        return True
    row = store.db.execute('SELECT enabled,changed FROM funds_switches WHERE profile=? AND rule=?', (profile,rule)).fetchone()
    return not row or (bool(row['enabled']) and at >= row['changed'])


def delivery_mode(store, profile, rule):
    with store.lock:
        row = store.db.execute('SELECT mode FROM funds_modes WHERE profile=? AND rule=?', (profile,rule)).fetchone()
    configured = row[0] if row else site_tasks.bark_mode(rule)
    return 'critical' if configured == 'critical' else 'active'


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


def test_notice(store, profile, rule):
    if not isinstance(rule,str) or rule not in LABELS:
        raise ValueError('未知的提醒类型')
    devices = store.db.execute('SELECT * FROM devices WHERE profile=?', (profile,)).fetchall()
    if not devices:
        raise ValueError('请先绑定 Bark 设备')
    now = time.time()
    recent = store.db.execute("""SELECT 1 FROM events WHERE profile=? AND rule_id='test' AND at>?
        AND json_extract(payload,'$.fundsTest')=? LIMIT 1""", (profile, now-60, rule)).fetchone()
    if recent:
        raise ValueError('同一项提醒每分钟可测试一次')
    message = '这是手动测试消息。'
    if rule == 'funds-refill':
        amount = format_wbtc(refill_limit(store,profile) or 10**8)
        message = f'模拟单笔补币 {amount} WBTC。'
    payload = dict(title='测试 · ' + LABELS[rule], body=message, group='资金监控测试',
                   level='active', url=URL, roundId=secrets.token_hex(16), fundsTest=rule, testMode=delivery_mode(store,profile,rule))
    for device in devices:
        store.event(profile, 'test', payload, device, now)
    return {'queued': len(devices)}


def settings(store, value=None):
    profile = owner()
    if not profile:
        raise RuntimeError('未配置监控接收人')
    with store.lock, store.db:
        row = store.db.execute('SELECT wan FROM funds_settings WHERE profile=?', (profile,)).fetchone()
        wan = row[0] if row else 10
        if isinstance(value, dict) and set(value) == {'test'}:
            return test_notice(store, profile, value['test'])
        if isinstance(value, dict) and set(value) == {'minRefillWbtc'}:
            minimum = parse_wbtc(value['minRefillWbtc'])
            store.db.execute('INSERT OR REPLACE INTO funds_refill_limits VALUES (?,?)', (profile,minimum))
        elif isinstance(value, dict) and set(value) == {'rule','mode'}:
            rule, mode = value['rule'], value['mode']
            if not isinstance(rule,str) or rule not in LABELS or mode not in ('active','critical'):
                raise ValueError('请选择普通推送或持续强提醒')
            store.db.execute('INSERT OR REPLACE INTO funds_modes VALUES (?,?,?)', (profile,rule,mode))
        elif isinstance(value, dict) and set(value) == {'rule','enabled'}:
            rule, enabled = value['rule'], value['enabled']
            if rule not in SWITCHES or type(enabled) is not bool:
                raise ValueError('提醒开关无效')
            previous = store.db.execute('SELECT enabled FROM funds_switches WHERE profile=? AND rule=?', (profile,rule)).fetchone()
            if enabled != (bool(previous[0]) if previous else True):
                store.db.execute('INSERT OR REPLACE INTO funds_switches VALUES (?,?,?,?)', (profile, rule, enabled, time.time()))
                if not enabled:
                    store.cancel(profile, rule, '已关闭此 Bark 提醒')
        elif value is not None:
            if not isinstance(value, dict) or set(value) != {'thresholdWan'} or type(value['thresholdWan']) is not int or not 1 <= value['thresholdWan'] <= 1000000:
                raise ValueError('请输入 1 到 1000000 之间的整数，单位为万 USDS')
            if value['thresholdWan'] != wan:
                wan = value['thresholdWan']
                store.db.execute('INSERT OR REPLACE INTO funds_settings VALUES (?,?)', (profile, wan))
                store.db.execute("DELETE FROM funds_samples WHERE profile=? AND source='vault'", (profile,))
                store.cancel(profile, 'funds-vault', '阈值已修改')
        devices = store.db.execute('SELECT COUNT(*) FROM devices WHERE profile=?', (profile,)).fetchone()[0]
        switches = dict.fromkeys(SWITCHES, True)
        for rule, enabled in store.db.execute('SELECT rule,enabled FROM funds_switches WHERE profile=?', (profile,)):
            switches[rule] = bool(enabled)
        return {'thresholdWan': wan, 'devices': devices, 'switches': switches,
                'minRefillWbtc': format_wbtc(refill_limit(store,profile)),
                'modes': {rule:delivery_mode(store,profile,rule) for rule in LABELS}}


def observe(store, feature, frame, now):
    profile = owner()
    since = site_tasks.enabled_since(feature)
    if not profile or now < since:
        return
    with store.lock, store.db:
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

        if feature == 'stusds-vault':
            sample = frame.get('last')
            if frame.get('health') != 'ok' or not sample:
                return
            stamp = datetime.fromisoformat(sample['time'].replace('Z', '+00:00')).timestamp()
            if not -5 <= now - stamp <= 90 or stamp < since:
                return
            amount = int(sample['availableWei'])
            row = store.db.execute('SELECT wan FROM funds_settings WHERE profile=?', (profile,)).fetchone()
            threshold = row[0] if row else 10
            above = amount > threshold * 10**22
            previous = advance('vault', sample['block'], {'above': above})
            if previous and previous['above'] is False and above:
                notify('funds-vault', 'stUSDS 池内可提额度超过 ' + str(threshold) + ' 万 USDS',
                       f'当前可提 {amount // 10**18:,} USDS · 以太坊区块 {sample["block"]}', stamp)
            return
        channel = frame.get('channel') or {}
        checked = channel.get('checked', 0) / 1000
        status = channel.get('withdraw')
        if not frame.get('channelError') and -5 <= now - checked <= 120 and checked >= since and status in ('prohibited', 'allowed'):
            previous = advance('withdraw', checked, {'status': status})
            if previous and previous['status'] == 'prohibited' and status == 'allowed':
                notify('funds-withdraw', '火币已恢复 WBTC 提现', 'HTX 官方接口显示 BTC 的 ERC-20 提现通道已开放。', checked)
        chain = frame.get('chain') or {}
        checked = chain.get('checked', 0) / 1000
        if frame.get('chainError') or not -5 <= now - checked <= 120 or not -5 <= now - chain.get('time', 0) <= 240 or chain['time'] < since:
            return
        # The collector publishes only confirmed blocks, in batches of up to 25 txs.
        previous = advance('refill', chain['block'], {'time': chain['time']})
        if previous:
            seen = set()
            for event in reversed(chain['events']):
                tx = event['tx'].lower()
                if previous['time'] < event['time'] <= chain['time'] and re.fullmatch(r'0x[0-9a-f]{64}', tx) and tx not in seen:
                    seen.add(tx)
                    units = int(event['units'])
                    if units > 0 and units >= refill_limit(store,profile):
                        amount = format_wbtc(units)
                        notify('funds-refill', f'火币补币 {amount} WBTC', f'{amount} WBTC · 交易 {tx}', event['time'], refillUnits=units)


def watch(store):
    if not owner():
        return
    due = dict.fromkeys(PORTS, 0)
    while True:
        for feature, port in PORTS.items():
            now = time.time()
            if now < due[feature] or now < site_tasks.enabled_since(feature):
                continue
            due[feature] = now + (2 if feature == 'stusds-vault' else 5)
            try:
                with urlopen(f'http://127.0.0.1:{port}/status', timeout=1) as response:
                    frame = json.loads(response.read(131072))
                observe(store, feature, frame, time.time())
            except (OSError, ValueError, KeyError, TypeError):
                continue
        time.sleep(1)
