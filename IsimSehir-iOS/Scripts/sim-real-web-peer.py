#!/usr/bin/env python3
"""
Real Chromium/Playwright web app (/oyun) controller for bidirectional local
isolated RoomRelay E2E testing against the real Native iOS Simulator app
(and self-test dry-run using two real Chromium /oyun pages on Linux/macOS).

Never connects to production Cloudflare or external domains; all non-localhost
requests are aborted at the browser routing layer.
"""
import argparse
import asyncio
import base64
import hashlib
import json
import os
import pathlib
import struct
import sys
import urllib.error
import urllib.request
import uuid

try:
    from playwright.async_api import async_playwright
except Exception as exc:  # pragma: no cover
    print(f"HATA: Playwright Python modülü bulunamadı: {exc}", file=sys.stderr)
    sys.exit(2)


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


async def coord_wait(base_http: str, key: str, timeout_s: float = 60.0) -> dict:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout_s
    while loop.time() < deadline:
        val = await asyncio.to_thread(coord_get, base_http, key)
        if val is not None:
            return val
        await asyncio.sleep(0.2)
    raise TimeoutError(f"Timed out waiting for coord key '{key}' after {timeout_s}s")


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


class BrowserLogger:
    def __init__(self, out_dir: pathlib.Path, prefix: str):
        self.out_dir = out_dir
        self.prefix = prefix
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.lines: list[str] = []
        self.non_hello_frames: list[str] = []
        self.page_errors: list[str] = []

    def attach(self, page) -> None:
        page.on("console", lambda m: self.lines.append(f"[console:{m.type}] {m.text}"))
        page.on("pageerror", lambda e: (self.page_errors.append(str(e)), self.lines.append(f"[pageerror] {e}")))

        def _on_ws(ws):
            ws.on("framesent", lambda f: self._record_frame("SENT", f))
            ws.on("framereceived", lambda f: self._record_frame("RECV", f))

        page.on("websocket", _on_ws)

    def _record_frame(self, direction: str, frame: str) -> None:
        if isinstance(frame, str) and '"type":"hello"' not in frame:
            self.non_hello_frames.append(frame)
            self.lines.append(f"[ws:{direction}] {frame[:240]}")

    def flush(self) -> None:
        (self.out_dir / f"{self.prefix}-browser.log").write_text(
            "\n".join(self.lines) + "\n", encoding="utf-8"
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


async def run_web_host_mode(port: int, out_dir: pathlib.Path, guest_name: str, timeout_s: float) -> None:
    """Direction 1: Real Web Host (/oyun in Chromium) <-> Native iOS Guest (or peer)."""
    base_http = f"http://127.0.0.1:{port}"
    logger = BrowserLogger(out_dir, "d1-web-host")

    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(timeout_s * 1000))
        logger.attach(page)
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())

        try:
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
            assert host_tok and len(host_tok) == 36, f"Missing host token: {host_tok}"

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

            # Wait for Native iOS Guest to join and receive server-derived guestKey
            await page.wait_for_function(
                f"() => Object.keys(onlinePlayers).includes({json.dumps(guest_name)}) "
                f"&& onlinePlayers[{json.dumps(guest_name)}]?.conn?.open "
                f"&& !!onlinePlayers[{json.dumps(guest_name)}]?.guestKey",
                timeout=int(timeout_s * 1000),
            )
            initial_guest_key = await page.evaluate(f"() => onlinePlayers[{json.dumps(guest_name)}].guestKey")
            await logger.screenshot(page, "lobby")

            # Start Round 1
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
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p1}dana")
            await logger.screenshot(page, "round1")
            await page.click("#finishBtn")

            # Wait for Voting (both Web Host and Native Guest submitted once)
            await page.wait_for_selector(".vote-player:visible", timeout=int(timeout_s * 1000))
            await logger.screenshot(page, "round1-voting")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")

            # Verify Round 1 exact score parity (15/15) and once-only finalization
            await page.wait_for_selector(".result-hero:visible", timeout=int(timeout_s * 1000))
            r1_scores = await page.evaluate("() => netScores")
            r1_finalized = await page.evaluate("() => votingFinalizedRound")
            assert r1_scores == {"WebHost": 15, guest_name: 15}, f"Unexpected D1 R1 scores: {r1_scores}"
            assert r1_finalized == 1, f"Unexpected votingFinalizedRound: {r1_finalized}"
            await logger.screenshot(page, "round1-results")
            await asyncio.to_thread(coord_post, base_http, "d1-r1-web-results", {"round": 1, "scores": r1_scores})

            # Wait for peer to confirm Round 1 results before starting Round 2
            await coord_wait(base_http, "d1-r1-peer-done", timeout_s=timeout_s)

            # Start Round 2
            await page.click(".result-next")
            await page.wait_for_selector("#answers input:visible")
            lt2 = (await page.inner_text("#letter")).strip()
            p2 = ascii_safe_prefix(lt2)
            assert lt2 and lt2 != lt1, f"Expected distinct Round 2 letter, got {lt2} vs {lt1}"
            await asyncio.to_thread(coord_post, base_http, "d1-r2-web-started", {"round": 2, "letter": lt2, "prefix": p2})

            # Wait for peer to enter Round 2, then perform REAL WEB HOST RELOAD mid-Round 2!
            await coord_wait(base_http, "d1-r2-peer-in-round", timeout_s=timeout_s)
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p2}zmir")
            await asyncio.sleep(0.25)
            await page.reload(wait_until="domcontentloaded")
            await page.wait_for_selector("#answers input:visible", timeout=int(timeout_s * 1000))
            assert (await page.inner_text("#letter")).strip() == lt2, "Web Host lost Round 2 letter on reload"
            assert (
                await page.evaluate(f"() => sessionStorage.getItem('isim-sehir-relay-host:{code}')") == host_tok
            ), "Web Host token changed on reload"

            # Native iOS Guest MUST automatically reconnect with EXACT SAME guestKey (no duplicate slot!)
            await page.wait_for_function(
                f"() => onlinePlayers[{json.dumps(guest_name)}]?.conn?.open "
                f"&& onlinePlayers[{json.dumps(guest_name)}]?.guestKey === {json.dumps(initial_guest_key)} "
                f"&& !Object.keys(onlinePlayers).includes({json.dumps(guest_name + ' 2')})",
                timeout=int(timeout_s * 1000),
            )
            await logger.screenshot(page, "round2-after-host-reload")

            # Verify mid-round anti-hijack after Web Host reload
            await run_anti_hijack_probes(port, base_http, code, guest_name)

            # Ensure Round 2 answers are filled and notify peer reload completed
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p2}zmir")
            await asyncio.to_thread(coord_post, base_http, "d1-r2-web-reloaded", {"reloaded": True, "letter": lt2, "prefix": p2})
            await page.click("#finishBtn")

            # Wait for Round 2 Voting and settle
            await page.wait_for_selector(".vote-player:visible", timeout=int(timeout_s * 1000))
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")

            await page.wait_for_selector(".result-hero:visible", timeout=int(timeout_s * 1000))
            r2_scores = await page.evaluate("() => netScores")
            r2_finalized = await page.evaluate("() => votingFinalizedRound")
            assert r2_scores == {"WebHost": 30, guest_name: 30}, f"Unexpected D1 R2 scores: {r2_scores}"
            assert r2_finalized == 2, f"Unexpected votingFinalizedRound: {r2_finalized}"
            await logger.screenshot(page, "round2-results")
            await asyncio.to_thread(coord_post, base_http, "d1-r2-web-results", {"round": 2, "scores": r2_scores})

            # Wait for peer explicit leave and verify player is removed from Web Host roster
            await coord_wait(base_http, "d1-r2-peer-left", timeout_s=timeout_s)
            await page.wait_for_function(
                f"() => !Object.keys(onlinePlayers).includes({json.dumps(guest_name)})",
                timeout=15000,
            )

            # Explicit Web Host leave -> returnMenu + closeRoom + host token wiped
            await page.evaluate("() => returnToMainMenu()")
            await page.wait_for_selector("#home-exited", timeout=10000)
            leftover_host_keys = await page.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-host:'))"
            )
            assert leftover_host_keys == [], f"Host token survived explicit leave: {leftover_host_keys}"

            # Zero raw token leakage in non-hello WS frames & zero pageerrors
            all_frames = "\n".join(logger.non_hello_frames)
            assert host_tok not in all_frames, "Raw host token leaked in non-hello WS frame!"
            assert not logger.page_errors, f"Browser pageerrors detected: {logger.page_errors}"
            print(f"PASS [RealWeb:web-host] 2 rounds, host reload + guest reconnect, anti-hijack, scores={r2_scores}, explicit leave", flush=True)
        except Exception:
            await logger.screenshot(page, "failure")
            raise
        finally:
            logger.flush()
            await ctx.close()
            await browser.close()


