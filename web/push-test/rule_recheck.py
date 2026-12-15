"""One-shot, same-origin fallback for the two existing BOT rule reads.

The browser still presents its own per-profile token. This process has no
access to account files, stores no decisions, and cannot change any settings.
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection, HTTPException
from http import HTTPStatus
import json
import logging
import re

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

ORIGIN = 'https://leida.shenmiren.work'
ROUTE = '/radar/push-test/api/rule-recheck'
UPSTREAM = ('127.0.0.1', 18885)
LISTEN = ('127.0.0.1', 18897)
PATHS = {'feed': '/radar/push-test/api/message-decisions',
         'cards': '/radar/push-test/api/card-decisions'}
MAX_REPLY = 1024 * 1024
# Do not log requests, WebSocket frames, response bodies or exceptions.
LOG = logging.getLogger('bot-recheck')
LOG.propagate = False
LOG.addHandler(logging.NullHandler())
LOG.setLevel(logging.CRITICAL + 1)


def parse_frame(frame):
    if not isinstance(frame, str):
        raise ValueError
    item = json.loads(frame)
    if not isinstance(item, dict) or set(item) != {'channel', 'token'}:
        raise ValueError
    channel, token = item['channel'], item['token']
    if not isinstance(channel, str) or channel not in PATHS:
        raise ValueError
    if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', token):
        raise ValueError
    return channel, token


def read_decision(channel, token):
    # No redirects, browser cookies, environment proxies or client-supplied URL.
    upstream = HTTPConnection(*UPSTREAM, timeout=1.9)
    try:
        upstream.request('GET', PATHS[channel], headers={
            'Authorization': 'Bearer ' + token,
            'Connection': 'close',
            'Cache-Control': 'no-store'
        })
        with upstream.getresponse() as response:
            if response.status in (401, 403, 408, 429):
                return {'status': response.status}
            if response.status != 200:
                return {'status': 503}
            if response.getheader('Content-Type', '').split(';')[0] != 'application/json':
                return {'status': 502}
            raw = response.read(MAX_REPLY + 1)
            if not raw or len(raw) > MAX_REPLY:
                return {'status': 502}
            payload = json.loads(raw)
            flag = 'desktopEnabled' if channel == 'feed' else 'cardsEnabled'
            if (not isinstance(payload, dict) or type(payload.get('revision')) is not int
                    or type(payload.get(flag)) is not bool
                    or not isinstance(payload.get('decisions'), dict)):
                return {'status': 502}
            # Only expose fields from the existing decisions contract.
            selected = {key: payload[key] for key in ('revision', flag, 'decisions')}
            if channel == 'cards' and isinstance(payload.get('oi'), dict):
                selected['oi'] = payload['oi']
            return {'status': 200, 'data': selected}
    except (OSError, HTTPException, ValueError, RecursionError):
        return {'status': 503}
    finally:
        upstream.close()


def check_request(connection, request):
    if request.path != ROUTE:
        return connection.respond(HTTPStatus.NOT_FOUND, 'Not found\n')


class Recheck:
    def __init__(self):
        self.active = 0

    async def handle(self, socket):
        if self.active >= 24:
            await socket.close(1013)
            return
        self.active += 1
        try:
            try:
                frame = await asyncio.wait_for(socket.recv(), 1.8)
                channel, token = parse_frame(frame)
            except (ValueError, RecursionError, asyncio.TimeoutError):
                await socket.close(1008)
                return
            try:
                answer = await asyncio.wait_for(
                    asyncio.to_thread(read_decision, channel, token), 2.2)
                wire = json.dumps(answer, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
            except (ValueError, RecursionError, asyncio.TimeoutError):
                wire = '{"status":503}'
            await socket.send(wire)
            # The handler exits after a single read. A new check must authorize
            # again, including after a profile change or a revoked token.
        except ConnectionClosed:
            pass
        finally:
            self.active -= 1


def listener(host, port):
    return serve(Recheck().handle, host, port, origins=[ORIGIN], process_request=check_request,
                 compression=None, server_header=None, logger=LOG, open_timeout=2,
                 close_timeout=0.4, ping_interval=None, max_size=384, max_queue=2)


async def main():
    asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(max_workers=8))
    async with listener(*LISTEN) as server:
        await server.serve_forever()


if __name__ == '__main__':
    asyncio.run(main())
