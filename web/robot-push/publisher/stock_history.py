"""Bind the stock feed to one verified Feishu group and retain its own latest 30."""
import hashlib
import json

GROUP_NAME = '美股机会推送'
LIMIT = 30


class StockHistory:
    def __init__(self, db):
        self.db = db
        with db:
            db.execute('CREATE TABLE IF NOT EXISTS stock_source (slot INTEGER PRIMARY KEY CHECK(slot=1), group_id TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS stock_messages (id TEXT PRIMARY KEY, sent REAL NOT NULL, payload TEXT NOT NULL)')
        row = db.execute('SELECT group_id FROM stock_source WHERE slot=1').fetchone()
        self.group = row[0] if row else ''
        self.available = False

    def membership(self, groups, verified):
        if not verified:
            self.available = False
            return
        if not self.group:
            matches = {g['groupId'] for g in groups if g.get('name') == GROUP_NAME
                       and isinstance(g.get('id'), str)
                       and hashlib.sha256(g['id'].encode()).hexdigest() == g.get('groupId')}
            if len(matches) == 1:
                group = matches.pop()
                with self.db:
                    self.db.execute('INSERT INTO stock_source VALUES (1, ?)', (group,))
                self.group = group
        self.available = bool(self.group) and any(g.get('groupId') == self.group for g in groups)
        if self.group and not self.available:
            # Confirmed departure clears retained content, keeping the identifier
            # so a different group with the old display name cannot take its place.
            with self.db:
                self.db.execute('DELETE FROM stock_messages')

    def remember(self, message, stamp):
        if not self.available or message['groupId'] != self.group:
            return
        payload = json.dumps(message, ensure_ascii=False, separators=(',', ':'))
        self.db.execute('INSERT OR IGNORE INTO stock_messages VALUES (?, ?, ?)', (message['id'], stamp, payload))
        self.db.execute('DELETE FROM stock_messages WHERE id NOT IN (SELECT id FROM stock_messages ORDER BY sent DESC, rowid DESC LIMIT ?)', (LIMIT,))

    def rows(self):
        if not self.available:
            return []
        return [json.loads(row[0]) for row in self.db.execute('SELECT payload FROM stock_messages ORDER BY sent DESC, rowid DESC LIMIT ?', (LIMIT,))]
