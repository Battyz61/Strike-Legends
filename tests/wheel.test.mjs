import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
const begin=html.indexOf('let lastTickTime=0;');
const end=html.indexOf('function answerDraftKey()',begin);
assert.ok(begin>=0 && end>begin);
const source=html.slice(begin,end);
function harness(reduceMotion,desktop=true){
 const frames=new Map(),timers=new Map(),classes=new Set();
 let id=0,angle='',reveals=0;
 const wheel={classList:{add(x){classes.add(x)},remove(x){classes.delete(x)}},style:{setProperty(k,v){if(k==='transform')angle=v}}};
 const ctx=vm.createContext({
  window:{matchMedia:q=>({matches:q.includes('hover')?desktop:reduceMotion})},performance:{now:()=>0},
  wheelRevealTimer:0,wheelSpinFrame:0,roundToken:1,roundState:{phase:'round'},
  $:id=>id==='wheel'?wheel:{classList:{contains:()=>true}},
  requestAnimationFrame(cb){const n=++id;frames.set(n,cb);return n},
  cancelAnimationFrame(n){frames.delete(n)},
  setTimeout(cb){const n=++id;timers.set(n,cb);return n},
  clearTimeout(n){timers.delete(n)},playUiSound(){},
  revealRound(){reveals++;vm.runInContext('stopWheelSpin()',ctx)}
 });
 vm.runInContext(source+'\nstartWheelSpin(1);',ctx);
 const advance=t=>{const q=[...frames.values()];frames.clear();q.forEach(fn=>fn(t))};
 return {advance,angle:()=>angle,spinning:()=>classes.has('spinning'),reveals:()=>reveals,timeout(){[...timers.values()].forEach(fn=>fn())}};
}
for (const reduceMotion of [false,true]){
 test(`Enabled wheel visibly turns at desktop motion preference reduce=${reduceMotion}, reveals once`,()=>{
  const h=harness(reduceMotion);
  assert.equal(h.spinning(),true);
  h.advance(1000);
  const a=parseFloat(h.angle().slice(7));
  assert.ok(a>0,'wheel must visibly rotate');
  if(reduceMotion) assert.ok(a<100,'reduced mode moves gently');
  h.advance(2500); assert.notEqual(parseFloat(h.angle().slice(7)),a);
  h.advance(4600); assert.equal(h.reveals(),1); assert.equal(h.spinning(),false);
  h.timeout(); assert.equal(h.reveals(),1);
 });
}
test('Fallback reveals if animation frames are paused and wheel-off bypass remains',()=>{
 const h=harness(false);h.timeout();assert.equal(h.reveals(),1);h.advance(4600);assert.equal(h.reveals(),1);
 assert.match(html,/if\(\$\('wheelSelect'\)\?\.value==='off'\)\{revealRound\(token\);return\}/);
});

test('Desktop wheel keeps moving late in the spin without speeding up mobile',()=>{
 for(const desktop of [true,false]){
  const h=harness(false,desktop);
  h.advance(3000);
  const before=parseFloat(h.angle().slice(7));
  h.advance(4000);
  const delta=parseFloat(h.angle().slice(7))-before;
  assert.ok(desktop ? delta>280 : delta<100);
 }
});