async def run_web_guest_mode(port: int, out_dir: pathlib.Path, guest_name: str, timeout_s: float) -> None:
    """Direction 2: Native iOS Host (or peer) <-> Real Web Guest (/oyun in Chromium)."""
    base_http = f"http://127.0.0.1:{port}"
    logger = BrowserLogger(out_dir, "d2-web-guest")

    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(timeout_s * 1000))
        logger.attach(page)
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())

        try:
            print(json.dumps({"ready": True, "mode": "web-guest", "guestName": guest_name}), flush=True)
            host_info = await coord_wait(base_http, "d2-host-ready", timeout_s=timeout_s)
            code = str(host_info["roomCode"])
            host_name = str(host_info.get("hostName") or "SimHost")

            await page.goto(
                base_http + f"/oyun?mode=join&name={guest_name}&avatar=1&code={code}",
                wait_until="domcontentloaded",
            )
            await page.wait_for_selector("#room:visible", timeout=int(timeout_s * 1000))
            await page.wait_for_function(
                f"() => Object.keys(onlinePlayers).includes({json.dumps(host_name)}) "
                f"&& Object.keys(onlinePlayers).includes({json.dumps(guest_name)})",
                timeout=int(timeout_s * 1000),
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
            assert guest_tok_1 and len(guest_tok_1) == 36, f"Missing guestToken: {guest_tok_1}"
            synced_cats = await page.evaluate("() => cats")
            assert "İsim" in synced_cats and "Hayvan" in synced_cats, f"Unexpected synced categories: {synced_cats}"
            await logger.screenshot(page, "lobby")
            await asyncio.to_thread(
                coord_post, base_http, "d2-web-guest-joined", {"joined": True, "guestName": guest_name, "cats": synced_cats}
            )

            # Round 1 started by Native Host -> verify letter & timer sync
            r1_info = await coord_wait(base_http, "d2-r1-host-started", timeout_s=timeout_s)
            lt1 = str(r1_info["letter"])
            p1 = ascii_safe_prefix(lt1)
            await page.wait_for_selector("#answers input:visible", timeout=int(timeout_s * 1000))
            await page.wait_for_function(f"() => (document.getElementById('letter')?.textContent || '').trim() === {json.dumps(lt1)}")
            timer1 = (await page.inner_text("#timer")).strip()
            assert "sn" in timer1 and not timer1.startswith("0 "), f"Invalid synced timer: {timer1}"

            # Fill Round 1 draft BEFORE real Web Guest page.reload()!
            g_r1_cat0 = f"{p1}li"
            g_r1_cat1 = f"{p1}t"
            await page.fill("#answers input[data-cat='İsim']", g_r1_cat0)
            await page.fill("#answers input[data-cat='Hayvan']", g_r1_cat1)
            await asyncio.sleep(0.25)

            # REAL WEB GUEST PAGE RELOAD MID-ROUND 1 against REAL Native iOS Host!
            await page.reload(wait_until="domcontentloaded")
            await page.wait_for_selector("#answers input:visible", timeout=int(timeout_s * 1000))
            await page.wait_for_function("() => !!hostPeer?.open", timeout=int(timeout_s * 1000))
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

            # Mid-round anti-hijack probe against REAL Native iOS Host!
            await run_anti_hijack_probes(port, base_http, code, guest_name)

            # Submit Round 1 once
            await page.click("#finishBtn")
            await asyncio.to_thread(coord_post, base_http, "d2-r1-web-submitted", {"submitted": True})

            # Round 1 Voting & exact score parity (15/15)
            await page.wait_for_selector(".vote-player:visible", timeout=int(timeout_s * 1000))
            await logger.screenshot(page, "round1-voting")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible", timeout=int(timeout_s * 1000))
            r1_scores = await page.evaluate("() => netScores")
            assert r1_scores == {host_name: 15, guest_name: 15}, f"Unexpected D2 R1 scores: {r1_scores}"
            await logger.screenshot(page, "round1-results")
            await asyncio.to_thread(coord_post, base_http, "d2-r1-web-done", {"round": 1, "scores": r1_scores})

            # Round 2 started by Native Host
            r2_info = await coord_wait(base_http, "d2-r2-host-started", timeout_s=timeout_s)
            lt2 = str(r2_info["letter"])
            p2 = ascii_safe_prefix(lt2)
            await page.wait_for_function(
                f"() => round === 2 && (document.getElementById('letter')?.textContent || '').trim() === {json.dumps(lt2)} "
                "&& document.querySelectorAll('#answers input').length >= 2",
                timeout=int(timeout_s * 1000),
            )
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Hayvan']", f"{p2}ri")
            await logger.screenshot(page, "round2")
            await page.click("#finishBtn")
            await asyncio.to_thread(coord_post, base_http, "d2-r2-web-submitted", {"submitted": True})

            # Round 2 Voting & exact 2-round score parity (30/30, once-only scoring)
            await page.wait_for_selector(".vote-player:visible", timeout=int(timeout_s * 1000))
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible", timeout=int(timeout_s * 1000))
            r2_scores = await page.evaluate("() => netScores")
            assert r2_scores == {host_name: 30, guest_name: 30}, f"Unexpected D2 R2 scores: {r2_scores}"
            await logger.screenshot(page, "round2-results")
            await asyncio.to_thread(coord_post, base_http, "d2-r2-web-done", {"round": 2, "scores": r2_scores})

            # Wait for Native Host explicit leave (returnMenu + closeRoom) -> guest exits & clears token!
            await page.wait_for_selector("#home-exited", timeout=int(timeout_s * 1000))
            leftover_guest_keys = await page.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-guest:'))"
            )
            assert leftover_guest_keys == [], f"Guest token survived host returnMenu/closeRoom: {leftover_guest_keys}"

            all_frames = "\n".join(logger.non_hello_frames)
            assert guest_tok_1 not in all_frames, "Raw guest token leaked in non-hello WS frame!"
            assert not logger.page_errors, f"Browser pageerrors detected: {logger.page_errors}"
            print(f"PASS [RealWeb:web-guest] 2 rounds, guest mid-round reload, anti-hijack, scores={r2_scores}, host closeRoom exit", flush=True)
        except Exception:
            await logger.screenshot(page, "failure")
            raise
        finally:
            logger.flush()
            await ctx.close()
            await browser.close()


