#!/usr/bin/env python3
"""Independent stdlib-only regression tests for the simulator smoke local-relay harness.

Compatible with Python 3.9+ (including Apple Xcode CLT /usr/bin/python3 on macOS CI)
with zero third-party packages.

Verifies:
1. parse-relay-ready.py rejects noise, malformed JSON, unterminated lines,
   ready=false/non-bool, bool/float/string/out-of-range ports, and extracts
   valid completed JSON lines in both relay and peer modes.
2. Live local-relay-server.mjs (with merged stderr warnings) + parse-relay-ready.py
   + HTTP GET http://127.0.0.1:<port>/ + live sim-relay-peer.mjs + guest WS flow.
3. check-sim-smoke.sh has no silent XCTSkip fallback and verifies
   testDebugLocalRelayRoomRoundAndVoting passed.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import importlib.util
import json
import os
import pathlib
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request

sys.dont_write_bytecode = True

SCRIPTS_DIR = pathlib.Path(__file__).resolve().parent
IOS_DIR = SCRIPTS_DIR.parent


class LoopbackWS:
    """Minimal stdlib RFC6455 text WebSocket client for loopback harness tests."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        self.reader = reader
        self.writer = writer

    @classmethod
    async def connect(cls, host: str, port: int, path: str, origin: str) -> LoopbackWS:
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
        header = await reader.readuntil(b"\r\n\r\n")
        status_line = header.split(b"\r\n", 1)[0].decode("utf-8", errors="replace")
        if "101" not in status_line:
            writer.close()
            raise RuntimeError(f"WS handshake failed: {status_line}")
        expected = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        ).decode("ascii")
        if expected.encode("ascii") not in header:
            writer.close()
            raise RuntimeError("Invalid Sec-WebSocket-Accept")
        return cls(reader, writer)

    async def send_json(self, obj: dict) -> None:
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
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

    async def recv_text(self, timeout: float = 5.0) -> str:
        async def _read() -> str:
            while True:
                b0, b1 = await self.reader.readexactly(2)
                opcode = b0 & 0x0F
                masked = (b1 & 0x80) != 0
                length = b1 & 0x7F
                if length == 126:
                    (length,) = struct.unpack("!H", await self.reader.readexactly(2))
                elif length == 127:
                    (length,) = struct.unpack("!Q", await self.reader.readexactly(8))
                mask = await self.reader.readexactly(4) if masked else b""
                payload = await self.reader.readexactly(length)
                if masked:
                    payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
                if opcode == 0x1:
                    return payload.decode("utf-8")
                if opcode == 0x9:
                    # Reply to ping with masked pong.
                    m = os.urandom(4)
                    hdr = struct.pack("!BB", 0x8A, 0x80 | len(payload))
                    self.writer.write(hdr + m + bytes(b ^ m[i % 4] for i, b in enumerate(payload)))
                    await self.writer.drain()
                elif opcode == 0x8:
                    raise EOFError("WebSocket closed")

        return await asyncio.wait_for(_read(), timeout=timeout)

    async def close(self) -> None:
        try:
            self.writer.close()
            await self.writer.wait_closed()
        except OSError:
            pass


def load_module(name: str, path: pathlib.Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def test_parser_fixtures() -> None:
    parser = load_module("parse_relay_ready", SCRIPTS_DIR / "parse-relay-ready.py")

    bad_fixtures = [
        "",
        "(node:1234) [MODULE_TYPELESS_PACKAGE_JSON] Warning: Module type not specified\n",
        '{"ready":true,"port":49152}',  # unterminated trailing line (no newline)
        '{"ready":false,"port":49152}\n',
        '{"ready":"true","port":49152}\n',
        '{"ready":1,"port":49152}\n',
        '{"ready":true,"port":true}\n',
        '{"ready":true,"port":false}\n',
        '{"ready":true,"port":"49152"}\n',
        '{"ready":true,"port":49152.0}\n',
        '{"ready":true,"port":0}\n',
        '{"ready":true,"port":-1}\n',
        '{"ready":true,"port":65536}\n',
        '{"ready":true}\n',
        '["ready",49152]\n',
        "{not json at all\n",
    ]
    for sample in bad_fixtures:
        assert parser.parse_relay_port(sample) is None, f"Should reject relay fixture: {sample!r}"

    noisy_valid = (
        "(node:42) [MODULE_TYPELESS_PACKAGE_JSON] Warning: Module type is not specified\n"
        "{malformed\n"
        '{"ready":false,"port":1234}\n'
        '{"ready":true,"port":true}\n'
        '{"ready":true,"port":70000}\n'
        '{"ready":true,"port":43210,"origin":"http://127.0.0.1:43210"}\n'
        '{"partial":'
    )
    assert parser.parse_relay_port(noisy_valid) == 43210
    assert parser.parse_relay_port('{"ready":true,"port":1}\n') == 1
    assert parser.parse_relay_port('{"ready":true,"port":65535}\n') == 65535

    assert not parser.parse_peer_ready('{"peerReady":true,"roomCode":"654321"}', "654321")
    assert not parser.parse_peer_ready('{"peerReady":false,"roomCode":"654321"}\n', "654321")
    assert not parser.parse_peer_ready('{"peerReady":1,"roomCode":"654321"}\n', "654321")
    assert not parser.parse_peer_ready('{"peerReady":true,"roomCode":"111111"}\n', "654321")
    assert parser.parse_peer_ready(
        "(node:99) Warning: noisy stderr\n"
        '{"peerReady":true,"roomCode":"654321","hostName":"SimHost"}\n',
        "654321",
    )

    with tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False) as tf:
        tf.write(noisy_valid)
        tf_path = tf.name
    try:
        res = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / "parse-relay-ready.py"), "--mode", "relay", tf_path],
            capture_output=True, text=True, check=False,
        )
        assert res.returncode == 0 and res.stdout.strip() == "43210", f"CLI failed: {res}"
    finally:
        os.unlink(tf_path)

    print("PASS parser fixtures (noise, malformed, unterminated, false/bool/out-of-range, peer mode, CLI)")


