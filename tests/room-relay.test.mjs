import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RoomRelay} from '../cloudflare/room-relay.js';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function harness(){
  let sockets=[];
  const ctx={getWebSockets:()=>sockets};
  const relay=new RoomRelay(ctx);
  const socket=(id)=>{
    let metadata={role:'pending',id};
    const events=[];
    const ws={readyState:1,events,serializeAttachment(s){metadata=s},deserializeAttachment(){return metadata},
      send(raw){events.push(JSON.parse(raw))},close(code,reason){this.readyState=3;this.closed={code,reason};relay.webSocketClose(this,code,reason)}};
    sockets.push(ws);return ws;
  };
  const send=(ws,m)=>relay.webSocketMessage(ws,JSON.stringify(m));
  return {relay,socket,send};
}
const token='12345678-1234-1234-1234-123456789abc';
test('reject guest before host; correct room and duplicate host protection',()=>{
  const h=harness(); const guest=h.socket('g0');h.send(guest,{type:'hello',role:'guest'});
  assert.equal(guest.events[0].errorType,'peer-unavailable'); assert.equal(guest.closed.code,1008);
  const host=h.socket('h');h.send(host,{type:'hello',role:'host',token});
  assert.deepEqual(host.events,[{type:'ready'}]);
  const duplicate=h.socket('h2');h.send(duplicate,{type:'hello',role:'host',token:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'});
  assert.equal(duplicate.events[0].errorType,'unavailable-id');assert.equal(host.readyState,1);
});
test('two guests receive only host-addressed messages and host sees authenticated source',()=>{
  const h=harness();const host=h.socket('h');h.send(host,{type:'hello',role:'host',token});
  const a=h.socket('a'),b=h.socket('b');h.send(a,{type:'hello',role:'guest'});h.send(b,{type:'hello',role:'guest'});
  assert.deepEqual(host.events.slice(1),[{type:'join',id:'a'},{type:'join',id:'b'}]);
  h.send(a,{type:'data',id:'b',data:{type:'join',name:'A'}});
  assert.deepEqual(host.events.at(-1),{type:'data',id:'a',data:{type:'join',name:'A'}});
  assert.deepEqual(b.events,[{type:'ready'}]);
  h.send(host,{type:'data',id:'a',data:{type:'roomState',roomId:'123456'}});
  assert.deepEqual(a.events.at(-1),{type:'data',data:{type:'roomState',roomId:'123456'}});
  assert.deepEqual(b.events,[{type:'ready'}]);
  a.close(1000,'left');assert.deepEqual(host.events.at(-1),{type:'leave',id:'a'});
  host.close(1000,'left');assert.equal(b.closed.code,1012);
});
test('host takeover with same token retires stale socket, drops guests safely',()=>{
  const h=harness(),host=h.socket('h'),guest=h.socket('a');h.send(host,{type:'hello',role:'host',token});h.send(guest,{type:'hello',role:'guest'});
  const newer=h.socket('h2');h.send(newer,{type:'hello',role:'host',token});
  assert.equal(host.closed.code,1000);assert.equal(guest.closed.code,1012);assert.equal(newer.events[0].type,'ready');
});
test('client adapter maps host and guest ready/message/close to existing peer API',async()=>{
  class FakeWS extends EventTarget {
    static OPEN=1;static CONNECTING=0;
    static sockets=[];
    constructor(url){super();this.url=url;this.readyState=0;this.sent=[];FakeWS.sockets.push(this)}
    send(raw){this.sent.push(raw==='ping'?raw:JSON.parse(raw))}
    start(){this.readyState=1;this.dispatchEvent(new Event('open'))}
    message(value){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}))}
    close(){this.readyState=3;this.dispatchEvent(new Event('close'))}
  }
  const storage=new Map();
  const scope={window:{},WebSocket:FakeWS,URL,location:{origin:'https://example.test'},crypto,sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},queueMicrotask};
  vm.runInNewContext(readFileSync(new URL('../isim-sehir/public/room-relay-client.js',import.meta.url),'utf8'),scope);
  const Peer=scope.window.RoomPeer;
  const host=new Peer('123456'); let opened=false,link,received;
  host.on('open',id=>opened=id);host.on('connection',c=>{link=c;c.on('data',m=>received=m)});
  await Promise.resolve();
  const h=FakeWS.sockets[0];assert.equal(String(h.url),'wss://example.test/api/room-relay/123456');h.start();
  assert.equal(host.open,false);assert.equal(h.sent[0].role,'host');h.message({type:'ready'});assert.equal(opened,'123456');assert.equal(host.open,true);
  h.message({type:'join',id:'p1'});assert.equal(link.open,true);
  h.message({type:'data',id:'p1',data:{type:'join',name:'A'}});assert.equal(received.name,'A');
  link.send({type:'roomState',roomId:'123456'});assert.equal(h.sent.at(-1).id,'p1');
  assert.equal(host.heartbeat(),true);assert.equal(h.sent.at(-1),'ping');
  host.lastSeen=Date.now()-26000;assert.equal(host.heartbeat(),false);
  h.dispatchEvent(new MessageEvent('message',{data:'pong'}));assert.equal(host.heartbeat(),true);
  const guest=new Peer('p123');let gc,err;
  guest.on('open',()=>{gc=guest.connect('123456')});guest.on('error',e=>err=e);
  await Promise.resolve();const g=FakeWS.sockets[1];g.start();assert.equal(g.sent[0].role,'guest');
  g.message({type:'ready'});assert.equal(gc.open,true);gc.send({type:'join',name:'A'});assert.equal(g.sent.at(-1).data.name,'A');
  g.message({type:'error',errorType:'peer-unavailable',message:'Oda yok'});assert.equal(err.type,'peer-unavailable');
  h.close();assert.equal(host.open,false);assert.equal(link.open,false);
  host.reconnect();const replacement=FakeWS.sockets.at(-1);
  replacement.start();assert.equal(replacement.sent[0].token,h.sent[0].token);
  replacement.message({type:'ready'});assert.equal(host.open,true);
  guest.destroy();host.destroy();assert.equal(host.open,false);
});

