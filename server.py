#!/usr/bin/env python3
"""Blockhaven host server: serves the game and runs a multiplayer world.

Standard library only (Python 3.8+). Run:

    python server.py                       # http://localhost:8080, world "world"
    python server.py --port 25600 --world castle --mode creative --motd "Build night"

Friends on the same network open http://<your-LAN-address>:<port> (printed at
start-up) and pick "Join"; the world is saved to worlds/<name>.json.
"""
import argparse
import asyncio
import base64
import hashlib
import json
import mimetypes
import os
import random
import signal
import socket
import struct
import sys
import time
from urllib.parse import unquote, urlsplit

ROOT = os.path.dirname(os.path.abspath(__file__))
WORLDS = os.path.join(ROOT, "worlds")
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
VERSION = "2.0"
DAY_LENGTH = 720.0  # seconds, must match the client
MAX_MESSAGE = 1 << 20
COLORS = ["#e05a47", "#4a90d9", "#5cb85c", "#f0ad4e", "#9b59b6", "#1abc9c", "#e67e22", "#ec6fa8"]

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("text/css", ".css")


def lan_addresses():
    addrs = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # no packet is sent for UDP connect
        addrs.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for a in socket.gethostbyname_ex(socket.gethostname())[2]:
            if not a.startswith("127."):
                addrs.add(a)
    except OSError:
        pass
    return sorted(addrs)


MAX_SKIN = 40000


def valid_skin(s):
    """A player's skin: a small PNG data URL, or None."""
    if isinstance(s, str) and s.startswith("data:image/png;base64,") and len(s) <= MAX_SKIN:
        return s
    return None


class Player:
    def __init__(self, pid, writer):
        self.id = pid
        self.writer = writer
        self.name = "Player"
        self.color = COLORS[pid % len(COLORS)]
        self.state = {"x": 0, "y": 80, "z": 0, "yaw": 0, "pitch": 0, "sneak": False, "held": 0, "swim": False, "hurt": 0}
        self.skin = None
        self.ready = False
        self.lock = asyncio.Lock()

    def info(self):
        d = {"id": self.id, "name": self.name, "color": self.color}
        if self.skin:
            d["skin"] = self.skin
        d.update(self.state)
        return d


