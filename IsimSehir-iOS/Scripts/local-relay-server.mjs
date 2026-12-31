#!/usr/bin/env node
// Local isolated HTTP + RFC6455 WebSocket harness wrapping the real
// cloudflare/room-relay.js RoomRelay and cloudflare/ai-info.js handleAi.
// Never connects to production Cloudflare or external services.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoomRelay } from '../../cloudflare/room-relay.js';
import { handleAi } from '../../cloudflare/ai-info.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const webRoot = path.join(repoRoot, 'isim-sehir');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

class SocketWrapper {
  constructor(tcpSocket, relay, autoPair) {
    this.tcp = tcpSocket;
    this.relay = relay;
    this.autoPair = autoPair;
    this.readyState = 1; // OPEN
    this._attachment = null;
    this._buf = Buffer.alloc(0);
    this._closed = false;

    tcpSocket.on('data', chunk => this._onData(chunk));
    tcpSocket.on('close', () => this._notifyClose(1006, ''));
    tcpSocket.on('error', () => {
      if (!this._closed) {
        this._closed = true;
        this.readyState = 3;
        try { this.relay.webSocketError(this); } catch {}
      }
    });
  }

  serializeAttachment(obj) {
    this._attachment = JSON.parse(JSON.stringify(obj));
  }

  deserializeAttachment() {
    return this._attachment;
  }

  send(data) {
    if (this.readyState !== 1) return;
    const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
    try { this.tcp.write(encodeFrame(0x1, payload)); } catch {}
  }

  close(code = 1000, reason = '') {
    if (this._closed) return;
    this.readyState = 3;
    const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    try { this.tcp.write(encodeFrame(0x8, payload)); } catch {}
    try { this.tcp.end(); } catch {}
    this._notifyClose(code, reason);
  }

  _notifyClose(code, reason) {
    if (this._closed) return;
    this._closed = true;
    this.readyState = 3;
    try { this.relay.webSocketClose(this, code, reason); } catch {}
  }

  _onData(chunk) {
    this._buf = Buffer.concat([this._buf, chunk]);
    while (this._buf.length >= 2) {
      const b0 = this._buf[0];
      const b1 = this._buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (this._buf.length < 4) return;
        payloadLen = this._buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buf.length < 10) return;
        payloadLen = Number(this._buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this._buf.length < offset + maskLen + payloadLen) return;
      let payload = this._buf.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const mask = this._buf.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ mask[i % 4];
        payload = unmasked;
      }
      this._buf = this._buf.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        this.close(code, reason);
        return;
      }
      if (opcode === 0x9) {
        try { this.tcp.write(encodeFrame(0xA, payload)); } catch {}
        continue;
      }
      if (opcode === 0xA) continue;
      if (opcode === 0x1) {
        const text = payload.toString('utf8');
        if (this.autoPair && text === this.autoPair.req) {
          this.send(this.autoPair.res);
          continue;
        }
        try { this.relay.webSocketMessage(this, text); } catch {}
      }
    }
  }
}

const rooms = new Map();
const coordStore = new Map();

function getRoom(code) {
  let entry = rooms.get(code);
  if (!entry) {
    const sockets = [];
    let autoPair = null;
    const kv = new Map();
    let alarmAt = null;
    let alarmTimer = null;
    let relay = null;
    const clearAlarmTimer = () => {
      if (alarmTimer) { clearTimeout(alarmTimer); alarmTimer = null; }
    };
    const storage = {
      async get(k) { return kv.has(k) ? JSON.parse(JSON.stringify(kv.get(k))) : undefined; },
      async put(k, v) { kv.set(k, JSON.parse(JSON.stringify(v))); },
      async delete(k) { kv.delete(k); },
      async getAlarm() { return alarmAt; },
      async setAlarm(ts) {
        alarmAt = Number(ts);
        clearAlarmTimer();
        const delay = Math.max(10, Math.min(2147483647, alarmAt - Date.now()));
        alarmTimer = setTimeout(() => {
          alarmTimer = null;
          alarmAt = null;
          try { relay?.alarm?.(); } catch {}
        }, delay);
        alarmTimer.unref?.();
      },
      async deleteAlarm() {
        alarmAt = null;
        clearAlarmTimer();
      }
    };
    const ctx = {
      storage,
      getWebSockets: () => sockets.filter(s => s.readyState === 1),
      setWebSocketAutoResponse: pair => { autoPair = pair; }
    };
    const origGlobal = globalThis.WebSocketRequestResponsePair;
    if (!origGlobal) {
      globalThis.WebSocketRequestResponsePair = class {
        constructor(req, res) { this.req = req; this.res = res; }
      };
    }
    relay = new RoomRelay(ctx);
    entry = { relay, sockets, getAutoPair: () => autoPair };
    rooms.set(code, entry);
  }
  return entry;
}