test('socket errors retire a guest once and disconnect guests on host failure',()=>{
  const h=harness(),host=h.socket('h'),a=h.socket('a'),b=h.socket('b');
  h.send(host,{type:'hello',role:'host',token});
  for(const guest of [a,b])h.send(guest,{type:'hello',role:'guest'});
  h.relay.webSocketError(a);
  assert.deepEqual(host.events.filter(e=>e.type==='leave'),[{type:'leave',id:'a'}]);
  h.relay.webSocketError(host);
  assert.equal(b.closed.code,1012);
});
test('a blocked WebSocket constructor surfaces a retryable host error',async()=>{
  const scope={window:{},WebSocket:class {static OPEN=1;static CONNECTING=0;constructor(){throw Error('offline')}},URL,location:{origin:'https://example.test'},queueMicrotask};
  vm.runInNewContext(readFileSync(new URL('../isim-sehir/public/room-relay-client.js',import.meta.url),'utf8'),scope);
  const host=new scope.window.RoomPeer('123456');
  let error;host.on('error',e=>error=e);
  await Promise.resolve();
  assert.equal(error.type,'network');assert.equal(host.open,false);assert.equal(host.disconnected,true);
});

test('network handover retires only the previous socket of this guest before joining',()=>{
  const h=harness(),host=h.socket('host'),a=h.socket('a'),b=h.socket('b'),next=h.socket('next');
  h.send(host,{type:'hello',role:'host',token});
  const hello={type:'hello',role:'guest',token:crypto.randomUUID()};
  h.send(a,hello);
  h.send(b,{...hello,token:crypto.randomUUID()});
  h.send(next,hello);
  assert.equal(a.closed.code,1000);
  assert.equal(b.readyState,1);
  const lastTwo=host.events.slice(-2);
  assert.equal(lastTwo[0].type,'leave');
  assert.equal(lastTwo[0].id,'a');
  assert.equal(lastTwo[1].type,'join');
  assert.equal(lastTwo[1].id,'next');
  assert.match(lastTwo[0].guestKey,/^gk_[0-9a-f]{32}$/);
  assert.equal(lastTwo[1].guestKey,lastTwo[0].guestKey);
  assert.equal(JSON.stringify(host.events).includes(hello.token),false);
  const count=host.events.length;
  h.relay.webSocketClose(a);
  h.send(a,{type:'data',data:{late:true}});
  assert.equal(host.events.length,count);
  assert.equal(next.readyState,1);
});

