// Run against an isolated preview with Playwright installed:
// node tests/rooms-e2e.cjs http://127.0.0.1:8790/
const { chromium } = require("playwright"),
  assert = require("node:assert/strict");
(async () => {
  const base = new URL("/", process.argv[2] || "http://127.0.0.1:8790/").href;
  const { hostname } = new URL(base);
  if (
    !["127.0.0.1", "localhost"].includes(hostname) &&
    base !== "https://isim-sehir-preview.batuhantysz.workers.dev/" &&
    !hostname.startsWith("isim-sehir-ws-preview.")
  )
    throw new Error("Use an isolated preview");
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH,
  });
  const errors = [];
  async function page(n, width) {
    const ctx = await browser.newContext({
      viewport: { width, height: 844 },
      reducedMotion: "reduce",
      isMobile: width < 500,
      hasTouch: width < 500,
    });
    const t = await ctx.newPage();
    t.setDefaultTimeout(45000);
    await t.route(/^https:\/\/fonts\./, (r) => r.abort());
    t.on("pageerror", (e) => {
      console.log("ERROR", n, e.message);
      errors.push(e.message);
    });
    t.on("websocket", (w) => {
      console.log(Date.now(), n, "WS", w.url().split("?")[0]);
      w.on("socketerror", (e) =>
        console.log("socketerror", String(e).slice(0, 80)),
      );
    });
    await t.goto(base, { waitUntil: "domcontentloaded" });
    return t;
  }
  const [h, g] = await Promise.all([page("host", 1200), page("guest", 393)]),
    all = [h, g];
  const both = (fn) => Promise.all(all.map(fn));
  async function enter(t) {
    await t.waitForURL("**/oyun");
    await t.waitForSelector("#room:visible");
    await t.waitForSelector("#room-pages:not([inert])");
  }
  async function joined() {
    await both((t) =>
      t.waitForFunction(
        () =>
          Object.keys(onlinePlayers).length === 2 &&
          peer?.socket?.readyState === 1 &&
          (isHost
            ? peer.open && onlinePlayers.GuestTest?.conn?.open
            : hostPeer?.admitted),
      ),
    );
  }
  async function leave(t) {
    await t.click('#room [onclick="openGameMenu()"]');
    await t.click("#gameMenu .danger-btn");
    await t.waitForURL(base);
    await t.waitForSelector("#notebook-player-name");
  }
  try {
    await h.fill("#notebook-player-name", "HostTest");
    await h.locator(".notebook-settings select").nth(1).selectOption("off");
    await h.locator(".notebook-settings select").nth(3).selectOption("3");
    await g.click(".notebook-tabs button:last-child");
    await h.click(".create-card .paper-button.primary");
    await enter(h);
    const code = await h.innerText("#roomCode");
    assert.equal(await h.evaluate(() => peer.id), code);
    async function join() {
      await g.fill("#notebook-player-name", "GuestTest");
      await g.fill("#notebook-code", code);
      await g.click(".join-column .paper-button");
      await enter(g);
      await joined();
    }
    await g.fill("#notebook-player-name", "GuestTest");
    await g.fill("#notebook-code", code === "999999" ? "888888" : "999999");
    await g.click(".join-column .paper-button");
    await g.waitForSelector("[role=alert]");
    assert.ok(await g.isEnabled(".join-column .paper-button"));
    console.log("PASS bad code", await g.innerText("[role=alert]"));
    await join();
    console.log("PASS joined");
    await leave(g);
    await h.waitForFunction(() => !onlinePlayers.GuestTest);
    await g.click(".notebook-tabs button:last-child");
    await join();
    console.log("PASS leave/rejoin");
    async function drop(t) {
      await t.evaluate(() => {
        window.oldSocket = peer.socket;
        peer.socket.close(4001, "Test");
      });
      await t.waitForFunction(
        () =>
          peer?.socket !== window.oldSocket && peer?.socket?.readyState === 1,
      );
      await joined();
      await t.waitForTimeout(500);
    }
    await drop(g);
    console.log("PASS guest socket restart");
    await drop(h);
    console.log("PASS host socket restart");
    await h.click("#startBtn");
    for (let turn = 1; turn <= 3; turn++) {
      await both((t) => t.waitForSelector("#answers input:visible"));
      const letters = await both((t) => t.innerText("#letter"));
      assert.equal(letters[0], letters[1]);
      console.log("PASS round", letters);
      await both((t, i) =>
        t
          .locator("#answers input")
          .first()
          .fill(letters[0] + (i ? "a" : "b")),
      );
      if (turn === 2)
        await g
          .locator("#answers input")
          .nth(1)
          .fill(letters[0] + "test");
      if (turn === 2) {
        // Simulate a frozen guest tab whose relay socket still looks healthy.
        await g.evaluate(() => {
          window.oldSocket = peer.socket;
          const link = hostPeer;
          const send = link.send.bind(link);
          link.send = (data) => {
            if (data.type !== "pong") send(data);
          };
        });
        await g.waitForFunction(
          () =>
            peer?.socket !== window.oldSocket && peer?.socket?.readyState === 1,
          null,
          { timeout: 60000 },
        );
        await joined();
        console.log("PASS unresponsive link recovered");
      } else if (turn === 3) {
        // New network connects before the old socket's close reaches the relay.
        await g.evaluate(() => {
          window.oldSocket = peer.socket;
          window.oldSocket.close = () => {};
          window.dispatchEvent(new Event("online"));
        });
        await g.waitForFunction(
          () =>
            window.oldSocket.readyState === 3 &&
            peer?.socket !== window.oldSocket,
        );
        await joined();
        assert.equal(await g.evaluate(() => me), "GuestTest");
        console.log("PASS network handover without duplicate guest");
      } else await drop(g);

      await g.waitForSelector("#answers input:visible");
      assert.equal(
        await g.locator("#answers input").first().inputValue(),
        letters[0] + "a",
      );
      console.log("PASS round resume");
      await both((t) => t.click("#finishBtn"));
      await both((t) => t.waitForSelector(".vote-player:visible"));
      console.log("PASS vote screen");
      if (turn === 1) {
        let requests = 0;
        const route = "**/api/ai-info";
        await g.route(route, (r) =>
          ++requests === 1
            ? r.fulfill({ status: 503, json: { error: "AI_NOT_CONFIGURED" } })
            : r.fulfill({
                json: {
                  text: "Test",
                  analysis: {
                    uygunluk: "Tartışmalı",
                    guven: "Düşük",
                    gerekce: "Test",
                  },
                },
              }),
        );
        const info = g.locator(".ai-info-btn:visible").first();
        await info.click();
        await g.getByText("✦ Tekrar Dene", { exact: true }).click();
        await g.waitForSelector(".ai-info.open .ai-verdict:visible");
        await info.click();
        await info.click();
        assert.equal(requests, 2);
        await g.unroute(route);
        console.log("PASS simulated AI outage, retry and cache");
      }
      await both(async (t) => {
        let yes = t.locator("[data-vote-action=yes]:visible");
        assert.ok(await yes.count());
        for (const el of await yes.all()) await el.click();
      });
      await both((t) => t.click("#finishBtn"));
      await both((t) => t.waitForSelector(".result-hero:visible"));
      let scores = await both((t) => t.evaluate(() => netScores));
      assert.deepEqual(scores[0], scores[1]);
      assert.ok(scores[0].HostTest > 0 && scores[0].GuestTest > 0);
      console.log("PASS synced results", scores);
      await h.click(".result-next");
    }
    await both((t) => t.waitForSelector(".final-hero:visible"));
    assert.equal(await h.innerText("#rematchBtn"), "Rövanş Başlat");
    assert.equal(await g.innerText("#rematchBtn"), "Rövanş İste");
    const rankings = await both((t) => t.innerText(".leaderboard:visible"));
    assert.equal(
      rankings[0].replaceAll("(Sen)", "").replace(/\s/g, ""),
      rankings[1].replaceAll("(Sen)", "").replace(/\s/g, ""),
    );
    console.log("PASS final", rankings);
    assert.deepEqual(errors, []);
  } catch (e) {
    for (const t of all)
      console.log((await t.locator("body").innerText()).slice(0, 260));
    throw e;
  } finally {
    await browser.close();
  }
})();
