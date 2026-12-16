"""Signed desktop retains 100 ordinary messages. The public feed retains 30."""
import hashlib
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from desktop_rules import DesktopRules
from desktop_history import message_proof


class DesktopHistoryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.feed = self.root / 'feed.json'
        self.cards = self.root / 'cards.json'
        self.cards.write_text('{"snapshot":{"active":[],"complete":true}}')
        self.when = datetime.now(timezone.utc) - timedelta(minutes=10)
        self.app = self.open()

    def open(self):
        return DesktopRules(self.root, self.feed, self.cards)

    def msg(self, i, coin='PLAIN'):
        return dict(id=hashlib.sha256(str(i).encode()).hexdigest(), groupId='c'*64, senderType='bot',
                    sentAt=(self.when + timedelta(seconds=i)).isoformat(),
                    title=coin+' | SF | R1 +0.43%', body='买 GATE 现货 → 卖 BYBIT 永续\nsynthetic private body',
                    actions=[{'label':'link','url':'https://example.invalid/'}])

    def window(self, *items, pinned=None):
        self.feed.write_text(json.dumps(dict(messages=list(reversed(items))[:30],pinned=pinned)))
        return self.app.evaluate()

    def config(self, action, coins):
        desktop = self.app.status()
        settings = desktop['desktop']['rules'][action]
        settings['excluded_coins'] = coins
        self.app.configure(dict(channel='desktop', action=action, settings=settings, revision=desktop['revision']))

    def test_thirty_first_message_preserves_hide_and_mute(self):
        self.config('hide',['SKIP'])
        self.config('mute',['QUIET'])
        first, second = self.msg(0,'SKIP'), self.msg(1,'QUIET')
        expected = {first['id']:'hide',second['id']:'mute'}
        messages = [first, second] + [self.msg(i) for i in range(2,30)]
        self.assertEqual(self.window(*messages)['messages'], expected)
        for i in range(30,34):
            messages.append(self.msg(i))
            self.assertEqual(self.window(*messages)['messages'], expected, 'lost an action at row '+str(i+1))
        self.assertEqual(len(self.app.status()['history']), 2)
        web = self.app.web_messages()['decisions']
        self.assertEqual(len(web),30)
        self.assertFalse(set(expected).intersection(web))

    def test_rule_change_rechecks_offscreen_rows_without_delivery_or_record(self):
        old, other = self.msg(1, 'LATER'), self.msg(2)
        self.window(old, other)
        tail = [self.msg(i) for i in range(3,33)]
        self.window(*tail)
        for action in ('mute','hide'):
            self.config(action,['LATER'])
            self.assertEqual(self.window(*tail)['messages'], {old['id']:action})
        self.config('hide',[])
        self.assertEqual(self.window(*tail)['messages'], {old['id']:'mute'})
        self.config('mute',[])
        self.assertEqual(self.window(*tail)['messages'], {})
        self.assertEqual(self.app.status()['history'],[])
        self.assertEqual(len(json.loads(self.feed.read_text())['messages']),30)

    def test_restart_and_legacy_rollout(self):
        self.config('hide',['SKIP'])
        self.config('mute',['QUIET'])
        first,second=self.msg(0,'SKIP'),self.msg(1,'QUIET')
        expected = {first['id']:'hide',second['id']:'mute'}
        self.window(first,second)
        tail=[self.msg(i) for i in range(2,32)]
        self.window(*tail)
        self.app = self.open()
        self.assertEqual(self.window(*tail)['messages'],expected)
        self.config('hide',[])
        self.assertEqual(self.window(*tail)['messages'],{second['id']:'mute'})
        self.assertEqual(len(self.app.status()['history']),2)
        for f in self.root.glob('desktop*.json'):
            raw=f.read_text()
            self.assertNotIn('synthetic private body',raw)
            self.assertNotIn('example.invalid',raw)
            self.assertNotIn('R1 +0.43%',raw)

    def test_full_window_and_eviction_keep_ordinary_proofs_only(self):
        self.config('hide',['SKIP'])
        old, pin = self.msg(0,'SKIP'), self.msg(401,'PIN')
        batch = [old] + [self.msg(i) for i in range(1,101)]
        for count in (30,31,60,90,100):
            result = self.window(*batch[:count],pinned=pin)
            self.assertEqual(len(result['messageWindow']), count)
            self.assertNotIn(message_proof(pin), result['messageWindow'])
            self.assertEqual(result['messages'],{old['id']:'hide'})
            self.assertEqual(self.window(*batch[:count],pinned=pin),result)
        result = self.window(*batch,pinned=pin)
        self.assertEqual(len(result['messageWindow']),100)
        self.assertNotIn(message_proof(old),result['messageWindow'])
        self.assertNotIn(old['id'],result['messages'])
        self.app = self.open()
        self.assertEqual(self.window(*batch,pinned=pin),result)

    def test_old_client_upgrade_uses_only_same_revision_restrictions(self):
        self.config('hide',['SKIP'])
        self.config('mute',['QUIET'])
        old, quiet = self.msg(1,'SKIP'), self.msg(2,'QUIET')
        self.window(old, quiet)
        # Simulate an already running pre-window desktop. Only the original
        # revision-scoped receipt table survived the service replacement.
        self.app.message_history.path.unlink()
        self.app = self.open()
        tail = [self.msg(i) for i in range(3,33)]
        result = self.window(*tail)
        self.assertEqual(result['messages'],{old['id']:'hide',quiet['id']:'mute'})
        self.assertEqual(len(result['messageWindow']),30)
        self.assertNotIn(message_proof(old),result['messageWindow'])
        self.config('hide',[])
        self.config('mute',[])
        self.assertEqual(self.window(*tail)['messages'],{})

    def test_exact_scope_matching_after_rollover_and_repeated_poll(self):
        a, b = self.msg(1,'EXAMPLE'), self.msg(2,'EXAMPLE')
        b['body'] = b['body'].replace('GATE','BINANCE')
        self.window(a,b)
        tail = [self.msg(i) for i in range(3,33)]
        self.window(*tail)
        status=self.app.status()
        settings=status['desktop']['rules']['hide']
        settings['advanced']['coins']=[dict(coin='EXAMPLE',exchange='gate',enabled=True)]
        self.app.configure(dict(channel='desktop',action='hide',settings=settings,revision=status['revision']))
        result=self.window(*tail)
        self.assertEqual(result['messages'],{a['id']:'hide'})
        self.assertEqual(self.window(*tail), result)
        self.assertEqual(self.app.status()['history'],[])

    def test_utf8_proof_and_changed_content(self):
        sample=dict(id='0'*64, groupId='a'*64, sentAt='2026-07-05T10:20:30.000Z',
                    title='示例 | SF | R2 +1.50%', body='甲→乙\n🔔')
        self.assertEqual(message_proof(sample),'2cecc14474b50cae954afb95ddac957ebbd250dff1b0ed6bd882b2b5d3e02ca4')
        self.config('hide',['SKIP'])
        a=self.msg(1,'SKIP')
        self.assertEqual(self.window(a)['messages'],{a['id']:'hide'})
        changed=dict(a,title='PLAIN | SF | R1 +0.43%')
        after=self.window(changed)
        self.assertEqual(after['messages'],{})
        self.assertEqual(after['messageWindow'],[message_proof(changed)])
        self.assertNotIn(message_proof(a),after['messageWindow'])

    def test_cache_failure_does_not_interrupt_live_checks(self):
        from unittest.mock import patch
        self.config('hide',['SKIP'])
        old=self.msg(0,'SKIP')
        with patch.object(self.app.message_history,'save',side_effect=OSError()):
            self.assertEqual(self.window(old)['messages'],{old['id']:'hide'})
        tail=[self.msg(i) for i in range(1,31)]
        self.assertEqual(self.window(*tail)['messages'],{old['id']:'hide'})
        self.app.message_history.path.write_text('incomplete')
        self.app=self.open()
        self.assertEqual(self.window(*tail)['messages'],{old['id']:'hide'})
        self.assertEqual(self.app.web_messages()['decisions'][tail[0]['id']]['action'],'allow')