async def _drive_browser_guest_counterpart(port: int, guest_name: str, timeout_s: float) -> None:
    """Real Chromium /oyun counterpart standing in for Native Guest during Linux/Mac dry-run self-test."""
    base_http = f"http://127.0.0.1:{port}"
    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(timeout_s * 1000))
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
        try:
            info = await coord_wait(base_http, "d1-web-host-ready", timeout_s=timeout_s)
            code = info["roomCode"]
            await page.goto(base_http + f"/oyun?mode=join&name={guest_name}&avatar=1&code={code}", wait_until="domcontentloaded")
            await page.wait_for_selector("#room:visible")

            r1 = await coord_wait(base_http, "d1-r1-web-started", timeout_s=timeout_s)
            p1 = ascii_safe_prefix(r1["letter"])
            await page.wait_for_selector("#answers input:visible")
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p1}nkara")
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {"WebHost": 15, guest_name: 15}
            await asyncio.to_thread(coord_post, base_http, "d1-r1-peer-done", {"round": 1})

            r2 = await coord_wait(base_http, "d1-r2-web-started", timeout_s=timeout_s)
            p2 = ascii_safe_prefix(r2["letter"])
            await page.wait_for_function("() => round === 2 && document.querySelectorAll('#answers input').length === 2")
            await asyncio.to_thread(coord_post, base_http, "d1-r2-peer-in-round", {"round": 2})

            await coord_wait(base_http, "d1-r2-web-reloaded", timeout_s=timeout_s)
            await page.wait_for_function("() => !!hostPeer?.open")
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Şehir']", f"{p2}ntalya")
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


