#!/usr/bin/env node
// Minimal Node-only RFC6455 WebSocket host peer for local isolated iOS Simulator
// XCUITest runs against local-relay-server.mjs (real cloudflare/room-relay.js).
// Zero external dependencies, loopback only, never connects to production.
import http from 'node:http';
import crypto from 'node:crypto';

const port = Number(process.env.RELAY_PORT || 0);
const roomCode = String(process.env.ROOM_CODE || '654321');
const hostName = String(process.env.HOST_NAME || 'SimHost');
if (!port || !/^\d{6}$/.test(roomCode)) {
  console.error('Usage: RELAY_PORT=<port> ROOM_CODE=<6-digits> node sim-relay-peer.mjs');
  process.exit(2);
}

function encodeClientFrame(opcode, payloadBuf) {
  const mask = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

function connectLoopbackWs(targetPort, room) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: '127.0.0.1',
      port: targetPort,
      path: `/api/room-relay/${room}`,
      headers: {
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        Origin: `http://127.0.0.1:${targetPort}`,
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13'
      }
    });
    req.on('error', reject);
    req.on('upgrade', (_res, socket, head) => {
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      const listeners = { message: [], close: [] };

      const client = {
        send(obj) {
          const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
          socket.write(encodeClientFrame(0x1, Buffer.from(text, 'utf8')));
        },
        close() {
          try { socket.write(encodeClientFrame(0x8, Buffer.alloc(0))); } catch {}
          try { socket.end(); } catch {}
        },
        onMessage(fn) { listeners.message.push(fn); },
        onClose(fn) { listeners.close.push(fn); }
      };

      function pump() {
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          const masked = (buf[1] & 0x80) !== 0;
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
          const maskLen = masked ? 4 : 0;
          if (buf.length < off + maskLen + len) return;
          let payload = buf.subarray(off + maskLen, off + maskLen + len);
          if (masked) {
            const m = buf.subarray(off, off + 4);
            const out = Buffer.alloc(len);
            for (let i = 0; i < len; i++) out[i] = payload[i] ^ m[i % 4];
            payload = out;
          }
          buf = buf.subarray(off + maskLen + len);
          if (opcode === 0x8) {
            try { socket.end(); } catch {}
            return;
          }
          if (opcode === 0x9) {
            socket.write(encodeClientFrame(0xA, payload));
            continue;
          }
          if (opcode === 0x1) {
            const text = payload.toString('utf8');
            for (const fn of listeners.message) fn(text);
          }
        }
      }

      socket.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        pump();
      });
      socket.on('close', () => {
        for (const fn of listeners.close) fn();
      });
      pump();
      resolve(client);
    });
    req.end();
  });
}

const cats = ['İsim', 'Şehir'];
const letters = ['A', 'B', 'K'];
const letter = 'A';
const hostWords = ['Ali', 'Adana'];
const rowsFor = words => cats.map((cat, i) => ({ cat, val: words[i] || '' }));

const state = {
  phase: 'lobby',
  round: 1,
  guestId: null,
  guestName: null,
  players: [hostName],
  avatars: { [hostName]: 0 },
  answers: {},
  votes: {},
  scores: { [hostName]: 0 },
  gains: {}
};

function snapshot(type) {
  return {
    type,
    round: state.round,
    players: state.players,
    cats,
    roomId: roomCode,
    letter: state.phase === 'lobby' ? '' : letter,
    duration: 90,
    wheel: 'off',
    letters,
    playerLimit: 4,
    avatars: state.avatars,
    totalRounds: 3,
    scores: state.scores,
    bots: []
  };
}

