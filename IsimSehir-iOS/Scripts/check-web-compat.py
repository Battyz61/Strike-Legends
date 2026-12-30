#!/usr/bin/env python3
"""
Isolated end-to-end compatibility test between the real web game (isim-sehir/legacy.html),
real Cloudflare RoomRelay (cloudflare/room-relay.js), and a Python wire-protocol model
(IOSPeerModel, NOT the native iOS Swift runtime) mirroring Relay.swift / Rules.swift:
  1. Web Host (Chrome) <-> iOS Guest (Python protocol model)
  2. iOS Host (Python protocol model) <-> Web Guest (Chrome)

Tests: audio events & mute, mid-round & mid-voting reconnection, lost-send replay &
host-ack-lost idempotency, 15s rush countdown, bot roster preservation, duplicate/unique/
tie/blank scoring parity, rematch, and /api/ai-info.
"""
import asyncio
import base64
import hashlib
import json
import os
import random
import struct
import subprocess
import sys
import urllib.request
import uuid
from pathlib import Path

from playwright.async_api import async_playwright

SCRIPT_DIR = Path(__file__).resolve().parent
SERVER_SCRIPT = SCRIPT_DIR / "local-relay-server.mjs"
CHROME_PATH = "/usr/bin/google-chrome"


def tr_key(word: str) -> str:
    result = []
    gap = False
    for ch in word:
        if ch in "’'`´":
            continue
        if ch.isalpha() or ("0" <= ch <= "9"):
            if gap and result:
                result.append(" ")
            gap = False
            if ch == "I":
                result.append("ı")
            elif ch == "İ":
                result.append("i")
            else:
                result.append(ch.lower())
        else:
            gap = True
    return "".join(result)


class MinimalWS:
    """Minimal RFC6455 text WebSocket client with Origin header support."""

    def __init__(self, reader, writer):
        self.reader = reader
        self.writer = writer
        self.closed = False

    @classmethod
    async def connect(cls, host: str, port: int, path: str, origin: str):
        reader, writer = await asyncio.open_connection(host, port)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Origin: {origin}\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        writer.write(req.encode("utf-8"))
        await writer.drain()
        header_bytes = await reader.readuntil(b"\r\n\r\n")
        status_line = header_bytes.split(b"\r\n", 1)[0].decode("utf-8")
        if "101" not in status_line:
            writer.close()
            raise RuntimeError(f"WS handshake failed: {status_line}")
        expected = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        ).decode("ascii")
        if expected.encode() not in header_bytes:
            writer.close()
            raise RuntimeError("Invalid Sec-WebSocket-Accept")
        return cls(reader, writer)

    async def send_text(self, text: str):
        payload = text.encode("utf-8")
        mask = os.urandom(4)
        length = len(payload)
        if length < 126:
            header = struct.pack("!BB", 0x81, 0x80 | length)
        elif length < 65536:
            header = struct.pack("!BBH", 0x81, 0x80 | 126, length)
        else:
            header = struct.pack("!BBQ", 0x81, 0x80 | 127, length)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.writer.write(header + mask + masked)
        await self.writer.drain()

    async def send_json(self, obj: dict):
        await self.send_text(json.dumps(obj, ensure_ascii=False))

    async def recv_text(self, timeout: float = 10.0) -> str:
        async def _read_frame():
            while True:
                b0, b1 = await self.reader.readexactly(2)
                opcode = b0 & 0x0F
                masked = (b1 & 0x80) != 0
                length = b1 & 0x7F
                if length == 126:
                    length = struct.unpack("!H", await self.reader.readexactly(2))[0]
                elif length == 127:
                    length = struct.unpack("!Q", await self.reader.readexactly(8))[0]
                mask = await self.reader.readexactly(4) if masked else None
                payload = await self.reader.readexactly(length)
                if mask:
                    payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
                if opcode == 0x8:
                    self.closed = True
                    raise EOFError("WebSocket closed")
                if opcode == 0x9:
                    # Reply pong
                    m = os.urandom(4)
                    self.writer.write(struct.pack("!BB", 0x8A, 0x80 | len(payload)) + m + bytes(b ^ m[i % 4] for i, b in enumerate(payload)))
                    await self.writer.drain()
                    continue
                if opcode == 0x1:
                    return payload.decode("utf-8")

        return await asyncio.wait_for(_read_frame(), timeout=timeout)

    async def close(self):
        if self.closed:
            return
        self.closed = True
        try:
            m = os.urandom(4)
            self.writer.write(struct.pack("!BB", 0x88, 0x80) + m)
            await self.writer.drain()
        except Exception:
            pass
        try:
            self.writer.close()
            await self.writer.wait_closed()
        except Exception:
            pass


