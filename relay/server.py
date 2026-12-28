"""WebSocket entry point with compatibility for existing peer-managed games."""
import asyncio
import hashlib
import json
import os
import re
import time
from dataclasses import dataclass
from http import HTTPStatus

from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed

import matches


@dataclass
class Room:
    host: ServerConnection | None = None
    guest: ServerConnection | None = None
    guest_key: str | None = None
    expires: asyncio.TimerHandle | None = None


rooms: dict[str, Room] = {}


def health(ws, request):
    if request.path in ('/', '/healthz'):
        return ws.respond(HTTPStatus.OK, 'Ajedrez online OK\n')
    if request.path != '/play':
        return ws.respond(HTTPStatus.NOT_FOUND, 'Not found\n')


async def notify(ws, **data):
    if ws:
        try:
            await asyncio.wait_for(ws.send(json.dumps(data, ensure_ascii=False)), 5)
        except (ConnectionClosed, TimeoutError):
            await ws.close()


async def session(ws):
    first = json.loads(await asyncio.wait_for(ws.recv(), 12))
    if not isinstance(first, dict):
        return
    role, key = first.get('role'), first.get('key')
    if role == 'lobby' and first.get('version') == 2:
        return await matches.lobby(ws)
    if role not in ('host', 'guest') or not isinstance(key, str) or not re.fullmatch('[a-f0-9-]{32,64}', key):
        return
    if (role == 'host' and first.get('version') == 2) or (role == 'guest' and
            isinstance(first.get('room'), str) and first['room'] not in rooms):
        return await matches.play(ws, first, role, key)
    if role == 'host':
        code = 'r_' + hashlib.sha256(key.encode()).hexdigest()[:40]
        if code not in rooms and len(rooms) >= 500:
            await ws.close(1013)
            return
        room = rooms.setdefault(code, Room())
        if room.expires:
            room.expires.cancel()
            room.expires = None
        if not room.guest_key and isinstance(first.get('reserved'), str) and re.fullmatch('[a-f0-9-]{32,64}', first['reserved']):
            room.guest_key = first['reserved']
    else:
        code = first.get('room')
        if not isinstance(code, str) or code not in rooms:
            await notify(ws, event='missing')
            return
        room = rooms[code]
        if room.guest_key and key != room.guest_key:
            await notify(ws, event='occupied')
            return
        room.guest_key = key

    previous = getattr(room, role)
    setattr(room, role, ws)
    other = 'guest' if role == 'host' else 'host'
    try:
        if previous:
            await previous.close(4001, 'Replaced')
        if getattr(room, role) is not ws:
            return
        await notify(ws, event='registered', room=code)
        if room.guest and room.host:
            await notify(room.host, event='joined', guest=room.guest_key)
        start, count = time.monotonic(), 0
        async for message in ws:
            if getattr(room, role) is not ws:
                break
            if time.monotonic() - start > 10:
                start, count = time.monotonic(), 0
            count += 1
            if count > 120 or not isinstance(message, str):
                await ws.close(1008)
                return
            if message == 'ping':
                await ws.send('pong')
                continue
            data = json.loads(message)
            allowed = ('state', 'chat-messages') if role == 'host' else ('move', 'chat', 'rematch')
            if isinstance(data, dict) and data.get('type') in allowed:
                await notify(getattr(room, other), event='data', data=data)
    finally:
        if getattr(room, role) is ws:
            setattr(room, role, None)
            if role == 'host':
                def expire():
                    if room.host is None and rooms.get(code) is room:
                        rooms.pop(code)
                        if room.guest:
                            asyncio.create_task(room.guest.close(4004, 'Room expired'))
                room.expires = asyncio.get_running_loop().call_later(180, expire)
            await notify(getattr(room, other), event='away')


async def handle(ws):
    try:
        await session(ws)
    except (TimeoutError, ConnectionClosed, ValueError, RecursionError, UnicodeError):
        return


async def main():
    # Fail the deployment before it serves invitations if storage is unreachable.
    await matches.store.ping()
    async with serve(handle, '0.0.0.0', int(os.getenv('PORT','8080')),
                     origins=['https://jorgeslope73-debug.github.io'], process_request=health,
                     max_size=262144, max_queue=8, compression=None, close_timeout=3,
                     ping_interval=20, ping_timeout=30) as server:
        await server.serve_forever()


if __name__ == '__main__':
    asyncio.run(main())
