"""One authoritative chess game per invitation. Redis holds no chat or raw tokens."""
import asyncio
import hashlib
import json
import os
import re
import time
from dataclasses import dataclass, field
from weakref import WeakValueDictionary

import chess
from redis.asyncio import Redis
from redis.exceptions import RedisError
from websockets.exceptions import ConnectionClosed

INACTIVE_TTL = 24 * 60 * 60
MAX_PLIES = 20000
store = Redis.from_url(os.environ.get("CHESS_REDIS_URL", "redis://localhost:6379"),
                       decode_responses=True, socket_timeout=5, socket_connect_timeout=5)


@dataclass
class Channel:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    peers: dict = field(default_factory=dict)
    chat: list = field(default_factory=list)
    deadline: float = 0
    listing: dict | None = None
    next_game: dict | None = None


# Render runs one WebSocket worker. Release sockets and chat when both leave.
channels = WeakValueDictionary()


visitors = set()


def directory():
    # One Render worker owns all live sockets. Never enumerate Redis or
    # expose invitation codes, moves, keys or messages of private games.
    entries = []
    connected = len(visitors)
    for code, channel in list(channels.items()):
        if not channel.listing or 'host' not in channel.peers or channel.deadline <= time.monotonic():
            continue
        connected += len(channel.peers)
        if channel.listing['busy'] and 'guest' not in channel.peers:
            continue
        entries.append(dict(channel.listing, room=None if channel.listing['busy'] else code))
    entries.sort(key=lambda entry: entry['busy'])
    return dict(event='lobby', connected=connected, rooms=entries)


async def lobby(ws):
    visitors.add(ws)
    try:
        previous = None
        while True:
            snapshot = directory()
            if snapshot != previous:
                await send(ws, **snapshot)
                previous = snapshot
            # A lobby connection is read-only. Wake on close or refresh.
            try:
                await asyncio.wait_for(ws.recv(), 1)
            except TimeoutError:
                continue
            await ws.close(1008)
            return
    finally:
        visitors.discard(ws)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def finished(board):
    return (board.is_checkmate() or board.is_stalemate() or board.is_insufficient_material()
            or board.is_fifty_moves() or board.is_repetition(3))


def position(moves):
    board = chess.Board()
    for san in moves:
        if not isinstance(san, str) or len(san) > 12 or not board.push_san(san):
            raise ValueError('Invalid move')
    return board


def valid_alias(value):
    return isinstance(value, str) and bool(re.fullmatch(r'[\w .-]{1,20}', value)) and bool(value.strip())


def begin(first):
    color = first.get('hostColor', 'w')
    moves = first.get('moves', [])
    if color not in ('w', 'b') or not isinstance(moves, list) or len(moves) > MAX_PLIES:
        raise ValueError('Invalid position')
    if moves and finished(position(moves)):
        raise ValueError('Finished position')
    alias = first.get('publicAlias')
    if alias is not None:
        if moves or not valid_alias(alias):
            raise ValueError('Invalid public alias')
        alias = alias.strip()
    return dict(publicAlias=alias, hostColor=color, moves=moves, round=1, rematch={'w': False, 'b': False}, guest=None)


def action(state, color, data):
    if not state['guest'] or data.get('round') != state['round']:
        return False
    board = position(state['moves'])
    if (data.get('revision') != len(state['moves']) or len(state['moves']) >= MAX_PLIES
            or board.turn != (color == 'w') or finished(board)):
        return False
    fields = [data.get('from'), data.get('to'), data.get('promotion', '')]
    if not all(isinstance(s, str) for s in fields):
        return False
    uci = ''.join(fields)
    if not re.fullmatch('[a-h][1-8][a-h][1-8][qrbn]?', uci):
        return False
    try:
        move = board.parse_uci(uci)
    except ValueError:
        return False
    state['moves'].append(board.san(move))
    board.push(move)
    state['finished'] = finished(board)
    return True


async def send(ws, **packet):
    try:
        await asyncio.wait_for(ws.send(json.dumps(packet)), 5)
    except (TimeoutError, ConnectionClosed):
        asyncio.create_task(ws.close())


async def publish(channel, state, invalid=None, recipient=None):
    public = {k: state[k] for k in ('hostColor', 'round', 'moves', 'rematch')}
    await asyncio.gather(*(send(ws, event='data', data=dict(
        public, hostAlias=state.get('publicAlias') or state.get('hostAlias'),
        guestAlias=state.get('guestAlias'), type='state', rematchSupported=True, invalid=ws is invalid,
        waiting=not state['guest'], away=len(channel.peers) < 2)) for ws in channel.peers.values() if recipient is None or ws is recipient))


async def save(key, channel, state):
    if state.get('finished'):
        # The final position is sent once, never saved. Keep only a blank
        # challenge for the two current sockets, without moves or chat.
        await store.delete(key)
        channel.listing = None
        channel.chat.clear()
        channel.next_game = dict(state, moves=[], finished=False, round=state['round'] + 1,
                                 rematch={'w': False, 'b': False})
        return
    ttl = INACTIVE_TTL if not state['guest'] else None
    await store.set(key, json.dumps(state), ex=ttl)
    channel.deadline = time.monotonic() + ttl if ttl else float('inf')


