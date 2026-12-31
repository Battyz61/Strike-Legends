#!/usr/bin/env python3
"""
Real Chromium/Playwright web app (/oyun) controller for bidirectional local
isolated RoomRelay E2E testing against the real Native iOS Simulator app
(and self-test dry-run using two real Chromium /oyun pages on Linux/macOS).

Separates Simulator/XCUITest startup budget (--startup-timeout) from actual
gameplay/join budget (--gameplay-timeout) via bounded coordination handshakes
(d1-peer-entering and d2-host-ready), and writes redacted diagnostic summaries
on failure without ever exposing raw host/guest tokens.
"""
import argparse
import asyncio
import base64
import datetime
import hashlib
import json
import os
import pathlib
import re
import signal
import struct
import sys
import time
import urllib.error
import urllib.request
import uuid

try:
    from playwright.async_api import async_playwright
except Exception as exc:  # pragma: no cover
    print(f"HATA: Playwright Python modülü bulunamadı: {exc}", file=sys.stderr)
    sys.exit(2)

UUID_RE = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
TOKEN_FIELD_RE = re.compile(r'("token"\s*:\s*)"[^"]*"')
GUEST_KEY_RE = re.compile(r"\bgk_[0-9a-fA-F]{16,}\b")
GUEST_KEY_FIELD_RE = re.compile(r'("guestKey"\s*:\s*)"[^"]*"')


def utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def redact_secrets(text: str) -> str:
    redacted = TOKEN_FIELD_RE.sub(r'\1"[REDACTED_TOKEN]"', str(text))
    redacted = GUEST_KEY_FIELD_RE.sub(r'\1"[REDACTED_GUEST_KEY]"', redacted)
    redacted = UUID_RE.sub("[REDACTED_TOKEN]", redacted)
    return GUEST_KEY_RE.sub("[REDACTED_GUEST_KEY]", redacted)


def redact_obj(value):
    if isinstance(value, str):
        return redact_secrets(value)
    if isinstance(value, list):
        return [redact_obj(v) for v in value]
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            kl = str(k).lower()
            if "token" in kl:
                out[k] = "[REDACTED_TOKEN]"
            elif "guestkey" in kl:
                out[k] = "[REDACTED_GUEST_KEY]"
            else:
                out[k] = redact_obj(v)
        return out
    return value


def resolve_browser_executable() -> str | None:
    candidates = [
        os.environ.get("CHROME_PATH"),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ]
    for path in candidates:
        if path and os.path.exists(path):
            return path
    return None


def coord_post(base_http: str, key: str, payload: dict) -> None:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{base_http}/api/_test-coord/{key}",
        data=data,
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        if resp.status != 200:
            raise RuntimeError(f"coord_post {key} failed with HTTP {resp.status}")


def coord_get(base_http: str, key: str) -> dict | None:
    req = urllib.request.Request(f"{base_http}/api/_test-coord/{key}", method="GET")
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        if err.code == 404:
            return None
        raise
    return None


async def coord_wait(
    base_http: str,
    key: str,
    timeout_s: float = 60.0,
    phase_label: str = "COORD_WAIT",
    logger: "BrowserLogger | None" = None,
) -> dict:
    start = time.monotonic()
    deadline = start + timeout_s
    last_heartbeat = start
    while time.monotonic() < deadline:
        val = await asyncio.to_thread(coord_get, base_http, key)
        if val is not None:
            return val
        now = time.monotonic()
        if logger is not None and (now - last_heartbeat) >= 15.0:
            last_heartbeat = now
            logger.note(f"waiting phase={phase_label} key={key} elapsed_s={round(now - start, 1)}/{timeout_s}")
        await asyncio.sleep(0.2)
    raise TimeoutError(f"{phase_label}: Timed out waiting for coord key '{key}' after {timeout_s}s")


def _is_exact_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def parse_timer_seconds(timer_text: str) -> int | None:
    match = re.search(r"(\d+)\s*sn\b", str(timer_text))
    if not match:
        return None
    return int(match.group(1))


VALID_BG_PROOFS = ("app_state_bg", "springboard_icons")


def validate_peer_ready_handshake(
    payload: object,
    expected_round: int,
    expected_letter: str,
    key_name: str,
    require_timer: bool = False,
) -> dict:
    if not isinstance(payload, dict):
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): payload must be a JSON object")
    if not _is_exact_int(payload.get("round")) or payload.get("round") != expected_round:
        raise ValueError(
            f"INVALID_PHASE_HANDSHAKE({key_name}): expected round={expected_round}, got {payload.get('round')!r}"
        )
    letter = payload.get("letter")
    if not isinstance(letter, str) or not letter or letter != expected_letter:
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): letter mismatch {letter!r} != {expected_letter!r}")
    if payload.get("answersTyped") is not True:
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): answersTyped must be true")
    if require_timer:
        timer_sec = payload.get("timerSec")
        if not _is_exact_int(timer_sec) or timer_sec <= 0:
            raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): timerSec must be a positive integer, got {timer_sec!r}")
    return payload


def validate_foreground_lifecycle_handshake(
    payload: object,
    expected_round: int,
    expected_letter: str,
    key_name: str,
) -> dict:
    if not isinstance(payload, dict):
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): payload must be a JSON object")
    if not _is_exact_int(payload.get("round")) or payload.get("round") != expected_round:
        raise ValueError(
            f"INVALID_PHASE_HANDSHAKE({key_name}): expected round={expected_round}, got {payload.get('round')!r}"
        )
    letter = payload.get("letter")
    if not isinstance(letter, str) or not letter or letter != expected_letter:
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): letter mismatch {letter!r} != {expected_letter!r}")
    if payload.get("foregroundVerified") is not True:
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): foregroundVerified must be true")
    if payload.get("draftsVerified") is not True:
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): draftsVerified must be true")
    before_sec = payload.get("timerBeforeSec")
    after_sec = payload.get("timerAfterSec")
    if not _is_exact_int(before_sec) or not _is_exact_int(after_sec):
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): timerBeforeSec/timerAfterSec must be integers")
    if before_sec <= 0 or after_sec <= 0:
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): timer values must be > 0 ({before_sec}->{after_sec})")
    if after_sec > before_sec + 1:
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): timer appears reset ({before_sec} -> {after_sec})")
    bg_proof = payload.get("bgProof")
    if not isinstance(bg_proof, str) or bg_proof not in VALID_BG_PROOFS:
        raise ValueError(f"INVALID_PHASE_HANDSHAKE({key_name}): invalid bgProof {bg_proof!r}")
    return payload


