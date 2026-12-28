"""Run from relay with python -m unittest test_persistence (fakeredis for tests only)."""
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
            self.assertGreater(await store.ttl(key), 0)
            for role, player in [('guest', guest), ('host', host)]:
                await matches.process(player, channel, key, role, {'type': 'rematch', 'round': 1})
            self.assertEqual(await store.ttl(key), -1)
            await matches.process(guest, channel, key, 'guest', {'type': 'leave'})
            self.assertFalse(await store.exists(key))
            self.assertFalse(await matches.register(host, {'resume': True}, 'host', 'h', 'code', channel, key))
