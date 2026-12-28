"""Run from relay with python -m unittest test_persistence (fakeredis for tests only)."""
import json
import unittest
from unittest.mock import patch, AsyncMock

from fakeredis.aioredis import FakeRedis

import matches


class Persistence(unittest.IsolatedAsyncioTestCase):
    async def test_lifetime(self):
        channel = matches.Channel()
        store = FakeRedis(decode_responses=True)
        self.addAsyncCleanup(store.aclose)
        host, guest = AsyncMock(), AsyncMock()
        key = "test"
        with patch.object(matches, "store", store):
            await matches.register(host, {}, 'host', 'h', 'code', channel, key)
            self.assertGreater(await store.ttl(key), 0)
            await matches.register(guest, {}, 'guest', 'g', 'code', channel, key)
            self.assertEqual(await store.ttl(key), -1)
            self.assertFalse(await matches.register(AsyncMock(), {}, 'guest', 'other', 'code', channel, key))
            for i, move in enumerate(('f2f3', 'e7e5', 'g2g4', 'd8h4')):
                role, player = ('guest', guest) if i % 2 else ('host', host)
                await matches.process(player, channel, key, role, {
                    'type': 'move', 'round': 1, 'revision': i, 'from': move[:2], 'to': move[2:]})
                if i < 3:
                    self.assertEqual(await store.ttl(key), -1)
            self.assertFalse(await store.exists(key))
            self.assertEqual(channel.next_game['moves'], [])
            for peer in (host, guest):
                self.assertEqual(json.loads(peer.send.call_args.args[0])['data']['moves'][-1], 'Qh4#')
            self.assertFalse(await matches.register(AsyncMock(), {'resume': True}, 'host', 'h', 'code', channel, key))
            for role, player in [('guest', guest), ('host', host)]:
                await matches.process(player, channel, key, role, {'type': 'rematch', 'round': 1})
                if role == 'guest':
                    self.assertFalse(await store.exists(key))
            self.assertEqual(await store.ttl(key), -1)
            new_game = json.loads(await store.get(key))
            self.assertEqual(new_game['round'], 2)
            self.assertEqual(new_game['moves'], [])
            await matches.process(guest, channel, key, 'guest', {'type': 'leave'})
            self.assertFalse(await store.exists(key))
            self.assertFalse(await matches.register(host, {'resume': True}, 'host', 'h', 'code', channel, key))

    async def test_draw_deleted(self):
        channel = matches.Channel()
        store = FakeRedis(decode_responses=True)
        self.addAsyncCleanup(store.aclose)
        host, guest = AsyncMock(), AsyncMock()
        with patch.object(matches, "store", store):
            await matches.register(host, {'publicAlias': 'Jorge'}, 'host', 'h', 'code', channel, 'test')
            await matches.register(guest, {}, 'guest', 'g', 'code', channel, 'test')
            for i, move in enumerate(('g1f3', 'g8f6', 'f3g1', 'f6g8') * 2):
                role, player = ('guest', guest) if i % 2 else ('host', host)
                await matches.process(player, channel, 'test', role, {
                    'type': 'move', 'round': 1, 'revision': i, 'from': move[:2], 'to': move[2:]})
            self.assertFalse(await store.exists('test'))
            self.assertIsNone(channel.listing)
            await matches.process(host, channel, 'test', 'host', {'type': 'sync'})
            self.assertFalse(await store.exists('test'))
