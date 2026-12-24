import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
const begin=html.indexOf('let lastTickTime=0;');
const end=html.indexOf('function answerDraftKey()',begin);
assert.ok(begin>=0 && end>begin);
const source=html.slice(begin,end);
function harness(reduceMotion){
 const frames=new Map(),timers=new Map(),classes=new Set();
 let id=0,angle='',reveals=0;
 const wheel={classList:{add(x){classes.add(x)},remove(x){classes.delete(x)}},style:{setProperty(k,v){if(k==='transform')angle=v}}};
 const ctx=vm.createContext({
  window:{matchMedia:()=>({matches:reduceMotion})},performance:{now:()=>0},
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

test('Host-timed guests wait for the authoritative reveal instead of starting locally',()=>{
 const start=html.indexOf('function roundSyncRemainingMs');
 const end=html.indexOf('function pickForLetter',start);
 const ctx=vm.createContext({isHost:false,roundState:{phase:'round',awaitingHostReveal:true},roundToken:1,roundDeadline:0,Number,$(){throw Error('premature UI reveal')}});
 vm.runInContext(html.slice(start,end),ctx);
 ctx.revealRound(1);
 assert.equal(ctx.roundDeadline,0);
 assert.equal(ctx.roundState.awaitingHostReveal,true);
 assert.equal(ctx.roundSyncRemainingMs({remainingMs:119800,remaining:120}),119800);
 assert.equal(ctx.roundSyncRemainingMs({remaining:17}),17000);
 assert.equal(ctx.roundSyncRemainingMs({remainingMs:0,remaining:17}),0);
 assert.match(html,/connections\.forEach\(conn=>sendRoundState\(conn,true\)\)/);
 assert.match(html,/hostTimed:true/);
});
test('The focused wheel hides gameplay controls and sound icons use navy SVG',()=>{
 assert.match(html,/#game\.wheel-selection\.round-phase :is\(#timerHud,#finishBtn,\.scorebar,#reactionBar,#livePlayerProgress,#answers,#status,#rushBanner\)\{display:none!important\}/);
 assert.match(html,/\.sound-ink/);
 assert.match(html,/triggerReaction\('🤡'\)/);
 assert.match(html,/background:#e3e5e9/);
 const sound=readFileSync(new URL('../isim-sehir/public/isim-sehir-sesler.js',import.meta.url),'utf8');
 assert.match(sound,/button\.innerHTML = '<svg class="sound-ink"/);
 assert.doesNotMatch(sound,/🔊|🔇/);
});