async def test_live_relay_and_peer() -> None:
    with tempfile.TemporaryDirectory(prefix="isimsehir-harness-test.") as tmpdir:
        relay_log = os.path.join(tmpdir, "local-relay.log")
        peer_log = os.path.join(tmpdir, "sim-relay-peer.log")
        room_code = "654321"

        with open(relay_log, "wb") as rfh:
            relay_proc = subprocess.Popen(
                ["node", str(SCRIPTS_DIR / "local-relay-server.mjs")],
                cwd=str(IOS_DIR),
                stdout=rfh,
                stderr=subprocess.STDOUT,
            )
        peer_proc = None
        try:
            port = None
            for _ in range(60):
                res = subprocess.run(
                    [sys.executable, str(SCRIPTS_DIR / "parse-relay-ready.py"), "--mode", "relay", relay_log],
                    capture_output=True, text=True, check=False,
                )
                if res.returncode == 0 and res.stdout.strip().isdigit():
                    port = int(res.stdout.strip())
                    break
                if relay_proc.poll() is not None:
                    break
                time.sleep(0.15)
            assert port is not None and 1 <= port <= 65535, f"Relay failed: {open(relay_log, encoding='utf-8', errors='replace').read()}"

            with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=3) as resp:
                assert resp.status == 200
                body = resp.read().decode("utf-8")
                assert "Ana Menü" in body
            print(f"PASS live local-relay-server.mjs readiness & HTTP 200 on 127.0.0.1:{port}")

            peer_env = os.environ.copy()
            peer_env.update({"RELAY_PORT": str(port), "ROOM_CODE": room_code, "HOST_NAME": "SimHost"})
            with open(peer_log, "wb") as pfh:
                peer_proc = subprocess.Popen(
                    ["node", str(SCRIPTS_DIR / "sim-relay-peer.mjs")],
                    cwd=str(IOS_DIR),
                    env=peer_env,
                    stdout=pfh,
                    stderr=subprocess.STDOUT,
                )
            peer_ready = False
            for _ in range(60):
                res = subprocess.run(
                    [sys.executable, str(SCRIPTS_DIR / "parse-relay-ready.py"), "--mode", "peer", "--room", room_code, peer_log],
                    capture_output=True, text=True, check=False,
                )
                if res.returncode == 0:
                    peer_ready = True
                    break
                if peer_proc.poll() is not None:
                    break
                time.sleep(0.15)
            assert peer_ready, f"sim-relay-peer.mjs not ready: {open(peer_log, encoding='utf-8', errors='replace').read()}"

            ws = await LoopbackWS.connect("127.0.0.1", port, f"/api/room-relay/{room_code}", f"http://127.0.0.1:{port}")
            await ws.send_json({"type": "hello", "role": "guest", "token": "11111111-2222-3333-4444-555555555555"})
            assert json.loads(await ws.recv_text(5))["type"] == "ready"
            await ws.send_json({"type": "data", "data": {"type": "join", "name": "SimGuest", "avatar": 1}})

            saw_round = False
            for _ in range(10):
                m = json.loads(await ws.recv_text(5))
                if m.get("type") == "data" and m["data"].get("type") == "roundStart":
                    saw_round = True
                    assert m["data"]["letter"] == "A"
                    break
            assert saw_round, "Did not receive roundStart from sim-relay-peer.mjs"

            await ws.send_json({
                "type": "data",
                "data": {
                    "type": "answers",
                    "round": 1,
                    "from": "SimGuest",
                    "answers": {"SimGuest": [{"cat": "İsim", "val": "Ali"}, {"cat": "Şehir", "val": "Ankara"}]},
                    "submitted": {"SimGuest": True},
                    "players": ["SimHost", "SimGuest"],
                },
            })
            saw_ready = False
            for _ in range(10):
                m = json.loads(await ws.recv_text(5))
                if m.get("type") == "data" and m["data"].get("type") == "answersReady":
                    saw_ready = True
                    break
            assert saw_ready, "Did not receive answersReady"

            for owner in ("SimHost", "SimGuest"):
                for cat in ("İsim", "Şehir"):
                    await ws.send_json({
                        "type": "data",
                        "data": {"type": "vote", "round": 1, "voter": "SimGuest", "owner": owner, "cat": cat, "correct": True},
                    })
            await ws.send_json({"type": "data", "data": {"type": "votingDone", "round": 1, "player": "SimGuest"}})

            result = None
            for _ in range(15):
                m = json.loads(await ws.recv_text(5))
                if m.get("type") == "data" and m["data"].get("type") == "votingResult":
                    result = m["data"]
                    break
            assert result is not None, "Did not receive votingResult"
            assert result["scores"] == {"SimHost": 15, "SimGuest": 15}, f"Unexpected scores: {result['scores']}"
            await ws.close()
            print("PASS live sim-relay-peer.mjs round/voting/scoring E2E:", result["scores"])
        finally:
            if peer_proc is not None:
                peer_proc.terminate()
                try:
                    peer_proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    peer_proc.kill()
            relay_proc.terminate()
            try:
                relay_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                relay_proc.kill()


