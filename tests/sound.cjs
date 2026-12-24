const assert = require("node:assert/strict"),
  vm = require("node:vm"),
  fs = require("node:fs");
const source = fs.readFileSync(
  require("node:path").join(
    __dirname,
    "../isim-sehir/public/isim-sehir-sesler.js",
  ),
  "utf8",
);
const handlers = {},
  store = {},
  nodes = [],
  gains = [];
let instances = 0,
  resumes = 0;
class Node {
  constructor() {
    this.frequency = this.gain = {
      value: 0,
      setValueAtTime(v) {
        this.value = v;
      },
      exponentialRampToValueAtTime() {},
    };
    this.Q = {};
  }
  connect() {}
  disconnect() {
    this.disconnected = true;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}
let context;
class AC {
  constructor() {
    context = this;
    instances++;
    this.state = "suspended";
    this.currentTime = 0;
    this.sampleRate = 44100;
    this.destination = {};
  }
  resume() {
    resumes++;
    this.state = "running";
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
  createGain() {
    const n = new Node();
    gains.push(n);
    return n;
  }
  createOscillator() {
    const n = new Node();
    nodes.push(n);
    return n;
  }
  createBufferSource() {
    const n = new Node();
    nodes.push(n);
    return n;
  }
  createBiquadFilter() {
    return new Node();
  }
  createBuffer(_, len) {
    return {
      getChannelData() {
        return new Float32Array(len);
      },
    };
  }
}
let now = 100;
const window = {
    navigator: { userAgent: "Mozilla/5.0 (iPhone)", audioSession: { type: "auto" } },
    webkitAudioContext: AC,
    addEventListener() {},
  },
  document = {
    visibilityState: "visible",
    addEventListener(n, fn) {
      (handlers[n] ??= []).push(fn);
    },
    querySelectorAll() {
      return [];
    },
  };
vm.runInNewContext(source, {
  window,
  document,
  localStorage: { getItem: (k) => store[k], setItem: (k, v) => (store[k] = v) },
  performance: { now: () => now },
  Promise,
  Math,
  Set,
  Object,
});
const s = window.SESLER;
const names = [
    "dokun",
    "cark",
    "harf",
    "gonder",
    "saat",
    "dur",
    "puan",
    "hata",
    "katil",
  ],
  counts = [1, 1, 2, 1, 1, 6, 6, 2, 2];
for (const n of names) s[n]();
assert.equal(instances, 0);
assert.equal(nodes.length, 0);
handlers.touchend[0]({ isTrusted: true });
assert.equal(instances, 1);
assert.equal(resumes, 1);
assert.equal(nodes.length, 1);
const prime = nodes.shift();
assert.ok(prime.started);
prime.onended();
assert.ok(prime.disconnected);
names.forEach((name, i) => {
  const before = nodes.length;
  s[name]();
  assert.equal(nodes.length - before, counts[i], name);
});
s.setMuted(true);
assert.equal(gains[0].gain.value, 0);
assert.ok(nodes.every((n) => n.disconnected && n.stopped));
assert.equal(store.isimSehirMuted, "true");
const count = nodes.length;
for (const n of names) s[n]();
assert.equal(nodes.length, count);
s.setMuted(false);
assert.equal(gains[0].gain.value, 0.65);
assert.equal(store.isimSehirMuted, "false");
s.puan();
assert.equal(nodes.length, count + 6);
now += 100;
s.cark();
s.cark();
assert.equal(nodes.length, count + 7);
console.log(
  "PASS all 9 sound generators, iOS webkit fallback, trusted first touch, master gain zero, scheduled sources stopped/disconnected, muted silence, unmute, wheel throttle",
);

context.state = "interrupted";
handlers.visibilitychange[0]();
assert.equal(context.state, "running");
assert.equal(instances, 1);
assert.equal(resumes, 2);
console.log("PASS simulated iOS audio interruption and resume");

const toggle = {
  isTrusted: true,
  target: {
    closest: () => ({ hasAttribute: (key) => key === "data-sound-toggle" }),
  },
};
const click = () => handlers.click.forEach((fn) => fn(toggle));
click();
assert.equal(s.isMuted(), true);
const before = nodes.length;
click();
assert.equal(window.navigator.audioSession.type, "playback");
assert.equal(nodes.length, before + 1);
click();
assert.equal(window.navigator.audioSession.type, "auto");
assert.equal(gains[0].gain.value, 0);
console.log(
  "PASS explicit sound enable plays existing tap and mute releases playback",
);

// Safari can look "running" after a background/foreground transition but be silent.
s.setMuted(false);
const old = context;
document.visibilityState = "hidden";
handlers.visibilitychange[0]();
document.visibilityState = "visible";
handlers.visibilitychange[0]();
assert.equal(instances, 1);
assert.equal(old.state, "running");
handlers.pointerdown[0]({ isTrusted: true, pointerType: "touch" });
assert.equal(instances, 1, "touch pointerdown must not consume the rearm");
handlers.touchend[0]({ isTrusted: false });
assert.equal(instances, 1, "synthetic events must not recreate a context");
handlers.touchend[0]({ isTrusted: true });
assert.equal(instances, 2);
assert.equal(old.state, "closed");
assert.equal(context.state, "running");
assert.equal(gains.at(-1).gain.value, 0.65);
handlers.pointerup[0]({ isTrusted: true });
assert.equal(instances, 2, "one rebuild for the entire touch sequence");
const afterRearm = nodes.length;
s.dokun();
assert.equal(nodes.length, afterRearm + 1);
s.setMuted(true);
document.visibilityState = "hidden";
handlers.visibilitychange[0]();
document.visibilityState = "visible";
handlers.visibilitychange[0]();
handlers.touchend[0]({ isTrusted: true });
assert.equal(instances, 2, "keep muted on foreground");
s.setMuted(false);
handlers.touchend[0]({ isTrusted: true });
assert.equal(instances, 3, "rebuild only when the player unmutes and gestures");
console.log("PASS iOS foreground recovery rebuilds once even for a stale running context; mute and gesture guard preserved");

// The actual supplied page-turn function shares the existing context/master.
// It must not schedule a separate effect while muted or overlap gonder.
const page = fs.readFileSync(require("node:path").join(__dirname,"../isim-sehir/public/sayfa-cevir.js"),"utf8");
const pageContext=vm.createContext({window,Math});
vm.runInContext(page,pageContext);
const sayfa=()=>vm.runInContext("sayfaSesi()",pageContext);
s.setMuted(false);
s.gonder();
const previous=nodes.at(-1), beforePage=nodes.length, previousInstances=instances;
assert.equal(sayfa(),true);
assert.equal(nodes.length,beforePage+1,"one page source");
assert.equal(instances,previousInstances,"same AudioContext");
assert.ok(previous.stopped&&previous.disconnected,"old sound stopped before page");
const pageNode=nodes.at(-1);
s.gonder();s.dokun();assert.equal(sayfa(),false);
assert.equal(nodes.length,beforePage+1,"no competing sounds while page source active");
s.setMuted(true);
assert.ok(pageNode.stopped&&pageNode.disconnected,"mute stops an in-progress page sound");
assert.equal(sayfa(),false);
assert.equal(nodes.length,beforePage+1,"muted page creates no source");
s.setMuted(false);
assert.equal(sayfa(),true);
const ended=nodes.at(-1);ended.onended();
s.gonder();assert.equal(nodes.length,beforePage+3,"normal answer submission restored after page");
console.log("PASS supplied page sound exclusively owns the shared mixer, mute stops active page and blocks new page, normal submission restored");

// All screen sound toggles use the approved preview icon.
function iconButton(menu) {
 const attrs={};
 return {classList:{contains:key=>menu&&key==="menu-sound-toggle",toggle(){}},setAttribute:(key,value)=>attrs[key]=value,attrs,innerHTML:"",textContent:""};
}
const menuIcon=iconButton(true), lobbyIcon=iconButton(false), gameIcon=iconButton(false);
document.querySelectorAll=()=>[menuIcon,lobbyIcon,gameIcon];
s.setMuted(false);
assert.match(menuIcon.innerHTML,/stroke="#1C2F6B"/);
assert.match(menuIcon.innerHTML,/M18 6q6 6 0 12/);
assert.equal(menuIcon.attrs["aria-pressed"],"false");
assert.equal(gameIcon.innerHTML,menuIcon.innerHTML);
assert.equal(lobbyIcon.innerHTML,menuIcon.innerHTML);
s.setMuted(true);
assert.match(menuIcon.innerHTML,/M16 9l5 6M21 9l-5 6/);
assert.equal(menuIcon.attrs["aria-pressed"],"true");
assert.equal(gameIcon.innerHTML,menuIcon.innerHTML);
assert.equal(lobbyIcon.innerHTML,menuIcon.innerHTML);
console.log("PASS menu, lobby and game navy SVG open/muted");
