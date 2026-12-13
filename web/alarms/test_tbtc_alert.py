from contextlib import closing
import tempfile
import unittest
import json
import sqlite3
import io
import time
from pathlib import Path
from decimal import Decimal
from unittest.mock import patch

import tbtc_alert as alerts
from store import Store, Conflict
from server import send_event


class PriceAlertTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        switches = patch.object(alerts.site_tasks, 'ROOT', Path(temp.name) / 'features')
        switches.start()
        self.addCleanup(switches.stop)
        history_patch=patch.object(alerts,'ROUND_HISTORY',Path(temp.name)/'rounds.sqlite')
        history_patch.start()
        self.addCleanup(history_patch.stop)
        self.enterContext(patch.object(alerts,'SNAPSHOT',Path(temp.name)/'quotes.json'))
        self.enterContext(patch.object(alerts,'FILTER_RULES',Path(temp.name)/'quote-pool-rules.json'))
        alerts.SNAPSHOT.write_text(json.dumps({'routePolicy':'prefilter-usdt-usdc-v2','quotes':[{'venueCount':2}]}))
        self.store=Store(temp.name)
        self.addCleanup(self.store.db.close)
        alerts.initialize(self.store)
        for i,profile in enumerate(('alice','bob')):
            self.store.mutate(profile,dict(action='bind',key='synthetic-key-'+profile,label=profile,
                              revision=0,requestId=str(i)*32),{})
            alerts.configure(self.store,profile,dict(target=('1.0026','1.0040')[i],revision=0))

    def wbtc_sample(self,stamp,raw=1003000000000000000,**changes):
        q=dict(at=stamp,venue='Curve',route='curve',leaders=['kyber','curve'],filterRevision=0,
               validUntil=stamp+12,rawOut=str(raw))
        q.update(changes)
        alerts.SNAPSHOT.with_name('wbtc-tbtc.json').write_text(json.dumps(dict(
            currency='WBTC',target='tBTC',size=1,filterRevision=0,time=stamp,
            confirmationPolicy=alerts.DISTINCT_ROUTES,routePolicy=alerts.BEST_POLICIES[-1],confirmed=q)))
        return dict(q,target='1.0029',asset='WBTC')

    def test_wbtc_opt_in_two_paths_page_solo_and_legacy_setting(self):
        old=alerts.state(self.store,'alice')
        self.assertEqual((old['wbtcTarget'],old['wbtcPage'],old['wbtcBark']),(None,False,False))
        with self.assertRaises(ValueError):
            alerts.configure(self.store,'alice',dict(revision=1,target=old['target'],wbtcPage=True))
        new=alerts.configure(self.store,'alice',dict(revision=1,target=old['target'],wbtcTarget='1.0029',wbtcPage=True))
        self.assertEqual(old['target'],new['target'])
        self.assertFalse(new['wbtcBark'])
        self.assertTrue(alerts.configure(self.store,'alice',dict(revision=2,target='1.0027'))['wbtcPage'])
        page=self.wbtc_sample(time.time())
        self.assertFalse(alerts.record_page(self.store,'bob',page)['allowed'])
        self.assertFalse(alerts.record_page(self.store,'alice',dict(page,rawOut='9999999999999999999'))['allowed'])
        self.assertTrue(alerts.record_page(self.store,'alice',page)['allowed'])
        self.assertFalse(alerts.record_page(self.store,'alice',page)['allowed'])
        alerts.tick_prices(self.store)
        history=alerts.history(self.store,'alice',{})
        self.assertEqual(history['total'],1)
        self.assertIn('WBTC',history['items'][0]['body'])

    def test_wbtc_ignores_stale_unconfirmed_or_inconsistent_quotes(self):
        now=time.time()
        for changes in [dict(leaders=['curve','curve']),dict(leaders=['kyber']),dict(leaders=['curve','kyber']),
                        dict(filterRevision=1),dict(validUntil=now-1),dict(rawOut='-1'),dict(route='unknown')]:
            self.wbtc_sample(now,**changes)
            self.assertIsNone(alerts.wbtc_sample(now,(0,0)))
        self.wbtc_sample(now)
        self.assertIsNone(alerts.wbtc_sample(now+13,(0,0)))
        self.assertIsNone(alerts.wbtc_sample(now,(1,now)))
        self.assertIsNone(alerts.wbtc_sample(now,(0,now+1)))

    def test_wbtc_bark_crossing_and_cancellation_do_not_change_cb(self):
        store=self.store
        alerts.configure(store,'alice',dict(revision=1,target='1.0026',wbtcTarget='1.0029',wbtcBark=True))
        base=time.time()
        for i,price in enumerate((10030,10032,10028,10030)):
            self.wbtc_sample(base+i,price*10**14)
            alerts.wbtc_tick(store,base+i,(0,0))
        rows=store.db.execute('SELECT * FROM events').fetchall()
        self.assertEqual([(r['profile'],r['rule_id']) for r in rows],[('alice',alerts.WB_RULE)]*2)
        msg=json.loads(rows[0]['payload'])
        self.assertTrue(alerts.valid_delivery(store,'alice',msg))
        self.assertFalse(alerts.valid_delivery(store,'bob',msg))
        alerts.configure(store,'alice',dict(revision=2,target='1.0026',wbtcBark=False))
        self.assertTrue(alerts.state(store,'alice')['barkEnabled'])
        self.assertFalse(alerts.valid_delivery(store,'alice',msg))
        self.assertEqual(store.db.execute("SELECT COUNT(*) FROM events WHERE status='cancelled'").fetchone()[0],2)

    def test_master_switch_is_personal_preserves_options_and_drops_old_events(self):
        store=self.store
        rules=(alerts.RULE,alerts.MINT_RULE,alerts.LARGE_RULE,alerts.DEPOSIT_RULE,alerts.SALE_RULE)
        old=alerts.configure(store,'alice',dict(target='1.0026',revision=1,saleEnabled=True,
                             mintEnabled=True,depositEnabled=True,largeMintEnabled=False))
        with store.db:
            for profile in ('alice','bob'):
                device=store.db.execute('SELECT * FROM devices WHERE profile=?',(profile,)).fetchone()
                for rule in rules:store.event(profile,rule,{'title':'test'},device,time.time())
        paused=alerts.configure(store,'alice',dict(masterEnabled=False,revision=old['revision']))
        for profile,status in [('alice','cancelled'),('bob','queued')]:
            rows=store.db.execute('SELECT status FROM events WHERE profile=?',(profile,)).fetchall()
            self.assertEqual([r[0] for r in rows],[status]*5)
        with self.assertRaises(Conflict):
            alerts.configure(store,'alice',dict(masterEnabled=True,revision=old['revision']))
        page=dict(at=time.time(),target=old['target'],venue='okx',rawOut='1003000000000000000')
        self.assertFalse(alerts.record_page(store,'alice',page)['allowed'])
        restored=alerts.configure(store,'alice',dict(masterEnabled=True,revision=paused['revision']))
        for key in old.keys()-{'revision','masterSince'}:self.assertEqual(old[key],restored[key])
        self.assertFalse(alerts.record_page(store,'alice',dict(page,at=restored['masterSince']-1))['allowed'])
        self.assertTrue(alerts.record_page(store,'alice',dict(page,at=time.time()))['allowed'])
        row=store.db.execute("SELECT * FROM tbtc_price_alerts WHERE profile='alice'").fetchone()
        for col in ('sale_since','deposit_since','mint_since','round_cursor'):
            self.assertEqual(row[col],restored['masterSince'])
        self.assertIsNone(row['large_mint_since'])

    def test_sale_webhook_and_poll_deduplicate_both_aave_sales(self):
        with patch('time.time',return_value=100):
            alerts.configure(self.store,'alice',dict(target=None,revision=1,saleEnabled=True))
        def row(tx,stamp,amount):
            return dict(tx=tx,address='seller',time=stamp,soldRaw=str(amount),source='aave')
        rows={(r['tx'],r['address']):r for r in (row('one',101,10*10**18),row('two',102,9995*10**15),
              row('equal',103,5*10**18),row('small',104,1),row('old',99,11*10**18))}
        with patch.object(alerts,'sale_data',return_value=rows),self.store.db:
            alerts.enqueue_sales(self.store,time.time())
            alerts.enqueue_sales(self.store,time.time())
            sent=set()
            for _ in range(2):
                event=self.store.claim()
                self.assertEqual(event['rule_id'],alerts.SALE_RULE)
                sent.add(json.loads(event['payload'])['tx'])
                self.assertTrue(self.store.begin_send(event))
            self.assertEqual(sent,{'one','two'})
            self.assertIsNone(self.store.claim())

    def test_sale_history_records_late_webhook_and_separate_device_receipts(self):
        self.store.mutate('alice',dict(action='bind',key='synthetic-key-tablet',label='tablet',
                          revision=1,requestId='a'*32),{})
        with patch('time.time',return_value=100):
            alerts.configure(self.store,'alice',dict(target=None,revision=1,saleEnabled=True))
        batch='d'*32
        row=dict(tx='tx',address='seller',time=101,soldRaw=str(9995*10**15),source='aave',
                 scannedAt=105,scanBatch=batch)
        with patch.object(alerts,'sale_data',return_value={('tx','seller'):row}),patch('time.time',return_value=110):
            with self.store.db:
                alerts.enqueue_sales(self.store,106)
                alerts.enqueue_sales(self.store,107,batch)
                alerts.enqueue_sales(self.store,108,batch)
            with patch('server.build_opener') as opener:
                opener.return_value.open.side_effect=[io.BytesIO(b'{"code":200}'),TimeoutError()]
                for _ in range(2):
                    send_event(self.store,self.store.claim())
                self.assertIsNone(self.store.claim())
            item,=alerts.history(self.store,'alice',{})['items']
            sale=item['sale']
            self.assertEqual((sale['trigger'],sale['scannedAt'],sale['webhookAt'],sale['amount']),('poll',105,107,'9.995'))
            self.assertEqual({d['label'] for d in sale['devices']},{'alice','tablet'})
            self.assertCountEqual(item['statuses'],['accepted','unknown'])
            for d in sale['devices']:
                attempt,=d['attempts']
                self.assertEqual((attempt['sentAt'],attempt['finishedAt'],attempt['status']),(110,110,d['status']))
            self.assertFalse(alerts.history(self.store,'bob',{})['items'])

    def test_sale_threshold_is_personal_strict_and_applies_to_new_sales(self):
        self.assertEqual(alerts.state(self.store,'alice')['saleThreshold'],'5')
        with patch('time.time',return_value=100):
            for profile,limit in [('alice','2.5'),('bob','10')]:
                alerts.configure(self.store,profile,dict(revision=1,target=None,saleEnabled=True,saleThreshold=limit))
        rows={}
        for tx,raw,stamp in [('before',8*10**18,99),('equal',25*10**17,101),('above',25*10**17+1,102)]:
            rows[tx,'seller']=dict(tx=tx,address='seller',time=stamp,soldRaw=str(raw))
        with patch.object(alerts,'sale_data',return_value=rows),self.store.db:
            alerts.enqueue_sales(self.store,time.time())
            event=self.store.claim()
            self.assertEqual((event['profile'],json.loads(event['payload'])['tx']),('alice','above'))
            self.assertTrue(self.store.begin_send(event))
            self.assertIsNone(self.store.claim())
        with self.assertRaises(ValueError):
            alerts.configure(self.store,'alice',dict(target=None,revision=2,saleThreshold='0'))
        self.assertEqual(alerts.configure(self.store,'alice',dict(target=None,revision=2))['saleThreshold'],'2.5')

    def test_mint_gap_is_personal_and_decided_on_missing_units(self):
        a=alerts.configure(self.store,'alice',dict(target='1.0026',revision=1,mintThreshold='0.00000001',mintEnabled=True))
        self.assertEqual(a['mintThreshold'],'0.00000001')
        self.assertEqual(alerts.state(self.store,'bob')['mintThreshold'],'10')
        legacy=alerts.configure(self.store,'alice',dict(target='1.0030',revision=a['revision']))
        self.assertEqual(legacy['mintThreshold'],a['mintThreshold'])
        for invalid in ('-1','0','1e3','0.000000001'):
            with self.assertRaises(ValueError):
                alerts.configure(self.store,'alice',dict(target=legacy['target'],revision=legacy['revision'],mintThreshold=invalid))
        record=dict(raw=str(12*10**18),unbackedRaw=str(10**18))
        self.assertFalse(alerts.meets_mint_threshold(record,18,'10'))
        self.assertTrue(alerts.meets_mint_threshold(record,18,'1'))

    def test_backed_mints_are_strictly_per_tx_and_independent_of_shortfall(self):
        config=alerts.configure(self.store,'alice',dict(target=None,revision=1,largeMintEnabled=True))
        self.assertFalse(config['mintEnabled'])
        self.assertEqual(config['largeMintThreshold'],'30')
        with tempfile.TemporaryDirectory() as tmp,patch.object(alerts,'SUPPLY',Path(tmp)/'supply.json'):
            now=int(time.time())+1
            def record(tx,raw,kind='matched'):
                return dict(tx=tx,raw=str(raw),reason='test',time=now,kind=kind)
            rows=[record('a',16*10**8),record('b',16*10**8),record('equal',30*10**8),
                  record('over',30*10**8+1),record('pending',100*10**8,'pending'),
                  record('review',100*10**8,'review')]
            alerts.SUPPLY.write_text(json.dumps(dict(time=now,chains=[dict(name='Sui',stamp=now,ok=True,decimals=8,history=rows)])))
            with patch('time.time',return_value=now+0.5):
                alerts.tick(self.store);alerts.tick(self.store)
                e=self.store.claim()
                self.assertEqual(e['rule_id'],alerts.LARGE_RULE)
                self.assertEqual(json.loads(e['payload'])['tx'],'over')
                self.assertEqual(len(self.store.view('alice')['events']),1)
                self.assertFalse(self.store.view('bob')['events'])
                alerts.configure(self.store,'alice',dict(target=None,revision=config['revision'],largeMintEnabled=False))
                self.assertFalse(self.store.begin_send(e))

    def update_price(self,stamp,value):
        # Feed separate simulated polls even when Windows returns the same wall time twice.
        last=self.store.db.execute('SELECT max(round_cursor) FROM tbtc_price_alerts').fetchone()[0]
        if last is not None and time.time()<=last:
            time.sleep(.002)
        with patch.object(alerts,'sample',return_value=(Decimal(value),'test',int(stamp),'second')):
            alerts.tick(self.store)

    def test_personal_history_groups_devices_and_retried_page_reports(self):
        now=time.time()
        page=dict(at=now,venue='venue',rawOut=str(10030*10**14),target='1.0026')
        for _ in range(2):alerts.record_page(self.store,'alice',page)
        with self.store.db:
            for _ in range(2):
                self.store.event('alice',alerts.MINT_RULE,dict(title='异常铸币',body='10 tBTC',tx='a'),None,now-1)
            for profile,rule in [('bob',alerts.RULE),('alice','unrelated')]:
                self.store.event(profile,rule,dict(title='其他记录',body='其他'),None,now-1)
            for i in range(6):
                self.store.event('alice',alerts.DEPOSIT_RULE,dict(title=str(i),body='BTC',outpoint=str(i)),None,now-2)
        first=alerts.history(self.store,'alice',{})
        self.assertEqual(first['total'],8)
        self.assertEqual(len(first['items']),6)
        self.assertEqual(first['items'][0]['kind'],'page')
        self.assertEqual(first['items'][1]['statuses'],['no_device','no_device'])
        second=alerts.history(self.store,'alice',dict(page=['2'],before=[first['before']]))
        self.assertEqual(len(second['items']),2)
        self.assertTrue({r['title'] for r in first['items']}.isdisjoint(r['title'] for r in second['items']))
        self.assertEqual(alerts.history(self.store,'bob',{})['total'],1)

    def test_early_bitcoin_deposit_push(self):
        with tempfile.TemporaryDirectory() as d,patch.object(alerts,'DEPOSITS',Path(d)/'deposits.json'):
            cfg=alerts.configure(self.store,'alice',dict(target=None,revision=1,depositEnabled=True))
            t=time.time()
            base=dict(txid='a'*64,vout=0,depositor='recipient',status='mempool',sats=3000000001,
                      revealedAt=t-500,verifiedAt=t)
            def write(*rows):
                alerts.DEPOSITS.write_text(json.dumps(dict(time=int(t),deposits=rows)))
                alerts.read_deposits.cache_clear()
            write(dict(base,sats=3000000000),dict(base,vout=1,status='unverified'),dict(base,vout=2,verifiedAt=t-10),
                  dict(base,vout=3,sats=1600000000),dict(base,vout=4,sats=1600000000))
            alerts.tick(self.store)
            self.assertIsNone(self.store.claim())
            write(base)
            alerts.tick(self.store)
            event=self.store.claim()
            self.assertEqual(event['rule_id'],alerts.DEPOSIT_RULE)
            self.assertIn('30.00000001 BTC',json.loads(event['payload'])['title'])
            self.assertTrue(self.store.begin_send(event))
            self.store.finish(event,'accepted')
            write(dict(base,status='confirmed'))
            alerts.tick(self.store)
            self.assertIsNone(self.store.claim())
            self.assertFalse(self.store.view('bob')['events'])
            write(dict(base,vout=5,status='confirmed'))
            alerts.tick(self.store)
            event=self.store.claim()
            alerts.configure(self.store,'alice',dict(target=None,revision=cfg['revision'],depositThreshold='40'))
            self.assertFalse(self.store.begin_send(event))

    def test_uses_second_rank_until_both_supporting_quotes_expire(self):
        row=dict(currency="cbBTC",size=1,reverse=False,at=99,rawOut=str(2*10**18),route="best")
        with tempfile.TemporaryDirectory() as d,patch.object(alerts,"SNAPSHOT",Path(d)/"q"):
            def write():alerts.SNAPSHOT.write_text(json.dumps(dict(time=99,quotes=[row])))
            write()
            self.assertIsNone(alerts.sample(100))
            row["second"]=dict(rawOut="1002600000000000000",at=98,validUntil=102,venue="1inch")
            write()
            self.assertEqual(alerts.sample(100),(Decimal("1.0026"),"1inch",98,"second"))
            self.assertIsNone(alerts.sample(102))

    def test_personal_target_and_recovery(self):
        self.update_price('1','1.0026')
        self.assertEqual(len(self.store.view('alice')['events']),1)
        for stamp in ('1','2','3'):
            self.update_price(stamp,'1.0026')
        events=self.store.view('alice')['events']
        self.assertEqual(len(events),1)
        self.assertFalse(self.store.view('bob')['events'])
        event=self.store.claim()
        with patch.object(alerts,'sample',return_value=('4',Decimal('1.0026'))):
            self.assertTrue(self.store.begin_send(event))
        self.store.finish(event,'accepted')
        self.update_price('4','1.00259999999')
        self.update_price('5','1.003')
        self.update_price('6','1.003')
        self.assertEqual(len(self.store.view('alice')['events']),2)
        with self.assertRaises(Conflict):
            alerts.configure(self.store,'alice',dict(target=None,revision=0))
        alerts.configure(self.store,'alice',dict(target=None,revision=1))
        self.assertIsNone(self.store.claim())
        self.assertEqual(alerts.state(self.store,'bob')['target'],'1.0040')

    def test_single_hit_survives_gap_and_dip_before_delivery(self):
        with patch.object(alerts,'sample',return_value=None):
            alerts.tick(self.store)
        self.assertIsNone(self.store.claim())
        self.update_price('1','1.0027')
        event=self.store.claim()
        with patch.object(alerts,'sample',return_value=None):
            alerts.tick(self.store)
        self.update_price('2','1.0027')
        self.assertIsNone(self.store.claim())
        self.update_price('3','1.0024')
        self.assertTrue(self.store.begin_send(event))
        self.update_price('4','1.0026')
        self.assertIsNotNone(self.store.claim())

    def test_quote_gap_passive_once_recovers_and_exports_only_active_targets(self):
        folder=alerts.ROUND_HISTORY.parent
        monitor=alerts.QuoteMonitor(folder/'targets.json')
        t=time.time()
        with closing(sqlite3.connect(alerts.ROUND_HISTORY)) as db, db:
            db.execute("CREATE TABLE quote_rounds(captured REAL, venues INTEGER, second_raw TEXT)")
        def check(at):
            with patch('time.time',return_value=t+at):
                monitor.tick(self.store)
        def notices():
            return self.store.db.execute("SELECT * FROM events WHERE profile='alice' AND rule_id=?",(alerts.RULE,)).fetchall()
        check(0)
        self.assertCountEqual(json.loads((folder/'targets.json').read_text()),["1002600000000000000","1004000000000000000"])
        check(59.9)
        self.assertFalse(notices())
        check(60)
        check(89)
        self.assertEqual(len(notices()),1)
        with patch('time.time',return_value=t+90),patch('server.build_opener') as opener:
            opener.return_value.open.side_effect=lambda req,timeout:io.BytesIO(b'{"code":200}')
            send_event(self.store,self.store.claim())
            body=json.loads(opener.return_value.open.call_args.args[0].data)
            self.assertEqual(body['level'],'passive')
            self.assertFalse({'sound','call','volume'} & body.keys())
        with closing(sqlite3.connect(alerts.ROUND_HISTORY)) as db, db:
            db.execute("INSERT INTO quote_rounds VALUES(?,2,'1000')",(t+92,))
        check(92)
        self.assertFalse(alerts.valid_delivery(self.store,'alice',json.loads(notices()[0]['payload'])))
        check(151)
        self.assertEqual(len(notices()),1)
        check(152.1)
        self.assertEqual(len(notices()),2)
        alerts.configure(self.store,'bob',dict(masterEnabled=False,revision=1))
        check(154)
        self.assertEqual(json.loads((folder/'targets.json').read_text()),["1002600000000000000"])

    def test_replay_crossing_gap_and_dip_with_atomic_cursor(self):
        with closing(sqlite3.connect(alerts.ROUND_HISTORY)) as db, db:
            db.execute("CREATE TABLE quote_rounds(captured REAL, second_raw TEXT, venue TEXT, quoted_at REAL,venues INTEGER DEFAULT 2,best_raw TEXT)")
            now=time.time()
            for delay,value in [(-10,'1.010'),(1,'1.006'),(2,None),(3,'1.006'),(4,'1.001')]:
                raw=str(int(Decimal(value)*10**18)) if value else None
                db.execute("INSERT INTO quote_rounds(captured,second_raw,venue,quoted_at) VALUES(?,?,?,?)",(now+delay,raw,'OKX',now+delay))
        with patch('time.time',return_value=now+12):
            with patch.object(self.store,'event',side_effect=RuntimeError('interrupted')):
                with self.assertRaises(RuntimeError):alerts.tick_prices(self.store)
            alerts.tick_prices(self.store)
            alerts.tick_prices(self.store)
            for profile in ('alice','bob'):
                records=self.store.db.execute("SELECT payload FROM events WHERE rule_id=? AND profile=?",
                                              (alerts.RULE,profile)).fetchall()
                self.assertEqual(len(records),1)
                self.assertEqual(json.loads(records[0][0])['quoteAt'],now+1)
            self.assertTrue(self.store.begin_send(self.store.claim()))
            alerts.configure(self.store,'alice',dict(target='1.008',revision=1))
        with closing(sqlite3.connect(alerts.ROUND_HISTORY)) as db, db:
            for delay in (11,13):
                db.execute("INSERT INTO quote_rounds(captured,second_raw,venue,quoted_at) VALUES(?,?,?,?)",(now+delay,str(1009*10**15),'0x',now+delay))
        with patch('time.time',return_value=now+14):
            alerts.tick_prices(self.store)
        latest=self.store.db.execute("SELECT payload FROM events WHERE profile='alice' ORDER BY at DESC LIMIT 1").fetchone()
        self.assertEqual(json.loads(latest[0])['quoteAt'],now+13)

    def test_verified_best_one_venue_history_health_and_page_receipt(self):
        stamp=time.time()
        raw='1003000000000000000'
        verified=dict(rawOut=raw,at=stamp,validUntil=stamp+12,venue='Uniswap V3 via WBTC')
        row=dict(currency='cbBTC',size=1,reverse=False,venueCount=1,alertSample=True,
                 confirmed=verified,second=dict(verified,rawOut='1100000000000000000'))
        book=dict(time=stamp,routePolicy=alerts.BEST_POLICIES[0],quotes=[row])
        alerts.SNAPSHOT.write_text(json.dumps(book))
        self.assertEqual(alerts.sample(stamp+1),(Decimal('1.003'),verified['venue'],stamp,'best_verified'))
        row['alertSample']=False
        self.assertIsNone(alerts.sample(stamp+1,book))
        row['alertSample']=True
        self.assertIsNone(alerts.sample(stamp+12,book))
        row['confirmed']=None
        self.assertIsNone(alerts.sample(stamp+1,book))
        page=dict(venue=verified['venue'],at=stamp,rawOut=raw,target='1.0026',quoteMode='best_verified')
        monitor=alerts.QuoteMonitor(alerts.SNAPSHOT.parent/'targets.json')
        with closing(sqlite3.connect(alerts.ROUND_HISTORY)) as db, db:
            db.execute('CREATE TABLE quote_selection(captured REAL PRIMARY KEY,raw TEXT,venue TEXT,quoted_at REAL,mode TEXT)')
            db.execute('CREATE TABLE quote_rounds(captured REAL,venues INTEGER,best_raw TEXT,second_raw TEXT,venue TEXT,quoted_at REAL)')
            db.execute('INSERT INTO quote_selection VALUES(?,?,?,?,?)',(stamp+1,raw,verified['venue'],stamp,'best_verified'))
            db.execute('INSERT INTO quote_rounds VALUES(?,1,?,NULL,?,?)',(stamp+1,raw,verified['venue'],stamp))
            db.execute("INSERT INTO quote_selection VALUES(?,NULL,NULL,NULL,NULL)",(stamp+2,))
            db.execute('INSERT INTO quote_rounds VALUES(?,2,?,?,?,?)',(stamp+2,raw,raw,verified['venue'],stamp+2))
            self.assertEqual(alerts.latest_confirmed_round(db,stamp,stamp+10),stamp+1)
        with patch('time.time',return_value=stamp+3):
            monitor.tick(self.store); alerts.tick_prices(self.store); alerts.tick_prices(self.store)
            self.assertFalse(alerts.record_page(self.store,'alice',dict(page,rawOut=str(int(raw)+1)))['allowed'])
            self.assertTrue(alerts.record_page(self.store,'alice',page)['allowed'])
            del page['quoteMode']
            self.assertFalse(alerts.record_page(self.store,'alice',page)['allowed'])
            items=alerts.history(self.store,'alice',{})['items']
            self.assertEqual(len(items),2)
            self.assertTrue(all('两条路线报价' in item['title'] for item in items))
        with patch('time.time',return_value=stamp+13):
            self.assertFalse(alerts.record_page(self.store,'alice',page)['allowed'])

    def test_best_snapshot_with_nonqualifying_public_quote_has_no_page_or_bark_receipt(self):
        now=time.time()
        row=dict(currency='cbBTC',size=1,reverse=False,venueCount=1,alertSample=True,confirmed=None,
                 second=dict(venue='Curve',at=now,rawOut='1004000000000000000',validUntil=now+12))
        alerts.SNAPSHOT.write_text(json.dumps(dict(time=now,routePolicy=alerts.BEST_POLICIES[1],quotes=[row])))
        alerts.tick_prices(self.store)
        self.assertIsNone(self.store.claim())
        page=dict(at=now,rawOut=row['second']['rawOut'],target='1.0026',venue='Curve')
        self.assertFalse(alerts.record_page(self.store,'alice',page)['allowed'])
        row['confirmed']=dict(row['second'],rawOut='1003000000000000000')
        alerts.SNAPSHOT.write_text(json.dumps(dict(time=now,routePolicy=alerts.BEST_POLICIES[1],quotes=[row])))
        self.assertFalse(alerts.record_page(self.store,'alice',page)['allowed'])
        correct=dict(page,rawOut=row['confirmed']['rawOut'],quoteMode='best_verified')
        self.assertFalse(alerts.record_page(self.store,'alice',dict(correct,quoteMode='second'))['allowed'])
        self.assertTrue(alerts.record_page(self.store,'alice',correct)['allowed'])
        for policy in alerts.BEST_POLICIES:
            for override in ({'alertSample':False},{'alertSample':None},{'confirmed':None},{'venueCount':0}):
                book=dict(time=now,routePolicy=policy,quotes=[dict(row,**override)])
                alerts.SNAPSHOT.write_text(json.dumps(book))
                self.assertIsNone(alerts.sample(now))
                self.assertFalse(alerts.record_page(self.store,'alice',correct)['allowed'])
        alerts.SNAPSHOT.write_text(json.dumps(dict(time=now,routePolicy='unknown-future-policy',quotes=[row])))
        self.assertIsNone(alerts.sample(now))
        self.assertFalse(alerts.record_page(self.store,'alice',page)['allowed'])
        alerts.SNAPSHOT.unlink()
        self.assertFalse(alerts.record_page(self.store,'alice',page)['allowed'])

    def test_dual_route_snapshot_uses_two_markets_and_the_lower_amount(self):
        now=time.time()
        low=dict(venue='Curve',at=now,rawOut='1003000000000000000')
        high=dict(venue='KyberSwap',at=now-.1,rawOut='1004000000000000000')
        confirmed=dict(low,at=high['at'],route='curve',validUntil=high['at']+12)
        row=dict(currency='cbBTC',size=1,reverse=False,alertSample=True,venueCount=2,
                 leaders=['kyber','curve'],curve=low,kyber=high,confirmed=confirmed)
        book=dict(time=now,routePolicy=alerts.BEST_POLICIES[-1],confirmationPolicy=alerts.DISTINCT_ROUTES,quotes=[row])
        expected=(Decimal('1.003'),'Curve',high['at'],alerts.BEST_MODE)
        self.assertEqual(alerts.sample(now,book),expected)
        for change in (dict(venueCount=1),dict(leaders=['curve','curve']),dict(leaders=['kyber','wbtc_check']),
                       dict(leaders=['curve','kyber']),dict(kyber=dict(high,venue='Curve')),
                       dict(confirmed=dict(confirmed,rawOut=high['rawOut'])),dict(confirmed=dict(confirmed,at=now))):
            with self.subTest(override=change):
                self.assertIsNone(alerts.sample(now,dict(book,quotes=[dict(row,**change)])))
        self.assertIsNone(alerts.sample(now,dict(book,confirmationPolicy='unknown')))

    def test_usd_and_weth_policy_has_same_confirmed_receipt_as_previous_policies(self):
        now=time.time()
        quote=dict(rawOut='1003000000000000001',venue='Curve',at=now,validUntil=now+12)
        row=dict(currency='cbBTC',size=1,reverse=False,venueCount=1,alertSample=True,confirmed=quote)
        receipt=dict(rawOut=quote['rawOut'],venue=quote['venue'],at=now,quoteMode='best_verified')
        expected=(Decimal('1.003000000000000001'),'Curve',now,'best_verified')
        for policy in ('prefilter-usdt-usdc-wbtc-best-v4','prefilter-usd-symbol-multihop-v5',
                       'prefilter-usd-weth-multihop-v6'):
            with self.subTest(policy=policy):
                book=dict(time=now,routePolicy=policy,quotes=[row])
                alerts.SNAPSHOT.write_text(json.dumps(book))
                self.assertEqual(alerts.sample(now),expected)
                self.assertEqual(alerts.page_quote_mode(receipt,now),'best_verified')
                self.assertIsNone(alerts.page_quote_mode(dict(receipt,quoteMode=None),now))
                self.assertIsNone(alerts.page_quote_mode(dict(receipt,rawOut='1003000000000000000'),now))

    def test_filter_update_invalidates_sql_snapshot_page_and_queued_bark(self):
        stamp=time.time()
        raw='1003000000000000000'
        confirmed=dict(rawOut=raw,at=stamp+2,validUntil=stamp+14,venue='Curve',filterRevision=1)
        row=dict(currency='cbBTC',size=1,reverse=False,alertSample=True,venueCount=1,confirmed=confirmed,filterRevision=1)
        book=dict(time=stamp+3,routePolicy=alerts.BEST_POLICIES[-1],quotes=[row],filterRevision=1)
        alerts.SNAPSHOT.write_text(json.dumps(book))
        page=dict(at=stamp+2,rawOut=raw,venue='Curve',quoteMode='best_verified',filterRevision=1)
        alerts.FILTER_RULES.write_text(json.dumps(dict(revision=1,changedAt=stamp,blockUsd=True,tokens=[])))
        self.assertIsNotNone(alerts.sample(stamp+4))
        self.assertIsNone(alerts.sample(stamp+4,dict(book,filterRevision=0)))
        self.assertIsNone(alerts.sample(stamp+4,dict(book,quotes=[dict(row,confirmed=dict(confirmed,at=stamp-1))])))
        self.assertIsNone(alerts.sample(stamp+4,dict(book,quotes=[dict(row,confirmed=dict(confirmed,filterRevision=0))])))
        with closing(sqlite3.connect(alerts.ROUND_HISTORY)) as db,db:
            db.execute('CREATE TABLE quote_selection(captured REAL,raw TEXT,venue TEXT,quoted_at REAL,mode TEXT,filter_revision INTEGER)')
            db.execute('CREATE TABLE quote_rounds(captured REAL,venues INTEGER,best_raw TEXT,second_raw TEXT,venue TEXT,quoted_at REAL)')
            for offset,revision,quoted in [(1,0,1),(2,None,2),(3,1,-1),(4,2,2)]:
                db.execute('INSERT INTO quote_selection VALUES(?,?,?,?,?,?)',(stamp+offset,raw,'Curve',stamp+quoted,'best_verified',revision))
            db.execute('INSERT INTO quote_rounds VALUES(?,?,?,?,?,?)',(stamp+5,2,raw,raw,'legacy',stamp+5))
            db.commit()
            self.assertFalse(alerts.price_rounds(db,stamp-10,stamp+6,(1,stamp)))
            self.assertIsNone(alerts.page_quote_mode(page,stamp+6))
            db.execute('INSERT INTO quote_selection VALUES(?,?,?,?,?,?)',(stamp+6,raw,'Curve',stamp+2,'best_verified',1))
            db.commit()
            self.assertEqual(alerts.latest_confirmed_round(db,stamp-10,stamp+7,(1,stamp)),stamp+6)
            self.assertEqual(alerts.page_quote_mode(page,stamp+7),'best_verified')
            self.assertIsNone(alerts.page_quote_mode(dict(page,filterRevision=0),stamp+7))
        with patch('time.time',return_value=stamp+7):
            alerts.tick_prices(self.store)
            event=self.store.claim()
            payload=json.loads(event['payload'])
            self.assertEqual(payload['filterRevision'],1)
            self.assertTrue(alerts.valid_delivery(self.store,event['profile'],payload))
            self.assertFalse(alerts.valid_delivery(self.store,event['profile'],dict(payload,filterRevision=0)))
            alerts.FILTER_RULES.write_text(json.dumps(dict(revision=2,changedAt=stamp+7,blockUsd=False,tokens=[])))
            self.assertFalse(self.store.begin_send(event))
            self.assertIsNone(alerts.sample(stamp+7))
        alerts.FILTER_RULES.write_text('invalid')
        self.assertIsNone(alerts.filter_version())
        self.assertIsNone(alerts.sample(stamp+7))
        self.assertIsNone(alerts.page_quote_mode(page,stamp+7))
        self.assertFalse(alerts.valid_delivery(self.store,'alice',payload))

    def test_channels_preserve_target_and_cancel_only_bark(self):
        def update(page,bark):
            return alerts.configure(self.store,'alice',dict(target='1.0026',pageEnabled=page,
              barkEnabled=bark,revision=alerts.state(self.store,'alice')['revision']))
        self.update_price('1','1.0026')
        update(False,True)
        self.update_price('2','1.0026')
        event=self.store.claim()
        self.assertEqual(event['profile'],'alice')
        result=update(False,False)
        self.assertEqual(result['target'],'1.0026')
        with patch.object(alerts,'sample',return_value=('3',Decimal('1.0026'))):
            self.assertFalse(self.store.begin_send(event))
        update(True,False)
        self.update_price('4','1.0026')
        self.update_price('5','1.0026')
        self.assertIsNone(self.store.claim())
        self.assertTrue(alerts.state(self.store,'bob')['barkEnabled'])

    def test_upgrade_preserves_rule_and_restarts_confirmation_on_new_rank(self):
        with self.store.db:
            self.store.db.execute('DROP TABLE tbtc_price_alerts')
            self.store.db.execute('CREATE TABLE tbtc_price_alerts(profile TEXT PRIMARY KEY,target TEXT,revision INTEGER,last_sample TEXT,hits INTEGER DEFAULT 0,fired INTEGER DEFAULT 0)')
            self.store.db.execute("INSERT INTO tbtc_price_alerts VALUES('alice','1.0035',12,'kyber:123',2,1)")
        alerts.initialize(self.store)
        alerts.initialize(self.store)
        result=alerts.state(self.store,'alice')
        self.assertEqual((result['target'],result['revision'],result['pageEnabled'],result['barkEnabled']),('1.0035',12,True,True))
        self.assertEqual(self.store.db.execute('SELECT fired FROM tbtc_price_alerts').fetchone()[0],0)

    def test_mint_push_opt_in_is_independent_and_deduplicated(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(alerts,'SUPPLY',Path(directory)/'supply.json'):
            cfg=alerts.configure(self.store,'alice',dict(target=None,pageEnabled=False,barkEnabled=False,mintEnabled=True,revision=1))
            self.assertTrue(cfg['mintEnabled'])
            ts=time.time()
            record=dict(kind='review',time=int(ts)-60,flaggedAt=ts,tx='tx1',raw='1000300001',reason='归集不符')
            def write(rows,ok=True):
                alerts.SUPPLY.write_text(json.dumps(dict(time=int(ts),chains=[dict(name='Sui',ok=ok,stamp=int(ts),decimals=8,history=rows)])))
                alerts.read_mints.cache_clear()
            write([dict(record,tx='old',flaggedAt=ts-600),dict(record,tx='pending',kind='pending'),
                   dict(record,tx=None),dict(record,tx='matched',kind='matched'),record])
            alerts.tick(self.store);alerts.tick(self.store)
            self.assertFalse(self.store.view('bob')['events'])
            self.assertEqual(len(self.store.view('alice')['events']),1)
            event=self.store.claim()
            self.assertIn('10.00300001 tBTC',json.loads(event['payload'])['body'])
            self.assertEqual(event['rule_id'],'tbtc-mint')
            self.assertTrue(self.store.begin_send(event))
            self.store.finish(event,'accepted')
            # Older price-setting clients omit the new field.
            alerts.configure(self.store,'alice',dict(target='1.0020',revision=cfg['revision']))
            self.assertTrue(alerts.state(self.store,'alice')['mintEnabled'])
            write([dict(record,tx='tx2')]);alerts.tick(self.store);event=self.store.claim()
            write([]);self.assertFalse(self.store.begin_send(event))
            write([dict(record,tx='tx3')]);alerts.tick(self.store);event=self.store.claim()
            alerts.configure(self.store,'alice',dict(target='1.0020',mintEnabled=False,revision=3))
            self.assertFalse(self.store.begin_send(event))
            alerts.initialize(self.store)
            cfg=alerts.configure(self.store,'alice',dict(target='1.0020',mintEnabled=True,revision=4))
            write([dict(record,flaggedAt=time.time())]);alerts.tick(self.store)
            self.assertIsNone(self.store.claim())