test('Package B v3: durable DO storage, alarm pending/orphan sweep (no loop), explicit closeRoom vs drop, and concurrent host race',async()=>{
  const nodeCrypto=await import('node:crypto');
  const {sha256Hex,deriveGuestKey,hashHostToken}=await import('../cloudflare/room-relay.js');
  for(const sample of ['','abc','salt:host:12345678-1234-1234-1234-123456789abc','İsim Şehir Türkçe 1234567890'.repeat(5)]){
    assert.equal(sha256Hex(sample),nodeCrypto.createHash('sha256').update(sample,'utf8').digest('hex'));
  }

  let clock=1_000_000;
  const backingStore=new Map();
  let scheduledAlarm=null;
  let alarmSetCount=0;
  function makePersistentDO(envOverrides={}){
    let sockets=[];
    const ctx={
      getWebSockets:()=>sockets,
      storage:{
        async get(k){return backingStore.has(k)?structuredClone(backingStore.get(k)):undefined;},
        async put(k,v){backingStore.set(k,structuredClone(v));},
        async delete(k){backingStore.delete(k);},
        async getAlarm(){return scheduledAlarm;},
        async setAlarm(ts){
          assert.ok(ts>clock,`setAlarm must NEVER schedule in the past (ts=${ts}, clock=${clock})`);
          scheduledAlarm=ts;
          alarmSetCount++;
        },
        async deleteAlarm(){scheduledAlarm=null;}
      }
    };
    const relay=new RoomRelay(ctx,{_now:()=>clock,HOST_RECONNECT_GRACE_MS:5000,ROOM_TTL_MS:60000,PENDING_HELLO_TIMEOUT_MS:2000,...envOverrides});
    const socket=(id,connectedAt=clock)=>{
      let metadata={role:'pending',id,connectedAt};
      const events=[];
      const ws={readyState:1,events,serializeAttachment(s){metadata=s},deserializeAttachment(){return metadata},
        send(raw){events.push(JSON.parse(raw))},close(code,reason){this.readyState=3;this.closed={code,reason};return relay.webSocketClose(this,code,reason)}};
      sockets.push(ws);return ws;
    };
    const send=(ws,m)=>relay.webSocketMessage(ws,JSON.stringify(m));
    return {relay,socket,send};
  }

  const hostTok=crypto.randomUUID();
  const attackerHostTok=crypto.randomUUID();
  const guestTok=crypto.randomUUID();
  const attackerGuestTok=crypto.randomUUID();

  // 1) Concurrent host admission race: exactly ONE wins ready, other deterministically rejected
  const dRace=makePersistentDO();
  const ha=dRace.socket('ha'), hb=dRace.socket('hb');
  await Promise.all([
    dRace.send(ha,{type:'hello',role:'host',token:hostTok}),
    dRace.send(hb,{type:'hello',role:'host',token:attackerHostTok})
  ]);
  assert.equal(ha.events[0].type,'ready');
  assert.equal(hb.events[0].errorType,'unavailable-id');
  assert.equal(hb.closed.code,1008);

  // Guest joins, then host drops (network drop -> keeps roomSession during grace)
  const g1=dRace.socket('g1');
  await dRace.send(g1,{type:'hello',role:'guest',token:guestTok});
  const keyBeforeEviction=ha.events.at(-1).guestKey;
  assert.match(keyBeforeEviction,/^gk_[0-9a-f]{32}$/);
  await ha.close(3001,'network drop');
  assert.equal(g1.closed.code,1012);

  // 2) Pending idle socket + orphaned guest cannot hold room alive or cause alarm loop after host grace expires!
  clock+=1000;
  const d2=makePersistentDO();
  const rogueHost=d2.socket('h-rogue');
  await d2.send(rogueHost,{type:'hello',role:'host',token:attackerHostTok});
  assert.equal(rogueHost.events[0].errorType,'unavailable-id');

  // Original host reconnects across DO eviction -> preserves roomSalt -> identical guestKey
  const h2=d2.socket('h2'), g2=d2.socket('g2'), gAtt=d2.socket('g-att');
  await d2.send(h2,{type:'hello',role:'host',token:hostTok});
  assert.equal(h2.events[0].type,'ready');
  await d2.send(g2,{type:'hello',role:'guest',token:guestTok});
  assert.equal(h2.events.at(-1).guestKey,keyBeforeEviction);
  await d2.send(gAtt,{type:'hello',role:'guest',token:attackerGuestTok});
  assert.notEqual(h2.events.at(-1).guestKey,keyBeforeEviction);

  // Guest sending closeRoom MUST be ignored!
  await d2.send(g2,{type:'closeRoom'});
  assert.equal(h2.readyState,1);
  assert.ok(backingStore.has('roomSession'));

  // Host drops abruptly, an idle pending socket sits connected -> advance past BOTH host grace and pending timeout
  await h2.close(3001,'network drop');
  const stalePending=d2.socket('idle-pending',clock);
  clock+=6000;
  const alarmCountBefore=alarmSetCount;
  await d2.relay.alarm();
  assert.equal(stalePending.closed.code,1008);
  assert.equal(stalePending.closed.reason,'Hello timeout');
  assert.equal(backingStore.has('roomSession'),false);
  assert.equal(scheduledAlarm,null,'No alarm should remain scheduled after cleanup (zero alarm loop)');
  assert.equal(alarmSetCount,alarmCountBefore,'alarm() must NOT reschedule past alarm');

  // 3) Explicit host closeRoom wipes roomSession immediately (no grace wait required)
  const d3=makePersistentDO();
  const h3=d3.socket('h3'), g3=d3.socket('g3');
  await d3.send(h3,{type:'hello',role:'host',token:hostTok});
  await d3.send(g3,{type:'hello',role:'guest',token:guestTok});
  assert.ok(backingStore.has('roomSession'));
  await d3.send(h3,{type:'closeRoom'});
  assert.equal(backingStore.has('roomSession'),false);
  assert.equal(scheduledAlarm,null);
  assert.equal(g3.closed.code,1000);
  assert.equal(h3.closed.code,1000);
  // New host can claim room immediately with brand-new roomSalt
  const d4=makePersistentDO();
  const h4=d4.socket('h4'), g4=d4.socket('g4');
  await d4.send(h4,{type:'hello',role:'host',token:attackerHostTok});
  assert.equal(h4.events[0].type,'ready');
  await d4.send(g4,{type:'hello',role:'guest',token:guestTok});
  assert.notEqual(h4.events.at(-1).guestKey,keyBeforeEviction);

  // Zero secret leakage across all events
  const dump=JSON.stringify([ha.events,hb.events,g1.events,rogueHost.events,h2.events,g2.events,gAtt.events,h3.events,g3.events,h4.events,g4.events]);
  for(const secret of [hostTok,attackerHostTok,guestTok,attackerGuestTok]){
    assert.equal(dump.includes(secret),false);
  }
  assert.equal(deriveGuestKey('s','bad'),null);
  assert.equal(hashHostToken('s','bad'),null);

  // 4) STRICT_GUEST_IDENTITY=1 rejects tokenless guest hello
  const dStrict=makePersistentDO({STRICT_GUEST_IDENTITY:'1'});
  const hs=dStrict.socket('hs'), legacyGuest=dStrict.socket('gl');
  await dStrict.send(hs,{type:'hello',role:'host',token:attackerHostTok});
  await dStrict.send(legacyGuest,{type:'hello',role:'guest'});
  assert.equal(legacyGuest.events[0].errorType,'network');
  assert.equal(legacyGuest.closed.code,1008);
});

