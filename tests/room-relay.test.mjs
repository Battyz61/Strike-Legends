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
  assert.deepEqual(host.events.slice(-2),[{type:'leave',id:'a'},{type:'join',id:'next'}]);
  assert.equal(JSON.stringify(host.events).includes(hello.token),false);
  const count=host.events.length;
  h.relay.webSocketClose(a);
  h.send(a,{type:'data',data:{late:true}});
  assert.equal(host.events.length,count);
  assert.equal(next.readyState,1);
});
