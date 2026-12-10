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

    def reserve(self, block, units, *, when=None, address=None, checked=None, hash_value=None, **extra):
        at = self.now + block if when is None else when
        value = dict(address=address or funds.RESERVE_ADDRESS, units=units) if units is not None else None
        chain = dict(block=block, hash=hash_value or '0x'+format(block,'064x'), checked=(at if checked is None else checked)*1000,
                     time=at, events=[], reserve=value)
        funds.observe(self.store,'htx-wbtc',dict(chain=chain,**extra),at)

    def set_reserve(self, enabled, threshold, offset=0):
        with patch('funds_bark.time.time',return_value=self.now+offset):
            return funds.settings(self.store,{'reserveBalance':{'enabled':enabled,'thresholdWbtc':threshold}})

    def test_reserve_explicit_opt_in_precision_and_owner_scope(self):
        rule=funds.RESERVE_RULE
        self.assertEqual(funds.settings(self.store)['reserveBalance'],dict(enabled=False,thresholdWbtc=''))
        for invalid in ('0','',None,'1.000000001','-1','bad',True,4):
            with self.assertRaises(ValueError):
                self.set_reserve(True,invalid)
        self.reserve(1,'0');self.reserve(2,'100000001')
        self.assertEqual(self.events(rule),[])
        self.set_reserve(True,'1.00000001',2)
        self.reserve(3,'200000000');self.reserve(4,'300000000')
        self.assertEqual(self.events(rule),[])
        self.reserve(5,'100000000')
        self.set_reserve(True,'1.00000001',5)
        self.reserve(6,'100000001');self.reserve(6,'100000001');self.reserve(7,'200000000')
        self.assertEqual(self.events(rule),[OWNER,OWNER])
        payload=json.loads(self.store.db.execute('SELECT payload FROM events WHERE rule_id=? LIMIT 1',(rule,)).fetchone()[0])
        self.assertIn('1.00000001 WBTC',payload['title'])
        self.assertIn('#6',payload['body'])
        self.reserve(8,'100000000')
        self.reserve(9,'100000002')
        self.assertEqual(self.events(rule),[OWNER]*4)
        with patch('time.time',return_value=self.now+10):
            self.assertTrue(self.store.begin_send(self.store.claim()))
            event=self.store.claim()
        self.set_reserve(False,'1.00000001',10)
        self.assertFalse(self.store.begin_send(event,now=self.now+10))
        self.assertIsNone(self.store.claim())
        with patch.dict(os.environ,RADAR_FUNDS_PROFILE='b'*32):
            self.assertEqual(funds.settings(self.store)['reserveBalance'],dict(enabled=False,thresholdWbtc=''))
        self.assertEqual(funds.settings(self.store)['reserveBalance'],dict(enabled=False,thresholdWbtc='1.00000001'))

    def test_reserve_restart_recovers_claimed_device_only(self):
        self.set_reserve(True,'2')
        self.reserve(1,'100000000')
        self.reserve(2,'200000000')
        with patch('time.time',return_value=self.now+3):
            unsent=self.store.claim()
            sending=self.store.claim()
            self.assertTrue(self.store.begin_send(sending))
            self.store.db.close()
            reopened=Store(self.root)
            self.addCleanup(reopened.db.close)
            funds.initialize(reopened)
            recovered=reopened.claim()
            self.assertEqual(recovered['id'],unsent['id'])
            self.assertTrue(reopened.begin_send(recovered))
            reopened.finish(recovered,'accepted')
            self.assertIsNone(reopened.claim())
            state={row['id']:row['status'] for row in reopened.db.execute('SELECT id,status FROM events')}
            self.assertEqual(state,{unsent['id']:'accepted',sending['id']:'unknown'})

    def test_reserve_valid_canonical_samples_rearming_and_restart(self):
        self.set_reserve(True,'2')
        self.reserve(1,'100000000')
        for bad in (dict(units=None),dict(units='invalid'),dict(units=True),dict(units='2.0'),
                    dict(units='300000000',chainError='timeout'),dict(units='300000000',address='0x'+'3'*40),
                    dict(units='300000000',checked=self.now-130),dict(units='300000000',hash_value='broken')):
            self.reserve(2,**bad)
        stale=dict(block=2,hash='0x'+'2'*64,checked=self.now*1000,time=self.now-300,events=[],
                   reserve=dict(address=funds.RESERVE_ADDRESS,units='300000000'))
        funds.observe(self.store,'htx-wbtc',dict(chain=stale),self.now)
        self.assertEqual(self.events(funds.RESERVE_RULE),[])
        self.reserve(2,'200000000')
        self.reserve(1,'0',when=self.now+3)
        self.reserve(2,'0',when=self.now+3)
        self.store=Store(str(self.root))
        self.addCleanup(self.store.db.close);funds.initialize(self.store)
        self.reserve(3,'210000000')
        self.assertEqual(self.events(funds.RESERVE_RULE),[OWNER]*2)
        self.reserve(3,'100000000',hash_value='0x'+'a'*64)
        self.reserve(4,'200000000')
        self.assertEqual(self.events(funds.RESERVE_RULE),[OWNER]*4)
        self.set_reserve(True,'3',6)
        self.reserve(5,'100000000')
        self.reserve(6,'400000000')
        self.assertEqual(self.events(funds.RESERVE_RULE),[OWNER]*4)
        self.reserve(7,'100000000');self.reserve(8,'300000000')
        self.assertEqual(self.events(funds.RESERVE_RULE),[OWNER]*6)

    def test_retired_vault_never_queues_or_delivers(self):
        self.vault(1, 0)
        self.vault(2, 200000 * WAD)
        self.assertIsNone(self.store.claim())
        for value in ({'thresholdWan':3}, {'test':'funds-vault'}, {'rule':'funds-vault','mode':'critical'}):
            with self.assertRaises(ValueError):
                funds.settings(self.store,value)
        device = self.store.db.execute('SELECT * FROM devices WHERE profile=? LIMIT 1',(OWNER,)).fetchone()
        for rule in ('test','funds-vault'):
            with self.store.db:
                self.store.event(OWNER,rule,{'fundsTest':'funds-vault'},device,self.now)
            self.assertFalse(self.store.begin_send(self.store.claim()))
        self.assertNotIn('stusds-vault',funds.PORTS)
        self.assertEqual(funds.settings(self.store)['switches'],funds.SWITCH_DEFAULTS)

    def test_each_manual_test_is_distinct_and_owner_only(self):
        for rule in funds.LABELS:
            self.assertEqual(funds.settings(self.store, {'test':rule}), {'queued':2})
            with self.assertRaises(ValueError):
                funds.settings(self.store, {'test':rule})
        self.assertEqual(self.events('test'), [OWNER]*(2*len(funds.LABELS)))
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM funds_samples').fetchone()[0], 0)
        with patch.object(server, 'build_opener') as make:
            make.return_value.open.return_value.__enter__.return_value.read.return_value = b'{"code":200}'
            for _ in range(2*len(funds.LABELS)):
                event = self.store.claim()
                event['secret'] = self.store.cipher.encrypt(b'synthetic-key').decode()
                server.send_event(self.store,event)
                body = json.loads(make.return_value.open.call_args.args[0].data)
                self.assertIn(body['title'], ['测试 · '+label for label in funds.LABELS.values()])
                self.assertEqual(body['level'], 'active')
            self.assertIsNone(self.store.claim())
        with self.assertRaises(ValueError):
            funds.settings(self.store, {'test':'bogus'})

    def test_refill_precision_amount_and_delivery_threshold(self):
        def frame(seq,units):
            stamp = int(self.now)-20+seq
            funds.observe(self.store,'htx-wbtc',{'chain':dict(checked=stamp*1000,time=stamp,block=seq,
                events=[dict(tx='0x'+format(seq,'064x'),time=stamp,units=str(units))])},self.now)
        for invalid in ('-1','1e2','0.000000001',None,True):
            with self.assertRaises(ValueError):
                funds.settings(self.store,{'minRefillWbtc':invalid})
        funds.settings(self.store,{'minRefillWbtc':'1.00000001'})
        frame(1,0)
        frame(2,100000000)
        self.assertIsNone(self.store.claim())
        frame(3,100000001)
        event = self.store.claim()
        self.assertIn('1.00000001 WBTC',json.loads(event['payload'])['title'])
        funds.settings(self.store,{'minRefillWbtc':'2'})
        self.assertFalse(self.store.begin_send(event))
        self.assertFalse(self.store.begin_send(self.store.claim()))
        funds.settings(self.store,{'minRefillWbtc':'0'})
        frame(4,1)
        self.assertTrue(self.store.begin_send(self.store.claim()))

    def test_flow_journal_handles_reverse_and_multiple_payout_logs_without_replaying_history(self):
        t = int(self.now)-30
        def entry(index,kind,when):
            return dict(tx='0x'+'a'*64,index=index,time=t+when,kind=kind,units='300000000',
                        **{'from':'0x'+'b'*40,'to':'0x'+'c'*40})
        def sample(i, journal):
            funds.observe(self.store,'htx-wbtc',{'chain':dict(checked=(t+i)*1000,time=t+i,block=i,
                events=[],journal=journal)},self.now)
        sample(1,[entry(0,'return',1)])
        sample(2,None)
        logs=[entry(1,'forward',2),entry(2,'return',2),entry(3,'distribution',3),entry(3,'distribution',3)]
        sample(3,logs)
        sample(4,logs)
        self.assertEqual(len(self.events('funds-refill')),4)

    def test_upstream_and_relay_share_settings_and_keep_separate_cursors(self):
        base = int(self.now) - 30
        def event(i, units):
            return dict(tx='0x'+format(i,'064x'), time=base+i, units=str(units))
        def read(i, upstream, relay=()):
            chain = dict(checked=(base+i)*1000, time=base+i, block=i, events=relay, upstreamEvents=upstream)
            funds.observe(self.store,'htx-wbtc',{'chain':chain},self.now)
        funds.settings(self.store,{'minRefillWbtc':'3'})
        funds.settings(self.store,{'rule':'funds-refill','mode':'critical'})
        historical = event(1,100*10**8)
        read(2,[historical])
        read(3,None)
        arrivals = [event(5,3*10**8),event(4,100*10**8),event(3,1),historical]
        read(6,arrivals,[event(6,4*10**8)])
        read(6,arrivals)
        read(7,arrivals)
        titles = [json.loads(r[0])['title'] for r in self.store.db.execute('SELECT payload FROM events ORDER BY rowid')]
        self.assertEqual(titles,['火币中转补币 4 WBTC']*2+['火币上游到账 100 WBTC']*2+['火币上游到账 3 WBTC']*2)
        funds.settings(self.store,{'rule':'funds-refill','enabled':False})
        read(8,[event(8,100*10**8)])
        self.assertEqual(len(self.events('funds-refill')),6)
        self.assertIsNone(self.store.claim())

    def test_allocation_25_wbtc_without_relay_after_failed_read_queues_once_per_device(self):
        t = int(self.now) - 40
        tx = '0x'+'a'*64
        event = dict(tx=tx,units='2500000000',time=t+3)
        def sample(i, allocations):
            chain = dict(checked=(t+i)*1000,time=t+i,block=i,events=[],upstreamEvents=[],allocationEvents=allocations)
            funds.observe(self.store,'htx-wbtc',{'chain':chain},self.now)
        funds.settings(self.store,{'minRefillWbtc':'3'})
        sample(1,[])
        sample(3,None)
        sample(4,[event,event])
        sample(5,[event])
        payloads = [json.loads(row[0]) for row in self.store.db.execute('SELECT payload FROM events')]
        self.assertEqual(len(payloads),2)
        for p in payloads:
            self.assertEqual(p['title'],'火币上游已拨款 25 WBTC')
            self.assertIn(tx,p['body'])
            self.assertIn('北京时间',p['body'])

    def test_modes_match_for_live_and_test(self):
        for rule in funds.LABELS:
            with self.assertRaises(ValueError):
                funds.settings(self.store,{'rule':rule,'mode':'critical-once'})
        funds.settings(self.store,{'rule':'funds-withdraw','mode':'critical'})
        funds.settings(self.store,{'minRefillWbtc':'0.12345678'})
        self.assertEqual(funds.settings(self.store)['modes']['funds-refill'],'active')
        for rule in ('funds-withdraw','funds-refill'):
            funds.settings(self.store,{'test':rule})
        with patch.object(server,'build_opener') as make:
            make.return_value.open.return_value.__enter__.return_value.read.return_value=b'{"code":200}'
            for _ in range(4):
                event=self.store.claim()
                event['secret']=self.store.cipher.encrypt(b'fixture').decode()
                server.send_event(self.store,event)
                body=json.loads(make.return_value.open.call_args.args[0].data)
                if '新增补币' in body['title']:
                    self.assertIn('模拟单笔补币 0.12345678 WBTC',body['body'])
                    self.assertEqual(body['level'],'active')
                    self.assertNotIn('call',body)
                else:
                    self.assertEqual(body['level'],'critical')
                    self.assertEqual(body['call'],'1')

    def send_reserve_batch(self, rule, mode):
        with patch.object(server,'build_opener') as make:
            make.return_value.open.return_value.__enter__.return_value.read.return_value=b'{"code":200}'
            devices=set()
            for _ in range(2):
                event=self.store.claim()
                self.assertEqual(event['rule_id'],rule)
                self.assertEqual(event['profile'],OWNER)
                devices.add(event['fingerprint'])
                event['secret']=self.store.cipher.encrypt(b'fixture').decode()
                server.send_event(self.store,event)
                body=json.loads(make.return_value.open.call_args.args[0].data)
                self.assertIn('调拨库余额',body['title'])
                self.assertEqual(body['level'],mode)
                if mode=='critical':
                    self.assertEqual((body.get('call'),body.get('volume')),('1',5))
                else:
                    self.assertNotIn('call',body)
                    self.assertNotIn('volume',body)
            self.assertEqual(len(devices),2)
            self.assertIsNone(self.store.claim())

    def test_reserve_test_previews_unsaved_mode_without_enabling(self):
        rule=funds.RESERVE_RULE
        original=funds.settings(self.store)
        for invalid in ('critical-once',None,'',{},False):
            with self.assertRaises(ValueError):
                funds.settings(self.store,{'test':rule,'mode':invalid})
        with patch('time.time',return_value=self.now):
            for mode in ('critical','active'):
                self.assertEqual(funds.settings(self.store,{'test':rule,'mode':mode}),{'queued':2})
                self.send_reserve_batch('test',mode)
            for mode in ('critical','active'):
                with self.assertRaisesRegex(ValueError,'每分钟'):
                    funds.settings(self.store,{'test':rule,'mode':mode})
        with patch('time.time',return_value=self.now+60):
            self.assertEqual(funds.settings(self.store,{'test':rule,'mode':'critical'}),{'queued':2})
            self.send_reserve_batch('test','critical')
        self.assertEqual(funds.settings(self.store),original)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM funds_reserve_alerts').fetchone()[0],0)
        with self.store.db:
            self.store.db.execute('DELETE FROM devices WHERE profile=?',(OWNER,))
        with self.assertRaisesRegex(ValueError,'绑定 Bark'):
            funds.settings(self.store,{'test':rule,'mode':'critical'})

    def test_reserve_atomic_mode_save_and_live_delivery(self):
        rule=funds.RESERVE_RULE
        values={'enabled':True,'thresholdWbtc':'2','mode':'critical'}
        before=funds.settings(self.store)
        for invalid in (dict(values,thresholdWbtc=''),dict(values,mode='critical-once')):
            with self.assertRaises(ValueError):
                funds.settings(self.store,{'reserveBalance':invalid})
        self.assertEqual(funds.settings(self.store),before)
        with patch('time.time',return_value=self.now):
            saved=funds.settings(self.store,{'reserveBalance':values})
        self.assertEqual(saved['reserveBalance'],dict(enabled=True,thresholdWbtc='2'))
        self.assertEqual(saved['modes'],{**before['modes'],rule:'critical'})
        self.reserve(1,'100000000')
        self.assertEqual(self.set_reserve(True,'2',1)['modes'][rule],'critical')
        self.reserve(2,'200000000')
        with patch('time.time',return_value=self.now+3):
            self.send_reserve_batch(rule,'critical')
        self.reserve(4,'100000000')
        with patch('time.time',return_value=self.now+5):
            funds.settings(self.store,{'reserveBalance':dict(values,mode='active')})
        self.reserve(6,'300000000')
        with patch('time.time',return_value=self.now+7):
            self.send_reserve_batch(rule,'active')

    def test_close_withdraw_only_on_confirmed_transition_after_opt_in(self):
        rule = 'funds-withdraw-closed'
        base = int(self.now) - 20
        def sample(i, status, error=None):
            funds.observe(self.store, 'htx-wbtc', {'channel': {'checked':(base+i)*1000,'withdraw':status},
                                                   'channelError':error}, base+i)
        self.assertFalse(funds.settings(self.store)['switches'][rule])
        sample(1,'allowed')
        sample(2,'prohibited')
        with patch('funds_bark.time.time',return_value=base+3):
            funds.settings(self.store,{'rule':rule,'enabled':True})
        sample(4,'prohibited')
        sample(5,'allowed')
        sample(6,'prohibited','timeout')
        sample(7,'unknown')
        self.assertEqual(self.events(rule),[])
        sample(8,'prohibited')
        sample(9,'prohibited')
        sample(5,'allowed')
        self.assertEqual(self.events(rule),[OWNER]*2)
        self.assertTrue(funds.settings(self.store)['switches']['funds-withdraw'])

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
        self.assertEqual(result['switches'], {rule:False,'funds-refill':True,'funds-withdraw-closed':False})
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
