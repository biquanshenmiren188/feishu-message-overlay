"""Owner-only Bark alerts derived from the two existing loopback collectors."""
import json
import os
import re
import time
from datetime import datetime
from urllib.request import urlopen

import site_tasks

URL = 'https://leida.shenmiren.work/radar/stusds/'
PORTS = {'stusds-vault': 19166, 'htx-wbtc': 19165}


def owner():
    profile = os.environ.get('RADAR_FUNDS_PROFILE', '')
    return profile if re.fullmatch(r'(?:legacy|[0-9a-f]{32})', profile) else None


def initialize(store):
    with store.lock, store.db:
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_settings (profile TEXT PRIMARY KEY, wan INTEGER NOT NULL)')
        store.db.execute('CREATE TABLE IF NOT EXISTS funds_samples (profile TEXT, source TEXT, state TEXT NOT NULL, PRIMARY KEY(profile,source))')


def settings(store, value=None):
    profile = owner()
    if not profile:
        raise RuntimeError('未配置监控接收人')
    with store.lock, store.db:
        row = store.db.execute('SELECT wan FROM funds_settings WHERE profile=?', (profile,)).fetchone()
        wan = row[0] if row else 10
        if value is not None:
            if not isinstance(value, dict) or set(value) != {'thresholdWan'} or type(value['thresholdWan']) is not int or not 1 <= value['thresholdWan'] <= 1000000:
                raise ValueError('请输入 1 到 1000000 之间的整数，单位为万 USDS')
            if value['thresholdWan'] != wan:
                wan = value['thresholdWan']
                store.db.execute('INSERT OR REPLACE INTO funds_settings VALUES (?,?)', (profile, wan))
                store.db.execute("DELETE FROM funds_samples WHERE profile=? AND source='vault'", (profile,))
                store.cancel(profile, 'funds-vault', '阈值已修改')
        devices = store.db.execute('SELECT COUNT(*) FROM devices WHERE profile=?', (profile,)).fetchone()[0]
        return {'thresholdWan': wan, 'devices': devices}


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

        def notify(rule, title, body):
            devices = store.db.execute('SELECT * FROM devices WHERE profile=?', (profile,)).fetchall()
            payload = dict(title=title, body=body, level='active', group='资金监控', url=URL)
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
                       f'当前可提 {amount // 10**18:,} USDS · 以太坊区块 {sample["block"]}')
            return
        channel = frame.get('channel') or {}
        checked = channel.get('checked', 0) / 1000
        status = channel.get('withdraw')
        if not frame.get('channelError') and -5 <= now - checked <= 120 and checked >= since and status in ('prohibited', 'allowed'):
            previous = advance('withdraw', checked, {'status': status})
            if previous and previous['status'] == 'prohibited' and status == 'allowed':
                notify('funds-withdraw', '火币已恢复 WBTC 提现', 'HTX 官方接口显示 BTC 的 ERC-20 提现通道已开放。')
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
                    if units > 0:
                        amount = f'{units // 10**8}.{units % 10**8:08d}'.rstrip('0').rstrip('.')
                        notify('funds-refill', '火币新增 WBTC 补币', f'{amount} WBTC · 交易 {tx}')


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
