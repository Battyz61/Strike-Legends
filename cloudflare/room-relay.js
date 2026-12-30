// Isolated prototype (Package B v3): a single room coordinates WebSocket connections.
// Game rules remain in the existing host/guest message handlers.
//
// Security & lifecycle hardening (v3):
// - Durable per-room storage (ctx.storage key 'roomSession') stores {roomSalt,
//   hostTokenHash, createdAt, lastActiveAt, hostDisconnectedAt, expiresAt} so roomSalt
//   and host ownership survive host disconnects, DO hibernation, and DO eviction/restart.
// - Serializes storage-backed DO state transitions via _enqueue() to eliminate concurrent
//   host admission / handover / closeRoom races.
// - Explicit authenticated host control message {type: 'closeRoom'} (and close code 1000
//   with reason 'Room closed') immediately wipes roomSession and deletes alarm, cleanly
//   distinguishing explicit room exit from network drops (which preserve host grace).
// - alarm() only treats an authenticated active host socket as keeping the room alive,
//   sweeps idle 'pending' sockets past PENDING_HELLO_TIMEOUT_MS, closes orphaned guests
//   when no host exists, and never reschedules a past alarm timestamp (zero alarm loop).
// - Derives an opaque, domain-separated, room-scoped guestKey via synchronous FIPS 180-4
//   SHA-256 without ever exposing raw tokens, hostTokenHash, or roomSalt.
const MAX_MESSAGE = 256 * 1024;
const MAX_SOCKETS = 24;
const OPEN = 1;
const UUID_RE = /^[0-9a-f-]{36}$/i;
const SESSION_KEY = 'roomSession';
export const DEFAULT_HOST_GRACE_MS = 120_000;
export const DEFAULT_ROOM_TTL_MS = 2 * 60 * 60 * 1000;
export const DEFAULT_PENDING_TIMEOUT_MS = 10_000;

const SHA256_K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);

export function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(n => n.toString(16).padStart(8, '0')).join('');
}

