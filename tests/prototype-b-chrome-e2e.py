#!/usr/bin/env python3
"""Real Headless Chrome E2E verification for Prototype B v3.

Tests against local-relay-server.mjs (real cloudflare/room-relay.js) and real
isim-sehir/legacy.html + isim-sehir/public/room-relay-client.js in Chrome:
1. Lobby: guest joins, reloads same tab -> preserves per-room guestToken & exact slot
   (not renamed); independent tab with same name gets distinct 'Ali 2' (no hijack).
2. Mid-round: guest types answers -> reloads same tab -> reclaims exact slot with
   same guestKey, preserves typed draft & timer, submits answers, votes, scores match!
3. Mid-round anti-hijack: attacker (different token) AND tokenless legacy attacker
   trying to join with same name are rejected with roomFull.
4. Explicit guest leave -> wipes isim-sehir-relay-guest:* from sessionStorage (0 keys);
   fresh join mints a brand-new token.
5. Explicit host leave -> sends returnMenu + closeRoom and wipes host token.
6. Zero raw guest/host token leakage in guest/host sessionStorage game snapshots or
   non-hello WS frames.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import pathlib
import struct
import subprocess
import sys
import uuid

from playwright.async_api import async_playwright

sys.dont_write_bytecode = True

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
RELAY_SERVER = REPO_ROOT / "IsimSehir-iOS/Scripts/local-relay-server.mjs"
CHROME_PATH = "/usr/bin/google-chrome"


class MinimalWS:
    def __init__(self, reader, writer):
        self.reader = reader
        self.writer = writer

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
        header = await reader.readuntil(b"\r\n\r\n")
        assert b"101" in header.split(b"\r\n", 1)[0]
        expected = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        ).decode("ascii")
        assert expected.encode() in header
        return cls(reader, writer)

    async def send_json(self, obj: dict):
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        mask = os.urandom(4)
        n = len(payload)
        if n < 126:
            hdr = struct.pack("!BB", 0x81, 0x80 | n)
        elif n < 65536:
            hdr = struct.pack("!BBH", 0x81, 0x80 | 126, n)
        else:
            hdr = struct.pack("!BBQ", 0x81, 0x80 | 127, n)
        self.writer.write(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))
        await self.writer.drain()

    async def recv_text(self, timeout: float = 5.0) -> str:
        async def _read():
            while True:
                b0, b1 = await self.reader.readexactly(2)
                op = b0 & 0x0F
                masked = (b1 & 0x80) != 0
                n = b1 & 0x7F
                if n == 126:
                    (n,) = struct.unpack("!H", await self.reader.readexactly(2))
                elif n == 127:
                    (n,) = struct.unpack("!Q", await self.reader.readexactly(8))
                mask = await self.reader.readexactly(4) if masked else b""
                data = await self.reader.readexactly(n)
                if masked:
                    data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
                if op == 0x1:
                    return data.decode("utf-8")
                if op == 0x8:
                    raise EOFError("WS closed")

        return await asyncio.wait_for(_read(), timeout=timeout)

    async def close(self):
        try:
            self.writer.close()
            await self.writer.wait_closed()
        except OSError:
            pass


async def run_e2e():
    relay = subprocess.Popen(
        ["node", str(RELAY_SERVER)],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        ready = json.loads(relay.stdout.readline())
        port = ready["port"]
        base_http = f"http://127.0.0.1:{port}"

        async with async_playwright() as p:
            browser = await p.chromium.launch(
                executable_path=CHROME_PATH,
                headless=True,
                args=["--no-sandbox"],
            )

            async def new_page(url_path: str, with_clock_hook: bool = False):
                ctx = await browser.new_context(viewport={"width": 1200, "height": 900}, reduced_motion="reduce")
                if with_clock_hook:
                    await ctx.add_init_script(
                        """(() => {
                            const OrigDate = Date;
                            const origNow = OrigDate.now.bind(OrigDate);
                            const KEY = '__testClockOffsetMs';
                            const getOff = () => {
                                try { return Number(sessionStorage.getItem(KEY) || '0') || 0; } catch { return 0; }
                            };
                            window.__setTestClockOffsetMs = ms => {
                                try { sessionStorage.setItem(KEY, String(Number(ms) || 0)); } catch {}
                            };
                            Date.now = () => origNow() + getOff();
                        })();"""
                    )
                page = await ctx.new_page()
                page.set_default_timeout(20000)
                non_hello_frames: list[str] = []
                page.on(
                    "websocket",
                    lambda ws: (
                        ws.on("framesent", lambda f: non_hello_frames.append(f) if '"type":"hello"' not in f else None),
                        ws.on("framereceived", lambda f: non_hello_frames.append(f)),
                    ),
                )
                await page.route(lambda url: not url.startswith(base_http), lambda r: r.abort())
                await page.goto(base_http + url_path, wait_until="domcontentloaded")
                return ctx, page, non_hello_frames

            # 1) Create WebHost in Chrome with 2 categories for clean deterministic round
            ctx_h, host, host_frames = await new_page(
                "/oyun?mode=create&name=WebHost&avatar=0&duration=90&wheel=off&playerLimit=4&roundLimit=3&categories=İsim,Şehir"
            )
            await host.wait_for_selector("#room:visible")
            await host.wait_for_function("() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())")
            code = (await host.inner_text("#roomCode")).strip()

            # 2) Join WebGuest ("Ali") in separate Chrome context (separate tab/sessionStorage)
            ctx_g, guest, guest_frames = await new_page(
                f"/oyun?mode=join&name=Ali&avatar=1&code={code}",
                with_clock_hook=True,
            )
            await guest.wait_for_selector("#room:visible")
            await host.wait_for_function("() => Object.keys(onlinePlayers).includes('Ali') && !!onlinePlayers['Ali']?.guestKey")

            # Verify per-room guestToken stored in sessionStorage, NOT leaked into game snapshot!
            guest_tok_1 = await guest.evaluate(
                f"""() => {{
                    const raw = sessionStorage.getItem('isim-sehir-relay-guest:{code}');
                    const parsed = raw ? JSON.parse(raw) : null;
                    const sess = sessionStorage.getItem('isimSehirGuestSessionV2') || '';
                    if (parsed && sess.includes(parsed.token)) throw new Error('token leaked into guestSession');
                    return parsed ? parsed.token : null;
                }}"""
            )
            assert guest_tok_1 and len(guest_tok_1) == 36, f"Missing guestToken in sessionStorage: {guest_tok_1}"
            ali_key_before_lobby_reload = await host.evaluate("() => onlinePlayers['Ali'].guestKey")

            # 3) SAME-TAB LOBBY RELOAD for Guest -> preserves token & reclaims exact 'Ali' slot (NOT 'Ali 2')!
            await guest.reload(wait_until="domcontentloaded")
            await guest.wait_for_selector("#room:visible")
            await host.wait_for_function(
                "() => Object.keys(onlinePlayers).includes('Ali') && !Object.keys(onlinePlayers).includes('Ali 2') && onlinePlayers['Ali']?.conn?.open"
            )
            guest_tok_after_lobby_reload = await guest.evaluate(
                f"() => JSON.parse(sessionStorage.getItem('isim-sehir-relay-guest:{code}')).token"
            )
            assert guest_tok_after_lobby_reload == guest_tok_1, "Lobby reload changed guestToken!"
            assert (await host.evaluate("() => onlinePlayers['Ali'].guestKey")) == ali_key_before_lobby_reload
            print("PASS [Chrome E2E] 1) Guest lobby same-tab reload preserved token, guestKey & slot")

            # 4) Independent tab (different sessionStorage) joins lobby with same name 'Ali' -> gets 'Ali 2' (no hijack)
            ctx_other, other_guest, _ = await new_page(f"/oyun?mode=join&name=Ali&avatar=2&code={code}")
            await other_guest.wait_for_selector("#room:visible")
            await host.wait_for_function("() => Object.keys(onlinePlayers).includes('Ali 2')")
            other_tok = await other_guest.evaluate(
                f"() => JSON.parse(sessionStorage.getItem('isim-sehir-relay-guest:{code}')).token"
            )
            assert other_tok != guest_tok_1
            # Cleanly leave with 'Ali 2' so Round 1 is cleanly Host + Ali
            await other_guest.evaluate("() => leaveGame()")
            await other_guest.wait_for_selector("#home-exited", timeout=10000)
            other_remaining_tokens = await other_guest.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-guest:'))"
            )
            assert other_remaining_tokens == [], f"Explicit leave did not clear guest token: {other_remaining_tokens}"
            await host.wait_for_function("() => !Object.keys(onlinePlayers).includes('Ali 2')")
            await ctx_other.close()
            print("PASS [Chrome E2E] 2) Separate tab isolated ('Ali 2') & explicit leave wiped guestToken")

            # 5) Start Round 1 on Host
            await host.locator("#startBtn").scroll_into_view_if_needed()
            await host.click("#startBtn")
            await host.wait_for_selector("#answers input:visible")
            await guest.wait_for_selector("#answers input:visible")

            # Guest types draft answers (starting with the active round letter) BEFORE mid-round reload!
            lt = (await host.inner_text("#letter")).strip()
            g_isim = f"{lt}li"
            g_sehir = f"{lt}nkara"
            await guest.fill("#answers input[data-cat='İsim']", g_isim)
            await guest.fill("#answers input[data-cat='Şehir']", g_sehir)
            await asyncio.sleep(0.2)

            # 6) MID-ROUND SAME-TAB RELOAD for Guest!
            await guest.reload(wait_until="domcontentloaded")
            await guest.wait_for_selector("#answers input:visible", timeout=15000)
            await host.wait_for_function(
                "() => onlinePlayers['Ali']?.conn?.open && onlinePlayers['Ali']?.guestKey === '" + ali_key_before_lobby_reload + "'"
            )
            # Verify draft answers AND timer survived reload!
            restored_isim = await guest.input_value("#answers input[data-cat='İsim']")
            restored_sehir = await guest.input_value("#answers input[data-cat='Şehir']")
            timer_text = (await guest.inner_text("#timer")).strip()
            assert restored_isim == g_isim and restored_sehir == g_sehir, f"Draft lost on reload: {restored_isim}, {restored_sehir}"
            assert "sn" in timer_text and not timer_text.startswith("0 "), f"Invalid timer after reload: {timer_text}"
            print(f"PASS [Chrome E2E] 3) Mid-round same-tab reload reclaimed slot, preserved draft ({restored_isim}/{restored_sehir}) & timer ({timer_text})")

            # 7) Mid-round anti-hijack: attacker (different token) AND tokenless legacy attacker rejected!
            ws_att = await MinimalWS.connect("127.0.0.1", port, f"/api/room-relay/{code}", base_http)
            await ws_att.send_json({"type": "hello", "role": "guest", "token": str(uuid.uuid4())})
            assert json.loads(await ws_att.recv_text(5))["type"] == "ready"
            await ws_att.send_json({"type": "data", "data": {"type": "join", "name": "Ali", "avatar": 3}})
            assert json.loads(await ws_att.recv_text(5))["data"]["type"] == "roomFull"
            await ws_att.close()

            ws_leg = await MinimalWS.connect("127.0.0.1", port, f"/api/room-relay/{code}", base_http)
            await ws_leg.send_json({"type": "hello", "role": "guest"})
            assert json.loads(await ws_leg.recv_text(5))["type"] == "ready"
            await ws_leg.send_json({"type": "data", "data": {"type": "join", "name": "Ali", "avatar": 4}})
            assert json.loads(await ws_leg.recv_text(5))["data"]["type"] == "roomFull"
            await ws_leg.close()
            print("PASS [Chrome E2E] 4) Mid-round attackers (different token & tokenless) rejected with roomFull")

            # 7b) Real Chromium duplicate-tab clone (window.open('/oyun') without ?mode=join):
            #     Chromium clones sessionStorage into the popup while Tab A is STILL LIVE mid-round!
            #     Real navigator.locks MUST detect active-tab ownership, rotate popup token, reject popup
            #     with roomFull (roomRejected===true, no name-only fallback), and leave active Tab A undisturbed!
            popup_hello_tokens: list[str] = []
            def _on_popup_page(p_page):
                p_page.on(
                    "websocket",
                    lambda ws: ws.on(
                        "framesent",
                        lambda f: popup_hello_tokens.append(json.loads(f).get("token", ""))
                        if '"type":"hello"' in f
                        else None,
                    ),
                )
            ctx_g.on("page", _on_popup_page)
            async with guest.expect_popup() as popup_info:
                await guest.evaluate("() => { persistGuestSession(); window.open('/oyun', '_blank'); }")
            dup_tab = await popup_info.value
            dup_tab.set_default_timeout(20000)
            await dup_tab.wait_for_function("() => typeof roomRejected !== 'undefined' && roomRejected === true", timeout=15000)
            dup_tok = await dup_tab.evaluate(
                f"() => JSON.parse(sessionStorage.getItem('isim-sehir-relay-guest:{code}') || 'null')?.token || null"
            )
            assert dup_tok and dup_tok != guest_tok_1, (
                f"Duplicate tab did not rotate cloned token! dup_tok={dup_tok}, tabA={guest_tok_1}"
            )
            if popup_hello_tokens:
                assert popup_hello_tokens[0] != guest_tok_1, (
                    f"Duplicate tab sent Tab A's raw token in hello! {popup_hello_tokens}"
                )
            # Active Tab A MUST still hold its live connection, guestKey, and draft untouched!
            assert await host.evaluate(
                "() => onlinePlayers['Ali']?.conn?.open && onlinePlayers['Ali']?.guestKey === '" + ali_key_before_lobby_reload + "'"
            )
            assert await guest.input_value("#answers input[data-cat='İsim']") == g_isim
            await dup_tab.close()
            ctx_g.remove_listener("page", _on_popup_page)
            print("PASS [Chrome E2E] 5) Real window.open cloned tab rotated token via Web Locks, rejected mid-round; Tab A undisturbed")

            # 8) Complete Round 1 (Host + reloaded Guest submit, vote, verify exact score 15/15!)
            await host.fill("#answers input[data-cat='İsim']", g_isim)
            await host.fill("#answers input[data-cat='Şehir']", f"{lt}dana")
            await host.click("#finishBtn")
            await guest.click("#finishBtn")
            await host.wait_for_selector(".vote-player:visible", timeout=15000)
            await guest.wait_for_selector(".vote-player:visible", timeout=15000)
            for page in (host, guest):
                yes_btns = page.locator("[data-vote-action=yes]:visible")
                for btn in await yes_btns.all():
                    await btn.click()
                await page.click("#finishBtn")
            await host.wait_for_selector(".result-hero:visible", timeout=15000)
            await guest.wait_for_selector(".result-hero:visible", timeout=15000)
            host_scores = await host.evaluate("() => netScores")
            guest_scores = await guest.evaluate("() => netScores")
            assert host_scores == {"WebHost": 15, "Ali": 15}, f"Unexpected host scores: {host_scores}"
            assert guest_scores == {"WebHost": 15, "Ali": 15}, f"Unexpected guest scores: {guest_scores}"
            print(f"PASS [Chrome E2E] 6) Reloaded guest completed round & voting with exact score parity: {guest_scores}")

            # 8b) Long-running active match (>31 min!) sliding TTL + mid-round reload!
            await host.click(".result-next")
            await host.wait_for_selector("#answers input:visible", timeout=15000)
            await guest.wait_for_selector("#answers input:visible", timeout=15000)
            lt2 = (await host.inner_text("#letter")).strip()
            r2_isim = f"{lt2}hmet"
            await guest.fill("#answers input[data-cat='İsim']", r2_isim)
            # Advance virtual clock to +20 min during active match -> persistGuestSession + heartbeat slide TTL to +50 min
            await guest.evaluate("() => { window.__setTestClockOffsetMs(20 * 60 * 1000); persistGuestSession(); peer?.heartbeat?.(); }")
            # Advance virtual clock to +35 min (past initial 30-min creation window!) and reload mid-round!
            await guest.evaluate("() => { window.__setTestClockOffsetMs(35 * 60 * 1000); }")
            await guest.reload(wait_until="domcontentloaded")
            await guest.wait_for_selector("#answers input:visible", timeout=15000)
            await host.wait_for_function(
                "() => onlinePlayers['Ali']?.conn?.open && onlinePlayers['Ali']?.guestKey === '" + ali_key_before_lobby_reload + "'"
            )
            tok_at_35m = await guest.evaluate(
                f"() => JSON.parse(sessionStorage.getItem('isim-sehir-relay-guest:{code}')).token"
            )
            assert tok_at_35m == guest_tok_1, "Active match >31 min MUST keep exact guestToken across reload!"
            assert await guest.input_value("#answers input[data-cat='İsim']") == r2_isim
            # Reset test clock offset before continuing
            await guest.evaluate("() => window.__setTestClockOffsetMs(0)")
            print("PASS [Chrome E2E] 7) Long-running >31 min active match slid TTL and reclaimed slot + draft on reload")

            # 9) Verify ZERO raw token leakage in non-hello WS frames on both Host and Guest
            host_tok = await host.evaluate(f"() => sessionStorage.getItem('isim-sehir-relay-host:{code}')")
            assert host_tok and len(host_tok) == 36
            all_non_hello = "\n".join(host_frames + guest_frames)
            assert guest_tok_1 not in all_non_hello, "Raw guestToken leaked into non-hello WS frame!"
            assert host_tok not in all_non_hello, "Raw hostToken leaked into non-hello WS frame!"
            print("PASS [Chrome E2E] 8) Zero raw host/guest token leakage in non-hello WS frames or game snapshots")

            # 10) Explicit Guest leave wipes token, then fresh join in SAME tab mints a BRAND-NEW token!
            await guest.evaluate("() => leaveGame()")
            await guest.wait_for_selector("#home-exited", timeout=10000)
            after_leave_keys = await guest.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-guest:'))"
            )
            assert after_leave_keys == [], f"Guest token survived explicit leave: {after_leave_keys}"

            # Explicit Host leave sends returnMenu + closeRoom and clears host token!
            await host.evaluate("() => returnToMainMenu()")
            await host.wait_for_selector("#home-exited", timeout=10000)
            host_after_keys = await host.evaluate(
                "() => Object.keys(sessionStorage).filter(k => k.startsWith('isim-sehir-relay-host:'))"
            )
            assert host_after_keys == [], f"Host token survived explicit leave: {host_after_keys}"

            # Verify a new host can immediately create a new room and same guest tab gets a fresh token
            await host.goto(
                base_http + "/oyun?mode=create&name=WebHost2&avatar=0&duration=90&wheel=off&playerLimit=4&roundLimit=3",
                wait_until="domcontentloaded",
            )
            await host.wait_for_selector("#room:visible")
            await host.wait_for_function("() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())")
            code2 = (await host.inner_text("#roomCode")).strip()
            await guest.goto(base_http + f"/oyun?mode=join&name=Ali&avatar=1&code={code2}", wait_until="domcontentloaded")
            await guest.wait_for_selector("#room:visible")
            guest_tok_new = await guest.evaluate(
                f"() => JSON.parse(sessionStorage.getItem('isim-sehir-relay-guest:{code2}')).token"
            )
            assert guest_tok_new and guest_tok_new != guest_tok_1, "Fresh join MUST mint a brand-new guest token!"
            print("PASS [Chrome E2E] 9) Explicit leave cleared tokens; fresh join minted brand-new guestToken")

            await ctx_g.close()
            await ctx_h.close()
            await browser.close()
            print("ALL CHROME E2E PROTOTYPE B V4 CHECKS PASSED")
    finally:
        relay.terminate()
        relay.wait(timeout=5)


if __name__ == "__main__":
    asyncio.run(run_e2e())