async def _drive_browser_host_counterpart(port: int, host_name: str, guest_name: str, timeout_s: float) -> None:
    """Real Chromium /oyun counterpart standing in for Native Host during Linux/Mac dry-run self-test."""
    base_http = f"http://127.0.0.1:{port}"
    async with async_playwright() as p:
        browser = await launch_browser(p)
        ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
        page = await ctx.new_page()
        page.set_default_timeout(int(timeout_s * 1000))
        await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
        try:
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
            await coord_wait(base_http, "d2-web-guest-joined", timeout_s=timeout_s)
            await page.wait_for_function(f"() => onlinePlayers[{json.dumps(guest_name)}]?.conn?.open")

            await page.locator("#startBtn").scroll_into_view_if_needed()
            await page.click("#startBtn")
            await page.wait_for_selector("#answers input:visible")
            lt1 = (await page.inner_text("#letter")).strip()
            p1 = ascii_safe_prefix(lt1)
            await asyncio.to_thread(coord_post, base_http, "d2-r1-host-started", {"round": 1, "letter": lt1})

            await coord_wait(base_http, "d2-r1-web-submitted", timeout_s=timeout_s)
            await page.fill("#answers input[data-cat='İsim']", f"{p1}li")
            await page.fill("#answers input[data-cat='Hayvan']", f"{p1}slan")
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {host_name: 15, guest_name: 15}
            await coord_wait(base_http, "d2-r1-web-done", timeout_s=timeout_s)

            await page.click(".result-next")
            await page.wait_for_selector("#answers input:visible")
            lt2 = (await page.inner_text("#letter")).strip()
            p2 = ascii_safe_prefix(lt2)
            await asyncio.to_thread(coord_post, base_http, "d2-r2-host-started", {"round": 2, "letter": lt2})
            await coord_wait(base_http, "d2-r2-web-submitted", timeout_s=timeout_s)
            await page.fill("#answers input[data-cat='İsim']", f"{p2}li")
            await page.fill("#answers input[data-cat='Hayvan']", f"{p2}yi")
            await page.click("#finishBtn")

            await page.wait_for_selector(".vote-player:visible")
            for btn in await page.locator("[data-vote-action=yes]:visible").all():
                await btn.click()
            await page.click("#finishBtn")
            await page.wait_for_selector(".result-hero:visible")
            assert (await page.evaluate("() => netScores")) == {host_name: 30, guest_name: 30}
            await coord_wait(base_http, "d2-r2-web-done", timeout_s=timeout_s)

            await page.evaluate("() => returnToMainMenu()")
            await page.wait_for_selector("#home-exited", timeout=10000)
        finally:
            await ctx.close()
            await browser.close()


