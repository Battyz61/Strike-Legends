// Run exclusively against the isolated Cloudflare preview.
// npm install --prefix tests --no-save playwright@1.56.1
// npx --prefix tests playwright install chromium
// node tests/quality-preview.cjs
const { chromium }=require('playwright');
const assert=require('node:assert/strict');
const BASE='https://isim-sehir-preview.batuhantysz.workers.dev/';
async function expectPreview(){
 for(let i=0;i<36;i++){
  const res=await fetch(BASE+'?quality=round-dock-v3');
  if(res.ok){
   const html=await res.text();
   if(!html.includes('function markManualRoundScroll()')||!html.includes('roundPlayerAvatars')){await new Promise(resolve=>setTimeout(resolve,5000));continue;}
   const css=html.match(/href="(\/assets\/index-[^"]+\.css)"/)?.[1];
   if(css){
    const asset=await fetch(new URL(css,BASE));
    if(asset.ok&&(await asset.text()).includes('.menu-title-underline'))return;
   }
  }
  await new Promise(resolve=>setTimeout(resolve,5000));
 }
 throw Error('Current preview revision was not served');
}
(async()=>{
 await expectPreview();
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 const errors=[],pages=[];
 try{
  const specs=[{name:'Kalite Host',width:1366},{name:'UzunOyuncuAdı320',width:320},{name:'Kalite390',width:390},{name:'Kalite430',width:430}];
  for(const {name,width} of specs){
   const ctx=await browser.newContext({viewport:{width,height:844},isMobile:width<500,hasTouch:width<500,reducedMotion:width===1366||width===320?'no-preference':'reduce'});
   await ctx.addInitScript(()=>{
    window.pageTestDurations=[];
    const proto=AudioBufferSourceNode.prototype, start=proto.start;
    proto.start=function(...args){if(this.buffer)window.pageTestDurations.push(this.buffer.duration);return start.apply(this,args)};
   });
   const p=await ctx.newPage();
   p.setDefaultTimeout(30000);
   p.on('pageerror',e=>errors.push(name+': '+e.message));
   await p.goto(BASE+'?quality=round-dock-v3',{waitUntil:'domcontentloaded'});
   await p.waitForSelector('#roundDock',{state:'attached'});
   pages.push(p);
  }
  const [host,...guests]=pages;
  const checkLayout=async(p,phase)=>{
   const m=await p.evaluate(()=>({width:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,game:document.querySelector('#game:not(.hidden) .game-shell')?.scrollWidth??0,shown:document.querySelector('#game:not(.hidden) .game-shell')?.clientWidth??0}));
   assert.ok(m.doc<=m.width+2&&m.body<=m.width+2&&m.game<=m.shown+2,phase+' overflow '+JSON.stringify(m));
  };
  await Promise.all(pages.map(p=>checkLayout(p,'home')));
  // The requested home menu details: safe touch target, hand-drawn line,
  // 20% smaller rotated tiles, extra spacing and reduced motion.
  await Promise.all(pages.map(async(p,i)=>{
   const state=await p.evaluate(()=>{
    const btn=document.querySelector('.menu-sound-toggle'),tiles=[...document.querySelectorAll('.letter-tiles > span')];
    const a=btn.getBoundingClientRect(),underline=document.querySelector('.menu-title-underline'),nav=document.querySelector('.notebook-tabs');
    const heading=document.querySelector('.notebook-heading h1'),range=document.createRange();range.selectNodeContents(heading);
    const text=range.getBoundingClientRect();
    const rect=document.querySelector('.letter-tiles').getBoundingClientRect(),next=(getComputedStyle(nav).display==='none'?document.querySelector('.notebook-grid'):nav).getBoundingClientRect();
    return {w:a.width,h:a.height,top:a.top,right:a.right,vw:innerWidth,titleOverlap:a.x<text.right&&a.right>text.left&&a.y<text.bottom&&a.bottom>text.top,
      line:getComputedStyle(underline).color,paths:underline.querySelectorAll('path').length,tiles:tiles.map(t=>({w:parseFloat(getComputedStyle(t).width),transform:getComputedStyle(t).transform})),gap:next.top-rect.bottom,cycle:tiles[2].textContent,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches};
   });
   assert.equal(state.w,44);assert.equal(state.h,44);
   assert.ok(state.top>=0&&state.right<=state.vw&&state.top<40&&!state.titleOverlap,JSON.stringify(state));
   assert.equal(state.line,'rgb(179, 38, 30)');assert.equal(state.paths,2);
   assert.ok(state.tiles.every(t=>Math.abs(t.w-(state.vw<=700?38.4:40))<0.1&&t.transform!=='none'));
   assert.equal(new Set(state.tiles.map(t=>t.transform)).size,3);
   assert.ok(state.gap>25,'extra spacing');
   if(state.reduced)assert.equal(state.cycle,'?');
   else await p.waitForFunction(previous=>document.querySelector('.menu-letter-cycle').textContent!==previous,state.cycle,{timeout:4500});
  }));
  const reducedPage=guests[0];
  await reducedPage.emulateMedia({reducedMotion:'reduce'});
  await reducedPage.waitForFunction(()=>document.querySelector('.menu-letter-cycle').textContent==='?');
  await new Promise(resolve=>setTimeout(resolve,2600));
  assert.equal(await reducedPage.locator('.menu-letter-cycle').innerText(),'?');
  await reducedPage.emulateMedia({reducedMotion:'no-preference'});
  console.log('PASS menu 44px safe target, title underline, exact 20% smaller distinct angles, spacing, animation and reduced motion');
  await host.fill('#notebook-host',specs[0].name);
  await host.locator('.notebook-settings select').nth(1).selectOption('on');
  await host.locator('.notebook-settings select').nth(2).selectOption('8');
  await host.locator('.notebook-settings select').nth(3).selectOption('3');
  await host.getByRole('button',{name:'Oda Oluştur',exact:true}).click();
  await host.waitForSelector('#room-pages:not([inert]) #room:visible');
  const pageDurations=await host.evaluate(()=>window.pageTestDurations);
  assert.equal(pageDurations.filter(t=>Math.abs(t-1.1)<0.01).length,1,'one supplied page sound');
  assert.equal(pageDurations.filter(t=>Math.abs(t-0.35)<0.01).length,0,'no competing send sound on entry');
  const code=(await host.innerText('#roomCode')).trim();
  await Promise.all(guests.map(async(p,i)=>{
   if(i===0){
    await p.locator('[data-sound-toggle]:visible').first().click();
    assert.equal(await p.evaluate(()=>window.SESLER.isMuted()),true);
   }
   await p.locator('.notebook-tabs button:last-child').click();
   await p.fill('#notebook-guest',specs[i+1].name);
   await p.fill('#notebook-code',code);
   await p.locator('.join-column .paper-button').click();
   await p.waitForSelector('#room-pages:not([inert]) #room:visible');
   const durations=await p.evaluate(()=>window.pageTestDurations);
   assert.equal(durations.filter(t=>Math.abs(t-1.1)<0.01).length,0,'muted or reduced-motion entry is silent');
   assert.equal(durations.filter(t=>Math.abs(t-0.35)<0.01).length,0,'no competing send sound');
  }));
  console.log('PASS actual page turn once, no send sound, muted and reduced-motion entry silent');
  await host.waitForFunction(()=>Object.keys(onlinePlayers).length===4);
  await host.click('#botBtn');
  await host.waitForFunction(()=>bots.length===1);
  await host.click('#botBtn');
  await host.waitForFunction(()=>bots.length===2);
  await host.click('[data-remove-bot="0"]');
  await host.waitForFunction(()=>bots.length===1&&bots[0].name==='Bot 2');
  await host.click('#botBtn');
  await host.waitForFunction(()=>bots.map(b=>b.name).join(',')==='Bot 2,Bot 3');
  for(let i=3;i<=4;i++){
   await host.click('#botBtn');
   await host.waitForFunction(n=>bots.length===n,i);
  }
  await Promise.all(pages.map(p=>p.waitForFunction(()=>bots.map(b=>b.name).join(',')==='Bot 2,Bot 3,Bot 4,Bot 5'&&Object.keys(onlinePlayers).length===4)));
  await Promise.all(pages.map(p=>checkLayout(p,'lobby')));
  console.log('PASS independent desktop + 320/390/430 px clients, noncontiguous bot roster');
  // Two categories keeps the end-to-end test short. Use actual UI.
  for(const cat of ['Şehir','Eşya','Bitki','Ülke'])await host.getByRole('button',{name:cat,exact:true}).click();
  await host.getByRole('button',{name:'Yaygın Harfler',exact:true}).click();
  await host.click('#startBtn');
  // During the wheel all game controls are hidden and no deadline is armed.
  await Promise.all(pages.map(async p=>{
   await p.waitForSelector('#game.wheel-selection #wheel:visible');
   const spinning=await p.evaluate(()=>{
    const ids=['timerHud','finishBtn','answers','reactionBar','livePlayerProgress','status'];
    const hidden=ids.every(id=>getComputedStyle(document.getElementById(id)).display==='none')&&getComputedStyle(document.querySelector('#game .scorebar')).display==='none';
    return {hidden,deadline:roundDeadline,letter:document.querySelector('#letter').textContent,label:document.querySelector('#wheelLabel').textContent,wheel:document.querySelector('#wheelArea').getBoundingClientRect().width,mutedIcon:!!document.querySelector('#muteBtn .sound-ink')};
   });
   assert.equal(spinning.hidden,true);
   assert.equal(spinning.deadline,0);
   assert.equal(spinning.letter,'?');
   assert.equal(spinning.label,'Harf seçiliyor...');
   assert.ok(spinning.wheel>=200);
   assert.equal(spinning.mutedIcon,true);
   await checkLayout(p,'wheel');
  }));
  // The guest's animation cannot arm its own deadline. All clients get
  // the host reveal snapshot and open with virtually the full duration.
  await Promise.all(pages.map(p=>p.waitForSelector('#answers input:visible')));
  const clocks=await Promise.all(pages.map(p=>p.evaluate(()=>({deadline:roundDeadline,seconds,remaining:roundDeadline-Date.now(),selection:document.querySelector('#game').classList.contains('wheel-selection'),awaiting:!!roundState.awaitingHostReveal}))));
  assert.ok(clocks.every(c=>c.remaining>=118000&&c.remaining<=120000&&c.seconds>=119&&!c.selection&&!c.awaiting),JSON.stringify(clocks));
  assert.ok(Math.max(...clocks.map(c=>c.deadline))-Math.min(...clocks.map(c=>c.deadline))<1000,'host synced reveal');
  console.log('PASS focused spinning wheel, deadline zero until host reveal, four synchronized clocks',clocks);
  // Round-only avatar status, fixed-size and confined to the timer strip.
  for(const p of pages){
   const ui=await p.evaluate(()=>{
    const a=document.querySelector('#roundPlayerAvatars'),h=document.querySelector('#timerHud').getBoundingClientRect();
    return {parent:a.parentElement.id,old:getComputedStyle(document.querySelector('#livePlayerProgress')).display,me,theme:document.querySelector('meta[name="theme-color"]').content,status:parseFloat(getComputedStyle(document.querySelector('#status')).fontSize),sound:!!document.querySelector('#muteBtn .sound-ink'),avatars:[...a.children].map(el=>{const r=el.getBoundingClientRect();return {name:el.dataset.roundPlayer,submitted:el.dataset.submitted,tick:!!el.querySelector('.round-submitted-tick'),w:r.width,h:r.height,inside:r.left>=h.left&&r.right<=h.right&&r.top>=h.top&&r.bottom<=h.bottom}})};
   });
   assert.equal(ui.parent,'timerHud');assert.equal(ui.old,'none');assert.equal(ui.theme,'#FBFAF4');assert.equal(ui.status,14);assert.ok(ui.sound);
   assert.equal(ui.avatars.length,7);assert.ok(ui.avatars.every(a=>a.name!==ui.me&&a.w===28&&a.h===28&&a.inside&&(a.name.startsWith('Bot ')?a.tick&&a.submitted==='true':!a.tick&&a.submitted==='false')),JSON.stringify(ui));
  }
  console.log('PASS round opponents only, 28px avatars inside timer, no premature ticks, paper theme, navy sound and small helper text');
  const letter=await host.innerText('#letter');
  for(let i=0;i<pages.length;i++){
   const p=pages[i];assert.equal(await p.innerText('#letter'),letter);
   await p.locator('#answers input:visible').first().fill(letter+'test');
   await p.locator('#answers input:visible').nth(1).fill(letter+'test'+i);
   await checkLayout(p,'round');
  }
  // Simulate the available visual area when a soft keyboard opens.
  const short=guests[1];await short.setViewportSize({width:390,height:435});
  const first=short.locator('#answers input:visible').first();await first.focus();
  await short.waitForFunction(()=>{const t=document.querySelector('#timerHud').getBoundingClientRect();return t.bottom<=innerHeight&&t.top>=-1&&document.querySelector('#timerHud').parentElement.id==='roundDock'&&document.querySelector('#game').classList.contains('round-keyboard');});
  const dockMeasure=()=>short.evaluate(()=>{const t=document.querySelector('#timerHud').getBoundingClientRect(),s=document.querySelector('#game .game-shell').getBoundingClientRect(),f=document.activeElement.getBoundingClientRect();return {top:t.top,bottom:t.bottom,shell:s.top,fieldTop:f.top,fieldBottom:f.bottom,screen:innerHeight,scroll:document.querySelector('#game .game-shell').scrollTop}});
  const firstState=await dockMeasure();assert.ok(firstState.bottom<=firstState.shell+1,'timer outside scrolling list');
  await short.locator('#answers input:visible').last().focus();
  await short.waitForFunction(()=>{const f=document.activeElement.getBoundingClientRect(),s=document.querySelector('#game .game-shell').getBoundingClientRect();return f.top>=s.top-1&&f.bottom<=s.bottom+1;});
  const lastState=await dockMeasure();assert.ok(Math.abs(firstState.top-lastState.top)<=2&&Math.abs(firstState.bottom-lastState.bottom)<=2,'timer stays fixed when focusing another field '+JSON.stringify({firstState,lastState}));
  await checkLayout(short,'short viewport');
  await short.setViewportSize({width:390,height:844});
  console.log('PASS round dock fixed across focus and short viewport');
  await host.click('#finishBtn');
  // The normal-motion button has a 120ms background transition. Measure
  // after the actual disabled visual state settles, not its first frame.
  await host.waitForFunction(()=>{const b=document.querySelector('#finishBtn');return b.disabled&&getComputedStyle(b).backgroundColor==='rgb(227, 229, 233)'},null,{timeout:3000});
  const disabled=await host.locator('#finishBtn').evaluate(b=>({disabled:b.disabled,bg:getComputedStyle(b).backgroundColor}));
  assert.equal(disabled.disabled,true);
  assert.equal(disabled.bg,'rgb(227, 229, 233)');
  for(const p of guests){
   await p.waitForFunction(name=>[...document.querySelectorAll('#roundPlayerAvatars .round-player-avatar')].some(el=>el.dataset.roundPlayer===name&&el.dataset.submitted==='true'&&el.querySelector('.round-submitted-tick')),specs[0].name);
   await checkLayout(p,'submitted avatars');
  }
  console.log('PASS host submission green tick propagated to all three guests');
  await Promise.all(guests.map(p=>p.click('#finishBtn')));
  await Promise.all(pages.map(p=>p.waitForSelector('.vote-player:visible')));
  for(const p of pages){
   assert.equal(await p.locator('.game-shell > #timerHud').count(),1,'round dock restored for voting');
   await checkLayout(p,'voting');
   const selectors=await p.evaluate(()=>[...document.querySelectorAll('.vote-player:not(.empty-answer)')].map(row=>({answer:row.dataset.answer,buttons:[...row.querySelectorAll('.vote-circle')].map(b=>({w:b.getBoundingClientRect().width,h:b.getBoundingClientRect().height,pressed:b.getAttribute('aria-pressed')}))})));
   assert.ok(selectors.some(x=>x.answer==='Bot 2'));assert.ok(!selectors.some(x=>x.answer==='Bot 1'));
   assert.ok(selectors.flatMap(x=>x.buttons).every(b=>b.w>=48&&b.h>=48&&b.pressed==='false'));
   // Real scrolling at the top and bottom: the same button must remain
   // outside the list, at the viewport bottom, without obscuring the last answer.
   await p.waitForFunction(()=>!document.querySelector('#game').classList.contains('phase-scroll-reset'));
   const dockState=()=>p.evaluate(()=>{
    const button=document.querySelector('#finishBtn'),dock=document.querySelector('#voteDock'),shell=document.querySelector('#game .game-shell');
    const b=button.getBoundingClientRect(),d=dock.getBoundingClientRect(),sc=shell.getBoundingClientRect();
    return {parent:button.parentElement.id,top:b.top,bottom:b.bottom,dockTop:d.top,dockBottom:d.bottom,shellBottom:sc.bottom,height:innerHeight,width:innerWidth,scroll:shell.scrollTop,documentScroll:scrollY};
   });
   const atTop=await dockState();assert.equal(atTop.parent,'voteDock');
   assert.ok(Math.abs(atTop.dockBottom-atTop.height)<=2&&atTop.bottom<=atTop.height,'dock flush to viewport bottom');
   assert.ok(atTop.height-atTop.bottom<=15,'button close to bottom safe edge');
   if(p!==host)assert.ok(atTop.shellBottom<=atTop.dockTop+2,'list never overlaps dock');
   const shell=p.locator('#game .game-shell');const box=await shell.boundingBox();
   await p.mouse.move(box.x+box.width/2,Math.min(200,box.y+box.height/2));await p.mouse.wheel(0,1500);
   await p.waitForFunction(()=>{const shell=document.querySelector('#game .game-shell');return (innerWidth<=700?shell.scrollTop:scrollY)>100},null,{timeout:5000});
   const scrolled=await dockState();assert.ok(Math.abs(scrolled.top-atTop.top)<=2&&Math.abs(scrolled.bottom-atTop.bottom)<=2,'vote button does not travel with list');
   if(p!==host)assert.ok(scrolled.shellBottom<=scrolled.dockTop+2,'mobile footer outside scrolling area');
   await p.mouse.wheel(0,-1500);
   const yes=p.locator('[data-vote-action=yes]:visible').first();
   await yes.click();
   assert.equal(await yes.getAttribute('aria-pressed'),'true');
   assert.ok(await p.locator('.vote-player[data-vote] .vote-voters .bot-vote').first().isVisible());
   assert.match(await p.locator('.vote-player[data-vote] .vote-voters').first().innerText(),/Bot [23]/);
  }
  console.log('PASS mobile tap targets, short viewport, fixed vote dock during scroll and identified votes');
  // Reload a guest after a partial vote and verify the authoritative state returns.
  const guest=guests[0];await guest.reload({waitUntil:'domcontentloaded'});
  await guest.waitForSelector('.vote-player[data-vote]:visible');
  assert.ok(await guest.locator('#voteDock > #finishBtn').isVisible(),'vote dock restored after reconnect');
  await guest.waitForFunction(()=>bots.map(b=>b.name).join(',')==='Bot 2,Bot 3,Bot 4,Bot 5'&&hostPeer?.admitted);
  console.log('PASS reconnect retained vote and bot roster');
  for(const p of pages){
   for(const b of await p.locator('[data-vote-action=yes]:visible').all())await b.click();
   await p.click('#finishBtn');
  }
  await Promise.all(pages.map(p=>p.waitForSelector('.result-hero:visible')));
  for(const p of pages)assert.equal(await p.locator('#voteDock > #finishBtn').count(),0,'vote dock cleared for results');
  const scores=await host.evaluate(()=>netScores);
  assert.equal(Object.keys(scores).length,8);
  for(const p of pages){
   assert.deepEqual(await p.evaluate(()=>netScores),scores);
   await checkLayout(p,'results');
   const result=await p.evaluate(()=>{
    const panel=document.querySelector('.round-result-panel'),doc=document.documentElement;
    const rows=[...panel.querySelectorAll('.round-rank-row')];
    const answers=[...panel.querySelectorAll('.answer-result')];
    const rank=rows.map(row=>({name:row.querySelector('.leader-name').textContent,score:Number(row.querySelector('.leader-gain').textContent),self:row.classList.contains('is-self')}));
    const footer=document.querySelector('#resultDock .result-next').getBoundingClientRect();
    const hero=panel.querySelector('.result-hero'),label=hero.querySelector('h2').getBoundingClientRect(),gain=hero.querySelector('.big-score').getBoundingClientRect();
    const scroller=document.querySelector('#game .game-shell');
    return {rank,me,answers:answers.map(a=>({text:a.textContent,meta:a.querySelector('.answer-meta').textContent,icons:a.querySelectorAll('.result-mark svg').length})),footerBottom:footer.bottom,footerHeight:footer.height,labelTop:label.top,labelBottom:label.bottom,gainTop:gain.top,gainBottom:gain.bottom,theme:[...doc.querySelectorAll('meta[name="theme-color"]')].map(m=>m.content),rules:panel.querySelector('.score-rules').querySelectorAll('svg').length,scrollHeight:scroller.scrollHeight,clientHeight:scroller.clientHeight};
   });
   assert.equal(result.rank.length,8);
   assert.equal(result.rank.filter(r=>r.self).length,1);
   assert.deepEqual(result.rank.map(r=>r.score),Object.values(scores).map(v=>Number(Number(v).toFixed(2))).sort((a,b)=>b-a));
   assert.equal(result.rank.find(r=>r.self).score,Number(Number(scores[result.me]).toFixed(2)));
   assert.equal(result.rank.find(r=>r.self).name,'Sen');
   assert.equal(result.answers.length,2);
   assert.ok(result.answers.every(a=>a.icons===1&&/\d+ kabul · \d+ ret/.test(a.meta)&&!a.text.includes('Kabul edildi')&&!a.text.includes('Çoğunluk doğru')));
   assert.ok(result.answers.some(a=>a.meta.includes('aynı cevap')));
   assert.equal(result.rules,2);
   assert.deepEqual(result.theme,['#FBFAF4']);
   assert.ok(result.labelTop<result.gainBottom&&result.gainTop<result.labelBottom,'header on same row');
   assert.ok(result.footerBottom<=844+2&&result.footerHeight>=48,'result dock visible');
   if(p!==host){
    const width=(await p.viewportSize()).width;
    // Let the existing Safari phase-scroll reset settle before emulating a
    // real user scroll; otherwise a synthetic scroll can race its 350ms reset.
    await p.waitForFunction(()=>!document.querySelector('#game').classList.contains('phase-scroll-reset'));
    await p.setViewportSize({width,height:450});
    const shell=p.locator('#game .game-shell');
    await p.waitForFunction(()=>{const s=document.querySelector('#game .game-shell');return s.scrollHeight>s.clientHeight+20});
    const box=await shell.boundingBox();
    await p.mouse.move(box.x+box.width/2,box.y+Math.min(100,box.height/2));
    await p.mouse.wheel(0,1200);
    await p.waitForFunction(()=>document.querySelector('#game .game-shell').scrollTop>0,{},{timeout:5000});
    assert.ok(await shell.evaluate(el=>el.scrollTop>0),'8-player result can scroll');
    const footer=await p.locator('#resultDock .result-next').boundingBox();assert.ok(footer.y+footer.height<=452);
    await p.setViewportSize({width,height:844});
   }
  }
  await host.click('.result-next');
  await Promise.all(pages.map(p=>p.waitForSelector('#answers input:visible')));
  for(const p of pages)assert.ok(await p.locator('.game-shell > #finishBtn').isVisible(),'submit restored in round layout');
  for(const p of pages)assert.equal(await p.locator('#roundPlayerAvatars [data-submitted=true]:not([data-round-player^="Bot "])').count(),0,'human ticks reset on next round');
  const soloCtx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  const solo=await soloCtx.newPage();solo.on('pageerror',e=>errors.push('Solo: '+e.message));
  await solo.goto(BASE+'?quality=round-dock-v3',{waitUntil:'domcontentloaded'});await solo.fill('#notebook-host','Solo Test');
  await solo.locator('.notebook-settings select').nth(1).selectOption('off');
  await solo.getByRole('button',{name:'Oda Oluştur',exact:true}).click();
  await solo.waitForSelector('#room-pages:not([inert]) #room:visible');await solo.click('#startBtn');await solo.waitForSelector('#answers input:visible');
  assert.equal(await solo.locator('#roundPlayerAvatars').isVisible(),false);assert.equal(await solo.locator('#livePlayerProgress').isVisible(),false);
  await soloCtx.close();console.log('PASS solo has no player status row');
  // Exact screenshot scenario: nine bots + human, six inputs, visual
  // viewport pans while the keyboard opens. Exercise real focus and scroll
  // in addition to changing the viewport dimensions.
  const fullCtx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  await fullCtx.addInitScript(()=>{
   const v=window.visualViewport;
   if(!v)return;
   let fake=null;
   const nativeHeight=Object.getOwnPropertyDescriptor(VisualViewport.prototype,'height').get;
   const nativeTop=Object.getOwnPropertyDescriptor(VisualViewport.prototype,'offsetTop').get;
   Object.defineProperty(v,'height',{get(){return fake?.height??nativeHeight.call(v)}});
   Object.defineProperty(v,'offsetTop',{get(){return fake?.top??nativeTop.call(v)}});
   window.testKeyboardPan=(height,top)=>{fake=height?{height,top}:null;v.dispatchEvent(new Event('resize'));v.dispatchEvent(new Event('scroll'))};
  });
  const full=await fullCtx.newPage();full.on('pageerror',e=>errors.push('Crowded: '+e.message));
  await full.goto(BASE+'?quality=round-dock-v3',{waitUntil:'domcontentloaded'});
  await full.waitForSelector('#roundDock',{state:'attached'});await full.fill('#notebook-host','Telefon Test');
  await full.locator('.notebook-settings select').nth(1).selectOption('off');
  await full.locator('.notebook-settings select').nth(2).selectOption('10');
  await full.getByRole('button',{name:'Oda Oluştur',exact:true}).click();await full.waitForSelector('#room-pages:not([inert]) #room:visible');
  for(let i=1;i<=9;i++){await full.click('#botBtn');await full.waitForFunction(n=>bots.length===n,i)}
  await full.click('#startBtn');await full.waitForSelector('#answers input:visible');await full.waitForFunction(()=>!document.querySelector('#game').classList.contains('phase-scroll-reset'));
  assert.equal(await full.locator('#roundPlayerAvatars .round-player-avatar').count(),9);
  const bounds=()=>full.evaluate(()=>{const t=document.querySelector('#timerHud').getBoundingClientRect(),sc=document.querySelector('#game .game-shell'),s=sc.getBoundingClientRect(),a=document.activeElement.getBoundingClientRect(),g=document.querySelector('#game').getBoundingClientRect();return {timerTop:t.top,timerBottom:t.bottom,scrollTop:sc.scrollTop,listTop:s.top,listBottom:s.bottom,first:a.top,last:a.bottom,gameTop:g.top,gameBottom:g.bottom,headerHidden:getComputedStyle(document.querySelector('#roundDock .game-header')).display==='none',rootScroll:scrollY,avatarCount:document.querySelectorAll('#roundPlayerAvatars .round-player-avatar').length}});
  const fields=full.locator('#answers input:visible');
  assert.ok(await fields.count()>=6);
  for(const [width,height,top] of [[390,412,170],[320,345,205],[430,450,135]]){
   await full.setViewportSize({width,height:844});
   await fields.first().focus();
   await full.evaluate(([h,t])=>window.testKeyboardPan(h,t),[height,top]);
   await full.waitForFunction(([h,t])=>{const g=document.querySelector('#game').getBoundingClientRect();return Math.abs(g.top-t)<=2&&Math.abs(g.height-h)<=2&&document.querySelector('#game').classList.contains('round-keyboard')},[height,top]);
   await full.waitForFunction(()=>{const a=document.activeElement.getBoundingClientRect(),s=document.querySelector('#game .game-shell').getBoundingClientRect();return a.top>=s.top-1&&a.bottom<=s.bottom+1});
   const a=await bounds();assert.ok(a.headerHidden&&a.avatarCount===9&&a.timerBottom<=a.listTop+1&&a.gameTop>=top-1&&a.gameBottom<=top+height+2,JSON.stringify(a));
   for(let i=1;i<await fields.count();i++){
    await fields.nth(i).focus();
    await full.waitForFunction(()=>{const a=document.activeElement.getBoundingClientRect(),s=document.querySelector('#game .game-shell').getBoundingClientRect();return a.top>=s.top-1&&a.bottom<=s.bottom+1});
    const b=await bounds();assert.ok(Math.abs(b.timerTop-a.timerTop)<=2&&Math.abs(b.timerBottom-a.timerBottom)<=2&&b.first>=b.listTop-1&&b.last<=b.listBottom+1,JSON.stringify(b));
   }
   const bottom=await bounds();assert.ok(bottom.scrollTop>0,'answer list actually scrolled');
   await full.mouse.move(width/2,Math.min(bottom.listBottom-10,bottom.listTop+45));await full.mouse.wheel(0,-1100);
   await full.waitForFunction(()=>document.querySelector('#game .game-shell').scrollTop<3);
   const scrolled=await bounds();assert.ok(Math.abs(scrolled.timerTop-a.timerTop)<=2&&Math.abs(scrolled.timerBottom-a.timerBottom)<=2,'timer fixed during direct list scrolling');
   await full.evaluate(()=>{document.activeElement.blur();window.testKeyboardPan(0,0)});
   await full.waitForFunction(()=>!document.querySelector('#game').classList.contains('round-keyboard')&&document.querySelector('#game').getBoundingClientRect().top<=1);
   await checkLayout(full,'10-player keyboard closed');
  }
  await full.setViewportSize({width:1024,height:768});await full.waitForSelector('.game-shell > #timerHud:visible');
  await full.setViewportSize({width:390,height:844});await full.waitForSelector('#roundDock > #timerHud:visible');
  await fullCtx.close();console.log('PASS 10-player mobile, nine avatars, three keyboard pan sizes, all inputs accessible, fixed timer under scroll, keyboard dismissal and orientation');

  assert.deepEqual(errors,[]);
  console.log('PASS 8-player mixed results, scroll, synchronized score, next round and no page errors',scores);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