test('Package B v3: room-relay-client persists per-room guestToken across same-tab reload, isolates rooms/tabs, clears on leave/expiry, and sends closeRoom',async()=>{
  const clientCode=readFileSync(new URL('../isim-sehir/public/room-relay-client.js',import.meta.url),'utf8');
  function makeTabContext(storageMap){
    class FakeWS extends EventTarget {
      static OPEN=1;static CONNECTING=0;static sockets=[];
      constructor(url){super();this.url=url;this.readyState=0;this.sent=[];this.closed=null;FakeWS.sockets.push(this)}
      send(raw){this.sent.push(raw==='ping'?raw:JSON.parse(raw))}
      start(){this.readyState=1;this.dispatchEvent(new Event('open'))}
      message(value){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}))}
      close(code,reason){this.readyState=3;this.closed={code,reason};this.dispatchEvent(new Event('close'))}
    }
    const sessionStorage={
      get length(){return storageMap.size;},
      key(i){return Array.from(storageMap.keys())[i]??null;},
      getItem:k=>storageMap.has(k)?storageMap.get(k):null,
      setItem:(k,v)=>storageMap.set(k,String(v)),
      removeItem:k=>storageMap.delete(k)
    };
    const scope={window:{},WebSocket:FakeWS,URL,location:{origin:'https://example.test'},crypto,sessionStorage,queueMicrotask};
    vm.runInNewContext(clientCode,scope);
    return {Peer:scope.window.RoomPeer,FakeWS,sessionStorage};
  }

  // Tab 1 initial connect to room 123456
  const tab1Storage=new Map();
  const load1=makeTabContext(tab1Storage);
  const g1=new load1.Peer('p1');
  let link1; g1.on('open',()=>{link1=g1.connect('123456')});
  await Promise.resolve();
  load1.FakeWS.sockets[0].start();
  const tok1=load1.FakeWS.sockets[0].sent[0].token;
  assert.match(tok1,/^[0-9a-f-]{36}$/i);
  assert.equal(tab1Storage.has('isim-sehir-relay-guest:123456'),true);
  // Different room 654321 in same tab gets a strictly different guest token!
  const gOtherRoom=new load1.Peer('p2');
  gOtherRoom.on('open',()=>gOtherRoom.connect('654321'));
  await Promise.resolve();
  load1.FakeWS.sockets[1].start();
  const tokOtherRoom=load1.FakeWS.sockets[1].sent[0].token;
  assert.notEqual(tokOtherRoom,tok1);

  // Simulate SAME-TAB PAGE RELOAD (brand new VM context sharing tab1Storage) -> EXACT SAME guestToken!
  const load2=makeTabContext(tab1Storage);
  const gReload=new load2.Peer('p1-re');
  gReload.on('open',()=>gReload.connect('123456'));
  await Promise.resolve();
  load2.FakeWS.sockets[0].start();
  assert.equal(load2.FakeWS.sockets[0].sent[0].token,tok1,'Same-tab reload MUST preserve room guestToken');

  // Independent Tab 2 (separate sessionStorage) gets a strictly different token!
  const tab2Storage=new Map();
  const tab2=makeTabContext(tab2Storage);
  const gTab2=new tab2.Peer('p-tab2');
  gTab2.on('open',()=>gTab2.connect('123456'));
  await Promise.resolve();
  tab2.FakeWS.sockets[0].start();
  assert.notEqual(tab2.FakeWS.sockets[0].sent[0].token,tok1);

  // Expiry: expired entry is discarded and replaced with a fresh token
  tab1Storage.set('isim-sehir-relay-guest:123456',JSON.stringify({token:tok1,createdAt:1,expiresAt:Date.now()-1000}));
  const loadExpired=makeTabContext(tab1Storage);
  const gExp=new loadExpired.Peer('p-exp');
  gExp.on('open',()=>gExp.connect('123456'));
  await Promise.resolve();
  loadExpired.FakeWS.sockets[0].start();
  assert.notEqual(loadExpired.FakeWS.sockets[0].sent[0].token,tok1);

  // Explicit leave cleanup wipes all guest tokens from sessionStorage
  loadExpired.Peer.clearGuestToken();
  assert.equal(tab1Storage.has('isim-sehir-relay-guest:123456'),false);
  assert.equal(tab1Storage.has('isim-sehir-relay-guest:654321'),false);

  // Host closeRoom() sends explicit {type:'closeRoom'}, closes with 1000 'Room closed', and clears host token
  const hostStorage=new Map();
  const hostCtx=makeTabContext(hostStorage);
  const host=new hostCtx.Peer('123456');
  const links=[]; host.on('connection',l=>links.push(l));
  await Promise.resolve();
  const hws=hostCtx.FakeWS.sockets[0]; hws.start(); hws.message({type:'ready'});
  assert.equal(hostStorage.has('isim-sehir-relay-host:123456'),true);
  hws.message({type:'join',id:'p1',guestKey:'gk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'});
  assert.equal(links[0].guestKey,'gk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  host.closeRoom();
  assert.deepEqual(hws.sent.at(-1),{type:'closeRoom'});
  assert.deepEqual(hws.closed,{code:1000,reason:'Room closed'});
  assert.equal(hostStorage.has('isim-sehir-relay-host:123456'),false);

  // Verify legacy.html wires closeRoom, clearGuestToken, guestKey admission, and beforeunload guest persist
  const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
  assert.equal(html.includes('peer?.closeRoom?.()'),true);
  assert.equal(html.includes('clearGuestToken'),true);
  assert.equal(html.includes('touchGuestToken'),true);
  assert.equal(html.includes('p.guestKey===incomingKey'),true);
  assert.equal(html.includes('!byName.guestKey'),true);
});