class IOSPeerModel:
    """Faithful wire-protocol & Rules.swift state machine for iOS Relay.swift."""

    def __init__(self, host_addr: str, port: int, name: str, avatar: int, is_host: bool):
        self.host_addr = host_addr
        self.port = port
        self.origin = f"http://{host_addr}:{port}"
        self.name = name
        self.avatar = avatar
        self.is_host = is_host
        self.token = str(uuid.uuid4())
        self.ws: MinimalWS | None = None
        self.code = ""
        self.page = 0
        self.round = 1
        self.rounds = 2
        self.duration = 60
        self.limit = 4
        self.wheel = False
        self.letter = ""
        self.seconds = 60
        self.cats = ["İsim", "Hayvan", "Şehir", "Eşya", "Bitki", "Ülke"]
        self.letters = list("ABCÇDEFGHİIJKLMNOÖPRSŞTUÜVYZ")
        self.players = [name]
        self.bots = []
        self.avatars = {name: avatar}
        self.entries = []
        self.answers = {}
        self.pending_submission = None
        self.replay_count = 0
        self.votes = {}
        self.remote = {}
        self.completed = {}
        self.scores = {}
        self.gains = {}
        self.details = []
        self.peers = {}  # id -> name (host)
        self.disconnected = set()  # name (host grace period)
        self.done = set()
        self.admitted = False
        self.muted = False
        self.sounds = []
        self.messages = []
        self.rematch_requests = []

    def play_sound(self, name: str):
        if not self.muted:
            self.sounds.append(name)

    def answer_text(self, player: str, idx: int) -> str:
        arr = self.answers.get(player, [])
        if idx >= len(arr):
            return ""
        val = arr[idx]
        return "" if val == "Cevap yok" or not val.strip() else val

    def merge_roster(self, humans, avatar_map, bot_list):
        if bot_list is not None:
            self.bots = []
            for b in bot_list[:10]:
                bn = b.get("name", "")
                if bn and bn not in self.bots:
                    self.bots.append(bn)
                    self.avatars[bn] = int(b.get("avatar", 0))
        if isinstance(humans, list) and self.name in humans:
            merged = list(humans)
            for bn in self.bots:
                if bn not in merged:
                    merged.append(bn)
            self.players = merged
        elif bot_list is not None:
            for bn in self.bots:
                if bn not in self.players:
                    self.players.append(bn)
        if isinstance(avatar_map, dict):
            for p, av in avatar_map.items():
                self.avatars[p] = int(av)

    def apply_remote_votes(self, raw_votes: dict):
        for compound, val in raw_votes.items():
            parts = compound.split("|", 2)
            if len(parts) != 3:
                continue
            voter, owner, cat = parts
            if voter not in self.players or owner not in self.players or cat not in self.cats:
                continue
            ci = self.cats.index(cat)
            if not self.answer_text(owner, ci):
                continue
            yes = val == "yes"
            self.remote.setdefault(voter, {}).setdefault(owner, {})[ci] = yes
            if voter == self.name:
                self.votes.setdefault(owner, {})[ci] = yes

    def serialized_votes(self) -> dict:
        out = {}
        for voter, by_owner in self.remote.items():
            for owner, by_cat in by_owner.items():
                for ci, yes in by_cat.items():
                    if 0 <= ci < len(self.cats):
                        out[f"{voter}|{owner}|{self.cats[ci]}"] = "yes" if yes else "no"
        return out

    def snapshot(self, kind: str) -> dict:
        return {
            "type": kind,
            "round": self.round,
            "players": list(self.players),
            "cats": list(self.cats),
            "roomId": self.code,
            "letter": self.letter,
            "duration": self.duration,
            "wheel": "on" if self.wheel else "off",
            "letters": list(self.letters),
            "playerLimit": self.limit,
            "avatars": dict(self.avatars),
            "totalRounds": self.rounds,
            "scores": dict(self.scores),
            "bots": [],
        }

    def rows(self, words: list[str]) -> list[dict]:
        return [{"cat": c, "val": w} for c, w in zip(self.cats, words)]

    def parse_answers(self, raw: dict) -> dict:
        out = {}
        for p, arr in (raw or {}).items():
            if not isinstance(arr, list):
                continue
            by_cat = {r.get("cat"): (r.get("val") or "").strip() for r in arr if isinstance(r, dict)}
            out[p] = [by_cat.get(c, "") for c in self.cats]
        return out

    async def connect(self, code: str):
        self.code = code
        self.ws = await MinimalWS.connect(
            self.host_addr, self.port, f"/api/room-relay/{code}", self.origin
        )
        await self.ws.send_json(
            {"type": "hello", "role": "host" if self.is_host else "guest", "token": self.token}
        )

    async def post(self, data: dict, target: str | None = None):
        if not self.is_host:
            await self.ws.send_json({"type": "data", "data": data})
            return
        for pid in list(self.peers.keys()):
            if target is None or target == pid:
                await self.ws.send_json({"type": "data", "id": pid, "data": data})

    async def ping_pong_check(self):
        await self.ws.send_text("ping")
        while True:
            raw = await self.ws.recv_text()
            if raw == "pong":
                return True
            await self._handle_envelope(json.loads(raw))

    async def step_until(self, predicate, timeout: float = 10.0):
        loop = asyncio.get_running_loop()
        end = loop.time() + timeout
        while not predicate():
            rem = end - loop.time()
            if rem <= 0:
                raise TimeoutError(f"Condition timed out (page={self.page}, msgs={self.messages[-5:]})")
            raw = await self.ws.recv_text(timeout=rem)
            if raw == "pong":
                continue
            await self._handle_envelope(json.loads(raw))

    async def _handle_envelope(self, m: dict):
        mtype = m.get("type")
        pid = m.get("id", "")
        if mtype == "ready":
            was = self.admitted
            if self.is_host:
                self.admitted = True
                if not was:
                    self.play_sound("sayfa")
                    self.page = 1
            else:
                if not was:
                    self.play_sound("sayfa")
                await self.post({"type": "join", "name": self.name, "avatar": self.avatar})
        elif mtype == "leave" and self.is_host:
            name = self.peers.pop(pid, None)
            if name:
                self.disconnected.add(name)
        elif mtype == "data":
            d = m.get("data", {})
            kind = d.get("type", "")
            self.messages.append(kind)
            if self.is_host:
                await self._from_guest(pid, kind, d)
            else:
                await self._from_host(kind, d)

    async def _send_current_phase(self, pid: str):
        if self.page in (2, 6, 9) and self.letter:
            sync = self.snapshot("roundSync")
            sync["remaining"] = self.seconds
            sync["answers"] = {p: self.rows(w) for p, w in self.answers.items()}
            sync["submitted"] = {p: True for p in self.answers}
            await self.post(sync, target=pid)
        elif self.page in (3, 7):
            ready = self.snapshot("answersReady")
            ready["answers"] = {p: self.rows(w) for p, w in self.answers.items()}
            ready["submitted"] = {p: True for p in self.players}
            ready["votes"] = self.serialized_votes()
            ready["votingDone"] = {p: p in self.done for p in self.players}
            await self.post(ready, target=pid)
        elif self.page == 4:
            await self.post(self._result_packet(), target=pid)
        elif self.page == 8:
            await self.post(self.snapshot("gameFinished"), target=pid)

    async def _from_guest(self, pid: str, kind: str, d: dict):
        if kind == "join":
            base = str(d.get("name", "")).strip()[:18]
            if base in self.disconnected and base in self.players and base != self.name:
                self.disconnected.discard(base)
                self.peers[pid] = base
                await self.post(self.snapshot("roomState"), target=pid)
                await self.post(self.snapshot("players"))
                await self._send_current_phase(pid)
                return
            assert self.page == 1 and len(self.players) < self.limit
            assigned = base
            suffix = 2
            while assigned in self.players:
                tail = f" {suffix}"
                assigned = base[: max(1, 18 - len(tail))] + tail
                suffix += 1
            self.peers[pid] = assigned
            self.players.append(assigned)
            self.avatars[assigned] = int(d.get("avatar", 0))
            self.play_sound("katil")
            if assigned != base:
                await self.post({"type": "nameAssigned", "name": assigned}, target=pid)
            await self.post(self.snapshot("roomState"), target=pid)
            await self.post(self.snapshot("players"))
            return
        p = self.peers.get(pid)
        if not p:
            return
        if kind == "requestRematch" and self.page == 8:
            self.rematch_requests.append(p)
            return
        if kind == "rushCountdown" and d.get("round") == self.round:
            rem = min(15, max(1, int(d.get("remaining", 15))))
            if self.page in (2, 6, 9) and self.seconds > rem:
                self.seconds = rem
                self.play_sound("dur")
                await self.post({"type": "rushCountdown", "sender": p, "round": self.round, "remaining": rem})
            return
        if kind == "answers" and d.get("round") == self.round:
            parsed = self.parse_answers(d.get("answers", {}))
            if p in parsed and p not in self.answers:
                self.answers[p] = parsed[p]
                sub = {k: True for k in self.answers}
                await self.post({"type": "answerAck", "player": p, "round": self.round, "submitted": sub}, target=pid)
                await self.post({"type": "submissionStatus", "round": self.round, "submitted": sub})
                await self._advance()
        elif kind == "vote" and d.get("round") == self.round and self.page in (3, 7):
            owner = d.get("owner") or d.get("answer")
            cat = d.get("cat")
            if owner in self.players and cat in self.cats:
                ci = self.cats.index(cat)
                yes = bool(d.get("correct"))
                self.remote.setdefault(p, {}).setdefault(owner, {})[ci] = yes
                await self.post({
                    "type": "voteUpdate", "round": self.round, "voter": p,
                    "answer": owner, "owner": owner, "cat": cat, "correct": yes
                })
        elif kind == "votingDone" and d.get("round") == self.round and self.page in (3, 7):
            self.done.add(p)
            self.completed = {pl: pl in self.done for pl in self.players}
            await self.post({"type": "votingProgress", "round": self.round, "votingDone": self.completed})
            await self._advance()

    async def _from_host(self, kind: str, d: dict):
        if kind == "rematch":
            self.round = 1
            self.scores = {}
            self.letter = ""
            self.page = 1
            return
        if kind == "nameAssigned":
            self.name = d["name"]
            return
        self.merge_roster(d.get("players"), d.get("avatars"), d.get("bots"))
        if kind in ("roomState", "gameSettings", "start", "roundStart", "roundSync"):
            if "duration" in d: self.duration = int(d["duration"])
            if "playerLimit" in d: self.limit = int(d["playerLimit"])
            if "totalRounds" in d: self.rounds = int(d["totalRounds"])
            if "wheel" in d: self.wheel = d["wheel"] != "off"
        if kind == "roomState":
            assert str(d.get("roomId")) == self.code
            self.admitted = True
            if self.page in (0, 5):
                self.page = 1
            if d.get("cats"):
                self.cats = list(d["cats"])
        elif kind == "rushCountdown":
            rem = min(15, max(1, int(d.get("remaining", 15))))
            if self.page in (2, 6, 9) and self.seconds > rem:
                self.seconds = rem
                self.play_sound("dur")
        elif kind == "ping":
            phase = {1: "lobby", 2: "round", 6: "waiting-players", 3: "voting", 7: "voting", 4: "results", 8: "results"}.get(self.page, "lobby")
            await self.post({"type": "pong", "round": self.round, "phase": phase, "submitted": self.page == 6})
        elif kind == "roundStart":
            self.round = int(d.get("round", self.round))
            self.letter = d["letter"]
            if d.get("cats"): self.cats = list(d["cats"])
            self.entries = [""] * len(self.cats)
            self.answers = {}
            self.pending_submission = None
            self.votes = {}
            self.remote = {}
            self.seconds = int(d.get("remaining", self.duration))
            self.page = 2
            self.play_sound("harf")
        elif kind == "roundSync":
            r = int(d.get("round", self.round))
            lt = d["letter"]
            sub = d.get("submitted") or {}
            # Capture local pending submission BEFORE overwriting self.answers
            matching_pending = None
            if self.pending_submission and self.pending_submission["round"] == r and self.pending_submission["letter"] == lt:
                matching_pending = self.pending_submission
            elif self.page == 6 and self.round == r and self.letter == lt and self.name in self.answers:
                matching_pending = {"round": r, "letter": lt, "words": list(self.answers[self.name])}
            keep_draft = self.round == r and self.letter == lt and len(self.entries) == len(self.cats) and self.page in (2, 6, 9)
            if isinstance(d.get("answers"), dict):
                self.answers = self.parse_answers(d.get("answers"))
            self.completed = dict(sub)
            if sub.get(self.name) is True:
                self.pending_submission = None
                if self.name not in self.answers and matching_pending:
                    self.answers[self.name] = list(matching_pending["words"])
                self.round = r
                self.letter = lt
                self.seconds = int(d.get("remaining", self.seconds))
                self.page = 6
                return
            if matching_pending:
                self.pending_submission = matching_pending
                self.answers[self.name] = list(matching_pending["words"])
                self.round = r
                self.letter = lt
                self.seconds = int(d.get("remaining", self.seconds))
                self.page = 6
                self.replay_count += 1
                await self.post({
                    "type": "answers", "round": r, "from": self.name,
                    "answers": {self.name: self.rows(matching_pending["words"])},
                    "submitted": {self.name: True}, "players": self.players
                })
                return
            if keep_draft:
                self.pending_submission = None
                self.seconds = int(d.get("remaining", self.seconds))
                self.page = 2
                return
            self.pending_submission = None
            self.round = r
            self.letter = lt
            self.entries = [""] * len(self.cats)
            self.seconds = int(d.get("remaining", self.duration))
            self.page = 2
        elif kind == "answersReady":
            self.round = int(d.get("round", self.round))
            self.pending_submission = None
            if d.get("letter"): self.letter = d["letter"]
            if d.get("cats"): self.cats = list(d["cats"])
            self.answers = self.parse_answers(d.get("answers", {}))
            self.votes = {}
            self.remote = {}
            if isinstance(d.get("votes"), dict):
                self.apply_remote_votes(d["votes"])
            self.completed = dict(d.get("votingDone") or {})
            self.page = 7 if self.completed.get(self.name) else 3
        elif kind == "voteUpdate":
            voter = d.get("voter")
            owner = d.get("owner") or d.get("answer")
            cat = d.get("cat")
            if voter in self.players and owner in self.players and cat in self.cats:
                ci = self.cats.index(cat)
                self.remote.setdefault(voter, {}).setdefault(owner, {})[ci] = bool(d.get("correct"))
        elif kind in ("votingResult", "gameFinished"):
            self.round = int(d.get("round", self.round))
            self.pending_submission = None
            if isinstance(d.get("scores"), dict):
                self.scores = {k: float(v) for k, v in d["scores"].items()}
            if isinstance(d.get("gains"), dict):
                self.gains = {k: float(v) for k, v in d["gains"].items()}
            self.page = 8 if kind == "gameFinished" else 4
            self.play_sound("puan")

    def settle(self):
        self.gains = {}
        self.details = []
        for ci, cat in enumerate(self.cats):
            words = [self.answer_text(p, ci) for p in self.players]
            keys = [tr_key(w) for w in words]
            for j, p in enumerate(self.players):
                count = 0 if not words[j] else sum(1 for k_i, k in enumerate(keys) if words[k_i] and k == keys[j])
                marks = [self.remote[v][p][ci] for v in self.players if p in self.remote.get(v, {}) and ci in self.remote[v][p]]
                yes = sum(1 for m in marks if m)
                no = len(marks) - yes
                pts = round(1000 / count) / 100 if (count > 0 and yes > no) else 0.0
                self.gains[p] = round((self.gains.get(p, 0.0) + pts) * 100) / 100
                self.details.append({
                    "owner": p, "cat": cat, "answer": words[j] or "Cevap yok",
                    "yes": yes, "no": no, "points": pts, "approved": pts > 0, "duplicateCount": count,
                })
        for p in self.players:
            self.scores[p] = round((self.scores.get(p, 0.0) + self.gains.get(p, 0.0)) * 100) / 100
        self.page = 4

    def _result_packet(self) -> dict:
        pkt = self.snapshot("votingResult")
        pkt["details"] = self.details
        pkt["gains"] = self.gains
        return pkt

    async def _advance(self):
        if self.page == 6 and all(p in self.answers for p in self.players):
            data = self.snapshot("answersReady")
            data["answers"] = {p: self.rows(w) for p, w in self.answers.items()}
            data["submitted"] = {p: True for p in self.players}
            data["votes"] = self.serialized_votes()
            data["votingDone"] = {p: p in self.done for p in self.players}
            await self.post(data)
            self.page = 3
        elif self.page == 7 and all(p in self.done for p in self.players):
            self.settle()
            self.play_sound("puan")
            await self.post(self._result_packet())

    async def host_start_round(self, letter: str):
        if self.page == 1:
            await self.post(self.snapshot("start"))
        elif self.page == 4:
            if self.round >= self.rounds:
                self.page = 8
                await self.post(self.snapshot("gameFinished"))
                return
            self.round += 1
        self.letter = letter
        self.answers = {}
        self.votes = {}
        self.remote = {}
        self.done = set()
        self.seconds = self.duration
        self.page = 2
        self.play_sound("harf")
        await self.post(self.snapshot("roundStart"))

    async def submit_answers(self, words: list[str]):
        self.entries = list(words)
        self.answers[self.name] = list(words)
        self.play_sound("gonder")
        if self.seconds > 15:
            self.seconds = 15
            self.play_sound("dur")
            await self.post({"type": "rushCountdown", "sender": self.name, "round": self.round, "remaining": 15})
        self.page = 6
        if self.is_host:
            data = self.snapshot("answers")
            data["answers"] = {p: self.rows(w) for p, w in self.answers.items()}
            data["submitted"] = {p: True for p in self.answers}
            await self.post(data)
            await self._advance()
        else:
            await self.post({
                "type": "answers", "round": self.round, "from": self.name,
                "answers": {self.name: self.rows(words)}, "submitted": {self.name: True}, "players": self.players
            })

    async def cast_all_votes(self, overrides: dict | None = None):
        overrides = overrides or {}
        for ci, cat in enumerate(self.cats):
            for owner in self.players:
                if not self.answer_text(owner, ci):
                    continue
                yes = overrides.get((owner, ci), True)
                self.votes.setdefault(owner, {})[ci] = yes
                self.remote.setdefault(self.name, {}).setdefault(owner, {})[ci] = yes
                await self.post({
                    "type": "voteUpdate" if self.is_host else "vote",
                    "round": self.round, "voter": self.name, "answer": owner,
                    "owner": owner, "cat": cat, "correct": yes
                })
        self.page = 7
        if self.is_host:
            self.done.add(self.name)
            self.completed = {p: p in self.done for p in self.players}
            await self.post({"type": "votingProgress", "round": self.round, "votingDone": self.completed})
            await self._advance()
        else:
            await self.post({"type": "votingDone", "round": self.round, "player": self.name})


