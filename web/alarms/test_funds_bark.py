import json
import os
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import funds_bark as funds
import site_tasks
import server
from store import Store

OWNER = 'a' * 32
WAD = 10**18


class FundsTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.env = patch.dict(os.environ, RADAR_FUNDS_PROFILE=OWNER)
        self.env.start()
        self.addCleanup(self.env.stop)
        self.root = Path(tmp.name)
        switches = patch.object(site_tasks, 'ROOT', self.root)
        switches.start()
        self.addCleanup(switches.stop)
        self.store = Store(tmp.name)
        self.addCleanup(self.store.db.close)
        funds.initialize(self.store)
        with self.store.db:
            for i, profile in enumerate((OWNER, OWNER, 'b' * 32)):
                self.store.db.execute('INSERT INTO devices VALUES (?,?,?,?,?)', (str(i), profile, str(i), 'test', 'device'))
        self.now = time.time()

    def vault(self, block, units, age=0):
        stamp = datetime.fromtimestamp(self.now - age, timezone.utc).isoformat()
        funds.observe(self.store, 'stusds-vault', {'health':'ok', 'last':dict(block=block, time=stamp, availableWei=str(units))}, self.now)

    def events(self, rule):
        return [r[0] for r in self.store.db.execute('SELECT profile FROM events WHERE rule_id=?', (rule,))]

    def test_exact_crossing_and_restart(self):
        line = 100000 * WAD
        self.vault(1, line+1)
        self.assertFalse(self.events('funds-vault'))
        self.vault(2, line)
        funds.initialize(self.store)
        self.vault(3, line+1)
        self.vault(4, line+2)
        self.vault(2, line-1)
        self.assertEqual(self.events('funds-vault'), [OWNER, OWNER])
        self.assertTrue(self.store.begin_send(self.store.claim()))
        self.vault(5, 0, age=1000)
        self.vault(6, line+1)
        self.assertEqual(len(self.events('funds-vault')), 2)
        self.vault(7, line)
        self.vault(8, line+1)
        self.assertEqual(len(self.events('funds-vault')), 4)
        self.assertEqual(site_tasks.bark_mode('funds-vault'), 'active')
        (self.root/'stusds-vault.off').touch()
        self.assertFalse(self.store.begin_send(self.store.claim()))

    def test_settings(self):
        self.assertEqual(funds.settings(self.store), {'devices':2, 'thresholdWan':10, 'switches':dict.fromkeys(funds.SWITCHES,True)})
        for invalid in (False, 0, -1, 1.2, 1000001):
            with self.assertRaises(ValueError):
                funds.settings(self.store, {'thresholdWan':invalid})
        self.vault(1, 0)
        self.vault(2, 100001 * WAD)
        event = self.store.claim()
        funds.settings(self.store, {'thresholdWan':3})
        self.assertFalse(self.store.begin_send(event))
        self.vault(2, 100001 * WAD)
        self.assertIsNone(self.store.claim())
        self.vault(3, 30000 * WAD)
        self.vault(4, 30000 * WAD+1)
        self.assertTrue(self.store.begin_send(self.store.claim()))

    def test_each_manual_test_is_distinct_and_owner_only(self):
        for rule in funds.LABELS:
            self.assertEqual(funds.settings(self.store, {'test':rule}), {'queued':2})
            with self.assertRaises(ValueError):
                funds.settings(self.store, {'test':rule})
        self.assertEqual(self.events('test'), [OWNER]*6)
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM funds_samples').fetchone()[0], 0)
        with patch.object(server, 'build_opener') as make:
            make.return_value.open.return_value.__enter__.return_value.read.return_value = b'{"code":200}'
            for _ in range(6):
                event = self.store.claim()
                event['secret'] = self.store.cipher.encrypt(b'synthetic-key').decode()
                server.send_event(self.store,event)
                body = json.loads(make.return_value.open.call_args.args[0].data)
                self.assertIn(body['title'], ['测试 · '+label for label in funds.LABELS.values()])
                self.assertEqual(body['level'], 'active')
            self.assertIsNone(self.store.claim())
        with self.assertRaises(ValueError):
            funds.settings(self.store, {'test':'bogus'})

    def test_disable_after_claim_and_reenable_without_replay(self):
        rule = 'funds-withdraw'
        base = int(self.now) - 20
        def sample(i, state):
            funds.observe(self.store, 'htx-wbtc', {'channel':dict(checked=(base+i)*1000,withdraw=state)}, base+i)
        sample(1,'prohibited')
        sample(2,'allowed')
        event=self.store.claim()
        with patch('funds_bark.time.time', return_value=base+3):
            result=funds.settings(self.store, dict(rule=rule,enabled=False))
        self.assertEqual(result['switches'], {rule:False,'funds-refill':True})
        self.assertFalse(self.store.begin_send(event))
        sample(4,'prohibited')
        sample(5,'allowed')
        self.assertIsNone(self.store.claim())
        with patch('funds_bark.time.time', return_value=base+8):
            funds.settings(self.store, dict(rule=rule,enabled=True))
        sample(6,'prohibited')
        sample(7,'allowed')
        self.assertIsNone(self.store.claim())
        sample(9,'prohibited')
        sample(10,'allowed')
        self.assertIsNotNone(self.store.claim())

    def test_refill_channel_and_isolation(self):
        tx = '0x'+'3'*64
        base = int(self.now) - 100
        def read(seq, status, events, error=None):
            stamp = base + seq
            frame = {'channel':dict(checked=stamp*1000, withdraw=status), 'channelError':error,
                     'chain':dict(checked=stamp*1000, time=stamp, block=seq, events=events)}
            funds.observe(self.store, 'htx-wbtc', frame, self.now)
        old = [dict(time=base-1, tx='0x'+'4'*64, units='123')]
        read(1,'allowed',old)
        read(2,'prohibited',old)
        read(3,'allowed',old,'timeout')
        read(4,'unknown',old)
        new = [dict(time=base+5, tx=tx, units='12345678')]*2 + old
        read(5,'allowed',new)
        read(5,'allowed',new)
        read(6,'allowed',new)
        read(2,'prohibited',old)
        self.assertEqual(self.events('funds-refill'), [OWNER]*2)
        self.assertEqual(self.events('funds-withdraw'), [OWNER]*2)
        with patch.dict(os.environ, RADAR_FUNDS_PROFILE=''):
            self.assertFalse(self.store.begin_send(self.store.claim()))
            with self.assertRaises(RuntimeError):
                funds.settings(self.store)