const staticFiles = new Map([
  ['/oyun', { file: path.join(webRoot, 'legacy.html'), type: 'text/html; charset=utf-8' }],
  ['/legacy.html', { file: path.join(webRoot, 'legacy.html'), type: 'text/html; charset=utf-8' }],
  ['/room-relay-client.js', { file: path.join(webRoot, 'public/room-relay-client.js'), type: 'application/javascript; charset=utf-8' }],
  ['/isim-sehir-sesler.js', { file: path.join(webRoot, 'public/isim-sehir-sesler.js'), type: 'application/javascript; charset=utf-8' }],
  ['/sayfa-cevir.js', { file: path.join(webRoot, 'public/sayfa-cevir.js'), type: 'application/javascript; charset=utf-8' }],
]);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname.startsWith('/api/_test-coord/')) {
    const key = decodeURIComponent(url.pathname.slice('/api/_test-coord/'.length));
    if (!key || !/^[a-zA-Z0-9._:-]{1,80}$/.test(key)) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid coord key' }));
      return;
    }
    if (req.method === 'GET') {
      if (!coordStore.has(key)) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ found: false }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(coordStore.get(key));
      return;
    }
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const bodyText = Buffer.concat(chunks).toString('utf8') || '{}';
      try { JSON.parse(bodyText); } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
        return;
      }
      coordStore.set(key, bodyText);
      console.error(`[relay] ${new Date().toISOString()} coord POST ${key}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'DELETE') {
      coordStore.delete(key);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(405, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }
  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="tr"><body><div id="home-exited">Ana Menü</div></body></html>');
    return;
  }
  if (url.pathname === '/api/ai-info') {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const request = new Request(url.href, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
      body: bodyText
    });
    const response = await handleAi(request, {}, null);
    const out = await response.text();
    const hdrs = {};
    response.headers.forEach((v, k) => { hdrs[k] = v; });
    res.writeHead(response.status, hdrs);
    res.end(out);
    return;
  }

  const asset = staticFiles.get(url.pathname);
  if (asset && fs.existsSync(asset.file)) {
    res.writeHead(200, { 'content-type': asset.type });
    res.end(fs.readFileSync(asset.file));
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const match = url.pathname.match(/^\/api\/room-relay\/(\d{6})$/);
  if (!match) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  const origin = req.headers.origin;
  if (origin && origin !== url.origin) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  const room = getRoom(match[1]);
  const wrapper = new SocketWrapper(socket, room.relay, room.getAutoPair());
  wrapper.serializeAttachment({ role: 'pending', id: crypto.randomUUID(), connectedAt: Date.now() });
  room.sockets.push(wrapper);
  console.error(`[relay] ${new Date().toISOString()} ws upgrade room=${match[1]} openSockets=${room.sockets.filter(s => s.readyState === 1).length}`);
});

const port = Number(process.env.PORT || 0);
server.listen(port, '127.0.0.1', () => {
  const addr = server.address();
  console.log(JSON.stringify({ ready: true, port: addr.port, origin: `http://127.0.0.1:${addr.port}` }));
});