test('Package B v4: sliding guestToken TTL survives >31 min active match, expires when idle, and Web Locks prevent duplicate-tab takeover',async()=>{
  const clientCode=readFileSync(new URL('../isim-sehir/public/room-relay-client.js',import.meta.url),'utf8');
  let now=1_700_000_000_000;
  const heldLocks=new Map();
  const seenLockNames=[];
  const sharedLocks={
    request(name,opts,cb){
      seenLockNames.push(name);
      if(opts?.ifAvailable&&heldLocks.has(name)){
        return Promise.resolve(cb(null));
      }
      heldLocks.set(name,true);
      return Promise.resolve(cb({name})).finally(()=>{heldLocks.delete(name);});
    }
  };
  function makeTab(storageMap){
    class FakeWS extends EventTarget {
      static OPEN=1;static CONNECTING=0;static sockets=[];
      constructor(url){super();this.url=url;this.readyState=0;this.sent=[];this.closed=null;FakeWS.sockets.push(this)}
      send(raw){this.sent.push(raw==='ping'?raw:JSON.parse(raw))}
      start(){this.readyState=1;this.dispatchEvent(new Event('open'))}
      message(value){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}))}
      close(code,reason){this.readyState=3;this.closed={code,reason};this.dispatchEvent(new Event('close'))}
    }
    const win=new EventTarget();
    const sessionStorage={
      get length(){return storageMap.size;},
      key(i){return Array.from(storageMap.keys())[i]??null;},
      getItem:k=>storageMap.has(k)?storageMap.get(k):null,
      setItem:(k,v)=>storageMap.set(k,String(v)),
      removeItem:k=>storageMap.delete(k)
    };
    const FakeDate=class extends Date { static now(){return now;} };
    const scope={
      window:win,navigator:{locks:sharedLocks},WebSocket:FakeWS,URL,Date:FakeDate,
      location:{origin:'https://example.test'},crypto,sessionStorage,queueMicrotask
    };
    vm.runInNewContext(clientCode,scope);
    return {Peer:scope.window.RoomPeer,FakeWS,win,sessionStorage};
  }
  const flush=()=>new Promise(r=>setTimeout(r,5));

  // 1) Tab A joins room 123456 at t=0 and acquires active-tab Web Lock (without raw token in lock name)
  const tabAStorage=new Map();
  const tabA=makeTab(tabAStorage);
  const peerA=new tabA.Peer('guest-a');
  let linkA; peerA.on('open',()=>{linkA=peerA.connect('123456')});
  await flush();
  tabA.FakeWS.sockets[0].start();
  await flush();
  const tokA=tabA.FakeWS.sockets[0].sent[0].token;
  assert.match(tokA,/^[0-9a-f-]{36}$/i);
  assert.equal(seenLockNames.some(n=>n.includes(tokA)),false,'Web Lock name must NOT expose raw guestToken');
  tabA.FakeWS.sockets[0].message({type:'ready'});

  // 2) Same-tab network reconnect in Tab A keeps exact tokA with zero lock collision
  const peerARe=new tabA.Peer('guest-a-2');
  peerARe.on('open',()=>peerARe.connect('123456'));
  await flush();
  tabA.FakeWS.sockets[1].start();
  await flush();
  assert.equal(tabA.FakeWS.sockets[1].sent[0].token,tokA);

  // 3) Cloned sessionStorage in Duplicate Tab B while Tab A is STILL LIVE -> Tab B rotates token!
  const clonedStorage=new Map(tabAStorage);
  const tabB=makeTab(clonedStorage);
  const peerB=new tabB.Peer('guest-b-dup');
  let cloneEvents=0; peerB.on('cloneDetected',()=>{cloneEvents++});
  peerB.on('open',()=>peerB.connect('123456'));
  await flush();
  tabB.FakeWS.sockets[0].start();
  await flush();
  const tokB=tabB.FakeWS.sockets[0].sent[0].token;
  assert.equal(cloneEvents,1,'Duplicate tab MUST detect active-tab lock collision');
  assert.notEqual(tokB,tokA,'Duplicate tab MUST rotate to an isolated token instead of hijacking Tab A');
  tabB.win.dispatchEvent(new Event('pagehide'));
  await flush();

  // 4) Sliding TTL across a 31+ minute AND 55-minute active match!
  now+=20*60*1000; // t = +20 min
  tabA.FakeWS.sockets[0].message({type:'data',data:{type:'ping'}});
  now+=15*60*1000; // t = +35 min (past initial 30-min creation window!)
  tabA.Peer.touchGuestToken('123456');
  // Simulate same-tab reload of Tab A at t = +35 min: pagehide releases Web Lock, new document loads with tabAStorage
  tabA.win.dispatchEvent(new Event('pagehide'));
  await flush();
  const tabAReload1=makeTab(tabAStorage);
  const peerReload1=new tabAReload1.Peer('guest-a-re35');
  peerReload1.on('open',()=>peerReload1.connect('123456'));
  await flush();
  tabAReload1.FakeWS.sockets[0].start();
  await flush();
  assert.equal(tabAReload1.FakeWS.sockets[0].sent[0].token,tokA,'Active match >31 min MUST preserve guestToken across reload');

  // Continue active match to t = +55 min -> reload STILL preserves tokA
  now+=20*60*1000; // t = +55 min
  tabAReload1.win.dispatchEvent(new Event('pagehide'));
  await flush();
  const tabAReload2=makeTab(tabAStorage);
  const peerReload2=new tabAReload2.Peer('guest-a-re55');
  peerReload2.on('open',()=>peerReload2.connect('123456'));
  await flush();
  tabAReload2.FakeWS.sockets[0].start();
  await flush();
  assert.equal(tabAReload2.FakeWS.sockets[0].sent[0].token,tokA,'Active match at 55 min MUST still preserve guestToken');
  tabAReload2.win.dispatchEvent(new Event('pagehide'));
  await flush();

  // 5) Truly IDLE/abandoned tab for 35 minutes with NO activity expires and mints a fresh token
  now+=35*60*1000; // t = +90 min (35 min idle since last activity at +55 min)
  const tabIdle=makeTab(tabAStorage);
  const peerIdle=new tabIdle.Peer('guest-idle');
  peerIdle.on('open',()=>peerIdle.connect('123456'));
  await flush();
  tabIdle.FakeWS.sockets[0].start();
  await flush();
  assert.notEqual(tabIdle.FakeWS.sockets[0].sent[0].token,tokA,'Abandoned tab idle >30 min MUST expire and rotate token');
  tabIdle.Peer.clearGuestToken();
  await flush();
  assert.equal(heldLocks.size,0,'All Web Locks must be cleanly released');
});