def test_web_peer_parser_and_dry_run() -> None:
    parser_mod = load_module("parse_relay_ready", SCRIPTS_DIR / "parse-relay-ready.py")
    assert parser_mod.parse_web_peer_ready('{"ready":true,"mode":"web-host","room":"654321"}\n', "web-host") == "654321"
    assert parser_mod.parse_web_peer_ready('{"ready":true,"mode":"web-host","room":"123"}\n', "web-host") is None
    assert parser_mod.parse_web_peer_ready('{"ready":true,"mode":"web-guest"}\n', "web-guest") == "ready"
    assert parser_mod.parse_web_peer_ready('{"ready":false,"mode":"web-guest"}\n', "web-guest") is None
    assert (
        parser_mod.parse_web_peer_ready('{"ready":true,"mode":"web-host-lifecycle","room":"654321"}\n', "web-host-lifecycle")
        == "654321"
    )
    assert parser_mod.parse_web_peer_ready('{"ready":true,"mode":"web-guest-lifecycle"}\n', "web-guest-lifecycle") == "ready"

    pw_python = os.environ.get("PLAYWRIGHT_PYTHON") or sys.executable
    repo_root = IOS_DIR.parent
    with tempfile.TemporaryDirectory(prefix="sim-real-web-dryrun-") as tmpdir:
        relay_log = pathlib.Path(tmpdir) / "relay.log"
        out_dir = pathlib.Path(tmpdir) / "artifacts"
        with open(relay_log, "w", encoding="utf-8") as rf:
            relay_proc = subprocess.Popen(
                ["node", str(SCRIPTS_DIR / "local-relay-server.mjs")],
                cwd=str(repo_root),
                stdout=rf,
                stderr=subprocess.STDOUT,
            )
        try:
            port = None
            for _ in range(60):
                port = parser_mod.parse_relay_port(relay_log.read_text(encoding="utf-8", errors="replace"))
                if port is not None:
                    break
                time.sleep(0.15)
            assert port is not None, f"local-relay-server.mjs did not become ready: {relay_log.read_text()}"

            # Verify /api/_test-coord/ mailbox roundtrip
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/_test-coord/smoke-check",
                data=json.dumps({"ok": True}).encode("utf-8"),
                headers={"content-type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                assert resp.status == 200
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/_test-coord/smoke-check", timeout=5) as resp:
                assert json.loads(resp.read().decode("utf-8")) == {"ok": True}

            # 1) All 4 gates dry-run (D1_GAMEPLAY, D2_GAMEPLAY, D1_LIFECYCLE, D2_LIFECYCLE):
            #    startup_delay_s (24s) STRICTLY EXCEEDS gameplay_timeout (22s), while startup_timeout (35s) accommodates startup;
            #    fg_delay_s (18s) STRICTLY EXCEEDS the 15s product rush countdown while staying inside gameplay_timeout (22s),
            #    proving BOTH lifecycle gates hold submission until validated foreground-verified handshake arrives!
            res = subprocess.run(
                [
                    pw_python,
                    "-u",
                    str(SCRIPTS_DIR / "sim-real-web-peer.py"),
                    "--mode",
                    "self-test",
                    "--port",
                    str(port),
                    "--output-dir",
                    str(out_dir),
                    "--startup-timeout",
                    "35",
                    "--gameplay-timeout",
                    "22",
                    "--startup-delay-s",
                    "24",
                    "--fg-delay-s",
                    "18",
                ],
                cwd=str(repo_root),
                capture_output=True,
                text=True,
                timeout=240,
            )
            assert res.returncode == 0, f"4-gate real-web dry-run failed (rc={res.returncode}):\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
            assert "PASS [RealWeb:web-host]" in res.stdout
            assert "PASS [RealWeb:web-guest]" in res.stdout
            assert "PASS [RealWeb:web-host-lifecycle]" in res.stdout
            assert "PASS [RealWeb:web-guest-lifecycle]" in res.stdout
            assert "PASS [RealWeb:self-test]" in res.stdout
            assert "startup_delay_s=24.0" in res.stdout
            assert "fg_delay_s=18.0" in res.stdout
            assert "round1_peer_ready_to_submit_verified" in res.stdout
            assert "round2_peer_ready_to_submit_verified" in res.stdout
            assert "round1_host_ready_to_submit_verified" in res.stdout
            assert "round2_host_ready_to_submit_verified" in res.stdout
            assert "d1_lifecycle_foreground_verified bgProof=app_state_bg" in res.stdout
            assert "d2_lifecycle_foreground_verified bgProof=springboard_icons" in res.stdout
            for fname in [
                "d1-web-host-browser.log",
                "d2-web-guest-browser.log",
                "d1-lc-web-host-browser.log",
                "d2-lc-web-guest-browser.log",
                "d1-web-host-round2-results.png",
                "d2-web-guest-round2-results.png",
                "d1-lc-web-host-round1-results.png",
                "d2-lc-web-guest-round1-results.png",
            ]:
                assert (out_dir / fname).exists(), f"Missing artifact: {fname}"

            # Negative redaction regression: raw UUID tokens AND raw guestKey (gk_...) MUST NOT appear in stdout or browser logs!
            import re
            uuid_pat = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
            gk_pat = re.compile(r"\bgk_[0-9a-fA-F]{16,}\b")
            for label, content in [
                ("self-test stdout", res.stdout),
                ("d1-web-host-browser.log", (out_dir / "d1-web-host-browser.log").read_text(encoding="utf-8")),
                ("d2-web-guest-browser.log", (out_dir / "d2-web-guest-browser.log").read_text(encoding="utf-8")),
                ("d1-lc-web-host-browser.log", (out_dir / "d1-lc-web-host-browser.log").read_text(encoding="utf-8")),
                ("d2-lc-web-guest-browser.log", (out_dir / "d2-lc-web-guest-browser.log").read_text(encoding="utf-8")),
            ]:
                assert not uuid_pat.search(content), f"Raw UUID token leaked in {label}"
                assert not gk_pat.search(content), f"Raw guestKey (gk_...) leaked in {label}"
            # Direct redaction + phase handshake validator unit checks (purely synthetic fixtures — no real/prior CI keys)
            web_mod = load_module("sim_real_web_peer_redaction", SCRIPTS_DIR / "sim-real-web-peer.py")
            sample_str = '{"token":"11111111-2222-3333-4444-555555555555","guestKey":"gk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"} raw=gk_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
            redacted_str = web_mod.redact_secrets(sample_str)
            assert not uuid_pat.search(redacted_str) and not gk_pat.search(redacted_str)
            assert "[REDACTED_TOKEN]" in redacted_str and "[REDACTED_GUEST_KEY]" in redacted_str
            redacted_dict = web_mod.redact_obj({"guestKey": "gk_cccccccccccccccccccccccccccccccc", "hostToken": "11111111-2222-3333-4444-555555555555"})
            assert redacted_dict == {"guestKey": "[REDACTED_GUEST_KEY]", "hostToken": "[REDACTED_TOKEN]"}

            # Phase handshake validator unit checks (valid + fail-closed invalid cases)
            valid_ready_r1 = {"round": 1, "letter": "A", "answersTyped": True, "timerSec": 80}
            assert web_mod.validate_peer_ready_handshake(valid_ready_r1, 1, "A", "d1-r1-peer-ready-to-submit", require_timer=True) == valid_ready_r1
            assert web_mod.validate_peer_ready_handshake({"round": 2, "letter": "B", "answersTyped": True}, 2, "B", "d1-r2-peer-ready-to-submit")["round"] == 2
            for bad_ready in [
                None,
                {},
                {"round": 2, "letter": "A", "answersTyped": True, "timerSec": 80},
                {"round": True, "letter": "A", "answersTyped": True, "timerSec": 80},
                {"round": 1, "letter": "Z", "answersTyped": True, "timerSec": 80},
                {"round": 1, "letter": "A", "answersTyped": False, "timerSec": 80},
                {"round": 1, "letter": "A", "answersTyped": True, "timerSec": 0},
                {"round": 1, "letter": "A", "answersTyped": True, "timerSec": True},
            ]:
                try:
                    web_mod.validate_peer_ready_handshake(bad_ready, 1, "A", "d1-r1-peer-ready-to-submit", require_timer=True)
                    raise AssertionError(f"Expected ValueError for bad ready handshake: {bad_ready}")
                except ValueError as err:
                    assert "INVALID_PHASE_HANDSHAKE" in str(err)

            valid_lc = {
                "round": 1,
                "letter": "A",
                "foregroundVerified": True,
                "draftsVerified": True,
                "timerBeforeSec": 80,
                "timerAfterSec": 72,
                "bgProof": "app_state_bg",
            }
            assert web_mod.validate_foreground_lifecycle_handshake(valid_lc, 1, "A", "d1-lc-r1-foreground-verified") == valid_lc
            assert web_mod.validate_foreground_lifecycle_handshake(
                {**valid_lc, "bgProof": "springboard_icons"}, 1, "A", "d2-lc-r1-foreground-verified"
            )["bgProof"] == "springboard_icons"
            for bad_lc in [
                None,
                {},
                {**valid_lc, "round": 2},
                {**valid_lc, "letter": "Z"},
                {**valid_lc, "foregroundVerified": False},
                {**valid_lc, "draftsVerified": False},
                {**valid_lc, "timerAfterSec": 0},
                {**valid_lc, "timerAfterSec": 85},
                {**valid_lc, "bgProof": ""},
                {**valid_lc, "bgProof": "waived"},
            ]:
                try:
                    web_mod.validate_foreground_lifecycle_handshake(bad_lc, 1, "A", "d1-lc-r1-foreground-verified")
                    raise AssertionError(f"Expected ValueError for bad lifecycle handshake: {bad_lc}")
                except ValueError as err:
                    assert "INVALID_PHASE_HANDSHAKE" in str(err)

            # 2) Fail-closed startup timeout + safe token/guestKey redaction check (fresh relay without any peer):
            out_fail = pathlib.Path(tmpdir) / "fail-artifacts"
            with open(pathlib.Path(tmpdir) / "relay2.log", "w", encoding="utf-8") as rf2:
                relay2 = subprocess.Popen(
                    ["node", str(SCRIPTS_DIR / "local-relay-server.mjs")],
                    cwd=str(repo_root),
                    stdout=rf2,
                    stderr=subprocess.STDOUT,
                )
            try:
                port2 = None
                for _ in range(60):
                    port2 = parser_mod.parse_relay_port(
                        (pathlib.Path(tmpdir) / "relay2.log").read_text(encoding="utf-8", errors="replace")
                    )
                    if port2 is not None:
                        break
                    time.sleep(0.15)
                assert port2 is not None
                t0 = time.monotonic()
                fail_res = subprocess.run(
                    [
                        pw_python,
                        "-u",
                        str(SCRIPTS_DIR / "sim-real-web-peer.py"),
                        "--mode",
                        "web-host",
                        "--port",
                        str(port2),
                        "--output-dir",
                        str(out_fail),
                        "--startup-timeout",
                        "2",
                        "--gameplay-timeout",
                        "15",
                    ],
                    cwd=str(repo_root),
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                elapsed = time.monotonic() - t0
                assert fail_res.returncode != 0, "Missing peer MUST fail closed, never pass"
                assert elapsed < 20.0, f"Startup timeout was not bounded: elapsed={elapsed:.1f}s"
                diag_path = out_fail / "d1-web-host-diag.json"
                log_path = out_fail / "d1-web-host-browser.log"
                assert diag_path.exists(), "Failure diag JSON missing"
                assert (out_fail / "d1-web-host-failure.png").exists(), "Failure screenshot missing"
                diag_text = diag_path.read_text(encoding="utf-8")
                log_text = log_path.read_text(encoding="utf-8")
                diag_obj = json.loads(diag_text)
                assert diag_obj["status"] == "FAIL"
                assert "STARTUP_WAIT_FOR_PEER_ENTERING" in diag_obj["phase"]
                assert "STARTUP_TIMEOUT" in diag_obj["error"]
                assert not uuid_pat.search(diag_text), f"Raw UUID token leaked in diag JSON: {diag_text}"
                assert not uuid_pat.search(log_text), f"Raw UUID token leaked in browser log: {log_text}"
                assert not gk_pat.search(diag_text), f"Raw guestKey leaked in diag JSON: {diag_text}"
                assert not gk_pat.search(log_text), f"Raw guestKey leaked in browser log: {log_text}"
            finally:
                relay2.terminate()
                try:
                    relay2.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    relay2.kill()

            # 3) Live fail-closed tests for INVALID and MISSING phase handshakes (gameplay ready + lifecycle foreground)
            async def _run_live_handshake_fail_case(case_name: str, mode_name: str) -> None:
                is_lc = mode_name == "web-host-lifecycle"
                prefix = "d1-lc" if is_lc else "d1"
                guest = "SimGuestLC" if is_lc else "SimGuest"
                out_case = pathlib.Path(tmpdir) / f"fail-hs-{mode_name}-{case_name}"
                rlog = pathlib.Path(tmpdir) / f"relay-hs-{mode_name}-{case_name}.log"
                with open(rlog, "w", encoding="utf-8") as rfh:
                    rproc = subprocess.Popen(
                        ["node", str(SCRIPTS_DIR / "local-relay-server.mjs")],
                        cwd=str(repo_root),
                        stdout=rfh,
                        stderr=subprocess.STDOUT,
                    )
                wproc = None
                ws = None
                try:
                    cport = None
                    for _ in range(60):
                        cport = parser_mod.parse_relay_port(rlog.read_text(encoding="utf-8", errors="replace"))
                        if cport is not None:
                            break
                        await asyncio.sleep(0.15)
                    assert cport is not None
                    wproc = subprocess.Popen(
                        [
                            pw_python,
                            "-u",
                            str(SCRIPTS_DIR / "sim-real-web-peer.py"),
                            "--mode",
                            mode_name,
                            "--port",
                            str(cport),
                            "--output-dir",
                            str(out_case),
                            "--guest-name",
                            guest,
                            "--startup-timeout",
                            "15",
                            "--gameplay-timeout",
                            "5",
                        ],
                        cwd=str(repo_root),
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True,
                    )
                    base_http = f"http://127.0.0.1:{cport}"
                    ready_info = await web_mod.coord_wait(base_http, f"{prefix}-web-host-ready", timeout_s=15.0)
                    code = ready_info["roomCode"]
                    await asyncio.to_thread(
                        web_mod.coord_post,
                        base_http,
                        f"{prefix}-peer-entering",
                        {"entering": True, "guestName": guest, "roomCode": code},
                    )
                    ws = await LoopbackWS.connect("127.0.0.1", cport, f"/api/room-relay/{code}", base_http)
                    await ws.send_json({"type": "hello", "role": "guest", "token": "11111111-2222-3333-4444-555555555555"})
                    assert json.loads(await ws.recv_text(5))["type"] == "ready"
                    await ws.send_json({"type": "data", "data": {"type": "join", "name": guest, "avatar": 1}})
                    r1_info = await web_mod.coord_wait(base_http, f"{prefix}-r1-web-started", timeout_s=15.0)
                    if case_name == "invalid":
                        if is_lc:
                            await asyncio.to_thread(
                                web_mod.coord_post,
                                base_http,
                                "d1-lc-r1-foreground-verified",
                                {
                                    "round": 1,
                                    "letter": str(r1_info["letter"]),
                                    "foregroundVerified": True,
                                    "draftsVerified": True,
                                    "timerBeforeSec": 80,
                                    "timerAfterSec": 75,
                                    "bgProof": "waived",
                                },
                            )
                        else:
                            await asyncio.to_thread(
                                web_mod.coord_post,
                                base_http,
                                "d1-r1-peer-ready-to-submit",
                                {
                                    "round": 1,
                                    "letter": "WRONG_" + str(r1_info["letter"]),
                                    "answersTyped": False,
                                    "timerSec": 0,
                                },
                            )
                    deadline = time.monotonic() + 20.0
                    while time.monotonic() < deadline and wproc.poll() is None:
                        await asyncio.sleep(0.2)
                    assert wproc.poll() is not None, f"{mode_name} did not exit fail-closed for {case_name} handshake"
                    assert wproc.returncode != 0, f"{mode_name} unexpectedly exited 0 for {case_name} handshake"
                    diag_text = (out_case / f"{prefix}-web-host-diag.json").read_text(encoding="utf-8")
                    log_text = (out_case / f"{prefix}-web-host-browser.log").read_text(encoding="utf-8")
                    diag = json.loads(diag_text)
                    expected_tag = "INVALID_PHASE_HANDSHAKE" if case_name == "invalid" else "PHASE_HANDSHAKE_TIMEOUT"
                    assert expected_tag in diag.get("error", ""), f"Expected {expected_tag}, got {diag}"
                    assert not uuid_pat.search(diag_text) and not gk_pat.search(diag_text)
                    assert not uuid_pat.search(log_text) and not gk_pat.search(log_text)
                finally:
                    if ws is not None:
                        try:
                            await ws.close()
                        except Exception:
                            pass
                    if wproc is not None and wproc.poll() is None:
                        wproc.terminate()
                        try:
                            wproc.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            wproc.kill()
                    rproc.terminate()
                    try:
                        rproc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        rproc.kill()

            asyncio.run(_run_live_handshake_fail_case("invalid", "web-host"))
            asyncio.run(_run_live_handshake_fail_case("invalid", "web-host-lifecycle"))
            asyncio.run(_run_live_handshake_fail_case("missing", "web-host-lifecycle"))

            print(
                "PASS real Chromium /oyun 4-gate dry-run (24s>22s startup, 18s>15s rush fg delay), "
                "fail-closed startup/invalid/missing gameplay & lifecycle handshakes & token/guestKey redaction"
            )
        finally:
            relay_proc.terminate()
            try:
                relay_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                relay_proc.kill()


def test_rush_expiration_while_background() -> None:
    """
    Separate deterministic regression on real Chromium /oyun + local RoomRelay (Linux web/relay runtime;
    distinct from native macOS Simulator evidence):
    When a guest holds both typed answers while backgrounded (tab hidden) and the host's legitimate 15s
    rushCountdown expires naturally, the guest auto-submits its exact typed answers once-only, the host
    acknowledges (answerAck + answersReady), both transition cleanly to phase='voting', and voting settles
    once-only with exact 15/15 score parity.
    """
    parser_mod = load_module("parse_relay_ready_rush", SCRIPTS_DIR / "parse-relay-ready.py")
    web_mod = load_module("sim_real_web_peer_rush", SCRIPTS_DIR / "sim-real-web-peer.py")
    from playwright.async_api import async_playwright

    repo_root = IOS_DIR.parent

    async def _run() -> None:
        with tempfile.TemporaryDirectory(prefix="sim-rush-bg-") as tmpdir:
            rlog = pathlib.Path(tmpdir) / "relay.log"
            with open(rlog, "w", encoding="utf-8") as rf:
                rproc = subprocess.Popen(
                    ["node", str(SCRIPTS_DIR / "local-relay-server.mjs")],
                    cwd=str(repo_root),
                    stdout=rf,
                    stderr=subprocess.STDOUT,
                )
            try:
                port = None
                for _ in range(60):
                    port = parser_mod.parse_relay_port(rlog.read_text(encoding="utf-8", errors="replace"))
                    if port is not None:
                        break
                    await asyncio.sleep(0.15)
                assert port is not None
                base_http = f"http://127.0.0.1:{port}"

                guest_sent: list[dict] = []
                guest_recv: list[dict] = []
                host_sent: list[dict] = []
                non_hello_raw: list[str] = []

                def _capture(bucket: list[dict], frame: str) -> None:
                    if not isinstance(frame, str) or frame in ("ping", "pong"):
                        return
                    if '"type":"hello"' not in frame:
                        non_hello_raw.append(frame)
                    try:
                        obj = json.loads(frame)
                        if isinstance(obj, dict):
                            bucket.append(obj)
                    except Exception:
                        pass

                async with async_playwright() as p:
                    browser = await web_mod.launch_browser(p)
                    h_ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
                    g_ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
                    h_page = await h_ctx.new_page()
                    g_page = await g_ctx.new_page()
                    await h_page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
                    await g_page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
                    h_page.on("websocket", lambda ws: ws.on("framesent", lambda f: _capture(host_sent, f)))
                    g_page.on(
                        "websocket",
                        lambda ws: (
                            ws.on("framesent", lambda f: _capture(guest_sent, f)),
                            ws.on("framereceived", lambda f: _capture(guest_recv, f)),
                        ),
                    )
                    try:
                        await h_page.goto(
                            base_http
                            + "/oyun?mode=create&name=WebHost&avatar=0&duration=90&wheel=off&playerLimit=4&roundLimit=3&categories=İsim,Şehir&letters=ABCDEFHKLMNPRSTVY",
                            wait_until="domcontentloaded",
                        )
                        await h_page.wait_for_selector("#room:visible")
                        await h_page.wait_for_function(
                            "() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())"
                        )
                        code = (await h_page.inner_text("#roomCode")).strip()

                        await g_page.goto(
                            base_http + f"/oyun?mode=join&name=RushGuest&avatar=1&code={code}",
                            wait_until="domcontentloaded",
                        )
                        await g_page.wait_for_selector("#room:visible")
                        await h_page.wait_for_function("() => onlinePlayers['RushGuest']?.conn?.open")

                        await h_page.locator("#startBtn").scroll_into_view_if_needed()
                        await h_page.click("#startBtn")
                        await h_page.wait_for_selector("#answers input:visible")
                        await g_page.wait_for_selector("#answers input:visible")
                        lt1 = (await h_page.inner_text("#letter")).strip()
                        p1 = web_mod.ascii_safe_prefix(lt1)

                        # Guest types BOTH answers and does NOT submit; background guest tab via tab switch + hidden visibilityState
                        # (headless Chromium keeps document.visibilityState='visible' on tab switch alone, so dispatch visibilitychange too).
                        g_ans0 = f"{p1}li"
                        g_ans1 = f"{p1}nkara"
                        await g_page.fill("#answers input[data-cat='İsim']", g_ans0)
                        await g_page.fill("#answers input[data-cat='Şehir']", g_ans1)
                        bg_tab = await g_ctx.new_page()
                        await bg_tab.bring_to_front()
                        await g_page.evaluate(
                            """() => {
                                Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
                                Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
                                document.dispatchEvent(new Event('visibilitychange'));
                            }"""
                        )
                        assert (await g_page.evaluate("() => document.visibilityState")) == "hidden", (
                            "Guest tab did not enter hidden state for background rush-expiry regression"
                        )

                        # Host fills & clicks finish -> starts legitimate 15s rushCountdown!
                        await h_page.fill("#answers input[data-cat='İsim']", f"{p1}li")
                        await h_page.fill("#answers input[data-cat='Şehir']", f"{p1}dana")
                        await h_page.click("#finishBtn")

                        # Wait for natural 15s rush expiration -> auto-submit + answerAck + answersReady -> voting!
                        await h_page.wait_for_selector(".vote-player:visible", timeout=28000)
                        await g_page.evaluate(
                            """() => {
                                Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
                                Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
                                document.dispatchEvent(new Event('visibilitychange'));
                            }"""
                        )
                        await g_page.bring_to_front()
                        await bg_tab.close()
                        await g_page.wait_for_selector(".vote-player:visible", timeout=10000)

                        # Assert wire sequence: rushCountdown received, guest auto-submitted exact typed payload ONCE-ONLY,
                        # host emitted answerAck + answersReady, both pages in phase='voting'.
                        rush_msgs = [
                            m.get("data", {})
                            for m in guest_recv
                            if m.get("type") == "data" and isinstance(m.get("data"), dict) and m["data"].get("type") == "rushCountdown"
                        ]
                        assert rush_msgs and rush_msgs[0].get("remaining") == 15, f"Missing rushCountdown(15): {rush_msgs}"

                        guest_answer_msgs = [
                            m.get("data", {})
                            for m in guest_sent
                            if m.get("type") == "data"
                            and isinstance(m.get("data"), dict)
                            and m["data"].get("type") == "answers"
                            and m["data"].get("round") == 1
                        ]
                        assert len(guest_answer_msgs) == 1, f"Expected exactly 1 auto-submitted answers frame, got {len(guest_answer_msgs)}"
                        submitted_list = guest_answer_msgs[0].get("answers", {}).get("RushGuest", [])
                        submitted_map = {item["cat"]: item["val"] for item in submitted_list}
                        assert submitted_map == {"İsim": g_ans0, "Şehir": g_ans1}, (
                            f"Auto-submitted draft payload mismatch: {submitted_map}"
                        )

                        host_ack_msgs = [
                            m.get("data", {})
                            for m in host_sent
                            if m.get("type") == "data" and isinstance(m.get("data"), dict) and m["data"].get("type") == "answerAck"
                        ]
                        host_ready_msgs = [
                            m.get("data", {})
                            for m in host_sent
                            if m.get("type") == "data" and isinstance(m.get("data"), dict) and m["data"].get("type") == "answersReady"
                        ]
                        assert host_ack_msgs, "Host did not send answerAck after guest rush auto-submit"
                        assert host_ready_msgs, "Host did not send answersReady after guest rush auto-submit"

                        assert (await h_page.evaluate("() => roundState?.phase")) == "voting"
                        assert (await g_page.evaluate("() => roundState?.phase")) == "voting"

                        # Complete voting on both sides -> exact once-only 15/15 score parity
                        for pg in (h_page, g_page):
                            for btn in await pg.locator("[data-vote-action=yes]:visible").all():
                                await btn.click()
                            await pg.click("#finishBtn")
                        await h_page.wait_for_selector(".result-hero:visible", timeout=15000)
                        await g_page.wait_for_selector(".result-hero:visible", timeout=15000)
                        h_scores = await h_page.evaluate("() => netScores")
                        g_scores = await g_page.evaluate("() => netScores")
                        assert h_scores == {"WebHost": 15, "RushGuest": 15}, f"Host scores mismatch: {h_scores}"
                        assert g_scores == {"WebHost": 15, "RushGuest": 15}, f"Guest scores mismatch: {g_scores}"
                        assert (await h_page.evaluate("() => votingFinalizedRound")) == 1
                        assert (await h_page.evaluate("() => roundState?.phase")) == "results"
                        assert (await g_page.evaluate("() => roundState?.phase")) == "results"
                        host_voting_results = [
                            m.get("data", {})
                            for m in host_sent
                            if m.get("type") == "data" and isinstance(m.get("data"), dict) and m["data"].get("type") == "votingResult"
                        ]
                        assert len(host_voting_results) == 1, f"Expected exactly 1 votingResult broadcast, got {len(host_voting_results)}"

                        host_tok = await h_page.evaluate(f"() => sessionStorage.getItem('isim-sehir-relay-host:{code}')")
                        guest_tok = await g_page.evaluate(
                            f"() => JSON.parse(sessionStorage.getItem('isim-sehir-relay-guest:{code}') || 'null')?.token || null"
                        )
                        assert host_tok and len(host_tok) == 36, "Missing host token in rush regression"
                        assert guest_tok and len(guest_tok) == 36, "Missing guest token in rush regression"
                        joined_frames = "\n".join(non_hello_raw)
                        assert host_tok not in joined_frames, "Raw host token leaked in non-hello frame during rush regression"
                        assert guest_tok not in joined_frames, "Raw guest token leaked in non-hello frame during rush regression"
                        print(f"PASS deterministic rush-expiration-while-hidden regression (once-only auto-submit={submitted_map}, scores={h_scores})")
                    finally:
                        await g_ctx.close()
                        await h_ctx.close()
                        await browser.close()
            finally:
                rproc.terminate()
                try:
                    rproc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    rproc.kill()

    asyncio.run(_run())


def test_no_silent_skip_in_script() -> None:
    script_text = (SCRIPTS_DIR / "check-sim-smoke.sh").read_text(encoding="utf-8")
    assert "XCTSkip ile atlanacak" not in script_text, "Silent XCTSkip fallback must be removed"
    assert "parse-relay-ready.py" in script_text
    assert "sim-real-web-peer.py" in script_text
    assert "TEST_RUNNER_ISIMSEHIR_REQUIRE_REAL_WEB_E2E=1" in script_text
    assert "testRealWebHostWithNativeGuestTwoRoundsReconnectAndLeave" in script_text
    assert "testRealNativeHostWithWebGuestTwoRoundsReconnectAndLeave" in script_text
    assert "testRealWebHostWithNativeGuestLifecycleBackgroundAndScore" in script_text
    assert "testRealNativeHostWithWebGuestLifecycleBackgroundAndScore" in script_text
    assert "--startup-timeout" in script_text and "--gameplay-timeout" in script_text
    assert "summary.json" in script_text
    assert "GITHUB_STEP_SUMMARY" in script_text
    assert "extract_failure_instant_diag" in script_text
    assert "-resultBundlePath" in script_text
    assert 'GATE_RESULT[d1_gameplay]=' in script_text
    assert 'GATE_RESULT[d2_gameplay]=' in script_text
    assert 'GATE_RESULT[d1_lifecycle]=' in script_text
    assert 'GATE_RESULT[d2_lifecycle]=' in script_text
    assert 'GATE_RESULT[overall]=' in script_text
    assert "import playwright" in script_text

    uitest_text = (IOS_DIR / "UITests" / "IsimSehirUITests.swift").read_text(encoding="utf-8")
    assert "func captureFailureInstant(" in uitest_text
    assert "XCUIScreen.main.screenshot()" in uitest_text
    assert "func cycleBackgroundAndReturnToForeground(" in uitest_text
    assert "app.wait(for: .runningBackground" in uitest_text
    assert "app.wait(for: .runningForeground" in uitest_text
    assert "app.activate()\n        XCTAssertEqual(app.state, .runningForeground)" not in uitest_text, (
        "Instantaneous post-activate state assertion race must not exist"
    )
    # Verify cycleBackgroundAndReturnToForeground never calls app.launch() or app.terminate() in code
    helper_block = uitest_text.split("private func cycleBackgroundAndReturnToForeground(", 1)[1].split("func testColdLaunchAndRelaunchStability()", 1)[0]
    helper_code_lines = [line.split("//", 1)[0] for line in helper_block.splitlines()]
    helper_code = "\n".join(helper_code_lines)
    assert ".launch(" not in helper_code, "Background recovery helper must NEVER call app.launch()"
    assert ".terminate(" not in helper_code, "Background recovery helper must NEVER call app.terminate()"
    assert "guard !bgProof.isEmpty else" in helper_code, "Background establishment failure must guard and return"
    assert "postDwellState != .notRunning" in helper_code, "Must guard .notRunning immediately after background dwell"
    assert "preState == .notRunning" in helper_code, "Must guard .notRunning immediately before each activate()"
    assert helper_code.index("preState == .notRunning") < helper_code.index("app.activate()"), (
        "Pre-activate .notRunning guard must run before app.activate()"
    )
    assert "attempts > 0 && preState == .runningForeground" in helper_code, (
        "Must verify stable foreground state instead of re-activating after a valid prior activation"
    )
    assert 'com.apple.springboard' in helper_code, "Must check observable SpringBoard foreground indicator when state disagrees"

    # Verify all Home/activate calls go through cycleBackgroundAndReturnToForeground
    assert uitest_text.count("XCUIDevice.shared.press(.home)") == 1, "All Home presses must go through cycleBackgroundAndReturnToForeground"
    assert uitest_text.count("app.activate()") == 1, "All app.activate() calls must go through cycleBackgroundAndReturnToForeground"

    # Verify gameplay gates have ZERO Home transition dependency while lifecycle gates explicitly test it!
    d1_gp = uitest_text.split("func testRealWebHostWithNativeGuestTwoRoundsReconnectAndLeave()", 1)[1].split(
        "func testRealNativeHostWithWebGuestTwoRoundsReconnectAndLeave()", 1
    )[0]
    d2_gp = uitest_text.split("func testRealNativeHostWithWebGuestTwoRoundsReconnectAndLeave()", 1)[1].split(
        "func testRealWebHostWithNativeGuestLifecycleBackgroundAndScore()", 1
    )[0]
    d1_lc = uitest_text.split("func testRealWebHostWithNativeGuestLifecycleBackgroundAndScore()", 1)[1].split(
        "func testRealNativeHostWithWebGuestLifecycleBackgroundAndScore()", 1
    )[0]
    d2_lc = uitest_text.split("func testRealNativeHostWithWebGuestLifecycleBackgroundAndScore()", 1)[1]

    assert "cycleBackgroundAndReturnToForeground(" not in d1_gp, "D1_GAMEPLAY must NOT depend on Home transition"
    assert "cycleBackgroundAndReturnToForeground(" not in d2_gp, "D2_GAMEPLAY must NOT depend on Home transition"
    assert '"d1-r1-peer-ready-to-submit"' in d1_gp and '"d1-r2-peer-ready-to-submit"' in d1_gp
    assert '"d2-r1-host-ready-to-submit"' in d2_gp and '"d2-r2-host-ready-to-submit"' in d2_gp

    assert 'context: "D1LifecycleGuest"' in d1_lc and '"d1-lc-r1-foreground-verified"' in d1_lc
    assert 'answer0.value as? String' in d1_lc and 'answer1.value as? String' in d1_lc
    assert 'context: "D2LifecycleHost"' in d2_lc and '"d2-lc-r1-foreground-verified"' in d2_lc
    assert 'answer0.value as? String' in d2_lc and 'answer1.value as? String' in d2_lc

    # Verify sim-real-web-peer.py validates handshakes BEFORE clicking #finishBtn across all 4 gates
    peer_text = (SCRIPTS_DIR / "sim-real-web-peer.py").read_text(encoding="utf-8")
    d1_r1 = peer_text.split('phase = "round1_wait_peer_ready_to_submit"', 1)[1].split('phase = "round1_wait_peer_done"', 1)[0]
    assert d1_r1.index('validate_peer_ready_handshake(') < d1_r1.index('await page.click("#finishBtn")')
    d1_r2 = peer_text.split('phase = "round2_wait_peer_ready_to_submit"', 1)[1].split('phase = "explicit_leave"', 1)[0]
    assert d1_r2.index('validate_peer_ready_handshake(') < d1_r2.index('await page.click("#finishBtn")')
    d2_r1 = peer_text.split('phase = "round1_wait_host_ready_to_submit"', 1)[1].split('phase = "round2_wait_host_ready_to_submit"', 1)[0]
    assert d2_r1.index('validate_peer_ready_handshake(') < d2_r1.index('await page.click("#finishBtn")')
    d2_r2 = peer_text.split('phase = "round2_wait_host_ready_to_submit"', 1)[1].split('phase = "wait_host_explicit_leave"', 1)[0]
    assert d2_r2.index('validate_peer_ready_handshake(') < d2_r2.index('await page.click("#finishBtn")')
    assert peer_text.count('validate_foreground_lifecycle_handshake(') >= 2
    print(
        "PASS check-sim-smoke.sh, sim-real-web-peer.py & IsimSehirUITests enforce 4 independent required gates, "
        "failure-instant diagnostics, pre-activate guards, gameplay/lifecycle handshakes, aggregate fail & no silent skip"
    )


def main() -> None:
    test_parser_fixtures()
    asyncio.run(test_live_relay_and_peer())
    test_web_peer_parser_and_dry_run()
    test_rush_expiration_while_background()
    test_no_silent_skip_in_script()
    print("ALL SIM SMOKE HARNESS CHECKS PASSED")


if __name__ == "__main__":
    main()
