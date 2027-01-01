#!/usr/bin/env python3
"""
Isolated local browser + real Cloudflare workerd/Miniflare E2E regression suite
for the 6 web quality polish improvements (ZERO live/production requests).

Usage:
  python3 -u tests/web-quality-polish-e2e.py --browser chromium [--screenshot-dir <dir>]
  python3 -u tests/web-quality-polish-e2e.py --browser webkit
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

from playwright.async_api import async_playwright

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent


def start_workerd_server(mf_module: str) -> tuple[subprocess.Popen, str]:
    dist_dir = REPO_ROOT / "isim-sehir" / "dist"
    assert (dist_dir / "index.html").is_file(), "Missing built isim-sehir/dist/index.html — run npm --prefix isim-sehir run build first"

    helper_code = f"""
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {{ pathToFileURL }} from 'node:url';

const repoRoot = {json.dumps(str(REPO_ROOT))};
const cfDir = path.join(repoRoot, 'cloudflare');
const distDir = path.join(repoRoot, 'isim-sehir', 'dist');
const mfMod = await import(pathToFileURL({json.dumps(mf_module)}).href);
const Miniflare = mfMod.Miniflare;
const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isimsehir-polish-mf-'));
const v4Opts = {{
  host: '127.0.0.1',
  port: 0,
  durableObjectsPersist: persistDir,
  workers: [{{
    name: 'isim-sehir-web-polish',
    modulesRoot: cfDir,
    modules: [
      {{ type: 'ESModule', path: path.join(cfDir, 'worker.js') }},
      {{ type: 'ESModule', path: path.join(cfDir, 'room-relay.js') }},
      {{ type: 'ESModule', path: path.join(cfDir, 'ai-info.js') }},
    ],
    compatibilityDate: '2026-10-01',
    durableObjects: {{ ROOM_RELAY: {{ className: 'RoomRelay', useSQLite: true }} }},
    assets: {{
      directory: distDir,
      binding: 'ASSETS',
      routerConfig: {{ has_user_worker: true, invoke_user_worker_ahead_of_assets: true }},
      assetConfig: {{ html_handling: 'auto-trailing-slash' }},
    }},
  }}],
}};
const opts = typeof mfMod.convertV4MiniflareOptions === 'function'
  ? {{ ...mfMod.convertV4MiniflareOptions(v4Opts), resourcePersistencePath: persistDir }}
  : v4Opts;
