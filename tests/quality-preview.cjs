// Run exclusively against the isolated Cloudflare preview.
// npm install --prefix tests --no-save playwright@1.56.1
// npx --prefix tests playwright install chromium
// node tests/quality-preview.cjs
const { chromium }=require('playwright');
const assert=require('node:assert/strict');
const BASE='https://isim-sehir-preview.batuhantysz.workers.dev/';
async function expectPreview(){
 for(let i=0;i<36;i++){
  const res=await fetch(BASE+'?quality=bot-roster-r2');
  if(res.ok&&(await res.text()).includes('function applyBotRoster(roster)'))return;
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
   const ctx=await browser.newContext({viewport:{width,height:844},isMobile:width<500,hasTouch:width<500,reducedMotion:'reduce'});
   const p=await ctx.newPage();
   p.setDefaultTimeout(30000);
   p.on('pageerror',e=>errors.push(name+': '+e.message));
   await p.goto(BASE,{waitUntil:'domcontentloaded'});
   pages.push(p);
  }
  const [host,...guests]=pages;
  const checkLayout=async(p,phase)=>{
   const m=await p.evaluate(()=>({width:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,game:document.querySelector('#game:not(.hidden) .game-shell')?.scrollWidth??0,shown:document.querySelector('#game:not(.hidden) .game-shell')?.clientWidth??0}));
   assert.ok(m.doc<=m.width+2&&m.body<=m.width+2&&m.game<=m.shown+2,phase+' overflow '+JSON.stringify(m));
  };
  await Promise.all(pages.map(p=>checkLayout(p,'home')));
  await host.fill('#notebook-host',specs[0].name);
  await host.locator('.notebook-settings select').nth(1).selectOption('off');
  await host.locator('.notebook-settings select').nth(2).selectOption('6');
  await host.locator('.notebook-settings select').nth(3).selectOption('3');
  await host.getByRole('button',{name:'Oda Oluştur',exact:true}).click();
  await host.waitForSelector('#room-pages:not([inert]) #room:visible');
  const code=(await host.innerText('#roomCode')).trim();
  await Promise.all(guests.map(async(p,i)=>{
   await p.locator('.notebook-tabs button:last-child').click();
   await p.fill('#notebook-guest',specs[i+1].name);
   await p.fill('#notebook-code',code);
   await p.getByRole('button',{name:'Odaya Katıl',exact:true}).click();
   await p.waitForSelector('#room-pages:not([inert]) #room:visible');
  }));
  await host.waitForFunction(()=>Object.keys(onlinePlayers).length===4);
  await host.click('#botBtn');
  await host.waitForFunction(()=>bots.length===1);
  await host.click('#botBtn');
  await host.waitForFunction(()=>bots.length===2);
  await host.click('[data-remove-bot="0"]');
  await host.waitForFunction(()=>bots.length===1&&bots[0].name==='Bot 2');
  await host.click('#botBtn');
  await host.waitForFunction(()=>bots.map(b=>b.name).join(',')==='Bot 2,Bot 3');
  await Promise.all(pages.map(p=>p.waitForFunction(()=>bots.map(b=>b.name).join(',')==='Bot 2,Bot 3'&&Object.keys(onlinePlayers).length===4)));
  await Promise.all(pages.map(p=>checkLayout(p,'lobby')));
  console.log('PASS independent desktop + 320/390/430 px clients, noncontiguous bot roster');
  // Two categories keeps the end-to-end test short. Use actual UI.
  for(const cat of ['Şehir','Eşya','Bitki','Ülke'])await host.getByRole('button',{name:cat,exact:true}).click();
  await host.getByRole('button',{name:'Yaygın Harfler',exact:true}).click();
  await host.click('#startBtn');
  await Promise.all(pages.map(p=>p.waitForSelector('#answers input:visible')));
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
  await short.waitForFunction(()=>{const t=document.querySelector('#timerHud').getBoundingClientRect();return t.bottom<=innerHeight&&t.top>=-1;});
  await checkLayout(short,'short viewport');
  await short.setViewportSize({width:390,height:844});
  await Promise.all(pages.map(p=>p.click('#finishBtn')));
  await Promise.all(pages.map(p=>p.waitForSelector('.vote-player:visible')));
  for(const p of pages){
   await checkLayout(p,'voting');
   const selectors=await p.evaluate(()=>[...document.querySelectorAll('.vote-player:not(.empty-answer)')].map(row=>({answer:row.dataset.answer,buttons:[...row.querySelectorAll('.vote-circle')].map(b=>({w:b.getBoundingClientRect().width,h:b.getBoundingClientRect().height,pressed:b.getAttribute('aria-pressed')}))})));
   assert.ok(selectors.some(x=>x.answer==='Bot 2'));assert.ok(!selectors.some(x=>x.answer==='Bot 1'));
   assert.ok(selectors.flatMap(x=>x.buttons).every(b=>b.w>=48&&b.h>=48&&b.pressed==='false'));
   const footer=await p.locator('#finishBtn').boundingBox();assert.ok(footer.y+footer.height<=844+2,'footer in viewport');
   const yes=p.locator('[data-vote-action=yes]:visible').first();
   await yes.click();
   assert.equal(await yes.getAttribute('aria-pressed'),'true');
   assert.ok(await p.locator('.vote-player[data-vote] .vote-voters .bot-vote').first().isVisible());
   assert.match(await p.locator('.vote-player[data-vote] .vote-voters').first().innerText(),/Bot [23]/);
  }
  console.log('PASS mobile tap targets, short viewport, sticky button and identified votes');
  // Reload a guest after a partial vote and verify the authoritative state returns.
  const guest=guests[0];await guest.reload({waitUntil:'domcontentloaded'});
  await guest.waitForSelector('.vote-player[data-vote]:visible');
  await guest.waitForFunction(()=>bots.map(b=>b.name).join(',')==='Bot 2,Bot 3'&&hostPeer?.admitted);
  console.log('PASS reconnect retained vote and bot roster');
  for(const p of pages){
   for(const b of await p.locator('[data-vote-action=yes]:visible').all())await b.click();
   await p.click('#finishBtn');
  }
  await Promise.all(pages.map(p=>p.waitForSelector('.result-hero:visible')));
  const scores=await host.evaluate(()=>netScores);
  assert.equal(Object.keys(scores).length,6);
  for(const p of pages){
   assert.deepEqual(await p.evaluate(()=>netScores),scores);
   await checkLayout(p,'results');
  }
  await host.click('.result-next');
  await Promise.all(pages.map(p=>p.waitForSelector('#answers input:visible')));
  assert.deepEqual(errors,[]);
  console.log('PASS 6-player mixed synchronized score, next round and no page errors',scores);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