class GameServer:
    def __init__(self, args):
        self.args = args
        self.players = {}
        self.next_id = 1
        self.edits = {}  # "cx,cz" -> {local_index: id}
        self.time = 0.07
        self.seed = args.seed or str(random.randint(0, 999_999_999))
        self.mode = args.mode
        self.type = args.type
        self.created = time.time()
        self.dirty = False
        self.world_path = os.path.join(WORLDS, f"{safe_name(args.world)}.json")
        self.load()

    # ------------------------------------------------------------- persistence
    def load(self):
        if not os.path.exists(self.world_path):
            return
        try:
            with open(self.world_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            self.seed = str(data.get("seed", self.seed))
            self.type = data.get("type", self.type)
            if not self.args.mode_given:
                self.mode = data.get("mode", self.mode)
            self.time = float(data.get("time", self.time))
            self.created = data.get("created", self.created)
            for key, arr in data.get("edits", {}).items():
                self.edits[key] = {int(arr[i]): int(arr[i + 1]) for i in range(0, len(arr) - 1, 2)}
            print(f"Loaded world '{self.args.world}' ({sum(len(v) for v in self.edits.values())} edits)")
        except (OSError, ValueError) as e:
            print(f"Could not read {self.world_path}: {e}")

    def compact_edits(self):
        out = {}
        for key, m in self.edits.items():
            arr = []
            for i, b in m.items():
                arr.extend((i, b))
            if arr:
                out[key] = arr
        return out

    def save(self):
        os.makedirs(WORLDS, exist_ok=True)
        data = {
            "name": self.args.world, "seed": self.seed, "mode": self.mode, "type": self.type,
            "time": self.time, "created": self.created, "saved": time.time(), "edits": self.compact_edits(),
        }
        tmp = self.world_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, separators=(",", ":"))
        os.replace(tmp, self.world_path)
        self.dirty = False

    # ------------------------------------------------------------- messaging
    async def send(self, p, obj):
        data = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        try:
            async with p.lock:
                p.writer.write(ws_frame(data))
                await p.writer.drain()
        except (ConnectionError, RuntimeError, OSError):
            pass

    async def broadcast(self, obj, exclude=None):
        await asyncio.gather(*(self.send(p, obj) for p in list(self.players.values()) if p.ready and p is not exclude))

    async def system(self, text):
        await self.broadcast({"t": "chat", "system": True, "text": text})

    def info(self):
        return {
            "game": "Blockhaven", "version": VERSION, "motd": self.args.motd, "world": self.args.world,
            "mode": self.mode, "type": self.type, "players": len([p for p in self.players.values() if p.ready]),
            "max": self.args.max, "names": [p.name for p in self.players.values() if p.ready],
            "port": self.args.port, "lan": lan_addresses(),
        }

    def unique_name(self, name):
        name = "".join(ch for ch in str(name) if ch.isalnum() or ch in "_- ").strip()[:16] or "Player"
        taken = {p.name.lower() for p in self.players.values() if p.ready}
        base, n = name, 2
        while name.lower() in taken:
            name = f"{base[:13]}{n}"
            n += 1
        return name

    async def handle_message(self, p, msg):
        t = msg.get("t")
        if t == "hello" and not p.ready:
            if len([q for q in self.players.values() if q.ready]) >= self.args.max:
                await self.send(p, {"t": "kick", "reason": "Server is full"})
                return False
            p.name = self.unique_name(msg.get("name", "Player"))
            col = str(msg.get("color", ""))
            if col.startswith("#") and len(col) == 7:
                p.color = col
            p.skin = valid_skin(msg.get("skin"))
            p.ready = True
            await self.send(p, {
                "t": "welcome", "id": p.id, "name": p.name, "seed": self.seed, "mode": self.mode, "type": self.type,
                "time": self.time, "edits": self.compact_edits(), "motd": self.args.motd, "world": self.args.world,
                "players": [q.info() for q in self.players.values() if q.ready and q is not p],
            })
            await self.broadcast({"t": "join", **{k: v for k, v in p.info().items() if k in ("id", "name", "color", "skin")}}, exclude=p)
            await self.system(f"{p.name} joined the game")
            print(f"+ {p.name} ({len(self.players)} online)")
        elif not p.ready:
            return True
        elif t == "pos":
            for k in ("x", "y", "z", "yaw", "pitch"):
                if isinstance(msg.get(k), (int, float)):
                    p.state[k] = float(msg[k])
            p.state["sneak"] = bool(msg.get("sneak"))
            p.state["swim"] = bool(msg.get("swim"))
            try:
                p.state["held"] = int(msg.get("held") or 0)
                p.state["hurt"] = int(msg.get("hurt") or 0) & 0xFFFF
            except (ValueError, TypeError):
                pass
            out = {"t": "pos", "id": p.id}
            out.update(p.state)
            await self.broadcast(out, exclude=p)
        elif t == "skin":
            p.skin = valid_skin(msg.get("skin"))
            await self.broadcast({"t": "skin", "id": p.id, "skin": p.skin}, exclude=p)
        elif t == "block":
            try:
                x, y, z, b = int(msg["x"]), int(msg["y"]), int(msg["z"]), int(msg["id"])
            except (KeyError, ValueError, TypeError):
                return True
            if not (0 <= y < 128 and 0 <= b < 256):
                return True
            key = f"{x >> 4},{z >> 4}"
            self.edits.setdefault(key, {})[(x & 15) | ((z & 15) << 4) | (y << 8)] = b
            self.dirty = True
            await self.broadcast({"t": "block", "x": x, "y": y, "z": z, "id": b, "by": p.id}, exclude=p)
        elif t == "chat":
            text = str(msg.get("text", ""))[:256].strip()
            if text:
                await self.broadcast({"t": "chat", "from": p.name, "color": p.color, "text": text})
        elif t == "swing":
            await self.broadcast({"t": "swing", "id": p.id}, exclude=p)
        elif t == "settime":
            try:
                self.time = float(msg.get("time", 0)) % 1.0
            except (TypeError, ValueError):
                return True
            await self.broadcast({"t": "time", "time": self.time})
            await self.system(f"{p.name} set the time")
        elif t == "ping":
            await self.send(p, {"t": "pong", "ts": msg.get("ts")})
        return True

    async def ws_session(self, reader, writer):
        pid = self.next_id
        self.next_id += 1
        p = Player(pid, writer)
        self.players[pid] = p
        try:
            async for opcode, payload in ws_messages(reader, writer, p.lock):
                if opcode != 1:
                    continue
                try:
                    msg = json.loads(payload.decode("utf-8"))
                except ValueError:
                    continue
                if isinstance(msg, dict) and not await self.handle_message(p, msg):
                    break
        except (asyncio.IncompleteReadError, ConnectionError, OSError):
            pass
        finally:
            self.players.pop(pid, None)
            if p.ready:
                await self.broadcast({"t": "leave", "id": pid})
                await self.system(f"{p.name} left the game")
                print(f"- {p.name} ({len(self.players)} online)")
            try:
                writer.close()
            except (ConnectionError, OSError):
                pass

    # ------------------------------------------------------------- loops
    async def clock(self):
        last = time.monotonic()
        since_sync = 0.0
        since_save = 0.0
        while True:
            await asyncio.sleep(1)
            now = time.monotonic()
            dt = now - last
            last = now
            self.time = (self.time + dt / DAY_LENGTH) % 1.0
            since_sync += dt
            since_save += dt
            if since_sync >= 10:
                since_sync = 0
                await self.broadcast({"t": "time", "time": self.time})
            if since_save >= 30 and self.dirty:
                since_save = 0
                try:
                    self.save()
                except OSError as e:
                    print(f"Save failed: {e}")

    # ------------------------------------------------------------- http
    async def handle_http(self, reader, writer):
        try:
            head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=15)
        except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError, ConnectionError, OSError):
            writer.close()
            return
        try:
            lines = head.decode("latin-1").split("\r\n")
            method, target, _ = lines[0].split(" ", 2)
            headers = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()
        except ValueError:
            await respond(writer, 400, b"Bad request")
            return
        path = unquote(urlsplit(target).path)

        if path == "/ws" and headers.get("upgrade", "").lower() == "websocket":
            key = headers.get("sec-websocket-key", "")
            accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()
            writer.write((
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n").encode())
            await writer.drain()
            await self.ws_session(reader, writer)
            return

        if method == "OPTIONS":
            await respond(writer, 204, b"", cors=True)
            return
        if method not in ("GET", "HEAD"):
            await respond(writer, 405, b"Method not allowed")
            return
        if path == "/api/info":
            body = json.dumps(self.info()).encode()
            await respond(writer, 200, body, "application/json", cors=True, head=method == "HEAD")
            return

        rel = path.lstrip("/") or "index.html"
        parts = [x for x in rel.split("/") if x]
        if any(x.startswith(".") for x in parts) or (parts and parts[0] in ("worlds", "__pycache__")) or rel.endswith(".py"):
            await respond(writer, 404, b"Not found")
            return
        full = os.path.realpath(os.path.join(ROOT, *parts))
        if not full.startswith(os.path.realpath(ROOT) + os.sep) or not os.path.isfile(full):
            await respond(writer, 404, b"Not found")
            return
        try:
            with open(full, "rb") as f:
                body = f.read()
        except OSError:
            await respond(writer, 500, b"Read error")
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/json",):
            ctype += "; charset=utf-8"
        await respond(writer, 200, body, ctype, head=method == "HEAD")


def safe_name(name):
    return "".join(ch for ch in name if ch.isalnum() or ch in "_-") or "world"


async def respond(writer, status, body, ctype="text/plain; charset=utf-8", cors=False, head=False):
    reason = {200: "OK", 204: "No Content", 400: "Bad Request", 404: "Not Found", 405: "Method Not Allowed", 500: "Server Error"}.get(status, "OK")
    hdr = [f"HTTP/1.1 {status} {reason}", f"Content-Type: {ctype}", f"Content-Length: {len(body)}",
           "Cache-Control: no-cache", "Connection: close"]
    if cors:
        hdr += ["Access-Control-Allow-Origin: *", "Access-Control-Allow-Methods: GET, OPTIONS", "Access-Control-Allow-Headers: *"]
    try:
        writer.write(("\r\n".join(hdr) + "\r\n\r\n").encode() + (b"" if head else body))
        await writer.drain()
    except (ConnectionError, OSError):
        pass
    finally:
        try:
            writer.close()
        except (ConnectionError, OSError):
            pass


def ws_frame(payload, opcode=1):
    n = len(payload)
    if n < 126:
        hdr = struct.pack("!BB", 0x80 | opcode, n)
    elif n < 65536:
        hdr = struct.pack("!BBH", 0x80 | opcode, 126, n)
    else:
        hdr = struct.pack("!BBQ", 0x80 | opcode, 127, n)
    return hdr + payload


async def ws_messages(reader, writer, lock):
    """Yields (opcode, payload) for complete messages; answers pings, stops on close."""
    buf, buf_op = b"", 0
    while True:
        b1, b2 = await reader.readexactly(2)
        fin, opcode = b1 & 0x80, b1 & 0x0F
        masked, n = b2 & 0x80, b2 & 0x7F
        if n == 126:
            n = struct.unpack("!H", await reader.readexactly(2))[0]
        elif n == 127:
            n = struct.unpack("!Q", await reader.readexactly(8))[0]
        if n > MAX_MESSAGE:
            return
        mask = await reader.readexactly(4) if masked else b"\0\0\0\0"
        data = bytearray(await reader.readexactly(n))
        for i in range(n):
            data[i] ^= mask[i & 3]
        data = bytes(data)
        if opcode == 8:  # close
            async with lock:
                writer.write(ws_frame(data[:2], 8))
                await writer.drain()
            return
        if opcode == 9:  # ping
            async with lock:
                writer.write(ws_frame(data, 10))
                await writer.drain()
            continue
        if opcode == 10:
            continue
        if opcode in (1, 2):
            buf, buf_op = data, opcode
        elif opcode == 0:
            buf += data
            if len(buf) > MAX_MESSAGE:
                return
        if fin:
            yield buf_op, buf
            buf = b""


async def main():
    ap = argparse.ArgumentParser(description="Blockhaven host server")
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--host", default="0.0.0.0", help="interface to listen on (0.0.0.0 = whole LAN)")
    ap.add_argument("--world", default="world", help="world save name (worlds/<name>.json)")
    ap.add_argument("--seed", default="", help="seed for a new world")
    ap.add_argument("--mode", default=None, choices=["survival", "creative"])
    ap.add_argument("--type", default="default", choices=["default", "flat"])
    ap.add_argument("--motd", default="A Blockhaven server")
    ap.add_argument("--max", type=int, default=8, help="maximum players")
    args = ap.parse_args()
    args.mode_given = args.mode is not None
    args.mode = args.mode or "survival"

    game = GameServer(args)
    server = await asyncio.start_server(game.handle_http, args.host, args.port, limit=65536)
    print(f"Blockhaven server v{VERSION}: world '{args.world}', seed {game.seed}, {game.mode}, {game.type}")
    print(f"  Play here:       http://localhost:{args.port}")
    for a in lan_addresses():
        print(f"  Friends on LAN:  http://{a}:{args.port}   (multiplayer address {a}:{args.port})")
    print("  Ctrl+C saves and stops.")

    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except (NotImplementedError, RuntimeError):
            pass  # Windows: KeyboardInterrupt is raised instead

    clock = asyncio.create_task(game.clock())
    try:
        async with server:
            await stop.wait()
    finally:
        clock.cancel()
        game.save()
        print(f"Saved {game.world_path}")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
