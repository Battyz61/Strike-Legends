import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const legacyHtml = fs.readFileSync(new URL('../isim-sehir/legacy.html', import.meta.url), 'utf8');
const appTsx = fs.readFileSync(new URL('../isim-sehir/src/App.tsx', import.meta.url), 'utf8');
const indexCss = fs.readFileSync(new URL('../isim-sehir/src/index.css', import.meta.url), 'utf8');
const menuValidationTs = fs.readFileSync(new URL('../isim-sehir/lib/menuValidation.ts', import.meta.url), 'utf8');

function extractMainScript(html) {
  const scripts = [...html.matchAll(/<script(?:\s+id="([^"]+)")?>([\s\S]*?)<\/script>/g)];
  const main = scripts.find(m => !m[1] && m[2].includes('function toast('));
  assert.ok(main, 'main game script not found in legacy.html');
  return main[2];
}

function makeFakeElement(id = '') {
  const classes = new Set();
  const attrs = new Map();
  let innerHtml = '';
  return {
    id,
    value: '',
    textContent: '',
    disabled: false,
    hidden: false,
    style: { setProperty() {}, removeProperty() {} },
    dataset: {},
    children: [],
    classList: {
      add(...xs) { xs.forEach(x => classes.add(x)); },
      remove(...xs) { xs.forEach(x => classes.delete(x)); },
      toggle(x, force) {
        if (force === undefined) {
          if (classes.has(x)) { classes.delete(x); return false; }
          classes.add(x); return true;
        }
        if (force) classes.add(x); else classes.delete(x);
        return !!force;
      },
      contains(x) { return classes.has(x); },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    addEventListener() {},
    removeEventListener() {},
    focus() { this._focused = true; },
    blur() {},
    contains() { return false; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren() { this.children = []; },
    get innerHTML() { return innerHtml; },
    set innerHTML(v) { innerHtml = String(v); },
  };
}

function extractBridgeScript(html) {
  const m = html.match(/<script id="react-lobby-bridge">([\s\S]*?)<\/script>/);
  assert.ok(m, 'react-lobby-bridge script not found in legacy.html');
  return m[1];
}

function loadLegacySandbox({ runBridge = false } = {}) {
  const elements = new Map();
  const getEl = id => {
    if (!elements.has(id)) elements.set(id, makeFakeElement(id));
    return elements.get(id);
  };
  const timeouts = [];
  const intervals = [];
  let nextId = 1;
  const storage = new Map();
  const session = new Map();
  const windowObj = {
    location: { search: '', pathname: '/oyun', replace(url) { windowObj._replaced = url; } },
    history: { replaceState() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    scrollTo() {},
    performance: { now: () => 0 },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  };
  const docObj = {
    readyState: 'complete',
    activeElement: null,
    documentElement: makeFakeElement('html'),
    body: makeFakeElement('body'),
    getElementById: getEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement: () => makeFakeElement('dyn'),
  };
  const ctx = {
    window: windowObj,
    document: docObj,
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    URLSearchParams,
    encodeURIComponent,
    localStorage: {
      getItem: k => storage.has(k) ? storage.get(k) : null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    sessionStorage: {
      getItem: k => session.has(k) ? session.get(k) : null,
      setItem: (k, v) => session.set(k, String(v)),
      removeItem: k => session.delete(k),
    },
    playUiSound() {},
    updateReactionBar() {},
    showFloatingReaction() {},
    performance: { now: () => 0 },
    setTimeout(fn, ms) {
      const id = nextId++;
      timeouts.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const t = timeouts.find(x => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval(fn, ms) {
      const id = nextId++;
      intervals.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearInterval(id) {
      const it = intervals.find(x => x.id === id);
      if (it) it.cleared = true;
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(extractMainScript(legacyHtml), ctx);
  // Expose lexical state helpers for deterministic assertions
  vm.runInContext(`
    globalThis.__state = {
      get: () => ({ roomId, me, myAvatar, round, roundToken, roundState, seconds, timerId, toastGen, selectedLetters, letters }),
      setRound: (r, phase, sec, token) => {
        round = r;
        if (token !== undefined) roundToken = token;
        roundState = phase ? { token: roundToken, phase } : null;
        if (sec !== undefined) seconds = sec;
      },
      setIdentity: (m, host) => { me = m; isHost = !!host; },
      setSelectedLetters: arr => { selectedLetters = arr; },
      setOnlinePlayers: obj => { onlinePlayers = obj; },
    };
  `, ctx);
  if (runBridge) {
    // Expose bootReactLobbyBridge for direct deterministic deeplink tests
    const bridgeCode = extractBridgeScript(legacyHtml).replace(
      'function bootReactLobbyBridge(',
      'globalThis.__bootReactLobbyBridge = function bootReactLobbyBridge(',
    );
    vm.runInContext(bridgeCode, ctx);
  }
  return { ctx, elements, getEl, timeouts, intervals, storage, session, windowObj };
}

test('Item 1: menuValidation helpers reject empty/whitespace names, never invent Oyuncu, and guard Enter intent', () => {
  const js = menuValidationTs
    .replace(/export interface[\s\S]*?\n\}\n/, '')
    .replace(/export function /g, 'function ')
    .replace(/\?:\s*(unknown|string|boolean|number|RoomCreateSettings)/g, '')
    .replace(/:\s*(unknown|string|boolean|number|RoomCreateSettings|URLSearchParams \| null|"create" \| "join" \| null)/g, '')
    .replace(/mode:\s*"create" \| "join"/g, 'mode');
  const mod = {};
  vm.runInNewContext(
    js + '\nObject.assign(out, { normalizePlayerName, isValidPlayerName, normalizeRoomCode, isValidRoomCode, buildRoomParams, resolveNameEnterAction });',
    { out: mod, URLSearchParams },
  );

  assert.equal(mod.isValidPlayerName(''), false);
  assert.equal(mod.isValidPlayerName('   \t\n  '), false);
  assert.equal(mod.isValidPlayerName('Ali'), true);
  assert.equal(mod.normalizePlayerName('  Ayşe  '), 'Ayşe');
  assert.equal(mod.buildRoomParams('create', '', undefined, 0), null);
  assert.equal(mod.buildRoomParams('create', '   ', undefined, 0), null);
  assert.equal(mod.buildRoomParams('join', '   ', '123456', 0), null);
  assert.equal(mod.buildRoomParams('join', 'Ali', '123', 0), null);

  const createParams = mod.buildRoomParams('create', '  Batuhan  ', undefined, 3, {
    duration: '90', wheel: 'on', playerLimit: '4', roundLimit: '5',
  });
  assert.ok(createParams instanceof URLSearchParams);
  assert.equal(createParams.get('name'), 'Batuhan');
  assert.equal(createParams.get('avatar'), '3');

  const joinParams = mod.buildRoomParams('join', '  Ece  ', '65 43 21', 2);
  assert.ok(joinParams instanceof URLSearchParams);
  assert.equal(joinParams.get('name'), 'Ece');
  assert.equal(joinParams.get('code'), '654321');

  // Review fix (1): Enter in shared name input respects active mobile tab ONLY and stays no-op on desktop
  assert.equal(mod.resolveNameEnterAction(false, false, true), null, 'Desktop Enter in shared name input must be safe no-op');
  assert.equal(mod.resolveNameEnterAction(false, true, true), null, 'Desktop Enter in shared name input must not auto-join');
  assert.equal(mod.resolveNameEnterAction(true, false, true), 'create', 'Mobile Create tab Enter must create (never join hidden code)');
  assert.equal(mod.resolveNameEnterAction(true, true, true), 'join', 'Mobile Join tab Enter must join');
  assert.equal(mod.resolveNameEnterAction(true, false, false), null, 'Invalid name must never trigger action');
  assert.equal(mod.resolveNameEnterAction(true, true, false), null, 'Invalid name must never trigger action');
  assert.ok(!appTsx.includes('if (joining || isValidRoomCode(joinCode))'), 'Buggy hidden-code join check must be removed from App.tsx');
  assert.ok(appTsx.includes('resolveNameEnterAction('), 'App.tsx must delegate Enter intent to resolveNameEnterAction');
});

test('Item 1: legacy direct handlers (createRoom, joinRoom, enter) block empty/whitespace names without opening room', () => {
  const { ctx, getEl } = loadLegacySandbox();
  getEl('hostName').value = '   ';
  getEl('guestName').value = '';
  getEl('joinCode').value = '123456';

  ctx.createRoom();
  assert.equal(ctx.__state.get().roomId, '', 'createRoom must NOT open a room for whitespace name');
  assert.equal(ctx.__state.get().me, '');
  assert.match(getEl('toast').textContent, /oyuncu adını yaz/i);

  ctx.joinRoom();
  assert.equal(ctx.__state.get().roomId, '', 'joinRoom must NOT open a room for empty name');

  ctx.enter('   ', false);
  assert.equal(ctx.__state.get().roomId, '', 'enter() must reject whitespace name directly');

  // Reconnect session restore remains intact and separate from UI menu validation
  assert.ok(legacyHtml.includes('function restoreGuestSession()'));
  assert.ok(legacyHtml.includes('function restoreHostSession()'));
  // Remote wire protocol fallback remains intact for backwards compatibility
  assert.ok(legacyHtml.includes("const existingName=String(data.name||'Oyuncu').trim().slice(0,18)||'Oyuncu'"));
});

test('Item 2: generation-based toast & rush UI clear across voting, results, reset, newRound, and stale callbacks', () => {
  const { ctx, getEl, timeouts, intervals } = loadLegacySandbox();
  const toastEl = getEl('toast');
  const rushEl = getEl('rushBanner');
  const rushTxt = getEl('rushText');
  const hudEl = getEl('timerHud');
  const ansEl = getEl('answers');
  getEl('durationSelect').value = '90';
  getEl('wheelSelect').value = 'on';

  // Round 1: trigger rush toast + rush banner
  ctx.__state.setIdentity('HostA', true);
  ctx.__state.setRound(1, 'round', 60, 1);
  ctx.toast('🛑 Cevaplarını gönderdin! Diğer oyuncular için son 15 saniye başladı!', false, { roundScoped: true });
  rushEl.classList.remove('hidden');
  rushEl.classList.add('show');
  rushTxt.textContent = 'Cevapların kaydedildi! Diğer oyuncular bekleniyor...';
  hudEl.classList.add('rush-active');

  assert.equal(toastEl.classList.contains('show'), true);
  const r1ToastTimer = timeouts.at(-1);

  // Transition to voting MUST immediately clear toast text, .show, and rush UI
  ctx.showVoting();
  assert.equal(toastEl.classList.contains('show'), false);
  assert.equal(toastEl.textContent, '');
  assert.equal(rushEl.classList.contains('hidden'), true);
  assert.equal(rushEl.classList.contains('show'), false);
  assert.equal(hudEl.classList.contains('rush-active'), false);
  assert.equal(r1ToastTimer.cleared, true);

  // Overlapping toast check: Toast A timer must NEVER hide Toast B prematurely
  ctx.toast('İlk bildirim');
  const timerA = timeouts.at(-1);
  ctx.toast('İkinci bildirim');
  const timerB = timeouts.at(-1);
  assert.equal(timerA.cleared, true);
  // Even if an old callback were forcibly invoked, toastGen guard protects Toast B
  timerA.fn();
  assert.equal(toastEl.classList.contains('show'), true);
  assert.equal(toastEl.textContent, 'İkinci bildirim');
  assert.equal(timerB.cleared, false);

  // Round 2 newRound MUST clear any active toast, rush banner, and floating reactions
  getEl('reactionContainer').appendChild({ tag: 'stale-reaction' });
  ctx.__state.setRound(2, 'results', 0, 1);
  ctx.newRound('K', false);
  assert.equal(toastEl.classList.contains('show'), false);
  assert.equal(toastEl.textContent, '');
  assert.equal(getEl('reactionContainer').children.length, 0);
  assert.equal(rushEl.classList.contains('hidden'), true);
  assert.equal(hudEl.classList.contains('rush-active'), false);

  // Stale Round 1 rushCountdown arriving during Round 2 MUST be ignored
  const sent = [];
  const fakeConn = { open: true, peer: '111111', send: d => sent.push(d), on(ev, fn) { if (ev === 'data') this._onData = fn; } };
  ctx.__state.setIdentity('GuestB', false);
  ctx.bindConnection(fakeConn);
  // Make fakeConn the hostPeer by verifying handler ignores round mismatch on host too
  ctx.__state.setIdentity('HostA', true);
  ctx.__state.setRound(2, 'round', 80, 5);
  ansEl.classList.remove('hidden-answers');
  fakeConn._onData({ type: 'rushCountdown', round: 1, remaining: 15, sender: 'GuestB' });
  assert.equal(toastEl.classList.contains('show'), false, 'Stale round 1 rushCountdown must not show toast in round 2');
  assert.equal(rushEl.classList.contains('show'), false, 'Stale round 1 rushCountdown must not show rushBanner in round 2');

  // Round 2 rushCountdown arriving WHILE wheel is spinning (hidden-answers) must NOT show rush toast/banner
  ansEl.classList.add('hidden-answers');
  fakeConn._onData({ type: 'rushCountdown', round: 2, remaining: 15, sender: 'GuestB' });
  assert.equal(toastEl.classList.contains('show'), false, 'rushCountdown during wheel spin must not show toast');

  // Valid in-round rushCountdown for current round 2 with answers visible MUST still work!
  ansEl.classList.remove('hidden-answers');
  fakeConn._onData({ type: 'rushCountdown', round: 2, remaining: 15, sender: 'GuestB' });
  assert.equal(toastEl.classList.contains('show'), true);
  assert.match(toastEl.textContent, /GuestB bitirdi! Son 15 saniye!/);
  assert.equal(rushEl.classList.contains('show'), true);
  assert.equal(hudEl.classList.contains('rush-active'), true);

  // resumeActiveRound (reconnect) MUST clear stale rush banner & toast
  ctx.resumeActiveRound({ duration: 90, seconds: 50 });
  assert.equal(toastEl.classList.contains('show'), false);
  assert.equal(rushEl.classList.contains('hidden'), true);
  assert.equal(hudEl.classList.contains('rush-active'), false);

  // Stale revealRound interval from an older token MUST self-clear instead of mutating Round 3
  const prevInterval = intervals.at(-1);
  ctx.__state.setRound(3, 'round', 90, 99);
  prevInterval.fn();
  assert.equal(prevInterval.cleared, true, 'Stale round timer interval must clear itself when roundToken changes');
});

test('Item 3, 4, 5: wide desktop max-width, equal primary navy buttons, accessible disabled state, and single shared identity card', () => {
  // Item 3: wide desktop breakpoints only, mobile rules untouched
  assert.ok(indexCss.includes('@media(min-width:1440px){:root{--menu-max:1180px}'));
  assert.ok(indexCss.includes('@media(min-width:1920px){:root{--menu-max:1360px}'));
  assert.ok(indexCss.includes('@media(max-width:700px){'));
  assert.ok(legacyHtml.includes('@media(min-width:1440px){:root{--wrap-max:1220px;--game-max:960px}}'));
  assert.ok(legacyHtml.includes('@media(min-width:1920px){:root{--wrap-max:1400px;--game-max:1080px}}'));
  assert.ok(legacyHtml.includes('width:min(calc(100% - 28px),var(--wrap-max))'));
  assert.ok(legacyHtml.includes('width:min(calc(100% - 28px),var(--game-max))'));

  // Item 4: both Oda Oluştur and Odaya Katıl use equal .paper-button.primary + accessible gray disabled state
  const primaryMatches = appTsx.match(/className="paper-button primary"/g) || [];
  assert.equal(primaryMatches.length, 2, 'Both Oda Oluştur and Odaya Katıl must use equal primary button class');
  assert.ok(indexCss.includes('.paper-button:disabled,.paper-button.primary:disabled{background:#e1e6f0;color:#3f4d6b;'));

  // Item 5: single shared #notebook-player-name and single avatar picker in App.tsx
  assert.ok(appTsx.includes('id="notebook-player-name"'));
  assert.ok(!appTsx.includes('id="notebook-host"'));
  assert.ok(!appTsx.includes('id="notebook-guest"'));
  assert.equal((appTsx.match(/className="notebook-avatars"/g) || []).length, 1, 'Menu must render a single shared avatar picker');
  assert.ok(appTsx.includes('Son ad: {recentName}'));
});

test('Item 6: letter selector displays N/28 seçili · Ğ hariç without adding Ğ or altering wheel letters', () => {
  const { ctx, getEl } = loadLegacySandbox();
  ctx.__state.setIdentity('HostA', true);
  assert.equal(ctx.__state.get().letters.length, 28);
  assert.equal(ctx.__state.get().letters.includes('Ğ'), false);

  ctx.renderCategories();
  assert.equal(getEl('letterSelectionCount').textContent, '28/28 seçili · Ğ hariç');

  ctx.selectCommonLetters();
  assert.equal(getEl('letterSelectionCount').textContent, '25/28 seçili · Ğ hariç');
  assert.equal(ctx.__state.get().selectedLetters.includes('Ğ'), false);
  assert.ok(legacyHtml.includes('<strong id="letterSelectionCount">28/28 seçili · Ğ hariç</strong>'));
});

test('Review Fix (2): bootReactLobbyBridge preserves saved avatar (incl. 0), prioritizes valid explicit param, and falls back safely on invalid values', () => {
  const { ctx, storage, windowObj } = loadLegacySandbox({ runBridge: true });
  // Stub room join/create so bridge completes cleanly without WebSocket
  ctx.joinRoom = () => { vm.runInContext("roomId = '654321'; me = $('guestName').value;", ctx); };
  ctx.createRoom = () => { vm.runInContext("roomId = '112233'; me = $('hostName').value;", ctx); };

  // 1. Direct unnamed deeplink with saved name + saved avatar 5 (NO avatar query param)
  storage.set('isimSehirName', 'Ece');
  storage.set('isimSehirAvatar', '5');
  ctx.__bootReactLobbyBridge(new URLSearchParams('mode=join&code=654321'));
  assert.equal(ctx.__state.get().me, 'Ece');
  assert.equal(ctx.__state.get().myAvatar, 5, 'Missing avatar param must NOT reset saved avatar 5 to 0 via Number(null)');
  assert.equal(storage.get('isimSehirAvatar'), '5');

  // 2. Saved avatar 0 preserved when param omitted
  storage.set('isimSehirAvatar', '0');
  ctx.__bootReactLobbyBridge(new URLSearchParams('mode=join&code=654321'));
  assert.equal(ctx.__state.get().myAvatar, 0);
  assert.equal(storage.get('isimSehirAvatar'), '0');

  // 3. Explicit valid avatar=0 overrides saved avatar 5
  storage.set('isimSehirAvatar', '5');
  ctx.__bootReactLobbyBridge(new URLSearchParams('mode=join&code=654321&avatar=0'));
  assert.equal(ctx.__state.get().myAvatar, 0, 'Explicit valid avatar=0 must override saved avatar');
  assert.equal(storage.get('isimSehirAvatar'), '0');

  // 4. Explicit valid avatar=6 overrides saved avatar 2
  storage.set('isimSehirAvatar', '2');
  ctx.__bootReactLobbyBridge(new URLSearchParams('mode=create&name=Can&avatar=6'));
  assert.equal(ctx.__state.get().myAvatar, 6);
  assert.equal(storage.get('isimSehirAvatar'), '6');

  // 5. Empty / whitespace / invalid / out-of-range / fractional avatar params preserve saved avatar 4
  for (const bad of ['', '   ', 'abc', '-1', '8', '99', '2.5', 'NaN']) {
    storage.set('isimSehirAvatar', '4');
    ctx.__bootReactLobbyBridge(new URLSearchParams(`mode=join&code=654321&avatar=${encodeURIComponent(bad)}`));
    assert.equal(ctx.__state.get().myAvatar, 4, `Invalid avatar=${JSON.stringify(bad)} must preserve saved avatar 4`);
    assert.equal(storage.get('isimSehirAvatar'), '4');
  }

  // 6. Both param and saved missing/invalid -> safe fallback to 0
  for (const badSaved of [null, '', '   ', 'bad', '-2', '99']) {
    if (badSaved === null) storage.delete('isimSehirAvatar');
    else storage.set('isimSehirAvatar', badSaved);
    ctx.__bootReactLobbyBridge(new URLSearchParams('mode=join&code=654321&avatar=bad'));
    assert.equal(ctx.__state.get().myAvatar, 0, `Invalid saved=${JSON.stringify(badSaved)} + invalid param must fallback to 0`);
  }

  // 7. Unnamed deeplink without saved name still redirects safely to /?code=654321
  storage.delete('isimSehirName');
  windowObj._replaced = null;
  ctx.__bootReactLobbyBridge(new URLSearchParams('mode=join&code=654321'));
  assert.equal(windowObj._replaced, '/?code=654321');
});

test('Review Fix (3): stale revealRound and resumeActiveRound callbacks clear only their own handle and NEVER cancel new round timerId', () => {
  const { ctx, getEl, intervals } = loadLegacySandbox();
  getEl('durationSelect').value = '90';
  getEl('wheelSelect').value = 'off';
  ctx.__state.setIdentity('HostA', true);

  // Part A: revealRound Round 1 -> Round 2 transition
  ctx.newRound('A', false);
  const r1RevealInterval = intervals.at(-1);
  assert.ok(r1RevealInterval && !r1RevealInterval.cleared, 'Round 1 revealRound interval should be active');

  ctx.newRound('B', false);
  const r2RevealInterval = intervals.at(-1);
  assert.notEqual(r2RevealInterval.id, r1RevealInterval.id);
  assert.equal(r2RevealInterval.cleared, false, 'Round 2 revealRound interval must be active');
  assert.equal(ctx.__state.get().timerId, r2RevealInterval.id);

  // Forcibly invoke stale Round 1 revealRound callback while Round 2 timer is active!
  r1RevealInterval.fn();
  assert.equal(r1RevealInterval.cleared, true, 'Stale Round 1 callback clears its own handle');
  assert.equal(r2RevealInterval.cleared, false, 'Stale Round 1 callback MUST NOT clear Round 2 active timer!');
  assert.equal(ctx.__state.get().timerId, r2RevealInterval.id, 'Global timerId must still point to Round 2');

  // Verify Round 2 timer continues ticking normally after stale callback ran
  getEl('timer').textContent = 'before-tick';
  r2RevealInterval.fn();
  assert.equal(r2RevealInterval.cleared, false, 'Round 2 timer remains active after ticking');
  assert.match(getEl('timer').textContent, /^\d+ sn$/);

  // Part B: resumeActiveRound Round 2 -> Round 3 transition
  ctx.resumeActiveRound({ duration: 90, seconds: 60 });
  const r2ResumeInterval = intervals.at(-1);
  assert.equal(r2ResumeInterval.cleared, false);

  ctx.resumeActiveRound({ duration: 90, seconds: 45 });
  const r3ResumeInterval = intervals.at(-1);
  assert.notEqual(r3ResumeInterval.id, r2ResumeInterval.id);
  assert.equal(r3ResumeInterval.cleared, false);
  assert.equal(ctx.__state.get().timerId, r3ResumeInterval.id);

  // Forcibly invoke stale Round 2 resumeActiveRound callback while Round 3 timer is active!
  r2ResumeInterval.fn();
  assert.equal(r2ResumeInterval.cleared, true, 'Stale resumeActiveRound callback clears its own handle');
  assert.equal(r3ResumeInterval.cleared, false, 'Stale resumeActiveRound callback MUST NOT clear Round 3 active timer!');
  assert.equal(ctx.__state.get().timerId, r3ResumeInterval.id, 'Global timerId must still point to Round 3');

  // Verify Round 3 timer continues ticking normally
  getEl('timer').textContent = 'before-resume-tick';
  r3ResumeInterval.fn();
  assert.equal(r3ResumeInterval.cleared, false, 'Round 3 timer remains active after ticking');
  assert.match(getEl('timer').textContent, /^\d+ sn$/);
});
