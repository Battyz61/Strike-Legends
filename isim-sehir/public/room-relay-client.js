// Peer-like surface for existing game logic. No gameplay or visual changes.
(function(){
  // Stable across network changes, unique to this page. Never sent to other players.
  let guestToken;
  class Events {
    constructor(){this.listeners=new Map()}
    on(name,fn){let list=this.listeners.get(name);if(!list)this.listeners.set(name,list=[]);list.push(fn);return this}
    emit(name,arg){for(const fn of this.listeners.get(name)||[])fn(arg)}
  }
  class Link extends Events {
    constructor(peer,send,close){super();this.peer=peer;this.open=false;this.destroyed=false;this._send=send;this._close=close}
    send(data){if(!this.open)throw new Error('Connection closed');this._send(data)}
    ready(){if(!this.destroyed&&!this.open){this.open=true;this.emit('open')}}
    lost(){if(this.destroyed)return;this.open=false;this.destroyed=true;this.emit('close')}
    close(){if(this.destroyed)return;this._close();this.lost()}
  }
  class RoomPeer extends Events {
    constructor(id){
      super();this.id=String(id);this.open=false;this.destroyed=false;this.disconnected=false;this.links=new Map();this.socket=null;this.lastSeen=Date.now();
      this.isHost=/^\d{6}$/.test(this.id);
      if(this.isHost) queueMicrotask(()=>{if(!this.destroyed)this._hostSocket()});
      else queueMicrotask(()=>{if(!this.destroyed){this.open=true;this.emit('open',this.id)}});
    }
    _url(room){const url=new URL('/api/room-relay/'+room,location.origin);url.protocol=url.protocol==='https:'?'wss:':'ws:';return url}
    _send(socket,msg){if(socket?.readyState!==WebSocket.OPEN)throw new Error('Socket closed');socket.send(JSON.stringify(msg))}
    _token(){
      const key='isim-sehir-relay-host:'+this.id;
      try{let token=sessionStorage.getItem(key);if(!token){token=crypto.randomUUID();sessionStorage.setItem(key,token)}return token}
      catch{ return this.token ||= crypto.randomUUID() }
    }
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
          this.links.set(m.id,link);this.emit('connection',link);link.ready();
        }else if(m.type==='data')this.links.get(m.id)?.emit('data',m.data);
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
      const ws=this.socket=new WebSocket(this._url(room));this.lastSeen=Date.now();
      const link=new Link(String(room),data=>this._send(ws,{type:'data',data}),()=>ws.close(1000,'Guest left'));
      this.links.set(String(room),link);
      ws.addEventListener('open',()=>{if(!this.destroyed)this._send(ws,{type:'hello',role:'guest',token:guestToken ||= crypto.randomUUID()})});
      ws.addEventListener('message',e=>{
        if(this.destroyed||this.socket!==ws)return;
        this.lastSeen=Date.now();if(e.data==="pong")return;
        let m;try{m=JSON.parse(e.data)}catch{return}
        if(m.type==='ready')link.ready();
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
      try{this.socket.send('ping');return true}catch{return false}
    }
    reconnect(){if(this.isHost)this._hostSocket()}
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
