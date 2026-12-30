#!/usr/bin/env node
// Real Cloudflare workerd / Miniflare Durable Objects runtime security & multi-player
// verification suite for Prototype B v3 (isolated local synthetic rooms ONLY).
//
// Usage:
//   MINIFLARE_MODULE=/tmp/mf-probe/node_modules/miniflare/dist/src/index.js \
//     node tests/prototype-b-workerd-smoke.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function loadMiniflare() {
  const explicit = process.env.MINIFLARE_MODULE;
  const candidates = [
    explicit,
    '/tmp/mf-probe/node_modules/miniflare/dist/src/index.js',
    'miniflare'
  ].filter(Boolean);
  for (const modPath of candidates) {
    try {
      const target = modPath.startsWith('/') ? pathToFileURL(modPath).href : modPath;
      const mod = await import(target);
      if (mod.Miniflare) return mod;
    } catch {}
  }
  throw new Error('Miniflare/workerd bulunamadı. MINIFLARE_MODULE=<path> ile çalıştırın.');
}

const mfMod = await loadMiniflare();
const Miniflare = mfMod.Miniflare;

function createMiniflare(persistDir, bindings = {}) {
  const cfDir = path.join(repoRoot, 'cloudflare');
  const v4Opts = {
    host: '127.0.0.1',
    port: 0,
    durableObjectsPersist: persistDir,
    workers: [
      {
        name: 'isim-sehir-prototype-b',
        modulesRoot: cfDir,
        modules: [
          { type: 'ESModule', path: path.join(cfDir, 'worker.js') },
          { type: 'ESModule', path: path.join(cfDir, 'room-relay.js') },
          { type: 'ESModule', path: path.join(cfDir, 'ai-info.js') }
        ],
        compatibilityDate: '2026-10-01',
        durableObjects: {
          ROOM_RELAY: { className: 'RoomRelay', useSQLite: true }
        },
        bindings
      }
    ]
  };
  const opts = typeof mfMod.convertV4MiniflareOptions === 'function'
    ? { ...mfMod.convertV4MiniflareOptions(v4Opts), resourcePersistencePath: persistDir }
    : v4Opts;
  return new Miniflare(opts);
}

async function openWs(baseUrl, roomCode) {
  const url = new URL(`/api/room-relay/${roomCode}`, baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url.href);
  const queue = [];
  const allFrames = [];
  const waiters = [];
  let closedInfo = null;
  const closeWaiters = [];

  ws.addEventListener('message', ev => {
    const raw = String(ev.data);
    allFrames.push(raw);
    const parsed = raw === 'pong' ? raw : JSON.parse(raw);
    if (waiters.length > 0) {
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].pred(parsed)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(parsed);
          return;
        }
      }
    }
    queue.push(parsed);
  });

  ws.addEventListener('close', ev => {
    closedInfo = { code: ev.code, reason: ev.reason };
    while (closeWaiters.length) closeWaiters.shift()(closedInfo);
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`WS open timeout: ${url.href}`)), 5000);
    ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
    ws.addEventListener('error', err => { clearTimeout(t); reject(err); }, { once: true });
  });

  return {
    ws,
    allFrames,
    send(obj) { ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); },
    close(code = 1000, reason = '') { ws.close(code, reason); },
    waitClose(timeoutMs = 5000) {
      if (closedInfo) return Promise.resolve(closedInfo);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('WS close timeout')), timeoutMs);
        closeWaiters.push(info => { clearTimeout(t); resolve(info); });
      });
    },
    next(pred = () => true, timeoutMs = 5000) {
      const idx = queue.findIndex(pred);
      if (idx >= 0) return Promise.resolve(queue.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const entry = {
          pred,
          resolve,
          timer: setTimeout(() => {
            const pos = waiters.indexOf(entry);
            if (pos >= 0) waiters.splice(pos, 1);
            reject(new Error(`WS next() timeout; queued=${JSON.stringify(queue)}`));
          }, timeoutMs)
        };
        waiters.push(entry);
      });
    }
  };
}

