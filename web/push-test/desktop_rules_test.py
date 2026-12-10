import copy,json,tempfile,time,unittest
from pathlib import Path
from datetime import datetime,timezone,timedelta
from unittest.mock import patch
from desktop_rules import DesktopRules
from advanced_rules import OISnapshot
from oi_source_cache import OISourceCache

class DesktopRulesTest(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name);self.feed=self.root/'feed.json';self.cards=self.root/'cards.json'
  self.message=dict(id='a'*64,senderType='bot',title='BTC | FF | R2 +1.13%',body='买 BINANCE 永续 → 卖 GATE 永续',sentAt=datetime.now(timezone.utc).isoformat())
  self.feed.write_text(json.dumps(dict(messages=[self.message])))
  self.cards.write_text(json.dumps(dict(snapshot=dict(complete=True,active=[dict(id='one',pair='pair-one',asset='BTC',strategy='FF',validUntil=(datetime.now(timezone.utc)+timedelta(minutes=2)).isoformat(),v2Residual=dict(level=2,bps=113),details=dict(legs=[dict(exchange='binance'),dict(exchange='gate')]))]))))
  self.app=DesktopRules(self.root,self.feed,self.cards)
  sources=OISourceCache();self.addCleanup(sources.close);self.app.oi=OISnapshot(source_cache=sources)
  self.app.oi._read=lambda ex,n:(ex,{ex+':BTCUSDT':dict(value=1e6,time=n*1000,basis='double-v1')})
 def tearDown(self):self.tmp.cleanup()
 def configure(self,channel='desktop',action='hide',change=None):
  state=self.app.status();s=state[channel]['rules'][action] if channel=='desktop' else state[channel]['settings'];change(s)
  return self.app.configure(dict(revision=state['revision'],channel=channel,settings=s,action=action))
 def test_defaults_do_not_change_delivery_or_write_settings(self):
  d=self.app.evaluate();self.assertEqual(d['messages'],{});self.assertEqual(d['cards'],{});self.assertFalse(self.app.path.exists())
 def test_retained_stock_rules_and_history_use_the_bound_source(self):
  group='c'*64
  stock=dict(self.message,id='b'*64,groupId=group)
  wrong=dict(stock,id='d'*64,groupId='f'*64)
  feed=dict(messages=[self.message],usStockGroupId=group,usStockMessages=[stock,wrong],pinned=self.message)
  self.feed.write_text(json.dumps(feed))
  self.configure(action='mute',change=lambda s:s['excluded_coins'].append('BTC'))
  expected={self.message['id'],stock['id']}
  self.assertEqual(set(self.app.web_messages()['decisions']),expected)
  self.assertEqual(self.app.web_messages()['decisions'][stock['id']]['action'],'mute')
  self.assertEqual(set(self.app.evaluate()['messages']),expected)
  history=self.app.status()['history']
  self.assertEqual(len([r for r in history if r.get('groupId')==group]),1)
 def test_new_profile_evaluates_shared_retained_history_and_active_pair_wins(self):
  now=time.time();card=json.loads(self.cards.read_text())['snapshot']['active'][0]
  self.cards.write_text(json.dumps(dict(snapshot=dict(complete=True,active=[],retained=[dict(card=card,expiredAt=datetime.fromtimestamp(now-5,timezone.utc).isoformat())]))))
  self.configure('cards',change=lambda s:s['excluded_coins'].append('BTC'))
  self.assertEqual(self.app.web_cards()['decisions']['pair-one'],'hide')
  self.assertEqual(self.app.evaluate()['cards'],{'pair-one':'hide'})
  self.assertAlmostEqual(self.app.card_cache['pair-one']['missing'],now-5,places=3)
  state=json.loads(self.cards.read_text());state['snapshot']['active']=[card];self.cards.write_text(json.dumps(state))
  self.app.evaluate();self.assertIsNone(self.app.card_cache['pair-one']['missing'])
 def test_web_cards_only_uses_card_rules_without_desktop_heartbeat(self):
  self.configure(action='mute',change=lambda s:s['excluded_coins'].append('BTC'))
  self.assertEqual(self.app.web_cards()['decisions'],{'pair-one':'allow'})
  self.assertEqual(self.app.last_seen,0);self.assertEqual(self.app.status()['history'],[])
  self.configure('cards',change=lambda s:s['excluded_coins'].append('BTC'))
  self.assertEqual(self.app.web_cards()['decisions'],{'pair-one':'hide'})
  self.assertFalse(self.app.status()['connected']);self.assertEqual([h['channel'] for h in self.app.status()['history']],['cards'])
  self.app.web_cards();self.app.evaluate()
  self.assertEqual(len([h for h in self.app.status()['history'] if h['channel']=='cards']),1)
 def test_ss_cards_follow_existing_rules_when_active_and_retained(self):
  snapshot=json.loads(self.cards.read_text())['snapshot'];card=snapshot['active'][0]
  card.update(strategy='SS',v2Residual=dict(level=2,bps=None))
  for leg in card['details']['legs']:leg.update(spot=True,symbol='BTCUSDT')
  self.cards.write_text(json.dumps(dict(snapshot=snapshot)))
  def decision():return self.app.web_cards()['decisions']['pair-one']
  self.assertEqual(decision(),'allow')
  self.configure('cards',change=lambda s:s.update(excluded_coins=['BTC']))
  self.assertEqual(decision(),'hide')
  self.assertEqual(self.app.evaluate()['cards'],{'pair-one':'hide'})
  snapshot.update(active=[],retained=[dict(card=card,expiredAt=datetime.now(timezone.utc).isoformat())])
  self.cards.write_text(json.dumps(dict(snapshot=snapshot)))
  self.configure('cards',change=lambda s:s.update(excluded_coins=[],excluded_exchanges=['GATE']))
  self.assertEqual(decision(),'hide')
  self.configure('cards',change=lambda s:s.update(excluded_exchanges=[],excluded_ranks=['R2']))
  self.assertEqual(decision(),'hide')
  def spot_leg(s):
   s.update(excluded_ranks=[],min_percent=3,excluded_modes=['FF'])
   s['advanced'].update(globalOI=100,legRules=[dict(exchange='gate',side='right',market='spot',enabled=True)])
  self.configure('cards',change=spot_leg)
  self.assertEqual(decision(),'hide')
  self.configure('cards',change=lambda s:s['advanced']['legRules'][0].update(market='perp'))
  self.assertEqual(decision(),'allow')
  card['details']['marketBps']=900
  card['v2Residual']['bps']=113
  self.cards.write_text(json.dumps(dict(snapshot=snapshot)))
  self.assertEqual(decision(),'hide')  # Existing minimum is the R percentage, independent of the spread.
  self.configure('cards',change=lambda s:s.update(min_percent=1))
  self.assertEqual(decision(),'allow')
 def test_web_card_source_errors_are_not_empty_successes(self):
  self.cards.write_text('{}')
  with self.assertRaises(ValueError):self.app.web_cards()
  self.cards.unlink()
  with self.assertRaises(OSError):self.app.web_cards()
 def test_web_card_side_spot_oi_and_unblock_share_desktop_decisions(self):
  self.configure('cards',change=lambda s:s['advanced']['legRules'].append(dict(exchange='gate',side='right',market='spot',enabled=True)))
  self.assertEqual(self.app.web_cards()['decisions']['pair-one'],'allow')
  self.configure('cards',change=lambda s:s['advanced']['legRules'][0].update(market='perp'))
  self.assertEqual(self.app.web_cards()['decisions']['pair-one'],'hide')
  self.configure('cards',change=lambda s:s['advanced'].update(legRules=[],globalOI=100))
  self.app.oi._read=lambda ex,n:(ex,{ex+':BTCUSDT':dict(value=1e6,time=n*1000,basis='double-v1')})
  self.assertEqual(self.app.web_cards()['decisions']['pair-one'],'allow')
  self.app.oi.cache['gate']['gate:BTCUSDT']['value']=999999
  self.assertEqual(self.app.web_cards()['decisions']['pair-one'],'hide')
  self.assertEqual(self.app.evaluate()['cards'],{'pair-one':'hide'})
  self.configure('cards',change=lambda s:s['advanced'].update(globalOI=None))
  self.assertEqual(self.app.web_cards()['decisions']['pair-one'],'allow')
 def test_mute_hide_independent_history_and_restart(self):
  self.configure(action='mute',change=lambda s:s['excluded_coins'].append('BTC'))
  d=self.app.evaluate();self.assertEqual(d['messages'],{'a'*64:'mute'});self.assertEqual(d['cards'],{})
  self.app.evaluate();self.assertEqual(len(self.app.status()['history']),1)
  self.configure('cards',change=lambda s:s['excluded_exchanges'].append('GATE'))
  d=self.app.evaluate();self.assertEqual(d['cards'],{'pair-one':'hide'});self.assertEqual(d['messages']['a'*64],'mute')
  restored=DesktopRules(self.root,self.feed,self.cards);self.assertEqual(restored.status()['history'],self.app.status()['history'])
 def test_side_market_conjunction_and_rank(self):
  self.configure(change=lambda s:s['advanced']['legRules'].append(dict(exchange='gate',side='left',market='perp',enabled=True)))
  self.assertEqual(self.app.evaluate()['messages'],{})
  self.configure(change=lambda s:s['advanced']['legRules'][0].update(side='right',market='spot'))
  self.assertEqual(self.app.evaluate()['messages'],{})
  self.configure(change=lambda s:s['advanced']['legRules'][0].update(market='perp'))
  self.assertEqual(self.app.evaluate()['messages']['a'*64],'hide')
 def test_disabled_hides_even_under_mute_and_rejects_stale_edit(self):
  self.configure(action='mute',change=lambda s:s.update(notify_enabled=False))
  self.assertEqual(self.app.evaluate()['messages']['a'*64],'hide')
  with self.assertRaises(ValueError):self.app.configure(dict(revision=0,channel='desktop',settings=self.app.status()['desktop']['settings'],action='hide'))
 def test_oi_missing_and_equal_boundary(self):
  self.configure(change=lambda s:s['advanced'].update(globalOI=100))
  now=time.time();values={ex:{ex+':BTCUSDT':dict(value=1e6,time=now*1000,basis='double-v1')} for ex in ('gate','binance')}
  self.app.oi._read=lambda ex,n:(ex,values[ex])
  self.assertEqual(self.app.evaluate()['messages'],{})
  values['gate']['gate:BTCUSDT']['value']=999999
  self.assertEqual(self.app.evaluate()['messages']['a'*64],'hide')
 def test_unranked_topic_keeps_coin_and_direction_checks(self):
  m=dict(self.message,title='专题｜BTC｜FF｜BN → GT')
  rows=self.app.rows(m,time.time());self.assertEqual(rows[0]['coin'],'BTC');self.assertTrue(rows[0]['unranked'])

 def test_removed_cards_stay_blocked_through_expiry_and_restart(self):
  self.configure('cards',change=lambda s:s['advanced']['coins'].append(dict(coin='BTC',exchange='all',enabled=True)))
  now=time.time()
  with patch('desktop_rules.time.time',return_value=now):self.assertEqual(self.app.evaluate()['cards'],{'pair-one':'hide'})
  self.cards.write_text(json.dumps(dict(snapshot=dict(complete=True,active=[]))))
  with patch('desktop_rules.time.time',return_value=now+1):self.assertEqual(self.app.evaluate()['cards'],{'pair-one':'hide'})
  restored=DesktopRules(self.root,self.feed,self.cards)
  with patch('desktop_rules.time.time',return_value=now+29):self.assertEqual(restored.evaluate()['cards'],{'pair-one':'hide'})
  self.assertEqual(len([h for h in restored.status()['history'] if h['channel']=='cards']),1)
  with patch('desktop_rules.time.time',return_value=now+32):self.assertEqual(restored.evaluate()['cards'],{'pair-one':'hide'})
  with patch('desktop_rules.time.time',return_value=now+62):self.assertEqual(restored.evaluate()['cards'],{})

 def test_edit_applies_to_retained_cards_and_unblock_restores(self):
  now=time.time()
  with patch('desktop_rules.time.time',return_value=now):self.app.evaluate()
  self.cards.write_text(json.dumps(dict(snapshot=dict(complete=True,active=[]))))
  self.configure('cards',change=lambda s:s['excluded_coins'].append('BTC'))
  with patch('desktop_rules.time.time',return_value=now+2):self.assertEqual(self.app.evaluate()['cards'],{'pair-one':'hide'})
  self.configure('cards',change=lambda s:s.update(excluded_coins=[]))
  with patch('desktop_rules.time.time',return_value=now+3):self.assertEqual(self.app.evaluate()['cards'],{})

 def test_desktop_rule_sets_coexist_hide_wins_and_do_not_change_cards(self):
  self.configure(action='mute',change=lambda s:s['excluded_coins'].append('BTC'))
  self.configure(action='hide',change=lambda s:s['advanced']['legRules'].append(dict(exchange='gate',side='right',market='perp',enabled=True)))
  state=self.app.status();self.assertEqual(state['desktop']['rules']['mute']['excluded_coins'],['BTC'])
  self.assertEqual(state['desktop']['rules']['hide']['excluded_coins'],[])
  d=self.app.evaluate();self.assertEqual(d['messages']['a'*64],'hide');self.assertEqual(d['cards'],{})
  self.configure(action='hide',change=lambda s:s.update(advanced=copy.deepcopy(__import__('advanced_rules').DEFAULT)))
  self.assertEqual(self.app.evaluate()['messages']['a'*64],'mute')
  restored=DesktopRules(self.root,self.feed,self.cards)
  self.assertEqual(restored.evaluate()['messages']['a'*64],'mute')
  self.assertEqual([h['action'] for h in self.app.status()['history'] if h['channel']=='desktop'],['mute','hide'])

 def test_migrates_legacy_action_without_copying_rules_to_other_action(self):
  self.configure(action='mute',change=lambda s:s['excluded_coins'].append('BTC'))
  legacy=json.loads(self.app.path.read_text());del legacy['desktop']['rules'];self.app.path.write_text(json.dumps(legacy))
  migrated=DesktopRules(self.root,self.feed,self.cards);state=migrated.status()
  self.assertEqual(state['revision'],legacy['revision']);self.assertEqual(state['desktop']['rules']['mute']['excluded_coins'],['BTC'])
  self.assertEqual(state['desktop']['rules']['hide']['excluded_coins'],[])
  self.assertEqual(migrated.evaluate()['messages']['a'*64],'mute')

if __name__=='__main__':unittest.main()
