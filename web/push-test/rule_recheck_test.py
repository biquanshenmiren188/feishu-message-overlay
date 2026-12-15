"""The alternate channel must have the same account boundaries as HTTP."""
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import unittest
from unittest.mock import patch

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

import rule_recheck as service


class FakeReader(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.requests.append((self.path, self.headers.get('Authorization'),
                                     self.headers.get('Cookie')))
        code = self.server.code
        data = {'revision': 7, 'decisions': {}, 'extra': 'not part of contract'}
        if self.path.endswith('message-decisions'):
            data.update(desktopEnabled=True)
        else:
            data.update(cardsEnabled=True, oi={})
        body = self.server.body
        if body is None:
            body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class RecheckTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.http = ThreadingHTTPServer(('127.0.0.1', 0), FakeReader)
        self.http.requests, self.http.code, self.http.body = [], 200, None
        self.worker = threading.Thread(target=self.http.serve_forever, args=(0.02,), daemon=True)
        self.worker.start()
        self.mock = patch.object(service, 'UPSTREAM', self.http.server_address)
        self.mock.start()
        self.relay = await service.listener('127.0.0.1', 0)
        self.origin = 'ws://127.0.0.1:' + str(self.relay.sockets[0].getsockname()[1])

    async def asyncTearDown(self):
        self.relay.close()
        await self.relay.wait_closed()
        self.mock.stop()
        self.http.shutdown()
        self.worker.join(2)
        self.http.server_close()

    def dial(self, origin=service.ORIGIN, path=service.ROUTE):
        return connect(self.origin + path, origin=origin, proxy=None,
                       additional_headers={'Cookie': 'test=dummy'})

    async def request(self, channel, token='synthetic-1'):
        async with self.dial() as socket:
            await socket.send(json.dumps(dict(channel=channel, token=token)))
            answer = json.loads(await asyncio.wait_for(socket.recv(), 3))
            with self.assertRaises(ConnectionClosed):
                await socket.recv()
            return answer

    async def test_two_fixed_paths_and_one_fresh_read_per_connection(self):
        for channel, flag in [('feed', 'desktopEnabled'), ('cards', 'cardsEnabled')]:
            result = await self.request(channel)
            self.assertEqual(result['status'], 200)
            self.assertTrue(result['data'][flag])
            self.assertEqual('oi' in result['data'], channel == 'cards')
            self.assertNotIn('extra', result['data'])
            self.assertEqual(self.http.requests[-1],
                             (service.PATHS[channel], 'Bearer synthetic-1', None))
        self.http.code = 401
        self.assertEqual(await self.request('cards'), {'status': 401})
        self.assertEqual(len(self.http.requests), 3)

    async def test_no_cross_origin_requests_or_query_parameters(self):
        for origin, path in [(None, service.ROUTE), ('https://example.invalid', service.ROUTE),
                             (service.ORIGIN, service.ROUTE + '?a=1'), (service.ORIGIN, '/')]:
            with self.assertRaises(InvalidStatus):
                async with self.dial(origin, path):
                    self.fail('unexpected handshake')
        self.assertEqual(self.http.requests, [])

    async def test_only_allowlisted_reads_and_valid_envelopes(self):
        for invalid in ['{}', '[]', b'binary', 'malformed', ' ' * 500,
                        '{"token":"a","channel":"settings"}',
                        '{"token":"a","channel":"feed","path":"/"}',
                        '{"token":"a\\nb","channel":"cards"}',
                        '{"token":null,"channel":"feed"}']:
            async with self.dial() as socket:
                with self.assertRaises(ConnectionClosed):
                    await socket.send(invalid)
                    await socket.recv()
        self.assertEqual(self.http.requests, [])

    async def test_denial_and_unavailable_responses_never_turn_into_grants(self):
        for code in [401, 403, 429, 503, 302, 500]:
            self.http.code = code
            response = await self.request('feed')
            self.assertEqual(response, {'status': code if code in (401,403,429) else 503})
        self.http.code = 200
        for body in [b'null', b'not json', b'{}', b'{"revision":1,"cardsEnabled":true,"decisions":{}}']:
            self.http.body = body
            response = await self.request('feed')
            self.assertGreaterEqual(response['status'], 500)
            self.assertNotIn('data', response)

    async def test_parallel_requests_keep_account_and_channel_separate(self):
        results = await asyncio.gather(self.request('feed', 'A'), self.request('cards', 'B'))
        self.assertEqual([r['status'] for r in results], [200, 200])
        self.assertCountEqual(self.http.requests, [(service.PATHS['feed'], 'Bearer A', None),
                                                   (service.PATHS['cards'], 'Bearer B', None)])


if __name__ == '__main__':
    unittest.main()