class MinimalWS:
    """Minimal RFC6455 client for synthetic mid-round anti-hijack probes."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        self.reader = reader
        self.writer = writer

    @classmethod
    async def connect(cls, host: str, port: int, path: str, origin: str) -> "MinimalWS":
        reader, writer = await asyncio.open_connection(host, port)
        key = base64.b64encode(os.urandom(16)).decode()
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            f"Origin: {origin}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        writer.write(req.encode())
        await writer.drain()
        header = await reader.readuntil(b"\r\n\r\n")
        status_line = header.split(b"\r\n", 1)[0].decode()
        if "101" not in status_line:
            writer.close()
            raise RuntimeError(f"WS upgrade failed: {status_line}")
        expected = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        ).decode()
        if expected.encode() not in header:
            writer.close()
            raise RuntimeError("Invalid Sec-WebSocket-Accept")
        return cls(reader, writer)

    async def send_json(self, obj: dict) -> None:
        payload = json.dumps(obj).encode("utf-8")
        mask = os.urandom(4)
        n = len(payload)
        if n < 126:
            hdr = bytes([0x81, 0x80 | n])
        elif n < 65536:
            hdr = bytes([0x81, 0xFE]) + struct.pack("!H", n)
        else:
            hdr = bytes([0x81, 0xFF]) + struct.pack("!Q", n)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.writer.write(hdr + mask + masked)
        await self.writer.drain()

    async def recv_text(self, timeout: float = 10.0) -> str:
        while True:
            b1, b2 = await asyncio.wait_for(self.reader.readexactly(2), timeout)
            opcode = b1 & 0x0F
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", await self.reader.readexactly(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", await self.reader.readexactly(8))[0]
            data = await self.reader.readexactly(length) if length else b""
            if opcode == 0x1:
                return data.decode("utf-8")
            if opcode == 0x8:
                raise EOFError("WebSocket closed")

    async def close(self) -> None:
        try:
            self.writer.close()
            await self.writer.wait_closed()
        except Exception:
            pass


async def run_anti_hijack_probes(port: int, base_http: str, code: str, target_name: str) -> None:
    """Prove both a different-token attacker and a tokenless attacker are rejected mid-round."""
    ws_att = await MinimalWS.connect("127.0.0.1", port, f"/api/room-relay/{code}", base_http)
    await ws_att.send_json({"type": "hello", "role": "guest", "token": str(uuid.uuid4())})
    assert json.loads(await ws_att.recv_text(8))["type"] == "ready"
    await ws_att.send_json({"type": "data", "data": {"type": "join", "name": target_name, "avatar": 3}})
    msg_att = json.loads(await ws_att.recv_text(8))
    assert msg_att.get("data", {}).get("type") == "roomFull", f"Attacker not rejected: {msg_att}"
    await ws_att.close()

    ws_leg = await MinimalWS.connect("127.0.0.1", port, f"/api/room-relay/{code}", base_http)
    await ws_leg.send_json({"type": "hello", "role": "guest"})
    assert json.loads(await ws_leg.recv_text(8))["type"] == "ready"
    await ws_leg.send_json({"type": "data", "data": {"type": "join", "name": target_name, "avatar": 4}})
    msg_leg = json.loads(await ws_leg.recv_text(8))
    assert msg_leg.get("data", {}).get("type") == "roomFull", f"Tokenless attacker not rejected: {msg_leg}"
    await ws_leg.close()


_ACTIVE_LOGGERS: list["BrowserLogger"] = []


class BrowserLogger:
    def __init__(self, out_dir: pathlib.Path, prefix: str):
        self.out_dir = out_dir
        self.prefix = prefix
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.lines: list[str] = []
        self.non_hello_frames: list[str] = []
        self.page_errors: list[str] = []
        self.ping_count = 0
        self.pong_count = 0
        _ACTIVE_LOGGERS.append(self)

    def note(self, message: str) -> None:
        line = f"[{self.prefix} {utc_now()}] {redact_secrets(message)}"
        self.lines.append(line)
        print(line, flush=True)

    def attach(self, page) -> None:
        page.on("console", lambda m: self.lines.append(f"[{utc_now()} console:{m.type}] {redact_secrets(m.text)}"))
        page.on(
            "pageerror",
            lambda e: (
                self.page_errors.append(redact_secrets(str(e))),
                self.lines.append(f"[{utc_now()} pageerror] {redact_secrets(str(e))}"),
            ),
        )

        def _on_ws(ws):
            ws.on("framesent", lambda f: self._record_frame("SENT", f))
            ws.on("framereceived", lambda f: self._record_frame("RECV", f))

        page.on("websocket", _on_ws)

    def _record_frame(self, direction: str, frame: str) -> None:
        if not isinstance(frame, str):
            return
        if frame == "ping":
            self.ping_count += 1
            return
        if frame == "pong":
            self.pong_count += 1
            return
        if '"type":"hello"' not in frame:
            self.non_hello_frames.append(frame)
            self.lines.append(f"[{utc_now()} ws:{direction}] {redact_secrets(frame[:260])}")

    def flush(self) -> None:
        footer = f"[{self.prefix} {utc_now()}] ws_summary pings={self.ping_count} pongs={self.pong_count} non_hello_frames={len(self.non_hello_frames)}"
        (self.out_dir / f"{self.prefix}-browser.log").write_text(
            "\n".join(self.lines + [footer]) + "\n", encoding="utf-8"
        )

    async def write_diag(self, page, diag: dict) -> None:
        snapshot = {}
        try:
            snapshot = await page.evaluate(
                """() => ({
                    url: location.pathname,
                    roomCode: (document.getElementById('roomCode')?.textContent || '').trim(),
                    peerOpen: typeof peer !== 'undefined' ? Boolean(peer?.open) : null,
                    hostPeerOpen: typeof hostPeer !== 'undefined' ? Boolean(hostPeer?.open) : null,
                    players: typeof onlinePlayers !== 'undefined' ? Object.keys(onlinePlayers) : [],
                    round: typeof round !== 'undefined' ? round : null,
                    roundPhase: typeof roundState !== 'undefined' ? (roundState?.phase || null) : null,
                    letter: (document.getElementById('letter')?.textContent || '').trim(),
                    timer: (document.getElementById('timer')?.textContent || '').trim(),
                    netStatus: (document.getElementById('netStatus')?.textContent || '').trim(),
                    netScores: typeof netScores !== 'undefined' ? netScores : null,
                })"""
            )
        except Exception as err:
            snapshot = {"snapshotError": redact_secrets(str(err))}
        full_diag = redact_obj(
            {
                "timestamp": utc_now(),
                "prefix": self.prefix,
                "pings": self.ping_count,
                "pongs": self.pong_count,
                "nonHelloFrameCount": len(self.non_hello_frames),
                "pageErrors": self.page_errors,
                "browserState": snapshot,
                **diag,
            }
        )
        (self.out_dir / f"{self.prefix}-diag.json").write_text(
            json.dumps(full_diag, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )

    async def screenshot(self, page, name: str) -> None:
        try:
            await page.screenshot(path=str(self.out_dir / f"{self.prefix}-{name}.png"), full_page=False)
        except Exception:
            pass


async def launch_browser(playwright):
    exe = resolve_browser_executable()
    kwargs = {"headless": True, "args": ["--no-sandbox"]}
    if exe:
        kwargs["executable_path"] = exe
    return await playwright.chromium.launch(**kwargs)


def ascii_safe_prefix(letter: str) -> str:
    table = {"Ç": "C", "Ğ": "G", "İ": "I", "I": "I", "Ö": "O", "Ş": "S", "Ü": "U"}
    ch = (letter or "A").strip()[:1].upper()
    return table.get(ch, ch if ch.isascii() and ch.isalpha() else "A")


async def run_web_host_mode(
    port: int,
    out_dir: pathlib.Path,
    guest_name: str,
    startup_timeout_s: float,
    gameplay_timeout_s: float,
) -> None:
    """Direction 1: Real Web Host (/oyun in Chromium) <-> Native iOS Guest (or peer)."""
    base_http = f"http://127.0.0.1:{port}"
    logger = BrowserLogger(out_dir, "d1-web-host")
    phase = "browser_boot"
    startup_t0 = time.monotonic()
    gameplay_t0: float | None = None
    code = ""

    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(gameplay_timeout_s * 1000))
        logger.attach(page)
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())

        try:
            phase = "web_host_create_room"
            await page.goto(
                base_http
                + "/oyun?mode=create&name=WebHost&avatar=0&duration=90&wheel=off&playerLimit=4&roundLimit=3&categories=İsim,Şehir&letters=ABCDEFHKLMNPRSTVY",
                wait_until="domcontentloaded",
            )
            await page.wait_for_selector("#room:visible")
            await page.wait_for_function(
                "() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())"
            )
            code = (await page.inner_text("#roomCode")).strip()
            host_tok = await page.evaluate(f"() => sessionStorage.getItem('isim-sehir-relay-host:{code}')")
            assert host_tok and len(host_tok) == 36, "Missing host token"

            ready_payload = {
                "ready": True,
                "mode": "web-host",
                "room": code,
                "roomCode": code,
                "hostName": "WebHost",
                "guestName": guest_name,
                "categories": ["İsim", "Şehir"],
                "duration": 90,
            }
            await asyncio.to_thread(coord_post, base_http, "d1-web-host-ready", ready_payload)
            print(json.dumps(ready_payload), flush=True)
            logger.note(f"room_ready room={code} startup_timeout_s={startup_timeout_s} gameplay_timeout_s={gameplay_timeout_s}")

            # Phase A (Startup budget): wait for Simulator/XCUITest to launch app and signal before tapping btn-enter
            phase = "STARTUP_WAIT_FOR_PEER_ENTERING"
            startup_t0 = time.monotonic()
            await coord_wait(
                base_http,
                "d1-peer-entering",
                timeout_s=startup_timeout_s,
                phase_label="STARTUP_TIMEOUT",
                logger=logger,
            )
            startup_elapsed = round(time.monotonic() - startup_t0, 2)
            gameplay_t0 = time.monotonic()
            logger.note(f"peer_entering_received startup_elapsed_s={startup_elapsed} starting_gameplay_join_budget_s={gameplay_timeout_s}")

            # Phase B (Gameplay join budget): now wait for real WS join + server-derived guestKey
            phase = "GAMEPLAY_JOIN_TIMEOUT"
            await page.wait_for_function(
                f"() => Object.keys(onlinePlayers).includes({json.dumps(guest_name)}) "
                f"&& onlinePlayers[{json.dumps(guest_name)}]?.conn?.open "
                f"&& !!onlinePlayers[{json.dumps(guest_name)}]?.guestKey",
                timeout=int(gameplay_timeout_s * 1000),
            )
            initial_guest_key = await page.evaluate(f"() => onlinePlayers[{json.dumps(guest_name)}].guestKey")
            logger.note(f"guest_joined guest={guest_name} guestKeyPresent={bool(initial_guest_key)}")
            await logger.screenshot(page, "lobby")

            # Start Round 1
            phase = "round1_start"
            await page.locator("#startBtn").scroll_into_view_if_needed()
            await page.click("#startBtn")
            await page.wait_for_selector("#answers input:visible")
            lt1 = (await page.inner_text("#letter")).strip()
            p1 = ascii_safe_prefix(lt1)
            timer1 = (await page.inner_text("#timer")).strip()
            assert lt1 and "sn" in timer1, f"Invalid Round 1 letter/timer: {lt1}/{timer1}"
            await asyncio.to_thread(
                coord_post, base_http, "d1-r1-web-started", {"round": 1, "letter": lt1, "prefix": p1, "categories": ["İsim", "Şehir"]}
            )

            # Fill Round 1 answers: duplicate cat 0 (5 pts) + unique cat 1 (10 pts) = 15 pts
            # Do NOT click #finishBtn yet so the legitimate 15s rush countdown does not fire
            # before Native Guest has typed & verified BOTH drafts.
            phase = "round1_wait_peer_ready_to_submit"
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p1}dana")
            await logger.screenshot(page, "round1")

            r1_ready = await coord_wait(
                base_http,
                "d1-r1-peer-ready-to-submit",
                timeout_s=gameplay_timeout_s,
                phase_label="PHASE_HANDSHAKE_TIMEOUT",
                logger=logger,
            )
            validate_peer_ready_handshake(
                r1_ready,
                expected_round=1,
                expected_letter=lt1,
                key_name="d1-r1-peer-ready-to-submit",
                require_timer=True,
            )
            logger.note(f"round1_peer_ready_to_submit_verified timerSec={r1_ready['timerSec']}")

            phase = "round1_submit_and_vote"
            await page.wait_for_selector("#finishBtn:visible", timeout=5000)
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible", timeout=int(gameplay_timeout_s * 1000))
            await logger.screenshot(page, "round1-voting")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")

            await page.wait_for_selector(".result-hero:visible", timeout=int(gameplay_timeout_s * 1000))
            r1_scores = await page.evaluate("() => netScores")
            r1_finalized = await page.evaluate("() => votingFinalizedRound")
            assert r1_scores == {"WebHost": 15, guest_name: 15}, f"Unexpected D1 R1 scores: {r1_scores}"
            assert r1_finalized == 1, f"Unexpected votingFinalizedRound: {r1_finalized}"
            await logger.screenshot(page, "round1-results")
            await asyncio.to_thread(coord_post, base_http, "d1-r1-web-results", {"round": 1, "scores": r1_scores})
            logger.note(f"round1_settled scores={r1_scores}")

            phase = "round1_wait_peer_done"
            await coord_wait(base_http, "d1-r1-peer-done", timeout_s=gameplay_timeout_s, phase_label="GAMEPLAY_TIMEOUT", logger=logger)

            # Start Round 2
            phase = "round2_start_and_host_reload"
            await page.click(".result-next")
            await page.wait_for_selector("#answers input:visible")
            lt2 = (await page.inner_text("#letter")).strip()
            p2 = ascii_safe_prefix(lt2)
            assert lt2 and lt2 != lt1, f"Expected distinct Round 2 letter, got {lt2} vs {lt1}"
            await asyncio.to_thread(coord_post, base_http, "d1-r2-web-started", {"round": 2, "letter": lt2, "prefix": p2})

            await coord_wait(base_http, "d1-r2-peer-in-round", timeout_s=gameplay_timeout_s, phase_label="GAMEPLAY_TIMEOUT", logger=logger)
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p2}zmir")
            await asyncio.sleep(0.25)
            await page.reload(wait_until="domcontentloaded")
            await page.wait_for_selector("#answers input:visible", timeout=int(gameplay_timeout_s * 1000))
            assert (await page.inner_text("#letter")).strip() == lt2, "Web Host lost Round 2 letter on reload"
            assert (
                await page.evaluate(f"() => sessionStorage.getItem('isim-sehir-relay-host:{code}')") == host_tok
            ), "Web Host token changed on reload"

            # Native iOS Guest MUST automatically reconnect with EXACT SAME guestKey (no duplicate slot!)
            phase = "round2_wait_guest_reconnect"
            await page.wait_for_function(
                f"() => onlinePlayers[{json.dumps(guest_name)}]?.conn?.open "
                f"&& onlinePlayers[{json.dumps(guest_name)}]?.guestKey === {json.dumps(initial_guest_key)} "
                f"&& !Object.keys(onlinePlayers).includes({json.dumps(guest_name + ' 2')})",
                timeout=int(gameplay_timeout_s * 1000),
            )
            await logger.screenshot(page, "round2-after-host-reload")
            logger.note("round2_host_reloaded_and_guest_reconnected guestKeyMatched=true")

            # Verify mid-round anti-hijack after Web Host reload
            phase = "round2_anti_hijack"
            await run_anti_hijack_probes(port, base_http, code, guest_name)

            # Fill Round 2 answers, notify peer of reload completion, and wait until peer finishes
            # typing both answers before clicking #finishBtn (avoids accidental early 15s rush).
            phase = "round2_wait_peer_ready_to_submit"
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p2}zmir")
            await asyncio.to_thread(coord_post, base_http, "d1-r2-web-reloaded", {"reloaded": True, "letter": lt2, "prefix": p2})
            r2_ready = await coord_wait(
                base_http,
                "d1-r2-peer-ready-to-submit",
                timeout_s=gameplay_timeout_s,
                phase_label="PHASE_HANDSHAKE_TIMEOUT",
                logger=logger,
            )
            validate_peer_ready_handshake(
                r2_ready,
                expected_round=2,
                expected_letter=lt2,
                key_name="d1-r2-peer-ready-to-submit",
            )
            logger.note("round2_peer_ready_to_submit_verified")

            phase = "round2_submit_and_vote"
            await page.wait_for_selector("#finishBtn:visible", timeout=5000)
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible", timeout=int(gameplay_timeout_s * 1000))
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")

            await page.wait_for_selector(".result-hero:visible", timeout=int(gameplay_timeout_s * 1000))
            r2_scores = await page.evaluate("() => netScores")
            r2_finalized = await page.evaluate("() => votingFinalizedRound")
            assert r2_scores == {"WebHost": 30, guest_name: 30}, f"Unexpected D1 R2 scores: {r2_scores}"
            assert r2_finalized == 2, f"Unexpected votingFinalizedRound: {r2_finalized}"
            await logger.screenshot(page, "round2-results")
            await asyncio.to_thread(coord_post, base_http, "d1-r2-web-results", {"round": 2, "scores": r2_scores})
            logger.note(f"round2_settled scores={r2_scores}")

            phase = "explicit_leave"
            await coord_wait(base_http, "d1-r2-peer-left", timeout_s=gameplay_timeout_s, phase_label="GAMEPLAY_TIMEOUT", logger=logger)
            await page.wait_for_function(
                f"() => !Object.keys(onlinePlayers).includes({json.dumps(guest_name)})",
                timeout=15000,
            )

            await page.evaluate("() => returnToMainMenu()")
            await page.wait_for_selector("#home-exited", timeout=10000)
            leftover_host_keys = await page.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-host:'))"
            )
            assert leftover_host_keys == [], f"Host token survived explicit leave: {leftover_host_keys}"

            all_frames = "\n".join(logger.non_hello_frames)
            assert host_tok not in all_frames, "Raw host token leaked in non-hello WS frame!"
            assert not logger.page_errors, f"Browser pageerrors detected: {logger.page_errors}"
            print(
                f"PASS [RealWeb:web-host] 2 rounds, host reload + guest reconnect, anti-hijack, scores={r2_scores}, explicit leave",
                flush=True,
            )
        except Exception as exc:
            await logger.screenshot(page, "failure")
            await logger.write_diag(
                page,
                {
                    "status": "FAIL",
                    "phase": phase,
                    "roomCode": code,
                    "startupTimeoutSec": startup_timeout_s,
                    "gameplayTimeoutSec": gameplay_timeout_s,
                    "startupElapsedSec": round((gameplay_t0 or time.monotonic()) - startup_t0, 2),
                    "gameplayElapsedSec": round(time.monotonic() - gameplay_t0, 2) if gameplay_t0 else 0.0,
                    "error": redact_secrets(f"{type(exc).__name__}: {exc}"),
                },
            )
            logger.note(f"FAILED phase={phase} error={type(exc).__name__}: {exc}")
            raise
        finally:
            logger.flush()
            await ctx.close()
            await browser.close()


async def run_web_guest_mode(
    port: int,
    out_dir: pathlib.Path,
    guest_name: str,
    startup_timeout_s: float,
    gameplay_timeout_s: float,
) -> None:
    """Direction 2: Native iOS Host (or peer) <-> Real Web Guest (/oyun in Chromium)."""
    base_http = f"http://127.0.0.1:{port}"
    logger = BrowserLogger(out_dir, "d2-web-guest")
    phase = "browser_boot"
    startup_t0 = time.monotonic()
    gameplay_t0: float | None = None
    code = ""

    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(gameplay_timeout_s * 1000))
        logger.attach(page)
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())

        try:
            print(json.dumps({"ready": True, "mode": "web-guest", "guestName": guest_name}), flush=True)
            logger.note(f"web_guest_ready startup_timeout_s={startup_timeout_s} gameplay_timeout_s={gameplay_timeout_s}")

            # Phase A (Startup budget): wait for Native iOS Host to launch app, create room, and publish 6-digit code
            phase = "STARTUP_WAIT_FOR_HOST_READY"
            startup_t0 = time.monotonic()
            host_info = await coord_wait(
                base_http,
                "d2-host-ready",
                timeout_s=startup_timeout_s,
                phase_label="STARTUP_TIMEOUT",
                logger=logger,
            )
            startup_elapsed = round(time.monotonic() - startup_t0, 2)
            gameplay_t0 = time.monotonic()
            code = str(host_info["roomCode"])
            host_name = str(host_info.get("hostName") or "SimHost")
            logger.note(f"host_ready_received room={code} host={host_name} startup_elapsed_s={startup_elapsed}")

            # Phase B (Gameplay join budget): join real /oyun room
            phase = "GAMEPLAY_JOIN_TIMEOUT"
            await page.goto(
                base_http + f"/oyun?mode=join&name={guest_name}&avatar=1&code={code}",
                wait_until="domcontentloaded",
            )
            await page.wait_for_selector("#room:visible", timeout=int(gameplay_timeout_s * 1000))
            await page.wait_for_function(
                f"() => Object.keys(onlinePlayers).includes({json.dumps(host_name)}) "
                f"&& Object.keys(onlinePlayers).includes({json.dumps(guest_name)})",
                timeout=int(gameplay_timeout_s * 1000),
            )
            guest_tok_1 = await page.evaluate(
                f"""() => {{
                    const raw = sessionStorage.getItem('isim-sehir-relay-guest:{code}');
                    const parsed = raw ? JSON.parse(raw) : null;
                    const sess = sessionStorage.getItem('isimSehirGuestSessionV2') || '';
                    if (parsed && sess.includes(parsed.token)) throw new Error('raw guestToken leaked into guestSession');
                    return parsed ? parsed.token : null;
                }}"""
            )
            assert guest_tok_1 and len(guest_tok_1) == 36, "Missing guestToken"
            synced_cats = await page.evaluate("() => cats")
            assert "İsim" in synced_cats and "Hayvan" in synced_cats, f"Unexpected synced categories: {synced_cats}"
            await logger.screenshot(page, "lobby")
            await asyncio.to_thread(
                coord_post, base_http, "d2-web-guest-joined", {"joined": True, "guestName": guest_name, "cats": synced_cats}
            )
            logger.note(f"guest_joined_lobby cats={len(synced_cats)}")

            # Round 1 started by Native Host -> verify letter & timer sync
            phase = "round1_wait_start"
            r1_info = await coord_wait(base_http, "d2-r1-host-started", timeout_s=gameplay_timeout_s, phase_label="GAMEPLAY_TIMEOUT", logger=logger)
            lt1 = str(r1_info["letter"])
            p1 = ascii_safe_prefix(lt1)
            await page.wait_for_selector("#answers input:visible", timeout=int(gameplay_timeout_s * 1000))
            await page.wait_for_function(f"() => (document.getElementById('letter')?.textContent || '').trim() === {json.dumps(lt1)}")
            timer1 = (await page.inner_text("#timer")).strip()
            assert "sn" in timer1 and not timer1.startswith("0 "), f"Invalid synced timer: {timer1}"

            # Fill Round 1 draft BEFORE real Web Guest page.reload()!
            phase = "round1_guest_reload"
            g_r1_cat0 = f"{p1}li"
            g_r1_cat1 = f"{p1}t"
            await page.fill("#answers input[data-cat='İsim']", g_r1_cat0)
            await page.fill("#answers input[data-cat='Hayvan']", g_r1_cat1)
            await asyncio.sleep(0.25)

            await page.reload(wait_until="domcontentloaded")
            await page.wait_for_selector("#answers input:visible", timeout=int(gameplay_timeout_s * 1000))
            await page.wait_for_function("() => !!hostPeer?.open", timeout=int(gameplay_timeout_s * 1000))
            tok_after_reload = await page.evaluate(
                f"() => JSON.parse(sessionStorage.getItem('isim-sehir-relay-guest:{code}') || 'null')?.token || null"
            )
            assert tok_after_reload == guest_tok_1, "Web Guest token changed across mid-round reload!"
            assert (await page.evaluate("() => me")) == guest_name, "Web Guest did not reclaim exact slot after reload!"
            assert (await page.input_value("#answers input[data-cat='İsim']")) == g_r1_cat0, "Round 1 draft cat0 lost on reload"
            assert (await page.input_value("#answers input[data-cat='Hayvan']")) == g_r1_cat1, "Round 1 draft cat1 lost on reload"
            timer_after_reload = (await page.inner_text("#timer")).strip()
            assert "sn" in timer_after_reload and not timer_after_reload.startswith("0 "), f"Invalid timer after reload: {timer_after_reload}"
            await logger.screenshot(page, "round1-after-guest-reload")
            logger.note("round1_guest_reloaded_and_reclaimed")

            # Mid-round anti-hijack probe against REAL Native iOS Host!
            phase = "round1_anti_hijack"
            await run_anti_hijack_probes(port, base_http, code, guest_name)

            # Signal reload/anti-hijack done, then wait for Native Host readiness after BOTH drafts typed
            # so Web Guest does not trigger an early 15s rush while Native Host is typing.
            phase = "round1_wait_host_ready_to_submit"
            await asyncio.to_thread(coord_post, base_http, "d2-r1-web-ready-after-reload", {"ready": True, "round": 1})
            d2_r1_ready = await coord_wait(
                base_http,
                "d2-r1-host-ready-to-submit",
                timeout_s=gameplay_timeout_s,
                phase_label="PHASE_HANDSHAKE_TIMEOUT",
                logger=logger,
            )
            validate_peer_ready_handshake(
                d2_r1_ready,
                expected_round=1,
                expected_letter=lt1,
                key_name="d2-r1-host-ready-to-submit",
                require_timer=True,
            )
            logger.note(f"round1_host_ready_to_submit_verified timerSec={d2_r1_ready['timerSec']}")

            # Submit Round 1 once
            phase = "round1_submit_and_vote"
            await page.wait_for_selector("#finishBtn:visible", timeout=5000)
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible", timeout=int(gameplay_timeout_s * 1000))
            await logger.screenshot(page, "round1-voting")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible", timeout=int(gameplay_timeout_s * 1000))
            r1_scores = await page.evaluate("() => netScores")
            assert r1_scores == {host_name: 15, guest_name: 15}, f"Unexpected D2 R1 scores: {r1_scores}"
            await logger.screenshot(page, "round1-results")
            await asyncio.to_thread(coord_post, base_http, "d2-r1-web-done", {"round": 1, "scores": r1_scores})
            logger.note(f"round1_settled scores={r1_scores}")

            # Round 2 started by Native Host
            phase = "round2_wait_host_ready_to_submit"
            r2_info = await coord_wait(base_http, "d2-r2-host-started", timeout_s=gameplay_timeout_s, phase_label="GAMEPLAY_TIMEOUT", logger=logger)
            lt2 = str(r2_info["letter"])
            p2 = ascii_safe_prefix(lt2)
            await page.wait_for_function(
                f"() => round === 2 && (document.getElementById('letter')?.textContent || '').trim() === {json.dumps(lt2)} "
                "&& document.querySelectorAll('#answers input').length >= 2",
                timeout=int(gameplay_timeout_s * 1000),
            )
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Hayvan']", f"{p2}ri")
            await logger.screenshot(page, "round2")
            await asyncio.to_thread(coord_post, base_http, "d2-r2-web-filled", {"filled": True, "round": 2})
            d2_r2_ready = await coord_wait(
                base_http,
                "d2-r2-host-ready-to-submit",
                timeout_s=gameplay_timeout_s,
                phase_label="PHASE_HANDSHAKE_TIMEOUT",
                logger=logger,
            )
            validate_peer_ready_handshake(
                d2_r2_ready,
                expected_round=2,
                expected_letter=lt2,
                key_name="d2-r2-host-ready-to-submit",
            )
            logger.note("round2_host_ready_to_submit_verified")

            phase = "round2_submit_and_vote"
            await page.wait_for_selector("#finishBtn:visible", timeout=5000)
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible", timeout=int(gameplay_timeout_s * 1000))
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible", timeout=int(gameplay_timeout_s * 1000))
            r2_scores = await page.evaluate("() => netScores")
            assert r2_scores == {host_name: 30, guest_name: 30}, f"Unexpected D2 R2 scores: {r2_scores}"
            await logger.screenshot(page, "round2-results")
            await asyncio.to_thread(coord_post, base_http, "d2-r2-web-done", {"round": 2, "scores": r2_scores})
            logger.note(f"round2_settled scores={r2_scores}")

            # Wait for Native Host explicit leave (returnMenu + closeRoom) -> guest exits & clears token!
            phase = "wait_host_explicit_leave"
            await page.wait_for_selector("#home-exited", timeout=int(gameplay_timeout_s * 1000))
            leftover_guest_keys = await page.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-guest:'))"
            )
            assert leftover_guest_keys == [], f"Guest token survived host returnMenu/closeRoom: {leftover_guest_keys}"

            all_frames = "\n".join(logger.non_hello_frames)
            assert guest_tok_1 not in all_frames, "Raw guest token leaked in non-hello WS frame!"
            assert not logger.page_errors, f"Browser pageerrors detected: {logger.page_errors}"
            print(
                f"PASS [RealWeb:web-guest] 2 rounds, guest mid-round reload, anti-hijack, scores={r2_scores}, host closeRoom exit",
                flush=True,
            )
        except Exception as exc:
            await logger.screenshot(page, "failure")
            await logger.write_diag(
                page,
                {
                    "status": "FAIL",
                    "phase": phase,
                    "roomCode": code,
                    "startupTimeoutSec": startup_timeout_s,
                    "gameplayTimeoutSec": gameplay_timeout_s,
                    "startupElapsedSec": round((gameplay_t0 or time.monotonic()) - startup_t0, 2),
                    "gameplayElapsedSec": round(time.monotonic() - gameplay_t0, 2) if gameplay_t0 else 0.0,
                    "error": redact_secrets(f"{type(exc).__name__}: {exc}"),
                },
            )
            logger.note(f"FAILED phase={phase} error={type(exc).__name__}: {exc}")
            raise
        finally:
            logger.flush()
            await ctx.close()
            await browser.close()


async def run_web_host_lifecycle_mode(
    port: int,
    out_dir: pathlib.Path,
    guest_name: str,
    startup_timeout_s: float,
    gameplay_timeout_s: float,
) -> None:
    """Lifecycle Gate 1: Fresh isolated match for Native Guest active -> background -> active + drafts/timer/15-15."""
    base_http = f"http://127.0.0.1:{port}"
    logger = BrowserLogger(out_dir, "d1-lc-web-host")
    phase = "browser_boot"
    startup_t0 = time.monotonic()
    gameplay_t0: float | None = None
    code = ""

    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(gameplay_timeout_s * 1000))
        logger.attach(page)
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())

        try:
            phase = "web_host_create_room"
            await page.goto(
                base_http
                + "/oyun?mode=create&name=WebHost&avatar=0&duration=90&wheel=off&playerLimit=4&roundLimit=3&categories=İsim,Şehir&letters=ABCDEFHKLMNPRSTVY",
                wait_until="domcontentloaded",
            )
            await page.wait_for_selector("#room:visible")
            await page.wait_for_function(
                "() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())"
            )
            code = (await page.inner_text("#roomCode")).strip()
            host_tok = await page.evaluate(f"() => sessionStorage.getItem('isim-sehir-relay-host:{code}')")
            assert host_tok and len(host_tok) == 36, "Missing host token"

            ready_payload = {
                "ready": True,
                "mode": "web-host-lifecycle",
                "room": code,
                "roomCode": code,
                "hostName": "WebHost",
                "guestName": guest_name,
                "categories": ["İsim", "Şehir"],
                "duration": 90,
            }
            await asyncio.to_thread(coord_post, base_http, "d1-lc-web-host-ready", ready_payload)
            print(json.dumps(ready_payload), flush=True)
            logger.note(f"room_ready room={code} startup_timeout_s={startup_timeout_s} gameplay_timeout_s={gameplay_timeout_s}")

            phase = "STARTUP_WAIT_FOR_PEER_ENTERING"
            startup_t0 = time.monotonic()
            await coord_wait(
                base_http,
                "d1-lc-peer-entering",
                timeout_s=startup_timeout_s,
                phase_label="STARTUP_TIMEOUT",
                logger=logger,
            )
            gameplay_t0 = time.monotonic()
            logger.note(f"peer_entering_received startup_elapsed_s={round(gameplay_t0 - startup_t0, 2)}")

            phase = "GAMEPLAY_JOIN_TIMEOUT"
            await page.wait_for_function(
                f"() => Object.keys(onlinePlayers).includes({json.dumps(guest_name)}) "
                f"&& onlinePlayers[{json.dumps(guest_name)}]?.conn?.open "
                f"&& !!onlinePlayers[{json.dumps(guest_name)}]?.guestKey",
                timeout=int(gameplay_timeout_s * 1000),
            )
            logger.note(f"guest_joined guest={guest_name}")

            phase = "round1_start"
            await page.locator("#startBtn").scroll_into_view_if_needed()
            await page.click("#startBtn")
            await page.wait_for_selector("#answers input:visible")
            lt1 = (await page.inner_text("#letter")).strip()
            p1 = ascii_safe_prefix(lt1)
            await asyncio.to_thread(
                coord_post,
                base_http,
                "d1-lc-r1-web-started",
                {"round": 1, "letter": lt1, "prefix": p1, "categories": ["İsim", "Şehir"]},
            )

            # Fill answers and hold submission until Native Guest verifies genuine active -> background -> active!
            phase = "round1_wait_foreground_verified"
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p1}dana")
            fg_payload = await coord_wait(
                base_http,
                "d1-lc-r1-foreground-verified",
                timeout_s=gameplay_timeout_s,
                phase_label="PHASE_HANDSHAKE_TIMEOUT",
                logger=logger,
            )
            validate_foreground_lifecycle_handshake(
                fg_payload,
                expected_round=1,
                expected_letter=lt1,
                key_name="d1-lc-r1-foreground-verified",
            )
            logger.note(
                f"d1_lifecycle_foreground_verified bgProof={fg_payload['bgProof']} "
                f"timer={fg_payload['timerBeforeSec']}->{fg_payload['timerAfterSec']}"
            )

            phase = "round1_submit_and_vote"
            await page.wait_for_selector("#finishBtn:visible", timeout=5000)
            await page.click("#finishBtn")
            await page.wait_for_selector(".vote-player:visible", timeout=int(gameplay_timeout_s * 1000))
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")

            await page.wait_for_selector(".result-hero:visible", timeout=int(gameplay_timeout_s * 1000))
            r1_scores = await page.evaluate("() => netScores")
            r1_finalized = await page.evaluate("() => votingFinalizedRound")
            assert r1_scores == {"WebHost": 15, guest_name: 15}, f"Unexpected D1_LIFECYCLE scores: {r1_scores}"
            assert r1_finalized == 1, f"Unexpected votingFinalizedRound: {r1_finalized}"
            await logger.screenshot(page, "round1-results")
            await asyncio.to_thread(coord_post, base_http, "d1-lc-r1-web-results", {"round": 1, "scores": r1_scores})

            phase = "explicit_leave"
            await coord_wait(base_http, "d1-lc-peer-left", timeout_s=gameplay_timeout_s, phase_label="GAMEPLAY_TIMEOUT", logger=logger)
            await page.wait_for_function(
                f"() => !Object.keys(onlinePlayers).includes({json.dumps(guest_name)})",
                timeout=15000,
            )
            await page.evaluate("() => returnToMainMenu()")
            await page.wait_for_selector("#home-exited", timeout=10000)
            leftover_host_keys = await page.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-host:'))"
            )
            assert leftover_host_keys == [], f"Host token survived explicit leave: {leftover_host_keys}"
            all_frames = "\n".join(logger.non_hello_frames)
            assert host_tok not in all_frames, "Raw host token leaked in non-hello WS frame!"
            assert not logger.page_errors, f"Browser pageerrors detected: {logger.page_errors}"
            print(
                f"PASS [RealWeb:web-host-lifecycle] Native Guest active->bg->active verified "
                f"(bgProof={fg_payload['bgProof']}), scores={r1_scores}, explicit leave",
                flush=True,
            )
        except Exception as exc:
            await logger.screenshot(page, "failure")
            await logger.write_diag(
                page,
                {
                    "status": "FAIL",
                    "phase": phase,
                    "roomCode": code,
                    "startupTimeoutSec": startup_timeout_s,
                    "gameplayTimeoutSec": gameplay_timeout_s,
                    "startupElapsedSec": round((gameplay_t0 or time.monotonic()) - startup_t0, 2),
                    "gameplayElapsedSec": round(time.monotonic() - gameplay_t0, 2) if gameplay_t0 else 0.0,
                    "error": redact_secrets(f"{type(exc).__name__}: {exc}"),
                },
            )
            logger.note(f"FAILED phase={phase} error={type(exc).__name__}: {exc}")
            raise
        finally:
            logger.flush()
            await ctx.close()
            await browser.close()


async def run_web_guest_lifecycle_mode(
    port: int,
    out_dir: pathlib.Path,
    guest_name: str,
    startup_timeout_s: float,
    gameplay_timeout_s: float,
) -> None:
    """Lifecycle Gate 2: Fresh isolated match for Native Host active -> background -> active + drafts/timer/15-15."""
    base_http = f"http://127.0.0.1:{port}"
    logger = BrowserLogger(out_dir, "d2-lc-web-guest")
    phase = "browser_boot"
    startup_t0 = time.monotonic()
    gameplay_t0: float | None = None
    code = ""
    print(json.dumps({"ready": True, "mode": "web-guest-lifecycle", "guestName": guest_name}), flush=True)
    logger.note(f"controller_ready startup_timeout_s={startup_timeout_s} gameplay_timeout_s={gameplay_timeout_s}")

    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(gameplay_timeout_s * 1000))
        logger.attach(page)
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())

        try:
            phase = "STARTUP_WAIT_FOR_HOST_READY"
            startup_t0 = time.monotonic()
            host_info = await coord_wait(
                base_http,
                "d2-lc-host-ready",
                timeout_s=startup_timeout_s,
                phase_label="STARTUP_TIMEOUT",
                logger=logger,
            )
            code = str(host_info["roomCode"])
            host_name = str(host_info.get("hostName") or "SimHostLC")
            gameplay_t0 = time.monotonic()
            logger.note(f"host_ready room={code} startup_elapsed_s={round(gameplay_t0 - startup_t0, 2)}")

            phase = "web_guest_join"
            await page.goto(
                base_http + f"/oyun?mode=join&name={guest_name}&avatar=2&code={code}",
                wait_until="domcontentloaded",
            )
            await page.wait_for_selector("#room:visible", timeout=int(gameplay_timeout_s * 1000))
            await page.wait_for_function("() => !!hostPeer?.open", timeout=int(gameplay_timeout_s * 1000))
            guest_tok = await page.evaluate(
                f"() => JSON.parse(sessionStorage.getItem('isim-sehir-relay-guest:{code}') || 'null')?.token || null"
            )
            assert guest_tok and len(guest_tok) == 36, "Missing web guest token"
            await asyncio.to_thread(coord_post, base_http, "d2-lc-web-guest-joined", {"guestName": guest_name, "roomCode": code})

            phase = "round1_wait_foreground_verified"
            r1_info = await coord_wait(base_http, "d2-lc-r1-host-started", timeout_s=gameplay_timeout_s, phase_label="GAMEPLAY_TIMEOUT", logger=logger)
            lt1 = str(r1_info["letter"])
            p1 = ascii_safe_prefix(lt1)
            await page.wait_for_selector("#answers input:visible", timeout=int(gameplay_timeout_s * 1000))
            await page.wait_for_function(f"() => (document.getElementById('letter')?.textContent || '').trim() === {json.dumps(lt1)}")
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Hayvan']", f"{p1}t")

            # Do NOT click #finishBtn until Native Host completes active -> background -> active and asserts both drafts + timer!
            fg_payload = await coord_wait(
                base_http,
                "d2-lc-r1-foreground-verified",
                timeout_s=gameplay_timeout_s,
                phase_label="PHASE_HANDSHAKE_TIMEOUT",
                logger=logger,
            )
            validate_foreground_lifecycle_handshake(
                fg_payload,
                expected_round=1,
                expected_letter=lt1,
                key_name="d2-lc-r1-foreground-verified",
            )
            logger.note(
                f"d2_lifecycle_foreground_verified bgProof={fg_payload['bgProof']} "
                f"timer={fg_payload['timerBeforeSec']}->{fg_payload['timerAfterSec']}"
            )

            phase = "round1_submit_and_vote"
            await page.wait_for_selector("#finishBtn:visible", timeout=5000)
            await page.click("#finishBtn")
            await page.wait_for_selector(".vote-player:visible", timeout=int(gameplay_timeout_s * 1000))
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible", timeout=int(gameplay_timeout_s * 1000))
            r1_scores = await page.evaluate("() => netScores")
            assert r1_scores == {host_name: 15, guest_name: 15}, f"Unexpected D2_LIFECYCLE scores: {r1_scores}"
            await logger.screenshot(page, "round1-results")
            await asyncio.to_thread(coord_post, base_http, "d2-lc-r1-web-done", {"round": 1, "scores": r1_scores})

            phase = "wait_host_explicit_leave"
            await page.wait_for_selector("#home-exited", timeout=int(gameplay_timeout_s * 1000))
            leftover_guest_keys = await page.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-guest:'))"
            )
            assert leftover_guest_keys == [], f"Guest token survived host closeRoom: {leftover_guest_keys}"
            all_frames = "\n".join(logger.non_hello_frames)
            assert guest_tok not in all_frames, "Raw guest token leaked in non-hello WS frame!"
            assert not logger.page_errors, f"Browser pageerrors detected: {logger.page_errors}"
            print(
                f"PASS [RealWeb:web-guest-lifecycle] Native Host active->bg->active verified "
                f"(bgProof={fg_payload['bgProof']}), scores={r1_scores}, host closeRoom exit",
                flush=True,
            )
        except Exception as exc:
            await logger.screenshot(page, "failure")
            await logger.write_diag(
                page,
                {
                    "status": "FAIL",
                    "phase": phase,
                    "roomCode": code,
                    "startupTimeoutSec": startup_timeout_s,
                    "gameplayTimeoutSec": gameplay_timeout_s,
                    "startupElapsedSec": round((gameplay_t0 or time.monotonic()) - startup_t0, 2),
                    "gameplayElapsedSec": round(time.monotonic() - gameplay_t0, 2) if gameplay_t0 else 0.0,
                    "error": redact_secrets(f"{type(exc).__name__}: {exc}"),
                },
            )
            logger.note(f"FAILED phase={phase} error={type(exc).__name__}: {exc}")
            raise
        finally:
            logger.flush()
            await ctx.close()
            await browser.close()


async def _drive_browser_guest_counterpart(
    port: int,
    guest_name: str,
    gameplay_timeout_s: float,
    startup_delay_s: float = 0.0,
) -> None:
    """Real Chromium /oyun counterpart standing in for Native Guest during D1_GAMEPLAY self-test."""
    base_http = f"http://127.0.0.1:{port}"
    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(gameplay_timeout_s * 1000))
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
        try:
            info = await coord_wait(base_http, "d1-web-host-ready", timeout_s=gameplay_timeout_s)
            code = info["roomCode"]
            if startup_delay_s > 0:
                await asyncio.sleep(startup_delay_s)
            await asyncio.to_thread(
                coord_post, base_http, "d1-peer-entering", {"entering": True, "guestName": guest_name, "roomCode": code}
            )
            await page.goto(base_http + f"/oyun?mode=join&name={guest_name}&avatar=1&code={code}", wait_until="domcontentloaded")
            await page.wait_for_selector("#room:visible")

            r1 = await coord_wait(base_http, "d1-r1-web-started", timeout_s=gameplay_timeout_s)
            lt1 = str(r1["letter"])
            p1 = ascii_safe_prefix(lt1)
            await page.wait_for_selector("#answers input:visible")
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p1}nkara")
            assert (await page.input_value("#answers input[data-cat='İsim']")) == f"{p1}li"
            assert (await page.input_value("#answers input[data-cat='Şehir']")) == f"{p1}nkara"
            t_sec = parse_timer_seconds(await page.inner_text("#timer"))
            assert t_sec is not None and t_sec > 0
            await asyncio.to_thread(
                coord_post,
                base_http,
                "d1-r1-peer-ready-to-submit",
                {"round": 1, "letter": lt1, "answersTyped": True, "timerSec": t_sec},
            )
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {"WebHost": 15, guest_name: 15}
            await asyncio.to_thread(coord_post, base_http, "d1-r1-peer-done", {"round": 1})

            r2 = await coord_wait(base_http, "d1-r2-web-started", timeout_s=gameplay_timeout_s)
            lt2 = str(r2["letter"])
            p2 = ascii_safe_prefix(lt2)
            await page.wait_for_function("() => round === 2 && document.querySelectorAll('#answers input').length === 2")
            await asyncio.to_thread(coord_post, base_http, "d1-r2-peer-in-round", {"round": 2})

            await coord_wait(base_http, "d1-r2-web-reloaded", timeout_s=gameplay_timeout_s)
            await page.wait_for_function("() => !!hostPeer?.open")
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p2}ntalya")
            assert (await page.input_value("#answers input[data-cat='İsim']")) == f"{p2}li"
            assert (await page.input_value("#answers input[data-cat='Şehir']")) == f"{p2}ntalya"
            await asyncio.to_thread(
                coord_post,
                base_http,
                "d1-r2-peer-ready-to-submit",
                {"round": 2, "letter": lt2, "answersTyped": True},
            )
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {"WebHost": 30, guest_name: 30}

            await page.evaluate("() => leaveGame()")
            await page.wait_for_selector("#home-exited", timeout=10000)
            await asyncio.to_thread(coord_post, base_http, "d1-r2-peer-left", {"left": True})
        finally:
            await ctx.close()
            await browser.close()


async def _drive_browser_host_counterpart(
    port: int, host_name: str, guest_name: str, gameplay_timeout_s: float, startup_delay_s: float = 0.0
) -> None:
    """Real Chromium /oyun counterpart standing in for Native Host during D2_GAMEPLAY self-test."""
    base_http = f"http://127.0.0.1:{port}"
    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(gameplay_timeout_s * 1000))
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
        try:
            if startup_delay_s > 0:
                await asyncio.sleep(startup_delay_s)
            await page.goto(
                base_http
                + f"/oyun?mode=create&name={host_name}&avatar=0&duration=120&wheel=off&playerLimit=4&roundLimit=5",
                wait_until="domcontentloaded",
            )
            await page.wait_for_selector("#room:visible")
            await page.wait_for_function(
                "() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())"
            )
            code = (await page.inner_text("#roomCode")).strip()
            await asyncio.to_thread(coord_post, base_http, "d2-host-ready", {"roomCode": code, "hostName": host_name})
            await coord_wait(base_http, "d2-web-guest-joined", timeout_s=gameplay_timeout_s)
            await page.wait_for_function(f"() => onlinePlayers[{json.dumps(guest_name)}]?.conn?.open")

            await page.locator("#startBtn").scroll_into_view_if_needed()
            await page.click("#startBtn")
            await page.wait_for_selector("#answers input:visible")
            lt1 = (await page.inner_text("#letter")).strip()
            p1 = ascii_safe_prefix(lt1)
            await asyncio.to_thread(coord_post, base_http, "d2-r1-host-started", {"round": 1, "letter": lt1})

            await coord_wait(base_http, "d2-r1-web-ready-after-reload", timeout_s=gameplay_timeout_s)
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Hayvan']", f"{p1}slan")
            r1_sec = parse_timer_seconds(await page.inner_text("#timer"))
            assert r1_sec is not None and r1_sec > 0
            await asyncio.to_thread(
                coord_post,
                base_http,
                "d2-r1-host-ready-to-submit",
                {"round": 1, "letter": lt1, "answersTyped": True, "timerSec": r1_sec},
            )
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {host_name: 15, guest_name: 15}
            await coord_wait(base_http, "d2-r1-web-done", timeout_s=gameplay_timeout_s)

            await page.click(".result-next")
            await page.wait_for_selector("#answers input:visible")
            lt2 = (await page.inner_text("#letter")).strip()
            p2 = ascii_safe_prefix(lt2)
            await asyncio.to_thread(coord_post, base_http, "d2-r2-host-started", {"round": 2, "letter": lt2})
            await coord_wait(base_http, "d2-r2-web-filled", timeout_s=gameplay_timeout_s)
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Hayvan']", f"{p2}yi")
            await asyncio.to_thread(
                coord_post,
                base_http,
                "d2-r2-host-ready-to-submit",
                {"round": 2, "letter": lt2, "answersTyped": True},
            )
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {host_name: 30, guest_name: 30}
            await coord_wait(base_http, "d2-r2-web-done", timeout_s=gameplay_timeout_s)

            await page.evaluate("() => returnToMainMenu()")
            await page.wait_for_selector("#home-exited", timeout=10000)
        finally:
            await ctx.close()
            await browser.close()


async def _drive_browser_guest_lifecycle_counterpart(
    port: int, guest_name: str, gameplay_timeout_s: float, fg_delay_s: float = 0.0
) -> None:
    """Real Chromium /oyun counterpart for D1_LIFECYCLE self-test (slow foreground wait > 15s rush)."""
    base_http = f"http://127.0.0.1:{port}"
    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(gameplay_timeout_s * 1000))
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
        try:
            info = await coord_wait(base_http, "d1-lc-web-host-ready", timeout_s=gameplay_timeout_s)
            code = info["roomCode"]
            await asyncio.to_thread(
                coord_post, base_http, "d1-lc-peer-entering", {"entering": True, "guestName": guest_name, "roomCode": code}
            )
            await page.goto(base_http + f"/oyun?mode=join&name={guest_name}&avatar=1&code={code}", wait_until="domcontentloaded")
            await page.wait_for_selector("#room:visible")

            r1 = await coord_wait(base_http, "d1-lc-r1-web-started", timeout_s=gameplay_timeout_s)
            lt1 = str(r1["letter"])
            p1 = ascii_safe_prefix(lt1)
            await page.wait_for_selector("#answers input:visible")
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p1}nkara")
            before_sec = parse_timer_seconds(await page.inner_text("#timer"))
            assert before_sec is not None and before_sec > 0

            if fg_delay_s > 0:
                bg_tab = await ctx.new_page()
                await bg_tab.bring_to_front()
                await asyncio.sleep(fg_delay_s)
                await page.bring_to_front()
                await bg_tab.close()

            assert await page.is_visible("#answers input[data-cat='İsim']")
            assert (await page.inner_text("#letter")).strip() == lt1
            after_sec = parse_timer_seconds(await page.inner_text("#timer"))
            assert after_sec is not None and 0 < after_sec <= before_sec + 1
            assert (await page.input_value("#answers input[data-cat='İsim']")) == f"{p1}li"
            assert (await page.input_value("#answers input[data-cat='Şehir']")) == f"{p1}nkara"
            await asyncio.to_thread(
                coord_post,
                base_http,
                "d1-lc-r1-foreground-verified",
                {
                    "round": 1,
                    "letter": lt1,
                    "foregroundVerified": True,
                    "draftsVerified": True,
                    "timerBeforeSec": before_sec,
                    "timerAfterSec": after_sec,
                    "bgProof": "app_state_bg",
                },
            )
            await page.click("#finishBtn")
            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {"WebHost": 15, guest_name: 15}
            await coord_wait(base_http, "d1-lc-r1-web-results", timeout_s=gameplay_timeout_s)
            await page.evaluate("() => leaveGame()")
            await page.wait_for_selector("#home-exited", timeout=10000)
            await asyncio.to_thread(coord_post, base_http, "d1-lc-peer-left", {"left": True})
        finally:
            await ctx.close()
            await browser.close()


async def _drive_browser_host_lifecycle_counterpart(
    port: int, host_name: str, guest_name: str, gameplay_timeout_s: float, fg_delay_s: float = 0.0
) -> None:
    """Real Chromium /oyun counterpart for D2_LIFECYCLE self-test (slow foreground wait > 15s rush)."""
    base_http = f"http://127.0.0.1:{port}"
    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(gameplay_timeout_s * 1000))
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
        try:
            await page.goto(
                base_http
                + f"/oyun?mode=create&name={host_name}&avatar=0&duration=90&wheel=off&playerLimit=4&roundLimit=3",
                wait_until="domcontentloaded",
            )
            await page.wait_for_selector("#room:visible")
            await page.wait_for_function(
                "() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())"
            )
            code = (await page.inner_text("#roomCode")).strip()
            await asyncio.to_thread(coord_post, base_http, "d2-lc-host-ready", {"roomCode": code, "hostName": host_name})
            await coord_wait(base_http, "d2-lc-web-guest-joined", timeout_s=gameplay_timeout_s)
            await page.wait_for_function(f"() => onlinePlayers[{json.dumps(guest_name)}]?.conn?.open")

            await page.locator("#startBtn").scroll_into_view_if_needed()
            await page.click("#startBtn")
            await page.wait_for_selector("#answers input:visible")
            lt1 = (await page.inner_text("#letter")).strip()
            p1 = ascii_safe_prefix(lt1)
            await asyncio.to_thread(coord_post, base_http, "d2-lc-r1-host-started", {"round": 1, "letter": lt1})

            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Hayvan']", f"{p1}slan")
            before_sec = parse_timer_seconds(await page.inner_text("#timer"))
            assert before_sec is not None and before_sec > 0
            if fg_delay_s > 0:
                bg_tab = await ctx.new_page()
                await bg_tab.bring_to_front()
                await asyncio.sleep(fg_delay_s)
                await page.bring_to_front()
                await bg_tab.close()

            assert await page.is_visible("#answers input[data-cat='İsim']")
            assert (await page.inner_text("#letter")).strip() == lt1
            after_sec = parse_timer_seconds(await page.inner_text("#timer"))
            assert after_sec is not None and 0 < after_sec <= before_sec + 1
            assert (await page.input_value("#answers input[data-cat='İsim']")) == f"{p1}li"
            assert (await page.input_value("#answers input[data-cat='Hayvan']")) == f"{p1}slan"
            await asyncio.to_thread(
                coord_post,
                base_http,
                "d2-lc-r1-foreground-verified",
                {
                    "round": 1,
                    "letter": lt1,
                    "foregroundVerified": True,
                    "draftsVerified": True,
                    "timerBeforeSec": before_sec,
                    "timerAfterSec": after_sec,
                    "bgProof": "springboard_icons",
                },
            )
            await page.click("#finishBtn")
            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {host_name: 15, guest_name: 15}
            await coord_wait(base_http, "d2-lc-r1-web-done", timeout_s=gameplay_timeout_s)
            await page.evaluate("() => returnToMainMenu()")
            await page.wait_for_selector("#home-exited", timeout=10000)
        finally:
            await ctx.close()
            await browser.close()


async def run_self_test(
    port: int,
    out_dir: pathlib.Path,
    startup_timeout_s: float,
    gameplay_timeout_s: float,
    startup_delay_s: float,
    fg_delay_s: float = 0.0,
) -> None:
    """Dry-run all 4 gates (D1/D2 Gameplay + D1/D2 Lifecycle) using real Chromium /oyun peers."""
    await asyncio.gather(
        run_web_host_mode(port, out_dir, "SimGuest", startup_timeout_s, gameplay_timeout_s),
        _drive_browser_guest_counterpart(port, "SimGuest", gameplay_timeout_s, startup_delay_s),
    )
    await asyncio.gather(
        run_web_guest_mode(port, out_dir, "WebGuest", startup_timeout_s, gameplay_timeout_s),
        _drive_browser_host_counterpart(port, "SimHost", "WebGuest", gameplay_timeout_s, startup_delay_s),
    )
    await asyncio.gather(
        run_web_host_lifecycle_mode(port, out_dir, "SimGuestLC", startup_timeout_s, gameplay_timeout_s),
        _drive_browser_guest_lifecycle_counterpart(port, "SimGuestLC", gameplay_timeout_s, fg_delay_s),
    )
    await asyncio.gather(
        run_web_guest_lifecycle_mode(port, out_dir, "WebGuestLC", startup_timeout_s, gameplay_timeout_s),
        _drive_browser_host_lifecycle_counterpart(port, "SimHostLC", "WebGuestLC", gameplay_timeout_s, fg_delay_s),
    )
    print(
        f"PASS [RealWeb:self-test] All 4 gates (D1/D2 Gameplay + D1/D2 Lifecycle) browser-vs-browser dry-run passed "
        f"(startup_delay_s={startup_delay_s}, fg_delay_s={fg_delay_s})",
        flush=True,
    )


def main() -> int:
    def _handle_sigterm(_signum, _frame):
        for lg in list(_ACTIVE_LOGGERS):
            try:
                lg.note("terminated_by_sigterm")
                lg.flush()
            except Exception:
                pass
        raise SystemExit(143)

    signal.signal(signal.SIGTERM, _handle_sigterm)

    parser = argparse.ArgumentParser(description="Real Chromium /oyun peer controller for local RoomRelay E2E")
    parser.add_argument(
        "--mode",
        choices=["web-host", "web-guest", "web-host-lifecycle", "web-guest-lifecycle", "self-test"],
        required=True,
    )
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--guest-name", default="")
    parser.add_argument("--startup-timeout", type=float, default=180.0)
    parser.add_argument("--gameplay-timeout", type=float, default=None)
    parser.add_argument("--timeout", type=float, default=75.0, help="Alias for --gameplay-timeout")
    parser.add_argument("--startup-delay-s", type=float, default=0.0, help="Simulated slow simulator startup delay (self-test only)")
    parser.add_argument("--fg-delay-s", type=float, default=0.0, help="Simulated slow foreground recovery wait in lifecycle gates (self-test only)")
    args = parser.parse_args()

    gameplay_timeout = args.gameplay_timeout if args.gameplay_timeout is not None else args.timeout
    out_dir = pathlib.Path(args.output_dir)
    if args.mode == "web-host":
        asyncio.run(run_web_host_mode(args.port, out_dir, args.guest_name or "SimGuest", args.startup_timeout, gameplay_timeout))
    elif args.mode == "web-guest":
        asyncio.run(run_web_guest_mode(args.port, out_dir, args.guest_name or "WebGuest", args.startup_timeout, gameplay_timeout))
    elif args.mode == "web-host-lifecycle":
        asyncio.run(
            run_web_host_lifecycle_mode(args.port, out_dir, args.guest_name or "SimGuestLC", args.startup_timeout, gameplay_timeout)
        )
    elif args.mode == "web-guest-lifecycle":
        asyncio.run(
            run_web_guest_lifecycle_mode(args.port, out_dir, args.guest_name or "WebGuestLC", args.startup_timeout, gameplay_timeout)
        )
    else:
        asyncio.run(run_self_test(args.port, out_dir, args.startup_timeout, gameplay_timeout, args.startup_delay_s, args.fg_delay_s))
    return 0


if __name__ == "__main__":
    sys.exit(main())