const mf = new Miniflare(opts);
const url = await mf.ready;
console.log(JSON.stringify({{ ready: true, url: url.href, port: Number(url.port) }}));
const shutdown = async () => {{
  try {{ await mf.dispose(); }} catch {{}}
  try {{ fs.rmSync(persistDir, {{ recursive: true, force: true }}); }} catch {{}}
  process.exit(0);
}};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
"""
    proc = subprocess.Popen(
        ["node", "--input-type=module", "-e", helper_code],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    ready_url = None
    for _ in range(80):
        line = proc.stdout.readline() if proc.stdout else ""
        if line and line.strip().startswith("{"):
            obj = json.loads(line.strip())
            if obj.get("ready"):
                ready_url = obj["url"].rstrip("/")
                break
        if proc.poll() is not None:
            break
        time.sleep(0.1)
    if not ready_url:
        err = proc.stderr.read() if proc.stderr else ""
        proc.kill()
        raise RuntimeError(f"workerd server failed to start:\n{err}")
    return proc, ready_url


async def block_external(page, base: str) -> None:
    await page.route(lambda u: not u.startswith(base), lambda r: r.abort())


async def check_no_overflow(page, label: str) -> dict:
    m = await page.evaluate("""() => ({
        innerWidth: window.innerWidth,
        docScroll: document.documentElement.scrollWidth,
        bodyScroll: document.body.scrollWidth,
        gameScroll: document.querySelector('#game:not(.hidden) .game-shell')?.scrollWidth ?? 0,
        gameClient: document.querySelector('#game:not(.hidden) .game-shell')?.clientWidth ?? 0,
    })""")
    assert m["docScroll"] <= m["innerWidth"] + 2, f"{label} doc overflow: {m}"
    assert m["bodyScroll"] <= m["innerWidth"] + 2, f"{label} body overflow: {m}"
    assert m["gameScroll"] <= m["gameClient"] + 2, f"{label} game-shell overflow: {m}"
    return m


async def run_suite(browser_name: str, base: str, screenshot_dir: pathlib.Path | None) -> dict:
    report = {"browser": browser_name, "checks": {}, "pageErrors": []}

    async with async_playwright() as p:
        launcher = getattr(p, browser_name)
        launch_kwargs = {"headless": True}
        if browser_name == "chromium":
            launch_kwargs["args"] = ["--no-sandbox"]
        browser = await launcher.launch(**launch_kwargs)
        try:
            # =================================================================
            # 1. Responsive matrix (320 / 390 / 430 / 768 / 1280 / 2560px)
            #    + Item 1, 3, 4, 5, accessibility checks
            # =================================================================
            viewport_metrics = {}
            for vw, vh in [(320, 680), (390, 844), (430, 932), (768, 1024), (1280, 900), (2560, 1440)]:
                is_mobile = vw <= 430
                ctx = await browser.new_context(
                    viewport={"width": vw, "height": vh},
                    is_mobile=is_mobile if browser_name == "chromium" else False,
                    has_touch=is_mobile,
                    reduced_motion="reduce",
                )
                page = await ctx.new_page()
                page.on("pageerror", lambda e: report["pageErrors"].append(f"{vw}px: {e}"))
                await block_external(page, base)
                await page.goto(base + "/", wait_until="domcontentloaded")
                await page.wait_for_selector(".notebook-menu")
                ov = await check_no_overflow(page, f"home@{vw}px")
                m = await page.evaluate("""() => {
                    const menu = document.querySelector('.notebook-menu');
                    const createBtn = document.querySelector('.create-card .paper-button');
                    const joinBtn = document.querySelector('.join-card .paper-button');
                    const nameInput = document.getElementById('notebook-player-name');
                    const csCreate = getComputedStyle(createBtn);
                    const csJoin = getComputedStyle(joinBtn);
                    const tabs = [...document.querySelectorAll('.notebook-tabs button')];
                    return {
                        menuWidth: Math.round(menu.getBoundingClientRect().width),
                        visibleNameInputs: [...document.querySelectorAll('main.notebook-menu input#notebook-player-name')].length,
                        avatarGrids: document.querySelectorAll('main.notebook-menu .notebook-avatars').length,
                        createDisabled: createBtn.disabled,
                        createAriaDisabled: createBtn.getAttribute('aria-disabled'),
                        joinDisabled: joinBtn.disabled,
                        joinAriaDisabled: joinBtn.getAttribute('aria-disabled'),
                        createDisabledBg: csCreate.backgroundColor,
                        joinDisabledBg: csJoin.backgroundColor,
                        nameRequired: nameInput.getAttribute('aria-required'),
                        nameDescribedBy: nameInput.getAttribute('aria-describedby'),
                        tab0Pressed: tabs[0]?.getAttribute('aria-pressed'),
                        tab1Pressed: tabs[1]?.getAttribute('aria-pressed'),
                    };
                }""")
                assert m["visibleNameInputs"] == 1, f"Expected 1 shared name input at {vw}px: {m}"
                assert m["avatarGrids"] == 1, f"Expected 1 shared avatar grid at {vw}px: {m}"
                assert m["createDisabled"] is True and m["createAriaDisabled"] == "true"
                assert m["joinDisabled"] is True and m["joinAriaDisabled"] == "true"
                assert m["createDisabledBg"] == m["joinDisabledBg"], f"Disabled styling should match at {vw}px: {m}"
                assert m["nameRequired"] == "true" and m["nameDescribedBy"] == "player-name-hint"

                if vw == 2560:
                    assert m["menuWidth"] == 1360, f"Expected 2560px menu width 1360, got {m['menuWidth']}"
                elif vw == 1280:
                    assert m["menuWidth"] == 1000, f"Expected 1280px menu width 1000, got {m['menuWidth']}"

                # Screenshot BEFORE typing name at 2560, 390, 320
                if screenshot_dir and vw in (2560, 390, 320):
                    await page.screenshot(path=str(screenshot_dir / f"web-polish-after-home-{vw}-empty.png"), full_page=False)

                # Whitespace-only MUST keep buttons disabled & block direct form submit + Enter!
                await page.fill("#notebook-player-name", "     ")
                await page.press("#notebook-player-name", "Enter")
                await page.evaluate("() => document.querySelector('.create-card')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))")
                await page.evaluate("() => document.querySelector('.join-card')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))")
                still_blocked = await page.evaluate("""() => ({
                    createDisabled: document.querySelector('.create-card .paper-button').disabled,
                    joinDisabled: document.querySelector('.join-card .paper-button').disabled,
                    roomPagesHidden: document.getElementById('room-pages').hidden,
                    ariaInvalid: document.getElementById('notebook-player-name').getAttribute('aria-invalid'),
                    alertText: document.querySelector('[role=alert]')?.textContent || '',
                })""")
                assert still_blocked["createDisabled"] is True and still_blocked["joinDisabled"] is True
                assert still_blocked["roomPagesHidden"] is True, "Whitespace submit MUST NOT enter room"
                assert still_blocked["ariaInvalid"] == "true"
                assert "oyuncu adını yaz" in still_blocked["alertText"].lower()

                # Valid name enables BOTH buttons with EQUAL primary navy color!
                await page.fill("#notebook-player-name", "Batuhan")
                await page.wait_for_function(
                    """() => {
                        const c = document.querySelector('.create-card .paper-button');
                        const j = document.querySelector('.join-card .paper-button');
                        return !c.disabled && !j.disabled && getComputedStyle(c).backgroundColor === 'rgb(28, 47, 107)';
                    }""",
                    timeout=3000,
                )
                enabled = await page.evaluate("""() => {
                    const c = document.querySelector('.create-card .paper-button');
                    const j = document.querySelector('.join-card .paper-button');
                    return {
                        createDisabled: c.disabled,
                        joinDisabled: j.disabled,
                        createBg: getComputedStyle(c).backgroundColor,
                        joinBg: getComputedStyle(j).backgroundColor,
                        createColor: getComputedStyle(c).color,
                        joinColor: getComputedStyle(j).color,
                    };
                }""")
                assert enabled["createDisabled"] is False and enabled["joinDisabled"] is False
                assert enabled["createBg"] == "rgb(28, 47, 107)", f"Create button not navy: {enabled}"
                assert enabled["joinBg"] == "rgb(28, 47, 107)", f"Join button must match Create navy: {enabled}"
                assert enabled["createColor"] == enabled["joinColor"] == "rgb(255, 255, 255)"

                if screenshot_dir and vw in (2560, 390):
                    await page.screenshot(path=str(screenshot_dir / f"web-polish-after-home-{vw}-valid.png"), full_page=False)

                if vw <= 430:
                    # Verify mobile tab switch active state clarity
                    await page.click(".notebook-tabs button:last-child")
                    await page.wait_for_function(
                        """() => {
                            const [t0, t1] = document.querySelectorAll('.notebook-tabs button');
                            return t1.getAttribute('aria-pressed') === 'true'
                                && getComputedStyle(t1).backgroundColor === 'rgb(28, 47, 107)'
                                && getComputedStyle(t0).backgroundColor === 'rgb(255, 255, 255)';
                        }""",
                        timeout=3000,
                    )
                    tab_state = await page.evaluate("""() => {
                        const [t0, t1] = document.querySelectorAll('.notebook-tabs button');
                        return {
                            t0Pressed: t0.getAttribute('aria-pressed'),
                            t1Pressed: t1.getAttribute('aria-pressed'),
                            t1Bg: getComputedStyle(t1).backgroundColor,
                            t0Bg: getComputedStyle(t0).backgroundColor,
                        };
                    }""")
                    assert tab_state["t0Pressed"] == "false" and tab_state["t1Pressed"] == "true"
                    assert tab_state["t1Bg"] == "rgb(28, 47, 107)" and tab_state["t0Bg"] == "rgb(255, 255, 255)"
                    await check_no_overflow(page, f"home-join-tab@{vw}px")

                viewport_metrics[str(vw)] = {**ov, "menuWidth": m["menuWidth"]}
                await ctx.close()

            report["checks"]["responsive_and_menu_items_1_3_4_5"] = viewport_metrics
            print(f"PASS [{browser_name}] Viewports 320/390/430/768/1280/2560px + Items 1/3/4/5 (0 overflow)", flush=True)

            # =================================================================
            # 2. Deeplink safety: unnamed /oyun?mode=join&code=123456 redirects
            #    back to /?code=123456 with Join tab active & code prefilled!
            # =================================================================
            ctx_dl = await browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
            page_dl = await ctx_dl.new_page()
            page_dl.on("pageerror", lambda e: report["pageErrors"].append(f"deeplink: {e}"))
            await block_external(page_dl, base)
            await page_dl.goto(base + "/oyun?mode=join&code=123456", wait_until="domcontentloaded")
            await page_dl.wait_for_selector("#notebook-player-name", timeout=10000)
            dl_state = await page_dl.evaluate("""() => ({
                pathname: location.pathname,
                codeVal: document.getElementById('notebook-code')?.value || '',
                joinTabPressed: document.querySelectorAll('.notebook-tabs button')[1]?.getAttribute('aria-pressed'),
                joinBtnDisabled: document.querySelector('.join-card .paper-button')?.disabled,
            })""")
            assert dl_state["pathname"] == "/" and dl_state["codeVal"] == "123456"
            assert dl_state["joinTabPressed"] == "true" and dl_state["joinBtnDisabled"] is True
            await ctx_dl.close()
            report["checks"]["deeplink_empty_name_redirect"] = dl_state
            print(f"PASS [{browser_name}] Unnamed /oyun?mode=join&code=123456 redirects safely to /?code=123456", flush=True)

            # =================================================================
            # 2b. Review Fix (1): Enter key intent on Mobile tab switch & Desktop
            # =================================================================
            # 2b-i. Desktop (1280px): both Create & Join visible -> typing valid
            #       name + valid 6-digit code and pressing Enter in shared name
            #       input MUST NOT auto-create or auto-join any room!
            ctx_de = await browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
            p_de = await ctx_de.new_page()
            p_de.on("pageerror", lambda e: report["pageErrors"].append(f"desktop-enter: {e}"))
            await block_external(p_de, base)
            await p_de.goto(base + "/", wait_until="domcontentloaded")
            await p_de.wait_for_selector("#notebook-player-name", timeout=10000)
            await p_de.fill("#notebook-player-name", "Masaustu")
            await p_de.fill("#notebook-code", "999888")
            await p_de.press("#notebook-player-name", "Enter")
            await p_de.wait_for_timeout(400)
            de_state = await p_de.evaluate("""() => ({
                pathname: location.pathname,
                roomPagesHidden: document.getElementById('room-pages').hidden,
                busy: document.querySelector('.notebook-menu')?.getAttribute('aria-busy'),
            })""")
            assert de_state["pathname"] == "/" and de_state["roomPagesHidden"] is True and de_state["busy"] == "false", (
                f"Desktop Enter in shared name input MUST NOT auto-navigate: {de_state}"
            )
            await ctx_de.close()

            # 2b-ii. Mobile (390px): type valid code 999888 in Join tab, switch
            #        back to Create tab, press Enter in shared name input ->
            #        MUST create a NEW host room (NEVER join stale 999888)!
            ctx_me = await browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
            p_me = await ctx_me.new_page()
            p_me.on("pageerror", lambda e: report["pageErrors"].append(f"mobile-enter-create: {e}"))
            await block_external(p_me, base)
            await p_me.goto(base + "/", wait_until="domcontentloaded")
            await p_me.wait_for_selector("#notebook-player-name", timeout=10000)
            await p_me.fill("#notebook-player-name", "MobilKur")
            await p_me.click(".notebook-tabs button:last-child")
            await p_me.fill("#notebook-code", "999888")
            await p_me.click(".notebook-tabs button:first-child")
            await p_me.press("#notebook-player-name", "Enter")
            await p_me.wait_for_selector("#room-pages:not([inert]) #room:visible", timeout=20000)
            await p_me.wait_for_function("() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())", timeout=15000)
            me_room_code = (await p_me.inner_text("#roomCode")).strip()
            me_is_host = await p_me.evaluate("() => isHost")
            assert me_is_host is True and len(me_room_code) == 6 and me_room_code != "999888", (
                f"Mobile Create tab Enter must create a host room (not join stale 999888): host={me_is_host}, code={me_room_code}"
            )

            # 2b-iii. Mobile (390px): on Join tab with valid name + real host
            #         room code -> Enter in shared name input joins that room!
            ctx_mj = await browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
            p_mj = await ctx_mj.new_page()
            p_mj.on("pageerror", lambda e: report["pageErrors"].append(f"mobile-enter-join: {e}"))
            await block_external(p_mj, base)
            await p_mj.goto(base + "/", wait_until="domcontentloaded")
            await p_mj.wait_for_selector("#notebook-player-name", timeout=10000)
            await p_mj.fill("#notebook-player-name", "MobilKatil")
            await p_mj.click(".notebook-tabs button:last-child")
            await p_mj.fill("#notebook-code", me_room_code)
            await p_mj.press("#notebook-player-name", "Enter")
            await p_mj.wait_for_selector("#room-pages:not([inert]) #room:visible", timeout=20000)
            await p_me.wait_for_function("() => onlinePlayers['MobilKatil']?.conn?.open", timeout=15000)

            # =================================================================
            # 2c. Review Fix (2): Direct deeplink /oyun?mode=join&code=... with
            #     saved name + saved avatar (no avatar param) MUST preserve
            #     saved avatar (not reset to 0 via Number(null)), while explicit
            #     avatar=0 overrides and invalid avatar=xyz falls back to saved!
            # =================================================================
            ctx_av = await browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
            p_av = await ctx_av.new_page()
            p_av.on("pageerror", lambda e: report["pageErrors"].append(f"deeplink-avatar: {e}"))
            await block_external(p_av, base)
            await p_av.goto(base + "/", wait_until="domcontentloaded")
            await p_av.evaluate("() => { localStorage.setItem('isimSehirName', 'AvatarKor'); localStorage.setItem('isimSehirAvatar', '5'); }")
            await p_av.goto(f"{base}/oyun?mode=join&code={me_room_code}", wait_until="domcontentloaded")
            await p_av.wait_for_selector("#room:visible", timeout=15000)
            await p_me.wait_for_function("() => onlinePlayers['AvatarKor']?.conn?.open", timeout=15000)
            av_saved = await p_av.evaluate("() => ({ me, myAvatar, stored: localStorage.getItem('isimSehirAvatar') })")
            assert av_saved == {"me": "AvatarKor", "myAvatar": 5, "stored": "5"}, (
                f"Direct deeplink without avatar param MUST preserve saved avatar 5: {av_saved}"
            )
            # Invalid avatar param MUST also preserve saved avatar 5
            await p_av.goto(f"{base}/oyun?mode=join&code={me_room_code}&avatar=invalid", wait_until="domcontentloaded")
            await p_av.wait_for_selector("#room:visible", timeout=15000)
            av_invalid = await p_av.evaluate("() => ({ myAvatar, stored: localStorage.getItem('isimSehirAvatar') })")
            assert av_invalid == {"myAvatar": 5, "stored": "5"}, f"Invalid avatar param must preserve saved 5: {av_invalid}"
            # Explicit avatar=0 MUST take priority over saved 5
            await p_av.goto(f"{base}/oyun?mode=join&code={me_room_code}&avatar=0", wait_until="domcontentloaded")
            await p_av.wait_for_selector("#room:visible", timeout=15000)
            av_zero = await p_av.evaluate("() => ({ myAvatar, stored: localStorage.getItem('isimSehirAvatar') })")
            assert av_zero == {"myAvatar": 0, "stored": "0"}, f"Explicit avatar=0 must override saved 5: {av_zero}"

            await ctx_av.close()
            await ctx_mj.close()
            await ctx_me.close()
            report["checks"]["enter_intent_and_deeplink_avatar"] = {
                "desktopNoOp": True,
                "mobileCreateNotStaleCode": me_room_code,
                "mobileJoinEnter": True,
                "deeplinkSavedAvatarPreserved": av_saved,
                "deeplinkInvalidAvatarFallback": av_invalid,
                "deeplinkExplicitZeroPriority": av_zero,
            }
            print(f"PASS [{browser_name}] Enter active-tab/desktop intent + deeplink saved avatar preservation", flush=True)

            # =================================================================
            # 3. Full Real Host <-> Guest 2+ Rounds (Wheel ON + Rush + Reconnect)
            #    AND Wheel OFF 2 Rounds + 2560px Lobby/Game + 390px Mobile Keyboard
            # =================================================================
            for wheel_mode in ("on", "off"):
                ch = await browser.new_context(viewport={"width": 2560 if wheel_mode == "on" else 1280, "height": 1440 if wheel_mode == "on" else 900}, reduced_motion="reduce")
                cg = await browser.new_context(
                    viewport={"width": 390, "height": 844},
                    is_mobile=True if browser_name == "chromium" else False,
                    has_touch=True,
                    reduced_motion="reduce",
                )
                ph = await ch.new_page()
                pg = await cg.new_page()
                ph.on("pageerror", lambda e: report["pageErrors"].append(f"host({wheel_mode}): {e}"))
                pg.on("pageerror", lambda e: report["pageErrors"].append(f"guest({wheel_mode}): {e}"))
                await block_external(ph, base)
                await block_external(pg, base)

                # Host creates room via REAL React main menu (shared name + avatar #3 Kaktüs)
                await ph.goto(base + "/", wait_until="domcontentloaded")
                await ph.wait_for_selector("#notebook-player-name")
                await ph.fill("#notebook-player-name", "HostPol")
                await ph.locator(".notebook-avatars button").nth(3).click()
                await ph.locator(".notebook-settings select").nth(0).select_option("90")
                await ph.locator(".notebook-settings select").nth(1).select_option(wheel_mode)
                await ph.locator(".notebook-settings select").nth(3).select_option("3")
                await ph.click(".create-card .paper-button.primary")
                await ph.wait_for_selector("#room-pages:not([inert]) #room:visible", timeout=20000)
                await ph.wait_for_function("() => peer?.open && /^\\d{6}$/.test((document.getElementById('roomCode')?.textContent || '').trim())")
                code = (await ph.inner_text("#roomCode")).strip()

                # Item 6 & Item 3 checks in Lobby
                lobby_info = await ph.evaluate("""() => ({
                    letterCount: document.getElementById('letterSelectionCount')?.textContent || '',
                    letterChipCount: document.querySelectorAll('#letterOptions .letter-chip').length,
                    hasSoftG: [...document.querySelectorAll('#letterOptions .letter-chip')].some(b => b.dataset.letter === 'Ğ'),
                    wrapWidth: Math.round(document.querySelector('.wrap').getBoundingClientRect().width),
                    savedName: localStorage.getItem('isimSehirName'),
                    savedAvatar: localStorage.getItem('isimSehirAvatar'),
                })""")
                assert lobby_info["letterCount"] == "28/28 seçili · Ğ hariç", f"Wrong letter note: {lobby_info}"
                assert lobby_info["letterChipCount"] == 28 and lobby_info["hasSoftG"] is False
                assert lobby_info["savedName"] == "HostPol" and lobby_info["savedAvatar"] == "3"
                if wheel_mode == "on":
                    assert lobby_info["wrapWidth"] == 1400, f"Expected 2560px lobby wrapWidth 1400, got {lobby_info['wrapWidth']}"
                    if screenshot_dir:
                        await ph.screenshot(path=str(screenshot_dir / "web-polish-after-lobby-2560.png"), full_page=False)

                # Test Yaygın Harfler updates note to 25/28 seçili · Ğ hariç and keep 2 cats for quick 2 rounds
                await ph.get_by_role("button", name="Yaygın Harfler", exact=True).click()
                assert (await ph.inner_text("#letterSelectionCount")).strip() == "25/28 seçili · Ğ hariç"
                for cat in ("Şehir", "Eşya", "Bitki", "Ülke"):
                    await ph.get_by_role("button", name=cat, exact=True).click()

                # Guest joins via REAL React main menu on 390px mobile (shared name + avatar #5 Hayalet)
                await pg.goto(base + f"/?code={code}", wait_until="domcontentloaded")
                await pg.wait_for_selector("#notebook-player-name")
                assert (await pg.input_value("#notebook-code")) == code
                assert (await pg.locator(".join-card .paper-button.primary").is_disabled()) is True
                await pg.fill("#notebook-player-name", "GuestPol")
                await pg.locator(".notebook-avatars button").nth(5).click()
                await pg.click(".join-card .paper-button.primary")
                await pg.wait_for_selector("#room-pages:not([inert]) #room:visible", timeout=20000)
                await ph.wait_for_function("() => onlinePlayers['GuestPol']?.conn?.open", timeout=15000)
                await check_no_overflow(pg, f"mobile-lobby({wheel_mode})")

                # Start Round 1
                await ph.click("#startBtn")
                await ph.wait_for_selector("#answers input:visible", timeout=20000)
                await pg.wait_for_selector("#answers input:visible", timeout=20000)
                lt1 = (await ph.inner_text("#letter")).strip()
                assert (await pg.inner_text("#letter")).strip() == lt1

                if wheel_mode == "on":
                    game_w = await ph.evaluate("() => Math.round(document.querySelector('.game-shell').getBoundingClientRect().width)")
                    assert game_w == 1080, f"Expected 2560px game-shell width 1080, got {game_w}"
                    # Check mobile short-keyboard viewport (390x435)
                    await pg.set_viewport_size({"width": 390, "height": 435})
                    await pg.locator("#answers input:visible").first.focus()
                    await pg.wait_for_function("() => { const t = document.getElementById('timerHud').getBoundingClientRect(); return t.top >= -1 && t.bottom <= innerHeight; }")
                    await check_no_overflow(pg, "mobile-short-keyboard")
                    await pg.set_viewport_size({"width": 390, "height": 844})

                # Round 1: Host fills and submits FIRST (seconds > 15 -> real 15s rush!)
                await ph.locator("#answers input").nth(0).fill(lt1 + "li")
                await ph.locator("#answers input").nth(1).fill(lt1 + "slan")
                await pg.locator("#answers input").nth(0).fill(lt1 + "li")
                await pg.locator("#answers input").nth(1).fill(lt1 + "t")

                await ph.click("#finishBtn")
                # Verify real 15s rush notification & banner DO work in-round!
                rush_host = await ph.evaluate("""() => ({
                    toastShow: document.getElementById('toast').classList.contains('show'),
                    toastText: document.getElementById('toast').textContent,
                    rushBannerShow: document.getElementById('rushBanner').classList.contains('show'),
                })""")
                assert rush_host["toastShow"] is True and "son 15 saniye" in rush_host["toastText"]
                assert rush_host["rushBannerShow"] is True
                await pg.wait_for_function("() => document.getElementById('rushBanner').classList.contains('show') && seconds <= 15", timeout=5000)

                # Guest submits immediately -> voting opens!
                await pg.click("#finishBtn")
                await ph.wait_for_selector(".vote-player:visible", timeout=15000)
                await pg.wait_for_selector(".vote-player:visible", timeout=15000)

                # CRITICAL CHECK (Item 2): Rush toast & rushBanner MUST already be cleared in Voting!
                for role, pcur in (("host", ph), ("guest", pg)):
                    st = await pcur.evaluate("""() => ({
                        toastShow: document.getElementById('toast').classList.contains('show'),
                        toastText: document.getElementById('toast').textContent,
                        rushHidden: document.getElementById('rushBanner').classList.contains('hidden'),
                        hudRush: document.getElementById('timerHud').classList.contains('rush-active'),
                    })""")
                    assert st == {"toastShow": False, "toastText": "", "rushHidden": True, "hudRush": False}, (
                        f"Stale rush UI leaked into voting ({role}, wheel={wheel_mode}): {st}"
                    )

                # Vote fast on both sides -> Results -> Round 2 IMMEDIATELY (within <1.8s of R1 submit!)
                for pcur in (ph, pg):
                    for btn in await pcur.locator("[data-vote-action=yes]:visible").all():
                        await btn.click()
                    await pcur.click("#finishBtn")
                await ph.wait_for_selector(".result-hero:visible", timeout=15000)
                await pg.wait_for_selector(".result-hero:visible", timeout=15000)
                r1_scores = await ph.evaluate("() => netScores")
                assert r1_scores == {"HostPol": 15, "GuestPol": 15}, f"Unexpected R1 scores: {r1_scores}"

                # Enter Round 2!
                await ph.click(".result-next")
                await ph.wait_for_selector("#roundTransition.show, #wheel.spinning, #answers input:visible", timeout=10000)
                for role, pcur in (("host", ph), ("guest", pg)):
                    st_r2 = await pcur.evaluate("""() => ({
                        toastShow: document.getElementById('toast').classList.contains('show'),
                        toastText: document.getElementById('toast').textContent,
                        rushHidden: document.getElementById('rushBanner').classList.contains('hidden'),
                        hudRush: document.getElementById('timerHud').classList.contains('rush-active'),
                    })""")
                    assert st_r2 == {"toastShow": False, "toastText": "", "rushHidden": True, "hudRush": False}, (
                        f"Stale rush UI leaked into Round 2 transition ({role}, wheel={wheel_mode}): {st_r2}"
                    )
                if wheel_mode == "on" and screenshot_dir:
                    await ph.screenshot(path=str(screenshot_dir / "web-polish-after-clean-round2.png"), full_page=False)

                await ph.wait_for_selector("#answers input:visible", timeout=20000)
                await pg.wait_for_selector("#answers input:visible", timeout=20000)
                lt2 = (await ph.inner_text("#letter")).strip()
                assert lt2 and lt2 != lt1

                # Verify Round 2 active screen has ZERO stale rush toast/banner on BOTH host & guest
                for role, pcur in (("host", ph), ("guest", pg)):
                    st_r2_live = await pcur.evaluate("""() => ({
                        toastShow: document.getElementById('toast').classList.contains('show'),
                        toastText: document.getElementById('toast').textContent,
                        rushHidden: document.getElementById('rushBanner').classList.contains('hidden'),
                        hudRush: document.getElementById('timerHud').classList.contains('rush-active'),
                    })""")
                    assert st_r2_live == {"toastShow": False, "toastText": "", "rushHidden": True, "hudRush": False}, (
                        f"Stale rush UI leaked into Round 2 answers ({role}, wheel={wheel_mode}): {st_r2_live}"
                    )

                # Mid-round Guest reload / reconnect in Round 2 -> preserves draft, zero stale rush UI!
                await pg.locator("#answers input").nth(0).fill(lt2 + "li")
                await pg.locator("#answers input").nth(1).fill(lt2 + "yi")
                await asyncio.sleep(0.25)
                await pg.reload(wait_until="domcontentloaded")
                await pg.wait_for_selector("#answers input:visible", timeout=15000)
                await pg.wait_for_function("() => !!hostPeer?.admitted", timeout=15000)
                assert (await pg.locator("#answers input").nth(0).input_value()) == lt2 + "li"
                assert (await pg.locator("#answers input").nth(1).input_value()) == lt2 + "yi"
                st_reconn = await pg.evaluate("""() => ({
                    toastShow: document.getElementById('toast').classList.contains('show'),
                    toastText: document.getElementById('toast').textContent,
                    rushHidden: document.getElementById('rushBanner').classList.contains('hidden'),
                    hudRush: document.getElementById('timerHud').classList.contains('rush-active'),
                })""")
                assert st_reconn == {"toastShow": False, "toastText": "", "rushHidden": True, "hudRush": False}

                # Complete Round 2 -> exact 30/30 cumulative score parity!
                await ph.locator("#answers input").nth(0).fill(lt2 + "li")
                await ph.locator("#answers input").nth(1).fill(lt2 + "t")
                await pg.click("#finishBtn")
                await ph.click("#finishBtn")
                await ph.wait_for_selector(".vote-player:visible", timeout=15000)
                await pg.wait_for_selector(".vote-player:visible", timeout=15000)
                for pcur in (ph, pg):
                    for btn in await pcur.locator("[data-vote-action=yes]:visible").all():
                        await btn.click()
                    await pcur.click("#finishBtn")
                await ph.wait_for_selector(".result-hero:visible", timeout=15000)
                await pg.wait_for_selector(".result-hero:visible", timeout=15000)
                r2_scores = await ph.evaluate("() => netScores")
                assert r2_scores == {"HostPol": 30, "GuestPol": 30}, f"Unexpected R2 scores: {r2_scores}"
                assert (await pg.evaluate("() => netScores")) == r2_scores

                await ch.close()
                await cg.close()
                report["checks"][f"host_guest_2rounds_wheel_{wheel_mode}_reconnect"] = {
                    "r1_scores": r1_scores,
                    "r2_scores": r2_scores,
                    "staleRushLeaked": False,
                }
                print(f"PASS [{browser_name}] Host<->Guest 2 rounds (wheel={wheel_mode}) + rush + reconnect + exact 15/15->30/30", flush=True)

            assert not report["pageErrors"], f"Browser pageerrors detected: {report['pageErrors']}"
            return report
        finally:
            await browser.close()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", choices=["chromium", "webkit"], default="chromium")
    parser.add_argument("--screenshot-dir", default=None)
    parser.add_argument(
        "--miniflare-module",
        default=os.environ.get("MINIFLARE_MODULE", "/tmp/mf-probe/node_modules/miniflare/dist/src/index.js"),
    )
    args = parser.parse_args()

    sdir = pathlib.Path(args.screenshot_dir) if args.screenshot_dir else None
    if sdir:
        sdir.mkdir(parents=True, exist_ok=True)

    proc, base = start_workerd_server(args.miniflare_module)
    try:
        rep = asyncio.run(run_suite(args.browser, base, sdir))
        print(f"ALL WEB QUALITY POLISH E2E CHECKS PASSED [{args.browser.upper()} + REAL WORKERD]", flush=True)
        print(json.dumps(rep, ensure_ascii=False), flush=True)
        return 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
