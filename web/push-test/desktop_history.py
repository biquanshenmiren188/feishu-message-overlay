"""Per-profile decision window for the signed Windows reader.

Only the public 30 ordinary rows can be delivered. Keep enough parsed filter
fields to evaluate the client's 100-row session when one rolls off. This file
does not contain the original text, links, group, timestamp or push code.
"""
import hashlib
import json
import os
import re
from pathlib import Path

LIMIT = 100
HEX = re.compile(r'[0-9a-f]{64}')
FIELDS = ('coin', 'mode', 'buy', 'sell', 'rank', 'value')
FLAGS = ('aggregate', 'invalidSignal', 'unranked')


def message_proof(message):
    """Matches DesktopMessageWindow.Proof. Use original UTF-8 field lengths."""
    digest = hashlib.sha256()
    for key in ('id', 'groupId', 'sentAt', 'title', 'body'):
        value = message.get(key, '')
        if not isinstance(value, str):
            return None
        raw = value.encode('utf-8')
        digest.update(len(raw).to_bytes(4, 'big'))
        digest.update(raw)
    return digest.hexdigest()


def facts(rows):
    return [{k: row[k] for k in FIELDS + FLAGS if k in row} for row in rows]


class DesktopHistory:
    def __init__(self, directory, state):
        self.path = Path(directory) / 'desktop-message-window.json'
        self.window = {}
        self.dirty = False
        self.decided = {}
        self.legacy = {}
        self.revision = state['revision']
        try:
            if self.path.stat().st_size > 4 * 1024 * 1024:
                raise ValueError('history_size')
            saved = json.loads(self.path.read_bytes())
            if not isinstance(saved, list) or len(saved) > LIMIT:
                raise ValueError('history_size')
            for key, proof, rows in saved:
                if not HEX.fullmatch(key) or not HEX.fullmatch(proof) or not isinstance(rows, list):
                    raise ValueError('history_key')
                if not all(isinstance(r, dict) and
                           all(isinstance(r.get(field), str) for field in FIELDS) and
                           all(isinstance(r.get(flag, False), bool) for flag in FLAGS) for r in rows):
                    raise ValueError('history_fields')
                self.window[key] = (proof, facts(rows))
        except (OSError, ValueError, TypeError, UnicodeError):
            self.window.clear()
        # A running older client can already contain rows that predate this
        # window. Recover only restrictions recorded for this profile/revision.
        # They never create positive proof and a live evaluation always wins.
        for key in reversed(state.get('seen', {})):
            parts = key.split(':')
            if (len(parts) == 4 and parts[0] == 'desktop' and HEX.fullmatch(parts[1])
                    and parts[2] == str(self.revision) and parts[3] in ('hide', 'mute')):
                if parts[1] not in self.window:
                    self.legacy.setdefault(parts[1], parts[3])
                if len(self.legacy) == LIMIT:
                    break

    def save(self):
        tmp = self.path.with_suffix('.next')
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as output:
            json.dump([(key, proof, rows) for key, (proof, rows) in self.window.items()],
                      output, ensure_ascii=True, separators=(',', ':'))
            output.flush()
            os.fsync(output.fileno())
        os.replace(tmp, self.path)
        self.dirty = False

    def apply(self, normal, current, actions, revision, decide):
        if revision != self.revision:
            self.legacy.clear()
            self.decided.clear()
            self.revision = revision
        # Feed rows arrive newest first. Updating a duplicate must not let
        # repeated polls evict older, still-readable rows.
        for message in reversed(normal):
            if not isinstance(message, dict):
                continue
            key = message.get('id')
            if not isinstance(key, str) or not HEX.fullmatch(key) or key not in current:
                continue
            proof = message_proof(message)
            if not proof:
                continue
            if key not in self.window or self.window[key][0] != proof:
                self.window[key] = (proof, facts(current[key]))
                self.dirty = True
            self.decided[key] = actions.get(key)
        while len(self.window) > LIMIT:
            oldest = next(iter(self.window))
            del self.window[oldest]
            self.decided.pop(oldest, None)
        if self.dirty:
            try:
                self.save()
            except OSError:
                # Keep serving the checked in-memory window, retry on next poll.
                # The public feed and notification settings remain independent.
                pass
        if len(self.window) == LIMIT:
            self.legacy.clear()
        for key in current:
            self.legacy.pop(key, None)
        for key, (_, rows) in self.window.items():
            if key in current:
                continue
            # Freeze the last checked result until the owner edits rules.
            # A history recheck must not manufacture a new delivery or event.
            if key not in self.decided:
                self.decided[key] = decide(key, rows)
            if self.decided[key]:
                actions[key] = self.decided[key]
        for key, action in self.legacy.items():
            if key not in current and key not in self.window:
                actions[key] = action
        return [proof for proof, _ in self.window.values()]