function keyNorm(word) {
  return String(word || '')
    .replace(/[’'`´]/g, '')
    .replace(/I/g, 'ı')
    .replace(/İ/g, 'i')
    .toLowerCase()
    .replace(/[^a-zçğıöşü0-9]+/g, ' ')
    .trim();
}

class HardenedHostController {
  constructor(wsClient, { hostName = 'Host', limit = 8, strictIdentity = false } = {}) {
    this.ws = wsClient;
    this.hostName = hostName;
    this.limit = limit;
    this.strictIdentity = strictIdentity;
    this.cats = ['İsim', 'Şehir'];
    this.round = 1;
    this.phase = 'lobby';
    this.players = [hostName];
    this.peers = new Map();
    this.peerKeys = new Map();
    this.slotKeys = new Map();
    this.disconnected = new Set();
    this.answers = new Map();
    this.votes = new Map();
    this.votingDone = new Set();
    this.scores = { [hostName]: 0 };
    this.settledRounds = new Set();
    this.answersReadyCount = 0;
    this.votingResultCount = 0;

    this.ws.ws.addEventListener('message', ev => {
      const raw = String(ev.data);
      if (raw === 'pong') return;
      this._onEnvelope(JSON.parse(raw));
    });
  }

  _sendTo(id, data) { this.ws.send({ type: 'data', id, data }); }
  _broadcast(data) { for (const id of this.peers.keys()) this._sendTo(id, data); }

  _admit(baseName, incomingKey) {
    const trimmed = String(baseName || '').trim().slice(0, 18);
    if (!trimmed) return null;
    const cleanKey = typeof incomingKey === 'string' && incomingKey ? incomingKey : null;
    if (cleanKey) {
      const owner = this.players.find(p => p !== this.hostName && this.disconnected.has(p) && this.slotKeys.get(p) === cleanKey);
      if (owner) return { name: owner, isReconnect: true };
    }
    if (!this.strictIdentity && !cleanKey && this.disconnected.has(trimmed) && this.players.includes(trimmed) && trimmed !== this.hostName && !this.slotKeys.get(trimmed)) {
      return { name: trimmed, isReconnect: true };
    }
    if (this.phase !== 'lobby' || this.players.length >= this.limit) return null;
    let assigned = trimmed;
    let suffix = 2;
    while (this.players.includes(assigned)) {
      const tail = ` ${suffix++}`;
      assigned = trimmed.slice(0, Math.max(1, 18 - tail.length)) + tail;
    }
    return { name: assigned, isReconnect: false };
  }

  startRound(hostWords) {
    this.phase = 'round';
    this.answers.clear();
    this.votes.clear();
    this.votingDone.clear();
    this.answers.set(this.hostName, hostWords);
    this._broadcast({ type: 'roundStart', round: this.round, letter: 'A', cats: this.cats, players: this.players });
  }

  castHostVotesAndFinish() {
    for (const owner of this.players) {
      for (const cat of this.cats) this.votes.set(`${this.hostName}|${owner}|${cat}`, true);
    }
    this.votingDone.add(this.hostName);
    this._maybeSettle();
  }

  _maybeAdvanceToVoting() {
    if (this.phase !== 'round') return;
    if (this.players.every(p => this.answers.has(p))) {
      this.phase = 'voting';
      this.answersReadyCount += 1;
      const ansObj = Object.fromEntries(this.players.map(p => [p, this.cats.map((c, i) => ({ cat: c, val: this.answers.get(p)[i] }))]));
      this._broadcast({ type: 'answersReady', round: this.round, letter: 'A', cats: this.cats, players: this.players, answers: ansObj });
    }
  }

  _maybeSettle() {
    if (this.phase !== 'voting' || this.settledRounds.has(this.round)) return;
    if (!this.players.every(p => this.votingDone.has(p))) return;
    this.settledRounds.add(this.round);
    this.phase = 'results';
    const gains = Object.fromEntries(this.players.map(p => [p, 0]));
    for (let i = 0; i < this.cats.length; i++) {
      const words = this.players.map(p => (this.answers.get(p)?.[i] || '').trim());
      const keys = words.map(keyNorm);
      for (let j = 0; j < this.players.length; j++) {
        const owner = this.players[j];
        const count = words[j] ? keys.filter((k, idx) => words[idx] && k === keys[j]).length : 0;
        let yes = 0, no = 0;
        for (const voter of this.players) {
          const v = this.votes.get(`${voter}|${owner}|${this.cats[i]}`);
          if (v === true) yes += 1;
          else if (v === false) no += 1;
        }
        const pts = count > 0 && yes > no ? Math.round(1000 / count) / 100 : 0;
        gains[owner] = Math.round((gains[owner] + pts) * 100) / 100;
      }
    }
    for (const p of this.players) this.scores[p] = Math.round(((this.scores[p] || 0) + gains[p]) * 100) / 100;
    this.votingResultCount += 1;
    this._broadcast({ type: 'votingResult', round: this.round, gains, scores: this.scores });
  }

  _onEnvelope(m) {
    const id = m.id || '';
    const envelopeKey = typeof m.guestKey === 'string' && m.guestKey ? m.guestKey : null;
    if (m.type === 'join') { this.peerKeys.set(id, envelopeKey); return; }
    if (m.type === 'leave') {
      this.peerKeys.delete(id);
      const name = this.peers.get(id);
      if (name) { this.peers.delete(id); this.disconnected.add(name); }
      return;
    }
    if (m.type !== 'data' || !m.data) return;
    if (envelopeKey) this.peerKeys.set(id, envelopeKey);
    const d = m.data;
    if (d.type === 'join') {
      if (this.peers.has(id)) return;
      const incomingKey = this.peerKeys.get(id) || null;
      const adm = this._admit(d.name, incomingKey);
      if (!adm) {
        this._sendTo(id, { type: 'roomFull', limit: this.limit });
        this.ws.send({ type: 'close', id });
        return;
      }
      const { name, isReconnect } = adm;
      this.peers.set(id, name);
      if (isReconnect) {
        this.disconnected.delete(name);
        if (incomingKey) this.slotKeys.set(name, incomingKey);
      } else {
        this.players.push(name);
        this.scores[name] = 0;
        this.slotKeys.set(name, incomingKey);
      }
      if (name !== d.name) this._sendTo(id, { type: 'nameAssigned', name });
      this._sendTo(id, { type: 'roomState', roomId: '000000', players: this.players, scores: this.scores });
      if (this.phase === 'round') {
        this._sendTo(id, { type: 'roundSync', round: this.round, letter: 'A', submitted: Object.fromEntries([...this.answers.keys()].map(k => [k, true])) });
      }
      return;
    }
    const p = this.peers.get(id);
    if (!p) return;
    if (d.type === 'answers' && this.phase === 'round' && d.round === this.round) {
      if (this.answers.has(p)) {
        this._sendTo(id, { type: 'answerAck', player: p, round: this.round, duplicate: true });
        return;
      }
      this.answers.set(p, d.words);
      this._sendTo(id, { type: 'answerAck', player: p, round: this.round });
      this._maybeAdvanceToVoting();
      return;
    }
    if (d.type === 'vote' && this.phase === 'voting' && d.round === this.round && !this.votingDone.has(p)) {
      this.votes.set(`${p}|${d.owner}|${d.cat}`, Boolean(d.correct));
      return;
    }
    if (d.type === 'votingDone' && this.phase === 'voting' && d.round === this.round && !this.votingDone.has(p)) {
      this.votingDone.add(p);
      this._maybeSettle();
    }
  }
}

const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isimsehir-workerd-b3-'));
const capturedAllFrames = [];

async function runSuite() {
  // =========================================================================
  // T1 & T2: Durable DO eviction/restart, rogue host reject, two-room isolation, zero leakage
  // =========================================================================
  let mf1 = createMiniflare(persistDir, { HOST_RECONNECT_GRACE_MS: '15000', ROOM_TTL_MS: '120000' });
  const hostTok1 = crypto.randomUUID();
  const rogueHostTok = crypto.randomUUID();
  const guestTokA = crypto.randomUUID();
  const attackerGuestTok = crypto.randomUUID();
  let keyRoom1BeforeEviction = '';

  try {
    const url1 = await mf1.ready;
    const h1 = await openWs(url1, '111111');
    h1.send({ type: 'hello', role: 'host', token: hostTok1 });
    assert.equal((await h1.next()).type, 'ready');

    const g1 = await openWs(url1, '111111');
    g1.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await g1.next()).type, 'ready');
    keyRoom1BeforeEviction = (await h1.next(m => m.type === 'join')).guestKey;
    assert.match(keyRoom1BeforeEviction, /^gk_[0-9a-f]{32}$/);

    // Guest drops & reconnects -> identical guestKey
    g1.close(1000, 'drop');
    assert.equal((await h1.next(m => m.type === 'leave')).guestKey, keyRoom1BeforeEviction);
    const g1b = await openWs(url1, '111111');
    g1b.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await g1b.next()).type, 'ready');
    assert.equal((await h1.next(m => m.type === 'join')).guestKey, keyRoom1BeforeEviction);

    // Room 222222 isolation with same guestTokA
    const h2 = await openWs(url1, '222222');
    h2.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
    assert.equal((await h2.next()).type, 'ready');
    const g2 = await openWs(url1, '222222');
    g2.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await g2.next()).type, 'ready');
    const keyRoom2 = (await h2.next(m => m.type === 'join')).guestKey;
    assert.notEqual(keyRoom2, keyRoom1BeforeEviction);

    // Host 1 network drop -> guest gets 1012
    h1.close(3001, 'network drop');
    assert.equal((await g1b.waitClose()).code, 1012);
    capturedAllFrames.push(...h1.allFrames, ...g1.allFrames, ...g1b.allFrames, ...h2.allFrames, ...g2.allFrames);
    h2.send({ type: 'closeRoom' });
    await g2.waitClose();
  } finally {
    await mf1.dispose();
  }

  let mf2 = createMiniflare(persistDir, { HOST_RECONNECT_GRACE_MS: '15000', ROOM_TTL_MS: '120000' });
  try {
    const url2 = await mf2.ready;
    const rogue = await openWs(url2, '111111');
    rogue.send({ type: 'hello', role: 'host', token: rogueHostTok });
    assert.equal((await rogue.next(m => m.type === 'error')).errorType, 'unavailable-id');
    assert.equal((await rogue.waitClose()).code, 1008);

    const h1Re = await openWs(url2, '111111');
    h1Re.send({ type: 'hello', role: 'host', token: hostTok1 });
    assert.equal((await h1Re.next()).type, 'ready');

    const g1Re = await openWs(url2, '111111');
    g1Re.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await g1Re.next()).type, 'ready');
    assert.equal((await h1Re.next(m => m.type === 'join')).guestKey, keyRoom1BeforeEviction);

    const gAtt = await openWs(url2, '111111');
    gAtt.send({ type: 'hello', role: 'guest', token: attackerGuestTok });
    assert.equal((await gAtt.next()).type, 'ready');
    assert.notEqual((await h1Re.next(m => m.type === 'join')).guestKey, keyRoom1BeforeEviction);

    capturedAllFrames.push(...rogue.allFrames, ...h1Re.allFrames, ...g1Re.allFrames, ...gAtt.allFrames);
    h1Re.send({ type: 'closeRoom' });
    await g1Re.waitClose();
    await gAtt.waitClose();
    console.log('PASS [workerd] T1 durable DO eviction/restart, rogue host reject, two-room isolation');
  } finally {
    await mf2.dispose();
  }

  const wireDump = capturedAllFrames.join('\n');
  for (const secret of [hostTok1, rogueHostTok, guestTokA, attackerGuestTok]) {
    assert.equal(wireDump.includes(secret), false, `Secret leaked on wire: ${secret}`);
  }
  console.log('PASS [workerd] T2 zero raw host/guest token leakage across all wire frames');

  // =========================================================================
  // T3: Real workerd alarm() — RFC6455 Close(1008) delivery, late hello reject,
  //     32-socket MAX_SOCKETS pending capacity reclaim, & room expiry rotation
  // =========================================================================
  async function openRawWs(baseUrl, roomCode) {
    const u = new URL(`/api/room-relay/${roomCode}`, baseUrl);
    return await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: u.hostname, port: Number(u.port) });
      const key = crypto.randomBytes(16).toString('base64');
      let headerDone = false;
      let buf = Buffer.alloc(0);
      const texts = [];
      let closeFrame = null;
      const waiters = [];
      const wake = () => {
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].check()) {
            const w = waiters.splice(i, 1)[0];
            clearTimeout(w.t);
            w.res();
          }
        }
      };
      const parseFrames = () => {
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            off = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            off = 10;
          }
          if (buf.length < off + len) return;
          const payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (opcode === 0x1) texts.push(JSON.parse(payload.toString('utf8')));
          else if (opcode === 0x8) {
            const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
            const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
            closeFrame = { code, reason };
          }
        }
        wake();
      };
      const sendMasked = (opcode, payloadBuf) => {
        const mask = crypto.randomBytes(4);
        const len = payloadBuf.length;
        const hdr = len < 126
          ? Buffer.from([0x80 | opcode, 0x80 | len])
          : Buffer.from([0x80 | opcode, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
        sock.write(Buffer.concat([hdr, mask, masked]));
      };
      sock.on('error', reject);
      sock.on('connect', () => {
        sock.write(
          `GET ${u.pathname} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
        );
      });
      sock.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        if (!headerDone) {
          const idx = buf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const statusLine = buf.subarray(0, idx).toString('utf8').split('\r\n')[0];
          headerDone = true;
          const statusCode = Number(statusLine.split(' ')[1]);
          buf = buf.subarray(idx + 4);
          if (statusCode !== 101) {
            sock.destroy();
            resolve({ statusCode, texts, closeFrame: null, destroy: () => {} });
            return;
          }
          parseFrames();
          resolve({
            statusCode: 101,
            texts,
            get closeFrame() { return closeFrame; },
            sendJson(obj) { sendMasked(0x1, Buffer.from(JSON.stringify(obj), 'utf8')); },
            sendClose(code = 1000) {
              const p = Buffer.alloc(2); p.writeUInt16BE(code, 0);
              sendMasked(0x8, p);
            },
            waitFor(check, timeoutMs = 4000) {
              if (check()) return Promise.resolve();
              return new Promise((res, rej) => {
                const t = setTimeout(() => rej(new Error('rawWs waitFor timeout')), timeoutMs);
                waiters.push({ check, res, t });
              });
            },
            destroy() { try { sock.destroy(); } catch {} }
          });
          return;
        }
        parseFrames();
      });
    });
  }

  const persistAlarm = fs.mkdtempSync(path.join(os.tmpdir(), 'isimsehir-workerd-b4-alarm-'));
  let mfAlarm = createMiniflare(persistAlarm, {
    HOST_RECONNECT_GRACE_MS: '550',
    ROOM_TTL_MS: '60000',
    PENDING_HELLO_TIMEOUT_MS: '450'
  });
  try {
    const urlA = await mfAlarm.ready;
    const hA = await openWs(urlA, '333333');
    hA.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
    assert.equal((await hA.next()).type, 'ready');
    const gA = await openWs(urlA, '333333');
    gA.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await gA.next()).type, 'ready');
    const oldKey = (await hA.next(m => m.type === 'join')).guestKey;

    // 1) Open BOTH a raw RFC6455 pending socket AND an undici pending socket that NEVER send hello
    const rawIdle = await openRawWs(urlA, '333333');
    assert.equal(rawIdle.statusCode, 101);
    const undiciIdle = await openWs(urlA, '333333');

    // Host drops abruptly -> active guest disconnected with 1012
    hA.close(3001, 'network drop');
    assert.equal((await gA.waitClose()).code, 1012);

    // Real workerd alarm() MUST deliver BOTH Hello timeout error AND RFC6455 Close(1008, 'Hello timeout')
    await rawIdle.waitFor(() => rawIdle.texts.some(m => m.type === 'error') && rawIdle.closeFrame !== null, 4000);
    assert.equal(rawIdle.texts[0].errorType, 'network');
    assert.equal(rawIdle.texts[0].message, 'Hello timeout');
    assert.deepEqual(rawIdle.closeFrame, { code: 1008, reason: 'Hello timeout' });

    // Late hello on the retired raw socket MUST NOT produce ready
    try { rawIdle.sendJson({ type: 'hello', role: 'host', token: crypto.randomUUID() }); } catch {}
    await new Promise(r => setTimeout(r, 80));
    assert.equal(rawIdle.texts.some(m => m.type === 'ready'), false, 'Late hello on retired socket must NEVER be admitted');
    try { rawIdle.sendClose(1008); } catch {}
    rawIdle.destroy();

    // Standard undici WebSocket also receives Hello timeout and exits OPEN state (readyState >= 2)
    // Note: workerd 1.20261217.1 omits TCP FIN on alarm()-initiated closes after sending RFC6455 Close(1008),
    // which keeps Node undici at readyState=2 (CLOSING); rawIdle above already verified the exact wire Close(1008).
    const pendingErr = await undiciIdle.next(m => m.type === 'error', 4000);
    assert.equal(pendingErr.errorType, 'network');
    assert.equal(pendingErr.message, 'Hello timeout');
    await new Promise(r => setTimeout(r, 50));
    assert.ok(undiciIdle.ws.readyState >= 2, `Expected undici idle socket CLOSING/CLOSED (>=2), got ${undiciIdle.ws.readyState}`);
    try { undiciIdle.ws.close(1000); } catch {}

    // 2) Wait past host grace (550ms) so alarm wipes roomSession and rotates roomSalt
    await new Promise(r => setTimeout(r, 650));
    const hB = await openWs(urlA, '333333');
    hB.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
    assert.equal((await hB.next()).type, 'ready');
    const gB = await openWs(urlA, '333333');
    gB.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await gB.next()).type, 'ready');
    const newKey = (await hB.next(m => m.type === 'join')).guestKey;
    assert.notEqual(newKey, oldKey, 'Expired room MUST rotate roomSalt even after pending sockets connected');
    hB.send({ type: 'closeRoom' });
    await gB.waitClose();

    // 3) Pending capacity reclaim: fill all MAX_SOCKETS=24 slots with idle pending sockets -> 25th gets 429,
    //    then after alarm() sweeps all 24 (even WITHOUT clients closing TCP!), host + guest are admitted!
    const flood = [];
    for (let i = 0; i < 24; i++) {
      const s = await openRawWs(urlA, '333334');
      assert.equal(s.statusCode, 101, `Flood socket ${i} failed upgrade`);
      flood.push(s);
    }
    const overflow = await openRawWs(urlA, '333334');
    assert.equal(overflow.statusCode, 429, '25th socket MUST be refused with HTTP 429 Room busy');
    await flood[23].waitFor(() => flood[23].closeFrame !== null, 4000);
    assert.equal(flood[23].closeFrame.code, 1008);
    // Do NOT close the 24 raw TCP sockets yet — prove server reclaimed capacity on its own!
    const hCap = await openWs(urlA, '333334');
    hCap.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
    assert.equal((await hCap.next()).type, 'ready', 'Room capacity MUST be reclaimed after alarm() pending sweep');
    const gCap = await openWs(urlA, '333334');
    gCap.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await gCap.next()).type, 'ready');
    assert.equal((await hCap.next(m => m.type === 'join')).type, 'join');
    hCap.send({ type: 'closeRoom' });
    await gCap.waitClose();
    for (const s of flood) s.destroy();
    console.log('PASS [workerd] T3 real workerd alarm() Close(1008), late-hello reject, 24-socket capacity reclaim & roomSalt rotation');
  } finally {
    await mfAlarm.dispose();
    fs.rmSync(persistAlarm, { recursive: true, force: true });
  }

  // =========================================================================
  // T4: Explicit {type: 'closeRoom'} immediate cleanup vs network drop + guest closeRoom ignored
  // =========================================================================
  const persistClose = fs.mkdtempSync(path.join(os.tmpdir(), 'isimsehir-workerd-b3-close-'));
  let mfClose = createMiniflare(persistClose, { HOST_RECONNECT_GRACE_MS: '60000', ROOM_TTL_MS: '120000' });
  try {
    const urlC = await mfClose.ready;
    const h1 = await openWs(urlC, '666666');
    h1.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
    assert.equal((await h1.next()).type, 'ready');
    const g1 = await openWs(urlC, '666666');
    g1.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await g1.next()).type, 'ready');
    const join1 = await h1.next(m => m.type === 'join');
    const keyBeforeClose = join1.guestKey;

    // Guest attempting closeRoom MUST be ignored!
    g1.send({ type: 'closeRoom' });
    g1.send({ type: 'data', data: { type: 'pingCheck' } });
    assert.equal((await h1.next(m => m.type === 'data')).data.type, 'pingCheck');

    // Host sends explicit returnMenu + closeRoom -> guest receives returnMenu THEN 1000 close,
    // AND a new host can claim 666666 IMMEDIATELY (no 60s grace block!) with rotated roomSalt!
    h1.send({ type: 'data', id: join1.id, data: { type: 'returnMenu', reason: 'Host odadan ayrıldı' } });
    h1.send({ type: 'closeRoom' });
    assert.equal((await g1.next(m => m.type === 'data')).data.type, 'returnMenu');
    assert.equal((await g1.waitClose()).code, 1000);
    assert.equal((await h1.waitClose()).code, 1000);

    const hNew = await openWs(urlC, '666666');
    hNew.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
    assert.equal((await hNew.next()).type, 'ready', 'New host MUST be admitted immediately after explicit closeRoom');
    const gNew = await openWs(urlC, '666666');
    gNew.send({ type: 'hello', role: 'guest', token: guestTokA });
    assert.equal((await gNew.next()).type, 'ready');
    assert.notEqual((await hNew.next(m => m.type === 'join')).guestKey, keyBeforeClose);
    hNew.send({ type: 'closeRoom' });
    await gNew.waitClose();
    console.log('PASS [workerd] T4 explicit host closeRoom wipes session immediately; guest closeRoom ignored');
  } finally {
    await mfClose.dispose();
    fs.rmSync(persistClose, { recursive: true, force: true });
  }

  // =========================================================================
  // T5: Concurrent host admission race (5 simultaneous pairs + same-token handover race)
  // =========================================================================
  const persistRace = fs.mkdtempSync(path.join(os.tmpdir(), 'isimsehir-workerd-b3-race-'));
  let mfRace = createMiniflare(persistRace, { HOST_RECONNECT_GRACE_MS: '15000', ROOM_TTL_MS: '120000' });
  try {
    const urlR = await mfRace.ready;
    for (let i = 0; i < 5; i++) {
      const code = String(700000 + i);
      const [a, b] = await Promise.all([openWs(urlR, code), openWs(urlR, code)]);
      const tokA = crypto.randomUUID();
      const tokB = crypto.randomUUID();
      a.send({ type: 'hello', role: 'host', token: tokA });
      b.send({ type: 'hello', role: 'host', token: tokB });
      const [resA, resB] = await Promise.all([a.next(), b.next()]);
      const types = [resA.type, resB.type].sort();
      assert.deepEqual(types, ['error', 'ready'], `Race ${i}: expected exactly 1 ready & 1 error, got ${JSON.stringify([resA, resB])}`);
      const loser = resA.type === 'error' ? a : b;
      const loserMsg = resA.type === 'error' ? resA : resB;
      const winner = resA.type === 'ready' ? a : b;
      assert.equal(loserMsg.errorType, 'unavailable-id');
      assert.equal((await loser.waitClose()).code, 1008);
      winner.send({ type: 'closeRoom' });
      await winner.waitClose();
    }
    // Same-token concurrent host handover race: one retires cleanly (1000), other stays open!
    const sameTok = crypto.randomUUID();
    const [s1, s2] = await Promise.all([openWs(urlR, '700099'), openWs(urlR, '700099')]);
    s1.send({ type: 'hello', role: 'host', token: sameTok });
    s2.send({ type: 'hello', role: 'host', token: sameTok });
    const [r1, r2] = await Promise.all([s1.next(), s2.next()]);
    assert.equal(r1.type, 'ready');
    assert.equal(r2.type, 'ready');
    // One of s1/s2 was replaced and closed with 1000
    const retired = await Promise.race([
      s1.waitClose().then(c => ({ which: 's1', ...c })),
      s2.waitClose().then(c => ({ which: 's2', ...c }))
    ]);
    assert.equal(retired.code, 1000);
    const survivor = retired.which === 's1' ? s2 : s1;
    survivor.send({ type: 'closeRoom' });
    await survivor.waitClose();
    console.log('PASS [workerd] T5 concurrent host admission race (5x distinct + same-token handover)');
  } finally {
    await mfRace.dispose();
    fs.rmSync(persistRace, { recursive: true, force: true });
  }

  // =========================================================================
  // T6: STRICT_GUEST_IDENTITY=1 rejects tokenless legacy guest at hello
  // =========================================================================
  const persistStrict = fs.mkdtempSync(path.join(os.tmpdir(), 'isimsehir-workerd-b3-strict-'));
  let mfStrict = createMiniflare(persistStrict, { STRICT_GUEST_IDENTITY: '1' });
  try {
    const urlSt = await mfStrict.ready;
    const hs = await openWs(urlSt, '555555');
    hs.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
    assert.equal((await hs.next()).type, 'ready');
    const gl = await openWs(urlSt, '555555');
    gl.send({ type: 'hello', role: 'guest' });
    assert.equal((await gl.next(m => m.type === 'error')).errorType, 'network');
    assert.equal((await gl.waitClose()).code, 1008);
    hs.send({ type: 'closeRoom' });
    await hs.waitClose();
    console.log('PASS [workerd] T6 STRICT_GUEST_IDENTITY=1 rejects tokenless legacy guest at hello');
  } finally {
    await mfStrict.dispose();
    fs.rmSync(persistStrict, { recursive: true, force: true });
  }

  // =========================================================================
  // T7 & T8: 2-player AND 8-player full rounds on real workerd
  // =========================================================================
  const persistGame = fs.mkdtempSync(path.join(os.tmpdir(), 'isimsehir-workerd-b3-game-'));
  let mfGame = createMiniflare(persistGame, { HOST_RECONNECT_GRACE_MS: '15000', ROOM_TTL_MS: '120000' });
  try {
    const urlG = await mfGame.ready;

    // --- 2-PLAYER ROOM (444444) ---
    {
      const hWs = await openWs(urlG, '444444');
      hWs.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
      assert.equal((await hWs.next()).type, 'ready');
      const host = new HardenedHostController(hWs, { hostName: 'Host', limit: 2 });

      const aliTok = crypto.randomUUID();
      const aliWs = await openWs(urlG, '444444');
      aliWs.send({ type: 'hello', role: 'guest', token: aliTok });
      assert.equal((await aliWs.next()).type, 'ready');
      aliWs.send({ type: 'data', data: { type: 'join', name: 'Ali' } });
      assert.deepEqual((await aliWs.next(m => m.data?.type === 'roomState')).data.players, ['Host', 'Ali']);

      host.startRound(['Ali', 'Adana']);
      assert.equal((await aliWs.next(m => m.data?.type === 'roundStart')).data.round, 1);

      aliWs.close(1000);
      await new Promise(r => setTimeout(r, 100));

      const att1 = await openWs(urlG, '444444');
      att1.send({ type: 'hello', role: 'guest', token: crypto.randomUUID() });
      assert.equal((await att1.next()).type, 'ready');
      att1.send({ type: 'data', data: { type: 'join', name: 'Ali' } });
      assert.equal((await att1.next(m => m.data?.type === 'roomFull')).data.type, 'roomFull');
      await att1.waitClose();

      const att2 = await openWs(urlG, '444444');
      att2.send({ type: 'hello', role: 'guest' });
      assert.equal((await att2.next()).type, 'ready');
      att2.send({ type: 'data', data: { type: 'join', name: 'Ali' } });
      assert.equal((await att2.next(m => m.data?.type === 'roomFull')).data.type, 'roomFull');
      await att2.waitClose();

      const ali2 = await openWs(urlG, '444444');
      ali2.send({ type: 'hello', role: 'guest', token: aliTok });
      assert.equal((await ali2.next()).type, 'ready');
      ali2.send({ type: 'data', data: { type: 'join', name: 'Ali' } });
      assert.equal((await ali2.next(m => m.data?.type === 'roundSync')).data.round, 1);

      ali2.send({ type: 'data', data: { type: 'answers', round: 1, words: ['Ali', 'Ankara'] } });
      ali2.send({ type: 'data', data: { type: 'answers', round: 1, words: ['SAHTE', 'SAHTE'] } });
      await ali2.next(m => m.data?.type === 'answerAck');
      const readyVote = await ali2.next(m => m.data?.type === 'answersReady');
      assert.equal(readyVote.data.answers.Ali[0].val, 'Ali');
      assert.equal(host.answersReadyCount, 1);

      for (const owner of ['Host', 'Ali']) {
        for (const cat of ['İsim', 'Şehir']) {
          ali2.send({ type: 'data', data: { type: 'vote', round: 1, owner, cat, correct: true } });
        }
      }
      ali2.send({ type: 'data', data: { type: 'votingDone', round: 1 } });
      ali2.send({ type: 'data', data: { type: 'votingDone', round: 1 } });
      host.castHostVotesAndFinish();
      host.castHostVotesAndFinish();

      const res = await ali2.next(m => m.data?.type === 'votingResult');
      assert.deepEqual(res.data.scores, { Host: 15, Ali: 15 });
      assert.equal(host.votingResultCount, 1);
      hWs.send({ type: 'closeRoom' });
      await ali2.waitClose();
      console.log('PASS [workerd] T7 2-player security, replay idempotency & once-only scoring:', res.data.scores);
    }

    // --- 8-PLAYER ROOM (888888) ---
    {
      const hWs = await openWs(urlG, '888888');
      hWs.send({ type: 'hello', role: 'host', token: crypto.randomUUID() });
      assert.equal((await hWs.next()).type, 'ready');
      const host = new HardenedHostController(hWs, { hostName: 'P1', limit: 8 });

      const tokens = new Map();
      const sockets = new Map();
      const tokP2 = crypto.randomUUID();
      tokens.set('P2', tokP2);
      const wsP2 = await openWs(urlG, '888888');
      wsP2.send({ type: 'hello', role: 'guest', token: tokP2 });
      assert.equal((await wsP2.next()).type, 'ready');
      wsP2.send({ type: 'data', data: { type: 'join', name: 'P2' } });
      await wsP2.next(m => m.data?.type === 'roomState');
      wsP2.close(1000);
      await new Promise(r => setTimeout(r, 100));

      const tokP2Clone = crypto.randomUUID();
      const wsClone = await openWs(urlG, '888888');
      wsClone.send({ type: 'hello', role: 'guest', token: tokP2Clone });
      assert.equal((await wsClone.next()).type, 'ready');
      wsClone.send({ type: 'data', data: { type: 'join', name: 'P2' } });
      assert.equal((await wsClone.next(m => m.data?.type === 'nameAssigned')).data.name, 'P2 2');
      await wsClone.next(m => m.data?.type === 'roomState');
      tokens.set('P2 2', tokP2Clone);
      sockets.set('P2 2', wsClone);

      const wsP2Re = await openWs(urlG, '888888');
      wsP2Re.send({ type: 'hello', role: 'guest', token: tokP2 });
      assert.equal((await wsP2Re.next()).type, 'ready');
      wsP2Re.send({ type: 'data', data: { type: 'join', name: 'P2' } });
      await wsP2Re.next(m => m.data?.type === 'roomState');
      sockets.set('P2', wsP2Re);

      for (const name of ['P3', 'P4', 'P5', 'P6']) {
        const tok = crypto.randomUUID();
        tokens.set(name, tok);
        const s = await openWs(urlG, '888888');
        s.send({ type: 'hello', role: 'guest', token: tok });
        assert.equal((await s.next()).type, 'ready');
        s.send({ type: 'data', data: { type: 'join', name } });
        await s.next(m => m.data?.type === 'roomState');
        sockets.set(name, s);
      }
      const wsLegacy = await openWs(urlG, '888888');
      wsLegacy.send({ type: 'hello', role: 'guest' });
      assert.equal((await wsLegacy.next()).type, 'ready');
      wsLegacy.send({ type: 'data', data: { type: 'join', name: 'Legacy7' } });
      await wsLegacy.next(m => m.data?.type === 'roomState');
      sockets.set('Legacy7', wsLegacy);

      host.startRound(['Ali', 'Ankara']);
      for (const s of sockets.values()) assert.equal((await s.next(m => m.data?.type === 'roundStart')).data.round, 1);

      for (const name of ['P3', 'P4', 'Legacy7']) sockets.get(name).close(1000);
      await new Promise(r => setTimeout(r, 150));

      const attP3 = await openWs(urlG, '888888');
      attP3.send({ type: 'hello', role: 'guest', token: crypto.randomUUID() });
      assert.equal((await attP3.next()).type, 'ready');
      attP3.send({ type: 'data', data: { type: 'join', name: 'P3' } });
      assert.equal((await attP3.next(m => m.data?.type === 'roomFull')).data.type, 'roomFull');
      await attP3.waitClose();

      const attP4 = await openWs(urlG, '888888');
      attP4.send({ type: 'hello', role: 'guest' });
      assert.equal((await attP4.next()).type, 'ready');
      attP4.send({ type: 'data', data: { type: 'join', name: 'P4' } });
      assert.equal((await attP4.next(m => m.data?.type === 'roomFull')).data.type, 'roomFull');
      await attP4.waitClose();

      for (const name of ['P3', 'P4']) {
        const s = await openWs(urlG, '888888');
        s.send({ type: 'hello', role: 'guest', token: tokens.get(name) });
        assert.equal((await s.next()).type, 'ready');
        s.send({ type: 'data', data: { type: 'join', name } });
        assert.equal((await s.next(m => m.data?.type === 'roundSync')).data.round, 1);
        sockets.set(name, s);
      }
      const wsLegacyRe = await openWs(urlG, '888888');
      wsLegacyRe.send({ type: 'hello', role: 'guest' });
      assert.equal((await wsLegacyRe.next()).type, 'ready');
      wsLegacyRe.send({ type: 'data', data: { type: 'join', name: 'Legacy7' } });
      assert.equal((await wsLegacyRe.next(m => m.data?.type === 'roundSync')).data.round, 1);
      sockets.set('Legacy7', wsLegacyRe);

      for (const [name, s] of sockets.entries()) {
        const isim = name === 'P2' ? 'Ali' : `Ad_${name}`;
        s.send({ type: 'data', data: { type: 'answers', round: 1, words: [isim, 'Ankara'] } });
        if (name === 'P3') s.send({ type: 'data', data: { type: 'answers', round: 1, words: ['BOZUK', 'BOZUK'] } });
      }
      for (const s of sockets.values()) await s.next(m => m.data?.type === 'answersReady');
      assert.equal(host.answersReadyCount, 1);

      for (const [name, s] of sockets.entries()) {
        for (const owner of host.players) {
          for (const cat of ['İsim', 'Şehir']) {
            s.send({ type: 'data', data: { type: 'vote', round: 1, owner, cat, correct: true } });
          }
        }
        s.send({ type: 'data', data: { type: 'votingDone', round: 1 } });
        if (name === 'P3' || name === 'P5') s.send({ type: 'data', data: { type: 'votingDone', round: 1 } });
      }
      host.castHostVotesAndFinish();

      const finalRes = await sockets.get('P2').next(m => m.data?.type === 'votingResult');
      assert.equal(host.votingResultCount, 1);
      assert.equal(finalRes.data.scores.P1, 6.25);
      assert.equal(finalRes.data.scores.P2, 6.25);
      for (const name of ['P2 2', 'P3', 'P4', 'P5', 'P6', 'Legacy7']) {
        assert.equal(finalRes.data.scores[name], 11.25);
      }
      hWs.send({ type: 'closeRoom' });
      for (const s of sockets.values()) await s.waitClose();
      console.log('PASS [workerd] T8 8-player full round, lobby anti-hijack, reconnect, legacy compat & once-only scoring:', finalRes.data.scores);
    }
  } finally {
    await mfGame.dispose();
    fs.rmSync(persistGame, { recursive: true, force: true });
  }

  console.log('ALL REAL WORKERD / MINIFLARE PROTOTYPE B V4 CHECKS PASSED');
}

try {
  await runSuite();
} finally {
  fs.rmSync(persistDir, { recursive: true, force: true });
}