async def run_self_test(port: int, out_dir: pathlib.Path, timeout_s: float) -> None:
    """Dry-run both real-web directions on Linux/macOS using a second real Chromium /oyun peer."""
    await asyncio.gather(
        run_web_host_mode(port, out_dir, "SimGuest", timeout_s),
        _drive_browser_guest_counterpart(port, "SimGuest", timeout_s),
    )
    await asyncio.gather(
        run_web_guest_mode(port, out_dir, "WebGuest", timeout_s),
        _drive_browser_host_counterpart(port, "SimHost", "WebGuest", timeout_s),
    )
    print("PASS [RealWeb:self-test] Both D1 (web-host) and D2 (web-guest) browser-vs-browser dry-run passed", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Real Chromium /oyun peer controller for local RoomRelay E2E")
    parser.add_argument("--mode", choices=["web-host", "web-guest", "self-test"], required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--guest-name", default="")
    parser.add_argument("--timeout", type=float, default=90.0)
    args = parser.parse_args()

    out_dir = pathlib.Path(args.output_dir)
    if args.mode == "web-host":
        asyncio.run(run_web_host_mode(args.port, out_dir, args.guest_name or "SimGuest", args.timeout))
    elif args.mode == "web-guest":
        asyncio.run(run_web_guest_mode(args.port, out_dir, args.guest_name or "WebGuest", args.timeout))
    else:
        asyncio.run(run_self_test(args.port, out_dir, args.timeout))
    return 0


if __name__ == "__main__":
    sys.exit(main())