function sendTo(ws, id, data) {
  ws.send({ type: 'data', id, data });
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

function settleRound() {
  const gains = {};
  const details = [];
  for (const p of state.players) gains[p] = 0;

  for (let i = 0; i < cats.length; i++) {
    const words = state.players.map(p => (state.answers[p]?.[i]?.val || '').trim());
    const keys = words.map(keyNorm);
    for (let j = 0; j < state.players.length; j++) {
      const owner = state.players[j];
      const word = words[j];
      const count = word ? keys.filter((k, idx) => words[idx] && k === keys[j]).length : 0;
      let yes = 0;
      let no = 0;
      for (const voter of state.players) {
        const v = state.votes[`${voter}|${owner}|${cats[i]}`];
        if (v === 'yes') yes += 1;
        else if (v === 'no') no += 1;
      }
      const points = count > 0 && yes > no ? Math.round(1000 / count) / 100 : 0;
      gains[owner] = Math.round((gains[owner] + points) * 100) / 100;
      details.push({
        owner,
        cat: cats[i],
        answer: word || 'Cevap yok',
        yes,
        no,
        points,
        approved: points > 0,
        duplicateCount: count
      });
    }
  }
  for (const p of state.players) {
    state.scores[p] = Math.round(((state.scores[p] || 0) + (gains[p] || 0)) * 100) / 100;
  }
  state.gains = gains;
  state.phase = 'results';
  return { ...snapshot('votingResult'), gains, details };
}

const ws = await connectLoopbackWs(port, roomCode);
const hostToken = crypto.randomUUID();

ws.onMessage(raw => {
  if (raw === 'pong') return;
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }

  if (msg.type === 'ready') {
    console.log(JSON.stringify({ peerReady: true, roomCode, hostName }));
    return;
  }
  if (msg.type !== 'data' || !msg.data || typeof msg.data !== 'object') return;

  const id = msg.id;
  const d = msg.data;

  if (d.type === 'join') {
    const name = String(d.name || 'SimGuest').trim().slice(0, 18) || 'SimGuest';
    const isReconnect = state.guestName === name;
    state.guestId = id;
    state.guestName = name;
    if (!state.players.includes(name)) state.players.push(name);
    state.avatars[name] = Number.isInteger(d.avatar) ? d.avatar : 1;
    if (state.scores[name] == null) state.scores[name] = 0;

    sendTo(ws, id, snapshot('roomState'));
    sendTo(ws, id, snapshot('players'));

    if (!isReconnect && state.phase === 'lobby') {
      state.phase = 'round';
      setTimeout(() => {
        if (!state.guestId) return;
        sendTo(ws, state.guestId, snapshot('start'));
        sendTo(ws, state.guestId, { ...snapshot('roundStart'), remaining: 90 });
        console.log(JSON.stringify({ event: 'roundStarted', guest: name }));
      }, 600);
    } else if (state.phase === 'round') {
      sendTo(ws, id, {
        ...snapshot('roundSync'),
        remaining: 75,
        answers: state.answers,
        submitted: Object.fromEntries(Object.keys(state.answers).map(k => [k, true]))
      });
    } else if (state.phase === 'voting') {
      sendTo(ws, id, {
        ...snapshot('answersReady'),
        answers: state.answers,
        submitted: Object.fromEntries(state.players.map(p => [p, true])),
        votes: state.votes,
        votingDone: { [hostName]: true }
      });
    }
    return;
  }

  if (d.type === 'answers' && state.phase === 'round' && state.guestName) {
    const incoming = d.answers?.[state.guestName];
    if (Array.isArray(incoming)) {
      state.answers[state.guestName] = incoming;
      state.answers[hostName] = rowsFor(hostWords);
      const submitted = { [hostName]: true, [state.guestName]: true };
      sendTo(ws, id, { type: 'answerAck', player: state.guestName, round: state.round, submitted });
      // Host pre-votes yes for all non-empty answers.
      for (const owner of state.players) {
        for (let i = 0; i < cats.length; i++) {
          const val = (state.answers[owner]?.[i]?.val || '').trim();
          if (val) state.votes[`${hostName}|${owner}|${cats[i]}`] = 'yes';
        }
      }
      state.phase = 'voting';
      sendTo(ws, id, {
        ...snapshot('answersReady'),
        answers: state.answers,
        submitted,
        votes: state.votes,
        votingDone: { [hostName]: true }
      });
      console.log(JSON.stringify({ event: 'answersReadySent', guest: state.guestName }));
    }
    return;
  }

  if (d.type === 'vote' && state.phase === 'voting' && state.guestName) {
    const owner = d.owner || d.answer;
    if (owner && cats.includes(d.cat) && typeof d.correct === 'boolean') {
      state.votes[`${state.guestName}|${owner}|${d.cat}`] = d.correct ? 'yes' : 'no';
      sendTo(ws, id, {
        type: 'voteUpdate',
        round: state.round,
        voter: state.guestName,
        owner,
        cat: d.cat,
        correct: d.correct
      });
    }
    return;
  }

  if (d.type === 'votingDone' && state.phase === 'voting' && state.guestName) {
    const result = settleRound();
    sendTo(ws, id, result);
    console.log(JSON.stringify({ event: 'votingResultSent', scores: state.scores }));
    return;
  }

  if (d.type === 'leave') {
    console.log(JSON.stringify({ event: 'guestLeft', guest: state.guestName }));
  }
});

ws.send({ type: 'hello', role: 'host', token: hostToken });
const pingTimer = setInterval(() => {
  try { ws.send('ping'); } catch {}
}, 10000);
ws.onClose(() => {
  clearInterval(pingTimer);
  process.exit(0);
});