function randomSaltHex() {
  if (typeof crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Hex(`${crypto.randomUUID()}:${crypto.randomUUID()}`);
}

export function hashHostToken(roomSalt, token) {
  if (typeof roomSalt !== 'string' || !roomSalt || typeof token !== 'string' || !UUID_RE.test(token)) {
    return null;
  }
  return sha256Hex(`${roomSalt}:host:${token.toLowerCase()}`);
}

export function deriveGuestKey(roomSalt, token) {
  if (typeof roomSalt !== 'string' || !roomSalt || typeof token !== 'string' || !UUID_RE.test(token)) {
    return null;
  }
  return 'gk_' + sha256Hex(`${roomSalt}:guest:${token.toLowerCase()}`).slice(0, 32);
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function send(ws, value) {
  if (ws?.readyState === OPEN) {
    try { ws.send(JSON.stringify(value)); } catch {}
  }
}
function info(ws) { return ws.deserializeAttachment() || {}; }
function withGuestKey(envelope, guestKey) {
  return typeof guestKey === 'string' && guestKey ? { ...envelope, guestKey } : envelope;
}
function positiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export class RoomRelay {
  constructor(ctx, env = {}) {
    this.ctx = ctx;
    this.env = env || {};
    this._roomSession = null;
    this._hostGraceMs = positiveInt(this.env.HOST_RECONNECT_GRACE_MS, DEFAULT_HOST_GRACE_MS);
    this._roomTtlMs = positiveInt(this.env.ROOM_TTL_MS, DEFAULT_ROOM_TTL_MS);
    this._pendingTimeoutMs = positiveInt(this.env.PENDING_HELLO_TIMEOUT_MS, DEFAULT_PENDING_TIMEOUT_MS);
    this._strictGuestIdentity = String(this.env.STRICT_GUEST_IDENTITY || '') === '1';
    this._now = typeof this.env._now === 'function' ? this.env._now : () => Date.now();
    this._readyPromise = null;
    this._opChain = Promise.resolve();
    ctx.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair('ping','pong'));
    if (ctx.storage?.get) {
      const load = async () => {
        const stored = await ctx.storage.get(SESSION_KEY);
        if (stored && typeof stored.roomSalt === 'string' && typeof stored.hostTokenHash === 'string') {
          this._roomSession = stored;
        }
      };
      if (typeof ctx.blockConcurrencyWhile === 'function') {
        ctx.blockConcurrencyWhile(load);
      } else {
        this._readyPromise = load();
      }
    }
  }
  _enqueue(fn) {
    const run = this._opChain.then(async () => {
      if (this._readyPromise) {
        await this._readyPromise;
        this._readyPromise = null;
      }
      return await fn();
    });
    this._opChain = run.catch(() => {});
    return run;
  }
  _earliestPendingDeadline(now) {
    let earliest = null;
    for (const ws of this.peers('pending')) {
      const connectedAt = Number(info(ws).connectedAt);
      const deadline = Number.isFinite(connectedAt) ? connectedAt + this._pendingTimeoutMs : now + this._pendingTimeoutMs;
      if (earliest == null || deadline < earliest) earliest = deadline;
    }
    return earliest;
  }
  _sweepExpiredPending(now) {
    for (const ws of this.peers('pending')) {
      const state = info(ws);
      const connectedAt = Number(state.connectedAt);
      if (Number.isFinite(connectedAt) && (now - connectedAt) >= this._pendingTimeoutMs) {
        ws.serializeAttachment({ ...state, role: 'retired' });
        send(ws, { type: 'error', errorType: 'network', message: 'Hello timeout' });
        try { ws.close(1008, 'Hello timeout'); } catch {}
      }
    }
  }
  async _scheduleFutureAlarm(targetMs) {
    if (typeof this.ctx.storage?.setAlarm !== 'function') return;
    const now = this._now();
    await this.ctx.storage.setAlarm(Math.max(now + 50, Math.floor(targetMs)));
  }
  async _persistSession(session) {
    if (!this.ctx.storage?.put) return;
    await this.ctx.storage.put(SESSION_KEY, session);
    const now = this._now();
    const sessionDeadline = session.hostDisconnectedAt != null
      ? Math.min(session.expiresAt, session.hostDisconnectedAt + this._hostGraceMs)
      : session.expiresAt;
    const pendingDeadline = this._earliestPendingDeadline(now);
    const alarmTarget = pendingDeadline != null ? Math.min(sessionDeadline, pendingDeadline) : sessionDeadline;
    await this._scheduleFutureAlarm(alarmTarget);
  }
  async _clearSession() {
    this._roomSession = null;
    if (this.ctx.storage?.delete) {
      await this.ctx.storage.delete(SESSION_KEY);
    }
    const now = this._now();
    const pendingDeadline = this._earliestPendingDeadline(now);
    if (pendingDeadline != null) {
      await this._scheduleFutureAlarm(pendingDeadline);
    } else if (typeof this.ctx.storage?.deleteAlarm === 'function') {
      try { await this.ctx.storage.deleteAlarm(); } catch {}
    }
  }
  async fetch(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket required', {status: 426});
    }
    const now = this._now();
    this._sweepExpiredPending(now);
    if (this.ctx.getWebSockets().filter(ws => ws.readyState === OPEN && info(ws).role !== 'retired').length >= MAX_SOCKETS)
      return new Response('Room busy', {status: 429});
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({role:'pending', id: crypto.randomUUID(), connectedAt: now});
    if (typeof this.ctx.storage?.getAlarm === 'function' && typeof this.ctx.storage?.setAlarm === 'function') {
      try {
        const existingAlarm = await this.ctx.storage.getAlarm();
        const pendingTarget = now + this._pendingTimeoutMs;
        if (existingAlarm == null || existingAlarm > pendingTarget) {
          await this._scheduleFutureAlarm(pendingTarget);
        }
      } catch {}
    }
    return new Response(null,{status:101,webSocket:client});
  }
  peers(role) { return this.ctx.getWebSockets().filter(ws => ws.readyState === OPEN && info(ws).role === role); }
  host() { return this.peers('host')[0]; }
  refuse(ws, type, message) { send(ws,{type:'error',errorType:type,message}); ws.close(1008,'Admission refused'); }
  _resolveRoomSalt(hostSocket) {
    if (this._roomSession?.roomSalt) return this._roomSession.roomSalt;
    const attached = hostSocket ? info(hostSocket).roomSalt : null;
    if (typeof attached === 'string' && attached) return attached;
    return null;
  }
  _stepMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) { ws.close(1009,'Message too large'); return null; }
    let msg; try { msg=JSON.parse(raw); } catch { ws.close(1007,'Invalid JSON'); return null; }
    if (!msg || typeof msg !== 'object') return null;
    const state=info(ws);
    if(state.role==='retired'){
      try { ws.close(1008,'Connection retired'); } catch {}
      return null;
    }
    if(state.role==='pending'){
      if(msg.type!=='hello') { this.refuse(ws,'network','Geçersiz bağlantı isteği'); return null; }
      if(msg.role==='host'){
        if(typeof msg.token!=='string' || !UUID_RE.test(msg.token)) {
          this.refuse(ws,'network','Geçersiz oda anahtarı'); return null;
        }
        const now = this._now();
        const existing = this.host();
        if (existing && !constantTimeEqual(info(existing).token, msg.token)) {
          this.refuse(ws,'unavailable-id','Oda kodu kullanımda'); return null;
        }
        let session = this._roomSession;
        const sessionLive = !!(session && typeof session.roomSalt === 'string' && now < session.expiresAt);
        const sameStoredHost = sessionLive && constantTimeEqual(
          hashHostToken(session.roomSalt, msg.token),
          session.hostTokenHash
        );
        const inHostGrace = sessionLive && (
          session.hostDisconnectedAt == null ||
          (now - session.hostDisconnectedAt) < this._hostGraceMs
        );
        if (!existing && sessionLive && !sameStoredHost && inHostGrace) {
          this.refuse(ws,'unavailable-id','Oda kodu kullanımda'); return null;
        }
        if (existing || sameStoredHost) {
          const preservedSalt = (sessionLive ? session.roomSalt : null) || info(existing || {})?.roomSalt || randomSaltHex();
          session = {
            roomSalt: preservedSalt,
            hostTokenHash: hashHostToken(preservedSalt, msg.token),
            createdAt: sessionLive ? session.createdAt : now,
            lastActiveAt: now,
            hostDisconnectedAt: null,
            expiresAt: now + this._roomTtlMs
          };
        } else {
          const freshSalt = randomSaltHex();
          session = {
            roomSalt: freshSalt,
            hostTokenHash: hashHostToken(freshSalt, msg.token),
            createdAt: now,
            lastActiveAt: now,
            hostDisconnectedAt: null,
            expiresAt: now + this._roomTtlMs
          };
        }
        this._roomSession = session;
        return {
          persist: () => this._persistSession(session),
          after: () => {
            if (ws.readyState !== OPEN) return;
            // Retire a stale socket only after durable session state is committed.
            ws.serializeAttachment({...state,role:'host',token:msg.token,roomSalt:session.roomSalt});
            if(existing && existing!==ws) {
              existing.serializeAttachment({...info(existing),role:'retired'});
              existing.close(1000,'Replaced host connection');
              for(const guest of this.peers('guest')) {
                guest.serializeAttachment({...info(guest),role:'retired'});
                guest.close(1012,'Host reconnected');
              }
            }
            send(ws,{type:'ready'});
            for(const guest of this.peers('guest')) {
              const g = info(guest);
              send(ws, withGuestKey({type:'join',id:g.id}, g.guestKey));
            }
          }
        };
      }
      if(msg.role==='guest'){
        const host=this.host();
        if(!host) { this.refuse(ws,'peer-unavailable','Oda bulunamadı'); return null; }
        const token=typeof msg.token==='string' && UUID_RE.test(msg.token) ? msg.token : null;
        if (!token && this._strictGuestIdentity) {
          this.refuse(ws,'network','Güncel istemci gerekiyor'); return null;
        }
        const roomSalt=this._resolveRoomSalt(host);
        const guestKey=token && roomSalt ? deriveGuestKey(roomSalt, token) : null;
        // Retire the previous link of this same guest (by guestKey or raw token) before joining.
        const previous=(guestKey && this.peers('guest').find(g=>info(g).guestKey===guestKey))
          || (token && this.peers('guest').find(g=>info(g).token===token));
        if(previous){
          const old=info(previous);
          previous.serializeAttachment({...old,role:'retired'});
          send(host, withGuestKey({type:'leave',id:old.id}, old.guestKey));
          previous.close(1000,'Replaced guest connection');
        }
        if(this.peers('guest').length>=20) {
          this.refuse(ws,'network','Oda kapasitesi dolu'); return null;
        }
        ws.serializeAttachment({...state,role:'guest',token,guestKey});
        send(host, withGuestKey({type:'join',id:state.id}, guestKey));
        send(ws,{type:'ready'});
        return null;
      }
      this.refuse(ws,'network','Geçersiz bağlantı türü');
      return null;
    }
    if(msg.type==='closeRoom' && state.role==='host'){
      // Explicit authenticated host room teardown: distinct from network drop.
      ws.serializeAttachment({...state,role:'retired'});
      for(const guest of this.peers('guest')) {
        guest.serializeAttachment({...info(guest),role:'retired'});
        try { guest.close(1000,'Room closed'); } catch {}
      }
      this._roomSession = null;
      return {
        persist: () => this._clearSession(),
        after: () => {
          try { ws.close(1000,'Room closed'); } catch {}
        }
      };
    }
    if(msg.type==='data' && msg.data && typeof msg.data==='object'){
      if(state.role==='guest') {
        // A guest can only send to the host, never impersonate another guest.
        const host=this.host();
        if(host) send(host, withGuestKey({type:'data',id:state.id,data:msg.data}, state.guestKey));
        else ws.close(1012,'Host disconnected');
      } else if(state.role==='host') {
        if (this._roomSession) this._roomSession.lastActiveAt = this._now();
        const guest=this.peers('guest').find(g=>info(g).id===msg.id);
        send(guest,{type:'data',data:msg.data});
      }
    } else if(msg.type==='close' && state.role==='host') {
      const guest=this.peers('guest').find(g=>info(g).id===msg.id);
      if(guest) guest.close(1000,'Host closed connection');
    }
    return null;
  }
  webSocketMessage(ws, raw) {
    if (this.ctx.storage) {
      return this._enqueue(async () => {
        const step = this._stepMessage(ws, raw);
        if (step) {
          await step.persist();
          step.after();
        }
      });
    }
    const step = this._stepMessage(ws, raw);
    if (step) step.after();
  }
  _reciprocateClose(ws, code, reason) {
    if (ws.readyState === 3) return;
    const safeCode = (code === 1000 || (code >= 3000 && code <= 4999)) ? code : 1000;
    const safeReason = typeof reason === 'string' ? reason.slice(0, 123) : '';
    try { ws.close(safeCode, safeReason); } catch {}
  }
  _stepClose(ws, code, reason) {
    const state=info(ws);
    if(state.role==='retired') {
      this._reciprocateClose(ws, code, reason);
      return null;
    }
    ws.serializeAttachment({...state,role:'retired'});
    this._reciprocateClose(ws, code, reason);
    if(state.role==='guest') {
      send(this.host(), withGuestKey({type:'leave',id:state.id}, state.guestKey));
      return null;
    }
    if(state.role==='host' && !this.peers('host').some(peer=>peer!==ws)) {
      for(const guest of this.peers('guest')) {
        guest.serializeAttachment({...info(guest),role:'retired'});
        try { guest.close(1012,'Host disconnected'); } catch {}
      }
      if (code === 1000 && reason === 'Room closed') {
        this._roomSession = null;
        return () => this._clearSession();
      }
      if (this._roomSession) {
        const now = this._now();
        const updated = {
          ...this._roomSession,
          lastActiveAt: now,
          hostDisconnectedAt: now
        };
        this._roomSession = updated;
        return () => this._persistSession(updated);
      }
    }
    return null;
  }
  webSocketClose(ws,code,reason){
    if (this.ctx.storage) {
      return this._enqueue(async () => {
        const persist = this._stepClose(ws, code, reason);
        if (persist) await persist();
      });
    }
    this._stepClose(ws, code, reason);
  }
  webSocketError(ws){ return this.webSocketClose(ws, 1011, 'Connection error'); }
  alarm() {
    return this._enqueue(async () => {
      const now = this._now();
      this._sweepExpiredPending(now);
      const activeHost = this.host();
      if (activeHost) {
        if (this._roomSession) {
          this._roomSession = {
            ...this._roomSession,
            lastActiveAt: now,
            expiresAt: Math.max(this._roomSession.expiresAt, now + this._roomTtlMs)
          };
          await this._persistSession(this._roomSession);
        } else {
          const pendingDeadline = this._earliestPendingDeadline(now);
          if (pendingDeadline != null) await this._scheduleFutureAlarm(pendingDeadline);
        }
        return;
      }
      // No authenticated active host exists: close any orphaned guests immediately.
      for (const guest of this.peers('guest')) {
        guest.serializeAttachment({...info(guest),role:'retired'});
        try { guest.close(1012,'Host disconnected'); } catch {}
      }
      const s = this._roomSession;
      if (!s) {
        await this._clearSession();
        return;
      }
      const graceDeadline = s.hostDisconnectedAt != null
        ? s.hostDisconnectedAt + this._hostGraceMs
        : s.expiresAt;
      const effectiveDeadline = Math.min(s.expiresAt, graceDeadline);
      if (now >= effectiveDeadline) {
        await this._clearSession();
      } else {
        const pendingDeadline = this._earliestPendingDeadline(now);
        const nextTarget = pendingDeadline != null ? Math.min(effectiveDeadline, pendingDeadline) : effectiveDeadline;
        await this._scheduleFutureAlarm(nextTarget);
      }
    });
  }
}
