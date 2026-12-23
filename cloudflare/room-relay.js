// Isolated prototype: a single room coordinates WebSocket connections.
// Game rules remain in the existing host/guest message handlers.
const MAX_MESSAGE = 256 * 1024;
const MAX_SOCKETS = 24;
const OPEN = 1;
function send(ws, value) {
  if (ws?.readyState === OPEN) {
    try { ws.send(JSON.stringify(value)); } catch {}
  }
}
function info(ws) { return ws.deserializeAttachment() || {}; }
export class RoomRelay {
  constructor(ctx) {
    this.ctx = ctx;
    ctx.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair('ping','pong'));
  }
  async fetch(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket required', {status: 426});
    }
    if (this.ctx.getWebSockets().filter(ws => ws.readyState === OPEN).length >= MAX_SOCKETS)
      return new Response('Room busy', {status: 429});
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({role:'pending', id: crypto.randomUUID()});
    return new Response(null,{status:101,webSocket:client});
  }
  peers(role) { return this.ctx.getWebSockets().filter(ws => ws.readyState === OPEN && info(ws).role === role); }
  host() { return this.peers('host')[0]; }
  refuse(ws, type, message) { send(ws,{type:'error',errorType:type,message}); ws.close(1008,'Admission refused'); }
  webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) { ws.close(1009,'Message too large'); return; }
    let msg; try { msg=JSON.parse(raw); } catch { ws.close(1007,'Invalid JSON'); return; }
    if (!msg || typeof msg !== 'object') return;
    const state=info(ws);
    if(state.role==='pending'){
      if(msg.type!=='hello') return this.refuse(ws,'network','Geçersiz bağlantı isteği');
      if(msg.role==='host'){
        if(typeof msg.token!=='string' || !/^[0-9a-f-]{36}$/i.test(msg.token))
          return this.refuse(ws,'network','Geçersiz oda anahtarı');
        const existing=this.host();
        if(existing && info(existing).token!==msg.token)
          return this.refuse(ws,'unavailable-id','Oda kodu kullanımda');
        // Retire a stale socket only after installing its replacement.
        ws.serializeAttachment({...state,role:'host',token:msg.token});
        if(existing && existing!==ws) {
          existing.serializeAttachment({...info(existing),role:'retired'});
          existing.close(1000,'Replaced host connection');
          for(const guest of this.peers('guest')) {
            guest.serializeAttachment({...info(guest),role:'retired'});
            guest.close(1012,'Host reconnected');
          }
        }
        send(ws,{type:'ready'});
        for(const guest of this.peers('guest')) send(ws,{type:'join',id:info(guest).id});
        return;
      }
      if(msg.role==='guest'){
        const host=this.host();
        if(!host) return this.refuse(ws,'peer-unavailable','Oda bulunamadı');
        // The old network may not deliver a close frame before the new hello.
        // Retire the old link first so the host reuses the player's slot.
        const token=typeof msg.token==='string' && /^[0-9a-f-]{36}$/i.test(msg.token) ? msg.token : null;
        const previous=token && this.peers('guest').find(g=>info(g).token===token);
        if(previous){
          const old=info(previous);
          previous.serializeAttachment({...old,role:'retired'});
          send(host,{type:'leave',id:old.id});
          previous.close(1000,'Replaced guest connection');
        }
        if(this.peers('guest').length>=20)
          return this.refuse(ws,'network','Oda kapasitesi dolu');
        ws.serializeAttachment({...state,role:'guest',token});
        send(host,{type:'join',id:state.id});
        send(ws,{type:'ready'});
        return;
      }
      return this.refuse(ws,'network','Geçersiz bağlantı türü');
    }
    if(msg.type==='data' && msg.data && typeof msg.data==='object'){
      if(state.role==='guest') {
        // A guest can only send to the host, never impersonate another guest.
        const host=this.host();
        if(host) send(host,{type:'data',id:state.id,data:msg.data});
        else ws.close(1012,'Host disconnected');
      } else if(state.role==='host') {
        const guest=this.peers('guest').find(g=>info(g).id===msg.id);
        send(guest,{type:'data',data:msg.data});
      }
    } else if(msg.type==='close' && state.role==='host') {
      const guest=this.peers('guest').find(g=>info(g).id===msg.id);
      if(guest) guest.close(1000,'Host closed connection');
    }
  }
  webSocketClose(ws,code,reason){
    const state=info(ws);
    if(state.role==='retired')return;
    ws.serializeAttachment({...state,role:'retired'});
    if(state.role==='guest') send(this.host(),{type:'leave',id:state.id});
    if(state.role==='host' && !this.peers('host').some(peer=>peer!==ws)) {
      for(const guest of this.peers('guest')) guest.close(1012,'Host disconnected');
    }
    // Compatibility date uses automatic close replies.
  }
  webSocketError(ws){ this.webSocketClose(ws);try { ws.close(1011,'Connection error'); } catch {} }
}