async def run_tests():
    proc = subprocess.Popen(
        ["node", str(SERVER_SCRIPT)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        info = json.loads(proc.stdout.readline())
        assert info["ready"], info
        port = info["port"]
        base_url = f"http://127.0.0.1:{port}/"
        print(f"LOCAL_RELAY_READY {base_url}")

        # 0. Verify deterministic /api/ai-info contract (no Gemini key needed)
        ai_req = urllib.request.Request(
            base_url + "api/ai-info",
            data=json.dumps({"category": "Şehir", "answer": "Ankara", "letter": "A"}).encode("utf-8"),
            headers={"Content-Type": "application/json", "Origin": base_url.rstrip("/")},
            method="POST",
        )
        with urllib.request.urlopen(ai_req, timeout=5) as resp:
            assert resp.status == 200
            ai_body = json.loads(resp.read().decode("utf-8"))
            assert isinstance(ai_body.get("text"), str) and len(ai_body["text"]) > 0
        print("PASS ai-info deterministic contract (HTTP 200, text present)")

        # 0b. Verify Origin mismatch rejection on /api/room-relay/
        try:
            await MinimalWS.connect("127.0.0.1", port, "/api/room-relay/111111", "https://evil.example")
            raise AssertionError("Expected 403 for wrong Origin")
        except RuntimeError as exc:
            assert "403" in str(exc)
        print("PASS room-relay Origin enforcement (403 on foreign Origin)")

        async with async_playwright() as p:
            browser = await p.chromium.launch(
                headless=True,
                executable_path=CHROME_PATH,
                args=["--no-sandbox"],
            )

            async def new_web_page(path_with_query: str):
                ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
                page = await ctx.new_page()
                page.set_default_timeout(20000)
                page_errors = []
                page.on("pageerror", lambda e: page_errors.append(str(e)))
                await page.route(lambda url: not url.startswith(base_url), lambda r: r.abort())
                await page.goto(base_url.rstrip("/") + path_with_query, wait_until="domcontentloaded")
                return ctx, page, page_errors

            # ================================================================
            # SCENARIO 1: WEB HOST (Chrome) <-> iOS GUEST (Relay.swift model)
            # ================================================================
            ctx1, web_host, errs1 = await new_web_page(
                "/oyun?mode=create&name=WebHost&avatar=0&duration=60&wheel=off&playerLimit=4&roundLimit=3"
            )
            await web_host.wait_for_selector("#room:visible")
            await web_host.wait_for_function("() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())")
            code1 = (await web_host.inner_text("#roomCode")).strip()
            # Add a bot to verify iOS bot-roster preservation across answers packets
            await web_host.click("#botBtn")
            await web_host.wait_for_function("() => bots.length === 1")

            # Verify Web audio toggle works cleanly
            was_muted = await web_host.evaluate("() => window.SESLER.isMuted()")
            await web_host.click("#room [data-sound-toggle]")
            now_muted = await web_host.evaluate("() => window.SESLER.isMuted()")
            assert now_muted != was_muted
            await web_host.click("#room [data-sound-toggle]")
            assert (await web_host.evaluate("() => window.SESLER.isMuted()")) == was_muted

            ios_guest = IOSPeerModel("127.0.0.1", port, "iOSGuest", avatar=3, is_host=False)
            await ios_guest.connect(code1)
            await ios_guest.step_until(lambda: ios_guest.admitted and "Bot 1" in ios_guest.players)
            assert await ios_guest.ping_pong_check()
            assert ios_guest.players == ["WebHost", "iOSGuest", "Bot 1"]
            assert "sayfa" in ios_guest.sounds
            print("PASS S1 join, ping/pong, bot roster synced:", ios_guest.players)

            # Start Round 1 on Web Host
            await web_host.click("#startBtn")
            await web_host.wait_for_selector("#answers input:visible")
            await ios_guest.step_until(lambda: ios_guest.page == 2 and bool(ios_guest.letter))
            web_letter = (await web_host.inner_text("#letter")).strip()
            assert ios_guest.letter == web_letter
            assert "harf" in ios_guest.sounds

            # iOS Guest types draft, then drops WebSocket abruptly & reconnects mid-round
            ios_guest.entries = [f"{web_letter}li", f"{web_letter}slan", f"{web_letter}nkara", "", "", ""]
            await ios_guest.ws.close()
            await ios_guest.connect(code1)
            await ios_guest.step_until(lambda: "roundSync" in ios_guest.messages)
            assert ios_guest.page == 2
            assert ios_guest.entries[:3] == [f"{web_letter}li", f"{web_letter}slan", f"{web_letter}nkara"]
            assert ios_guest.name == "iOSGuest"
            print("PASS S1 iOS guest mid-round reconnect preserved draft & identity")

            # Web Host fills answers (cat 0 same as iOS -> duplicate 5 pts, cat 1 unique -> 10 pts, cat 2 blank -> 0)
            inputs = web_host.locator("#answers input")
            await inputs.nth(0).fill(f"{web_letter}li")
            await inputs.nth(1).fill(f"{web_letter}yı")
            await web_host.click("#finishBtn")

            # iOS Guest must receive rushCountdown (15s) and play 'dur', AND preserve Bot 1 even when answers omits bots
            await ios_guest.step_until(lambda: "rushCountdown" in ios_guest.messages and "answers" in ios_guest.messages)
            assert ios_guest.seconds == 15
            assert "dur" in ios_guest.sounds
            assert "Bot 1" in ios_guest.players, f"Bot dropped from roster: {ios_guest.players}"

            # iOS Guest submits answers -> transitions to voting
            await ios_guest.submit_answers(ios_guest.entries)
            assert "gonder" in ios_guest.sounds
            await web_host.wait_for_selector(".vote-player:visible")
            await ios_guest.step_until(lambda: ios_guest.page == 3)

            # Cast one vote on iOS Guest, then simulate mid-voting disconnect & reconnect!
            cat0 = ios_guest.cats[0]
            await ios_guest.post({
                "type": "vote", "round": 1, "voter": "iOSGuest",
                "answer": "WebHost", "owner": "WebHost", "cat": cat0, "correct": True
            })
            await asyncio.sleep(0.2)
            ios_guest.messages.clear()
            await ios_guest.ws.close()
            await ios_guest.connect(code1)
            await ios_guest.step_until(lambda: "answersReady" in ios_guest.messages)
            assert ios_guest.votes.get("WebHost", {}).get(0) is True, f"Vote not rehydrated: {ios_guest.votes}"
            print("PASS S1 iOS guest mid-voting reconnect rehydrated votes")

            # Finish voting on both Web Host and iOS Guest
            yes_btns = web_host.locator("[data-vote-action=yes]:visible")
            for btn in await yes_btns.all():
                await btn.click()
            await web_host.click("#finishBtn")
            await ios_guest.cast_all_votes()

            await web_host.wait_for_selector(".result-hero:visible")
            await ios_guest.step_until(lambda: ios_guest.page == 4)
            web_scores_r1 = await web_host.evaluate("() => netScores")
            assert abs(ios_guest.scores["WebHost"] - float(web_scores_r1["WebHost"])) < 0.001
            assert abs(ios_guest.scores["iOSGuest"] - float(web_scores_r1["iOSGuest"])) < 0.001
            assert "puan" in ios_guest.sounds
            print("PASS S1 Round 1 scoring parity:", web_scores_r1, "==", ios_guest.scores)

            # Rounds 2 and 3 -> Final -> Rematch
            # Round 2 tests lost first send replay; Round 3 tests lost host ack idempotency.
            for turn in (2, 3):
                await web_host.click(".result-next")
                await web_host.wait_for_selector("#answers input:visible")
                await ios_guest.step_until(lambda t=turn: ios_guest.page == 2 and ios_guest.round == t)
                lt = (await web_host.inner_text("#letter")).strip()
                if turn == 2:
                    # First send lost: guest enters page 6 locally while disconnected; host submits first.
                    words_r2 = [f"{lt}sel", "", "", "", "", ""]
                    ios_guest.entries = list(words_r2)
                    ios_guest.answers[ios_guest.name] = list(words_r2)
                    ios_guest.pending_submission = {"round": 2, "letter": lt, "words": list(words_r2)}
                    ios_guest.page = 6
                    await ios_guest.ws.close()
                    await web_host.locator("#answers input").nth(0).fill(f"{lt}dem")
                    await web_host.click("#finishBtn")
                    before_replay = ios_guest.replay_count
                    ios_guest.messages.clear()
                    await ios_guest.connect(code1)
                    await ios_guest.step_until(lambda: ios_guest.page == 3)
                    assert ios_guest.replay_count == before_replay + 1, "Expected 1 replay on lost first send"
                    assert ios_guest.answers.get("iOSGuest", [""])[0] == f"{lt}sel"
                    print("PASS S1 Round 2 lost-first-send replayed idempotently via roundSync")
                else:
                    # Host ack lost: guest submits while host is still typing, then reconnects before host finishes.
                    words_r3 = [f"{lt}sel", "", "", "", "", ""]
                    await ios_guest.submit_answers(words_r3)
                    await web_host.wait_for_function("() => submittedPlayers['iOSGuest'] === true")
                    # Simulate lost ack by retaining pending_submission across socket drop
                    ios_guest.pending_submission = {"round": 3, "letter": lt, "words": list(words_r3)}
                    before_replay = ios_guest.replay_count
                    ios_guest.messages.clear()
                    await ios_guest.ws.close()
                    await ios_guest.connect(code1)
                    await ios_guest.step_until(lambda: "roundSync" in ios_guest.messages)
                    assert ios_guest.page == 6
                    assert ios_guest.pending_submission is None
                    assert ios_guest.replay_count == before_replay, "Must NOT replay when host already confirmed"
                    print("PASS S1 Round 3 lost-host-ack stayed in waiting state without duplicate resend")
                    await web_host.locator("#answers input").nth(0).fill(f"{lt}dem")
                    await web_host.click("#finishBtn")
                await web_host.wait_for_selector(".vote-player:visible")
                await ios_guest.step_until(lambda: ios_guest.page == 3)
                for btn in await web_host.locator("[data-vote-action=yes]:visible").all():
                    await btn.click()
                await web_host.click("#finishBtn")
                await ios_guest.cast_all_votes()
                await web_host.wait_for_selector(".result-hero:visible")
                await ios_guest.step_until(lambda t=turn: ios_guest.page == 4 and ios_guest.round == t)
            await web_host.click(".result-next")
            await web_host.wait_for_selector(".final-hero:visible")
            await ios_guest.step_until(lambda: ios_guest.page == 8)
            web_final = await web_host.evaluate("() => netScores")
            assert abs(ios_guest.scores["WebHost"] - float(web_final["WebHost"])) < 0.001
            assert abs(ios_guest.scores["iOSGuest"] - float(web_final["iOSGuest"])) < 0.001

            # Test mute suppression on iOS model
            ios_guest.muted = True
            prev_sound_count = len(ios_guest.sounds)
            ios_guest.play_sound("dokun")
            assert len(ios_guest.sounds) == prev_sound_count

            # Rematch from Web Host
            await web_host.click("#rematchBtn")
            await ios_guest.step_until(lambda: "rematch" in ios_guest.messages)
            assert ios_guest.round == 1 and ios_guest.scores == {}
            assert errs1 == [], f"Web Host pageerrors: {errs1}"
            await ios_guest.ws.close()
            await ctx1.close()
            print("PASS S1 complete (Web Host <-> iOS Guest)")

            # ================================================================
            # SCENARIO 2: iOS HOST (Relay.swift model) <-> WEB GUEST (Chrome)
            # ================================================================
            ios_host = IOSPeerModel("127.0.0.1", port, "iOSHost", avatar=1, is_host=True)
            code2 = str(random.randint(200000, 899999))
            await ios_host.connect(code2)
            await ios_host.step_until(lambda: ios_host.admitted and ios_host.page == 1)
            assert await ios_host.ping_pong_check()

            ctx2, web_guest, errs2 = await new_web_page(
                f"/oyun?mode=join&name=WebGuest&code={code2}&avatar=2"
            )

            await ios_host.step_until(lambda: "WebGuest" in ios_host.players)
            await web_guest.wait_for_selector("#room:visible")
            await web_guest.wait_for_function("() => Object.keys(onlinePlayers).length === 2")
            assert "katil" in ios_host.sounds
            print("PASS S2 Web guest joined iOS host:", ios_host.players)

            # Sync lobby settings from iOS host
            ios_host.rounds = 3
            ios_host.duration = 60
            ios_host.wheel = False
            await ios_host.post(ios_host.snapshot("gameSettings"))
            await web_guest.wait_for_function("() => Number(document.getElementById('roundLimit')?.value) === 3")

            # Start Round 1 on iOS Host
            await ios_host.host_start_round("A")
            await web_guest.wait_for_selector("#answers input:visible")
            assert (await web_guest.inner_text("#letter")).strip() == "A"

            # Web Guest fills draft, then drops WebSocket abruptly & auto-reconnects mid-round!
            await web_guest.locator("#answers input").nth(0).fill("Ali")
            await web_guest.locator("#answers input").nth(1).fill("Aslan")
            await web_guest.evaluate("() => { window._oldWs = peer.socket; peer.socket.close(4001, 'TestDrop'); }")
            # Pump iOS host messages while Web Guest reconnects and reclaims its slot
            await ios_host.step_until(lambda: "WebGuest" in ios_host.disconnected, timeout=10.0)
            await ios_host.step_until(lambda: "WebGuest" not in ios_host.disconnected and "WebGuest" in ios_host.peers.values(), timeout=15.0)
            await web_guest.wait_for_function("() => peer?.socket !== window._oldWs && peer?.socket?.readyState === 1 && hostPeer?.admitted")
            assert (await web_guest.locator("#answers input").nth(0).input_value()) == "Ali"
            assert (await web_guest.evaluate("() => me")) == "WebGuest"
            print("PASS S2 Web guest mid-round reconnect reclaimed slot on iOS host with draft preserved")

            # Web Guest submits answers (Ali = duplicate with iOSHost -> 5 pts; Aslan = unique -> 10 pts)
            await web_guest.click("#finishBtn")
            await ios_host.step_until(lambda: "WebGuest" in ios_host.answers)
            assert ios_host.seconds == 15
            assert "dur" in ios_host.sounds

            # iOS Host submits answers (Ali = duplicate, At = unique -> 10 pts, Adana = will be tied 1 yes / 1 no -> 0 pts)
            await ios_host.submit_answers(["Ali", "At", "Adana", "", "", ""])
            await web_guest.wait_for_selector(".vote-player:visible")

            # Web Guest votes YES on everything EXCEPT rejects iOSHost's "Adana" (to test 1 yes / 1 no tie = 0 pts!)
            await web_guest.evaluate("""() => {
                for (const row of document.querySelectorAll('.vote-player:not(.empty-answer)')) {
                    const val = (row.querySelector('.vote-value')?.textContent || '').trim();
                    const action = val === 'Adana' ? 'no' : 'yes';
                    row.querySelector(`[data-vote-action=${action}]`)?.click();
                }
            }""")
            await web_guest.click("#finishBtn")
            await ios_host.step_until(lambda: "WebGuest" in ios_host.done)

            # iOS Host approves all non-empty answers (making Adana 1 yes + 1 no = tie -> 0 pts)
            await ios_host.cast_all_votes()
            assert ios_host.page == 4
            # Expected:
            # WebGuest: Ali (5) + Aslan (10) = 15
            # iOSHost: Ali (5) + At (10) + Adana (0, tie 1-1) = 15
            assert ios_host.gains["WebGuest"] == 15.0, ios_host.gains
            assert ios_host.gains["iOSHost"] == 15.0, ios_host.gains

            await web_guest.wait_for_selector(".result-hero:visible")
            web_guest_scores = await web_guest.evaluate("() => netScores")
            assert float(web_guest_scores["WebGuest"]) == 15.0, web_guest_scores
            assert float(web_guest_scores["iOSHost"]) == 15.0, web_guest_scores
            print("PASS S2 Round 1 scoring parity (duplicate=5, unique=10, tie=0):", web_guest_scores)

            # Rounds 2 & 3 -> Final -> Rematch request -> Rematch -> returnMenu
            for next_letter, guest_w, host_w in (("B", "Berk", "Bora"), ("C", "Cem", "Can")):
                await ios_host.host_start_round(next_letter)
                await web_guest.wait_for_function(
                    f"() => document.getElementById('letter')?.textContent?.trim() === '{next_letter}'"
                )
                await web_guest.locator("#answers input").nth(0).fill(guest_w)
                await web_guest.click("#finishBtn")
                await ios_host.step_until(lambda: "WebGuest" in ios_host.answers)
                await ios_host.submit_answers([host_w, "", "", "", "", ""])
                await web_guest.wait_for_selector(".vote-player:visible")
                for btn in await web_guest.locator("[data-vote-action=yes]:visible").all():
                    await btn.click()
                await web_guest.click("#finishBtn")
                await ios_host.step_until(lambda: "WebGuest" in ios_host.done)
                await ios_host.cast_all_votes()
                await web_guest.wait_for_selector(".result-hero:visible")

            # Advance to Final
            await ios_host.host_start_round("D")
            assert ios_host.page == 8
            await web_guest.wait_for_selector(".final-hero:visible")
            final_scores = await web_guest.evaluate("() => netScores")
            assert float(final_scores["WebGuest"]) == 35.0 and float(final_scores["iOSHost"]) == 35.0

            # Web Guest requests rematch
            await web_guest.click("#rematchBtn")
            await ios_host.step_until(lambda: "WebGuest" in ios_host.rematch_requests)
            # iOS Host triggers rematch + round 1
            ios_host.round = 1
            ios_host.scores = {}
            ios_host.page = 1
            await ios_host.post(ios_host.snapshot("rematch"))
            await ios_host.host_start_round("K")
            await web_guest.wait_for_function("() => document.getElementById('letter')?.textContent?.trim() === 'K'")
            assert (await web_guest.evaluate("() => Number(netScores.WebGuest || 0)")) == 0

            # Host returns to menu -> Web Guest must exit cleanly
            await ios_host.post({"type": "returnMenu", "from": "iOSHost"})
            await web_guest.wait_for_selector("#home-exited")
            assert errs2 == [], f"Web Guest pageerrors: {errs2}"
            await ios_host.ws.close()
            await ctx2.close()
            await browser.close()
            print("PASS S2 complete (iOS Host <-> Web Guest)")
            print("ALL COMPATIBILITY CHECKS PASSED")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    asyncio.run(run_tests())