async def register(ws, first, role, token, code, channel, key):
    if channel.next_game is not None:
        await send(ws, event='expired')
        return False
    raw = await store.get(key)
    if raw is None:
        if role != 'host' or first.get('resume'):
            await send(ws, event='expired')
            return False
        if await store.dbsize() >= 500:
            await ws.close(1013)
            return False
        state = begin(first)
    else:
        state = json.loads(raw)
        if 'finished' not in state:
            state['finished'] = finished(position(state['moves']))
        if state['finished']:
            await store.delete(key)
            await send(ws, event='expired')
            return False
    alias = state.get('publicAlias')
    if role == 'guest':
        if alias and not state['guest'] and 'host' not in channel.peers:
            await send(ws, event='expired')
            return False
        if state['guest'] not in (None, token):
            await send(ws, event='occupied')
            return False
        if not state['guest'] and valid_alias(first.get('alias')):
            state['guestAlias'] = first['alias'].strip()
        state['guest'] = token
    await save(key, channel, state)
    if alias:
        channel.listing = dict(alias=alias, hostColor=state['hostColor'], busy=bool(state['guest']))
    old = channel.peers.get(role)
    channel.peers[role] = ws
    if old:
        asyncio.create_task(old.close(4001, 'Replaced'))
    await send(ws, event='registered', room=code, version=2, publicAlias=alias)
    await publish(channel, state)
    await send(ws, event='history', messages=channel.chat)
    return True


async def process(ws, channel, key, role, data):
    kind = data.get('type')
    if kind not in ('move', 'rematch', 'chat', 'leave', 'sync', 'alias'):
        return
    if channel.next_game is not None:
        challenge = channel.next_game
        if kind == 'leave':
            await send(ws, event='closed')
            await ws.close()
        elif kind == 'sync':
            await ws.send('pong')
        elif kind == 'rematch' and len(channel.peers) == 2 and data.get('round') == challenge['round'] - 1:
            color = challenge['hostColor']
            if role == 'guest':
                color = 'b' if color == 'w' else 'w'
            challenge['rematch'][color] = True
            if all(challenge['rematch'].values()):
                challenge['rematch'] = {'w': False, 'b': False}
                await save(key, channel, challenge)
                channel.next_game = None
                if challenge.get('publicAlias'):
                    channel.listing = dict(alias=challenge['publicAlias'], hostColor=challenge['hostColor'], busy=True)
                await publish(channel, challenge)
            else:
                await asyncio.gather(*(send(peer, event='votes', rematch=challenge['rematch'])
                                       for peer in channel.peers.values()))
        return
    raw = await store.get(key)
    if raw is None or kind == 'leave':
        if raw is not None:
            await store.delete(key)
            channel.listing = None
            channel.chat.clear()
            await send(ws, event='closed')
        for peer in channel.peers.values():
            asyncio.create_task(peer.close(4004, 'Room closed'))
        channel.peers.clear()
        return
    state = json.loads(raw)
    color = state['hostColor']
    if role == 'guest':
        color = 'b' if color == 'w' else 'w'
    if kind == 'alias':
        value = data.get('alias')
        if role == 'host' and state.get('publicAlias'):
            return
        if value == '' or valid_alias(value):
            state[role + 'Alias'] = value.strip()
            await save(key, channel, state)
            await publish(channel, state)
    elif kind == 'sync':
        await publish(channel, state, recipient=ws)
    elif kind == 'chat':
        text = data.get('text')
        if not state['guest'] or not isinstance(text, str) or not text.strip() or len(text.encode('utf-16-le')) > 480:
            return
        entry = dict(id=channel.chat[-1]['id'] + 1 if channel.chat else 1, color=color, text=text.strip())
        channel.chat = (channel.chat + [entry])[-80:]
        await asyncio.gather(*(send(p, event='data', data=dict(type='chat-messages', messages=[entry]))
                               for p in channel.peers.values()))
    elif kind == 'move':
        valid = action(state, color, data)
        if valid:
            if channel.listing:
                channel.listing['hostColor'] = state['hostColor']
            await save(key, channel, state)
        await publish(channel, state, None if valid else ws)


async def play(ws, first, role, secret):
    token = digest(secret)
    code = 'r_' + token[:40] if role == 'host' else first.get('room')
    if not isinstance(code, str) or not re.fullmatch('r_[a-f0-9]{40}', code):
        await send(ws, event='expired')
        return
    key = 'chess:v2:' + code
    channel = channels.setdefault(code, Channel())
    try:
        async with channel.lock:
            if not await register(ws, first, role, token, code, channel, key):
                return
        start, count = time.monotonic(), 0
        async for message in ws:
            if time.monotonic() - start > 10:
                start, count = time.monotonic(), 0
            count += 1
            if count > 120 or not isinstance(message, str) or len(message) > 4096:
                await ws.close(1008)
                return
            async with channel.lock:
                if channel.peers.get(role) is not ws:
                    return
                if time.monotonic() >= channel.deadline:
                    await ws.close(4004, 'Room expired')
                    return
                if message == 'ping':
                    await ws.send('pong')
                else:
                    data = json.loads(message)
                    if isinstance(data, dict):
                        await process(ws, channel, key, role, data)
    except RedisError:
        await ws.close(1013, 'Storage unavailable')
    finally:
        async with channel.lock:
            if channel.peers.get(role) is ws:
                del channel.peers[role]
                for peer in channel.peers.values():
                    await send(peer, event='away')
