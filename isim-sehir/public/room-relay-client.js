// Peer-like surface for existing game logic. No gameplay or visual changes.
(function(){
  const HOST_PREFIX='isim-sehir-relay-host:';
  const GUEST_PREFIX='isim-sehir-relay-guest:';
  const LOCK_PREFIX='isim-sehir-relay-guest-owner:';
  // Sliding inactivity TTL: refreshed continuously during active play/reconnects,
  // so long active matches (>30 min) keep their identity while abandoned tabs expire.
  const GUEST_IDLE_TTL_MS=30*60*1000;
  const GUEST_TOUCH_THROTTLE_MS=15*1000;
  const UUID_RE=/^[0-9a-f-]{36}$/i;
  // In-memory per-room fallback & tab-local ownership table (never cloned to duplicate tabs).
  const memoryGuestTokens=new Map();
  const ownedGuestLocks=new Map();

  function fingerprintToken(room, token){
    const input=String(room)+'|'+String(token);
    let h1=0x811c9dc5, h2=0x9e3779b9;
    for(let i=0;i<input.length;i++){
      const c=input.charCodeAt(i);
      h1=Math.imul(h1^c,0x01000193)>>>0;
      h2=Math.imul(h2^((c<<3)^i),0x85ebca6b)>>>0;
    }
    return h1.toString(16).padStart(8,'0')+h2.toString(16).padStart(8,'0');
  }

  function releaseGuestLock(roomKey){
    const entry=ownedGuestLocks.get(roomKey);
    if(!entry)return;
    ownedGuestLocks.delete(roomKey);
    try{entry.release()}catch{}
  }

  function releaseAllGuestLocks(){
    for(const roomKey of Array.from(ownedGuestLocks.keys()))releaseGuestLock(roomKey);
  }

  if(typeof window!=='undefined'&&typeof window.addEventListener==='function'){
    window.addEventListener('pagehide',releaseAllGuestLocks);
    window.addEventListener('unload',releaseAllGuestLocks);
  }

  function clearStoragePrefix(prefix, room){
    try{
      if(room){
        sessionStorage.removeItem(prefix+String(room));
        return;
      }
      if(typeof sessionStorage.length==='number'&&typeof sessionStorage.key==='function'){
        const toRemove=[];
        for(let i=0;i<sessionStorage.length;i++){
          const k=sessionStorage.key(i);
          if(typeof k==='string'&&k.startsWith(prefix))toRemove.push(k);
        }
        for(const k of toRemove)sessionStorage.removeItem(k);
      }
    }catch{}
  }

  function writeGuestTokenRecord(roomKey, token, createdAt, now){
    const ts=Number.isFinite(now)?now:Date.now();
    const created=Number.isFinite(createdAt)&&createdAt>0?createdAt:ts;
    memoryGuestTokens.set(roomKey,token);
    try{
      sessionStorage.setItem(
        GUEST_PREFIX+roomKey,
        JSON.stringify({token,createdAt:created,lastActiveAt:ts,expiresAt:ts+GUEST_IDLE_TTL_MS})
      );
    }catch{}
  }

  function touchGuestToken(room, now=Date.now()){
    if(room==null||room==='')return false;
    const roomKey=String(room);
    const storageKey=GUEST_PREFIX+roomKey;
    try{
      const raw=sessionStorage.getItem(storageKey);
      if(raw){
        const parsed=JSON.parse(raw);
        if(parsed&&typeof parsed.token==='string'&&UUID_RE.test(parsed.token)){
          const ownedByThisTab=ownedGuestLocks.get(roomKey)?.token===parsed.token;
          if(Number(parsed.expiresAt)>now||ownedByThisTab){
            writeGuestTokenRecord(roomKey,parsed.token,Number(parsed.createdAt)||now,now);
            return true;
          }
        }
      }else if(ownedGuestLocks.has(roomKey)){
        const owned=ownedGuestLocks.get(roomKey);
        if(owned?.token&&UUID_RE.test(owned.token)){
          writeGuestTokenRecord(roomKey,owned.token,now,now);
          return true;
        }
      }
    }catch{}
    return false;
  }

  function readOrCreateGuestToken(room){
    const roomKey=String(room);
    const storageKey=GUEST_PREFIX+roomKey;
    const now=Date.now();
    try{
      const raw=sessionStorage.getItem(storageKey);
      if(raw){
        const parsed=JSON.parse(raw);
        if(parsed&&typeof parsed.token==='string'&&UUID_RE.test(parsed.token)){
          const ownedByThisTab=ownedGuestLocks.get(roomKey)?.token===parsed.token;
          if(Number(parsed.expiresAt)>now||ownedByThisTab){
            // Slide inactivity window on valid reload/reconnect.
            writeGuestTokenRecord(roomKey,parsed.token,Number(parsed.createdAt)||now,now);
            return {token:parsed.token,createdAt:Number(parsed.createdAt)||now,isNew:false};
          }
        }
        sessionStorage.removeItem(storageKey);
      }
      const fresh=crypto.randomUUID();
      writeGuestTokenRecord(roomKey,fresh,now,now);
      return {token:fresh,createdAt:now,isNew:true};
    }catch{
      let tok=memoryGuestTokens.get(roomKey);
      if(!tok){tok=crypto.randomUUID();memoryGuestTokens.set(roomKey,tok);}
      return {token:tok,createdAt:now,isNew:false};
    }
  }

  function acquireWebLock(roomKey, token, onAcquired, onBusy){
    const lockName=LOCK_PREFIX+roomKey+':'+fingerprintToken(roomKey,token);
    try{
      navigator.locks.request(lockName,{ifAvailable:true},lock=>{
        if(!lock){
          onBusy();
          return;
        }
        let releaseFn=()=>{};
        const hold=new Promise(resolve=>{releaseFn=resolve});
        ownedGuestLocks.set(roomKey,{token,lockName,release:releaseFn});
        onAcquired();
        return hold;
      }).catch(()=>{
        ownedGuestLocks.set(roomKey,{token,lockName,release:()=>{}});
        onAcquired();
      });
    }catch{
      ownedGuestLocks.set(roomKey,{token,lockName,release:()=>{}});
      onAcquired();
    }
  }

  function resolveGuestTokenForTab(roomKey, onReady){
    const rec=readOrCreateGuestToken(roomKey);
    const existing=ownedGuestLocks.get(roomKey);
    if(existing&&existing.token===rec.token){
      onReady({token:rec.token,rotatedFromClone:false});
      return;
    }
    if(existing&&existing.token!==rec.token){
      releaseGuestLock(roomKey);
    }
    const hasLocks=typeof navigator!=='undefined'&&navigator&&navigator.locks&&typeof navigator.locks.request==='function';
    if(!hasLocks){
      ownedGuestLocks.set(roomKey,{token:rec.token,lockName:null,release:()=>{}});
      onReady({token:rec.token,rotatedFromClone:false});
      return;
    }
    acquireWebLock(
      roomKey,
      rec.token,
      ()=>onReady({token:rec.token,rotatedFromClone:false}),
      ()=>{
        // Another live tab currently holds ownership of this room's token (cloned sessionStorage).
        // Rotate to a fresh isolated token so the active tab is never kicked or hijacked.
        const now=Date.now();
        const fresh=crypto.randomUUID();
        writeGuestTokenRecord(roomKey,fresh,now,now);
        acquireWebLock(
          roomKey,
          fresh,
          ()=>onReady({token:fresh,rotatedFromClone:true}),
          ()=>onReady({token:fresh,rotatedFromClone:true})
        );
      }
    );
  }

  class Events {
    constructor(){this.listeners=new Map()}
    on(name,fn){let list=this.listeners.get(name);if(!list)this.listeners.set(name,list=[]);list.push(fn);return this}
    emit(name,arg){for(const fn of this.listeners.get(name)||[])fn(arg)}
  }
  class Link extends Events {
    constructor(peer,send,close){super();this.peer=peer;this.open=false;this.destroyed=false;this.guestKey=null;this._send=send;this._close=close}
    send(data){if(!this.open)throw new Error('Connection closed');this._send(data)}
    ready(){if(!this.destroyed&&!this.open){this.open=true;this.emit('open')}}
    lost(){if(this.destroyed)return;this.open=false;this.destroyed=true;this.emit('close')}
    close(){if(this.destroyed)return;this._close();this.lost()}
  }
  class RoomPeer extends Events {
    static touchGuestToken(room, now){
      return touchGuestToken(room, now);
    }
    static clearGuestToken(room){
      if(room!=null&&room!==''){
        const rk=String(room);
        releaseGuestLock(rk);
        memoryGuestTokens.delete(rk);
        clearStoragePrefix(GUEST_PREFIX,rk);
      }else{
        releaseAllGuestLocks();
        memoryGuestTokens.clear();
        clearStoragePrefix(GUEST_PREFIX,null);
      }
    }
    static clearHostToken(room){
      clearStoragePrefix(HOST_PREFIX,room!=null&&room!==''?room:null);
    }
    constructor(id){
      super();this.id=String(id);this.open=false;this.destroyed=false;this.disconnected=false;this.links=new Map();this.socket=null;this.lastSeen=Date.now();
      this._guestRoom=null;this._lastGuestTouch=0;
      this.isHost=/^\d{6}$/.test(this.id);
      if(this.isHost) queueMicrotask(()=>{if(!this.destroyed)this._hostSocket()});
      else queueMicrotask(()=>{if(!this.destroyed){this.open=true;this.emit('open',this.id)}});
    }
    _url(room){const url=new URL('/api/room-relay/'+room,location.origin);url.protocol=url.protocol==='https:'?'wss:':'ws:';return url}
    _send(socket,msg){if(socket?.readyState!==WebSocket.OPEN)throw new Error('Socket closed');socket.send(JSON.stringify(msg))}
    _maybeTouchGuest(force=false){
      if(this.isHost||!this._guestRoom)return;
      const now=Date.now();
      if(force||now-this._lastGuestTouch>=GUEST_TOUCH_THROTTLE_MS){
        this._lastGuestTouch=now;
        touchGuestToken(this._guestRoom,now);
      }
    }
    _token(){
      const key=HOST_PREFIX+this.id;
      try{let token=sessionStorage.getItem(key);if(!token){token=crypto.randomUUID();sessionStorage.setItem(key,token)}return token}
      catch{ return this.token ||= crypto.randomUUID() }
    }
    touchGuestToken(room){ return RoomPeer.touchGuestToken(room ?? this._guestRoom); }
    clearGuestToken(room){ RoomPeer.clearGuestToken(room); }
    clearHostToken(room){ RoomPeer.clearHostToken(room ?? (this.isHost ? this.id : null)); }
    _hostSocket(){
      if(this.destroyed||this.socket?.readyState===WebSocket.OPEN||this.socket?.readyState===WebSocket.CONNECTING)return;
      let ws;
      try { ws=this.socket=new WebSocket(this._url(this.id)) }
      catch { this.disconnected=true;this.emit('error',{type:'network',message:'WebSocket bağlantısı kurulamadı'});return }
      this.lastSeen=Date.now();
      this.disconnected=false;
      ws.addEventListener('open',()=>{if(this.socket!==ws||this.destroyed)return;
        try{this._send(ws,{type:'hello',role:'host',token:this._token()})}
        catch{this.emit('error',{type:'network',message:'Oda başlatılamadı'});ws.close()}});
      ws.addEventListener('message',e=>{
        if(this.destroyed||this.socket!==ws)return;
        this.lastSeen=Date.now();if(e.data==="pong")return;
        let m;try{m=JSON.parse(e.data)}catch{return}
        if(m.type==='ready'){this.open=true;this.disconnected=false;this.emit('open',this.id)}
        else if(m.type==='error')this.emit('error',{type:m.errorType,message:m.message});
        else if(m.type==='join'){
          let link=this.links.get(m.id);if(link?.open)return;
          link=new Link(m.id,data=>this._send(ws,{type:'data',id:m.id,data}),()=>{try{this._send(ws,{type:'close',id:m.id})}catch{}});
          link.guestKey=typeof m.guestKey==='string'&&m.guestKey?m.guestKey:null;
          this.links.set(m.id,link);this.emit('connection',link);link.ready();
        }else if(m.type==='data'){
          const link=this.links.get(m.id);
          if(link){
            if(typeof m.guestKey==='string'&&m.guestKey)link.guestKey=m.guestKey;
            link.emit('data',m.data);
          }
        }
        else if(m.type==='leave'){this.links.get(m.id)?.lost();this.links.delete(m.id)}
      });
      ws.addEventListener('error',()=>{if(!this.destroyed&&this.socket===ws)this.emit('error',{type:'network',message:'WebSocket bağlantısı kurulamadı'})});
      ws.addEventListener('close',()=>{
        if(this.socket!==ws||this.destroyed)return;
        this.socket=null;this.open=false;this.disconnected=true;
        for(const link of this.links.values())link.lost();
        this.links.clear();this.emit('disconnected')
      });
    }
    connect(room){
      if(this.destroyed||this.isHost||!/^\d{6}$/.test(String(room)))return null;
      const roomCode=String(room);
      this._guestRoom=roomCode;
      const ws=this.socket=new WebSocket(this._url(roomCode));this.lastSeen=Date.now();
      const link=new Link(roomCode,data=>{this._maybeTouchGuest();this._send(ws,{type:'data',data})},()=>ws.close(1000,'Guest left'));
      this.links.set(roomCode,link);
      ws.addEventListener('open',()=>{
        if(this.destroyed||this.socket!==ws)return;
        resolveGuestTokenForTab(roomCode,({token,rotatedFromClone})=>{
          if(this.destroyed||this.socket!==ws||ws.readyState!==WebSocket.OPEN)return;
          if(rotatedFromClone)this.emit('cloneDetected',{room:roomCode});
          this._lastGuestTouch=Date.now();
          this._send(ws,{type:'hello',role:'guest',token});
        });
      });
      ws.addEventListener('message',e=>{
        if(this.destroyed||this.socket!==ws)return;
        this.lastSeen=Date.now();
        this._maybeTouchGuest();
        if(e.data==="pong")return;
        let m;try{m=JSON.parse(e.data)}catch{return}
        if(m.type==='ready'){this._maybeTouchGuest(true);link.ready();}
        else if(m.type==='data'&&link.open)link.emit('data',m.data);
        else if(m.type==='error')this.emit('error',{type:m.errorType,message:m.message});
      });
      ws.addEventListener('error',()=>{
        if(this.destroyed)return;
        if(!link.open)this.emit('error',{type:'network',message:'WebSocket bağlantısı kurulamadı'});
        link.emit('error',new Error('WebSocket connection error'))
      });
      ws.addEventListener('close',()=>{if(!this.destroyed)link.lost()});
      return link;
    }
    heartbeat(){
      if(this.destroyed||!this.socket)return true;
      if(this.socket.readyState===WebSocket.CONNECTING)return Date.now()-this.lastSeen<15000;
      if(this.socket.readyState!==WebSocket.OPEN||Date.now()-this.lastSeen>(this.isHost?25000:10000))return false;
      this._maybeTouchGuest();
      try{this.socket.send('ping');return true}catch{return false}
    }
    reconnect(){if(this.isHost)this._hostSocket()}
    closeRoom(){
      if(this.destroyed)return;
      const ws=this.socket;
      this.destroyed=true;
      for(const l of this.links.values())l.lost();
      this.links.clear();
      if(this.isHost){
        try{if(ws?.readyState===WebSocket.OPEN)this._send(ws,{type:'closeRoom'})}catch{}
        try{ws?.close(1000,'Room closed')}catch{}
        RoomPeer.clearHostToken(this.id);
      }else{
        try{ws?.close(1000,'Guest left')}catch{}
      }
      this.socket=null;this.open=false;this.disconnected=true;
    }
    destroy(){
      if(this.destroyed)return;
      this.destroyed=true;
      for(const l of this.links.values())l.lost();
      this.links.clear();
      try{this.socket?.close(1000,'Peer destroyed')}catch{}
      this.socket=null;this.open=false;this.disconnected=true;
    }
  }
  window.RoomPeer=RoomPeer;
})();
