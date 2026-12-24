// Preview-only capacity and viewport regression. The mobile WebKit run uses
// engine emulation, not a physical iPhone or native iOS keyboard.
const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
const BASE='https://isim-sehir-preview.batuhantysz.workers.dev/';
const URL=BASE+'?quality=mobile-matrix-v3';
const engine=process.env.QUALITY_BROWSER==='webkit'?'webkit':'chromium';
const widths=[390,320,430,375,414,360,390,320,430,390];
async function expectPreview(){
 for(let i=0;i<40;i++){
  try{const r=await fetch(URL);if(r.ok&&(await r.text()).includes('function markManualRoundScroll()'))return}catch{}
  await new Promise(r=>setTimeout(r,5000));
 }
 throw Error('New round dock not served');
}
async function runCapacity(browser,count){
 const width=widths[count-1];
 const ctx=await browser.newContext({viewport:{width,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
 const errors=[];
 await ctx.addInitScript(()=>{
  const v=window.visualViewport;if(!v)return;
  const proto=Object.getPrototypeOf(v);let fake=null;
  const h=Object.getOwnPropertyDescriptor(proto,'height').get,t=Object.getOwnPropertyDescriptor(proto,'offsetTop').get;
  Object.defineProperty(v,'height',{get(){return fake?.height??h.call(v)}});
  Object.defineProperty(v,'offsetTop',{get(){return fake?.top??t.call(v)}});
  window.testKeyboardPan=(height,top)=>{fake=height?{height,top}:null;v.dispatchEvent(new Event('resize'));v.dispatchEvent(new Event('scroll'));};
 });
 const p=await ctx.newPage();p.setDefaultTimeout(30000);
 p.on('pageerror',e=>errors.push(e.message));
 try{
  await p.goto(URL,{waitUntil:'domcontentloaded'});
  await p.waitForSelector('#roundDock',{state:'attached'});
  await p.fill('#notebook-host','Matris '+count);
  await p.locator('.notebook-settings select').nth(1).selectOption('off');
  await p.locator('.notebook-settings select').nth(2).selectOption(String(Math.max(2,count)));
  await p.locator('.notebook-settings select').nth(3).selectOption('3');
  await p.getByRole('button',{name:'Oda Oluştur',exact:true}).click();
  await p.waitForSelector('#room-pages:not([inert]) #room:visible');
  for(let i=1;i<count;i++){await p.click('#botBtn');await p.waitForFunction(n=>bots.length===n,i);}
  await p.click('#startBtn');
  const fields=p.locator('#answers input:visible');await fields.first().waitFor();
  await p.waitForFunction(()=>!document.querySelector('#game').classList.contains('phase-scroll-reset'));
  assert.equal(await p.locator('#roundPlayerAvatars .round-player-avatar').count(),count-1);
  assert.equal(await p.locator('#roundPlayerAvatars').isVisible(),count>1);
  assert.equal(await p.locator('#livePlayerProgress').isVisible(),false);
  const snapshot=()=>p.evaluate(()=>{
   const timer=document.querySelector('#timerHud'),game=document.querySelector('#game'),s=game.querySelector('.game-shell'),g=game.getBoundingClientRect(),t=timer.getBoundingClientRect(),r=s.getBoundingClientRect(),f=document.activeElement.getBoundingClientRect();
   const icons=[...document.querySelectorAll('#roundPlayerAvatars .round-player-avatar')].map(a=>a.getBoundingClientRect());
   return {parent:timer.parentElement.id,timerTop:t.top,timerBottom:t.bottom,listTop:r.top,listBottom:r.bottom,gameTop:g.top,gameBottom:g.bottom,fieldTop:f.top,fieldBottom:f.bottom,scroll:s.scrollTop,overflow:s.scrollWidth-s.clientWidth,icons:icons.every(a=>a.width===28&&a.height===28&&a.top>=t.top&&a.bottom<=t.bottom&&a.left>=t.left&&a.right<=t.right)};
  });
  const initial=await snapshot();assert.equal(initial.parent,'roundDock');assert.ok(initial.icons&&initial.overflow<=2&&initial.timerBottom<=initial.listTop+1,JSON.stringify(initial));
  const height=count%2===0?320:350,top=count%2===0?210:156;
  await fields.first().focus();await p.evaluate(([h,t])=>window.testKeyboardPan(h,t),[height,top]);
  await p.waitForFunction(([h,t])=>{const g=document.querySelector('#game').getBoundingClientRect();return Math.abs(g.top-t)<=2&&Math.abs(g.height-h)<=2&&document.querySelector('#game').classList.contains('round-keyboard')},[height,top]);
  const waitInput=()=>p.waitForFunction(([h,t])=>{const g=document.querySelector('#game').getBoundingClientRect(),f=document.activeElement.getBoundingClientRect(),r=document.querySelector('#game .game-shell').getBoundingClientRect();return document.activeElement.matches('#answers input:enabled')&&Math.abs(g.top-t)<=2&&Math.abs(g.height-h)<=2&&f.top>=r.top-1&&f.bottom<=r.bottom+1},[height,top]);
  await waitInput();const start=await snapshot();
  assert.ok(start.timerBottom<=start.listTop+1&&start.icons&&start.overflow<=2,JSON.stringify(start));
  // Focus every field, including the native Next/Enter handler on the first.
  const n=await fields.count();assert.ok(n>=6);
  for(let i=1;i<n;i++){
   await p.evaluate(()=>{window.__timerFrames=[];window.__trackTimerFrames=true;const tick=()=>{if(!window.__trackTimerFrames)return;window.__timerFrames.push(document.querySelector('#timerHud').getBoundingClientRect().top);requestAnimationFrame(tick)};requestAnimationFrame(tick)});
   if(i===1)await fields.nth(0).press('Enter');else await fields.nth(i).focus();
   await waitInput();const s=await snapshot();
   const frames=await p.evaluate(()=>{window.__trackTimerFrames=false;return window.__timerFrames});
   assert.ok(frames.every(y=>Math.abs(y-start.timerTop)<=2),'timer jumped across a rendered frame '+JSON.stringify(frames));
   assert.ok(Math.abs(s.timerTop-start.timerTop)<=2&&Math.abs(s.timerBottom-start.timerBottom)<=2&&s.fieldTop>=s.listTop-1&&s.fieldBottom<=s.listBottom+1,JSON.stringify(s));
  }
  const last=await snapshot();assert.ok(last.scroll>0,'list scrolls while the timer stays fixed');
  // Drag-equivalent programmatic scroll is the same overflow container used
  // by actual touch input; the Chrome test additionally sends a real wheel.
  await p.evaluate(()=>{const scroller=document.querySelector('#game .game-shell');scroller.dispatchEvent(new Event('touchmove',{bubbles:true}));scroller.scrollTop=0});
  await p.waitForFunction(()=>document.querySelector('#game .game-shell').scrollTop<=2);
  await p.waitForTimeout(400);const after=await snapshot();assert.ok(after.scroll<=2&&Math.abs(after.timerTop-start.timerTop)<=2&&Math.abs(after.timerBottom-start.timerBottom)<=2,'delayed focus correction cannot undo a swipe '+JSON.stringify(after));
  await p.evaluate(()=>{document.activeElement.blur();window.testKeyboardPan(0,0)});
  await p.waitForFunction(()=>!document.querySelector('#game').classList.contains('round-keyboard')&&document.querySelector('#game').getBoundingClientRect().top<=1);
  const closed=await snapshot();assert.ok(closed.timerBottom<=closed.listTop+1&&closed.overflow<=2);
  if(count===10){
   // Finish a real round with nine bots, verify the fixed vote footer and
   // navigate to results, then prove all round controls remount.
   const letter=await p.innerText('#letter');
   for(let i=0;i<n;i++)await fields.nth(i).fill(letter+'test'+i);
   await p.click('#finishBtn');
   await p.waitForSelector('.vote-player:visible');
   assert.equal(await p.locator('#roundDock > #timerHud').count(),0);
   assert.ok(await p.locator('#voteDock > #finishBtn').isVisible());
   for(const b of await p.locator('[data-vote-action=yes]:visible').all())await b.click();
   await p.click('#finishBtn');await p.waitForSelector('.result-hero:visible');
   assert.equal(await p.locator('.round-rank-row').count(),10);
   assert.ok(await p.locator('#resultDock .result-next').isVisible());
   await p.click('.result-next');await fields.first().waitFor();
   assert.ok(await p.locator('#roundDock > #timerHud').isVisible());assert.equal(await p.locator('#roundPlayerAvatars .round-player-avatar').count(),9);
   console.log('PASS '+engine+' 10-player submission, voting, scores and next round');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS '+engine+' '+count+'/10 players at '+width+'px, keyboard pan, every answer visible, fixed HUD, no overflow');
 }finally{await ctx.close();}
}
(async()=>{
 await expectPreview();
 const browser=await (engine==='webkit'?webkit.launch({headless:true}):chromium.launch({headless:true,channel:'chrome'}));
 try{for(let count=1;count<=10;count++)await runCapacity(browser,count)}
 finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
