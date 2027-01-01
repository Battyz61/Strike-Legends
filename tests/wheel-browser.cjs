// Run with Playwright on Windows: node tests/wheel-browser.cjs chrome (or msedge).
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
  const channel=process.argv[2];
  const browser=await chromium.launch({channel,executablePath:process.env.CHROMIUM_PATH});
  try{
    for(const reducedMotion of ['no-preference','reduce']){
      const p=await browser.newPage({viewport:{width:1366,height:768},reducedMotion});
      p.setDefaultTimeout(30000);
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      await p.goto('https://isim-sehir-preview.batuhantysz.workers.dev/',{waitUntil:'domcontentloaded'});
      await p.fill('#notebook-player-name','WheelTest');
      await p.locator('.notebook-settings select').nth(3).selectOption('3');
      await p.click('.paper-button.primary');
      await p.waitForSelector('#room-pages:not([inert])');
      await p.click('#botBtn');
      await p.click('#startBtn');
      for(let round=1;round<=3;round++){
        await p.waitForSelector('#wheel.spinning:visible');
        const sample=()=>p.evaluate(()=>{
          const w=document.querySelector('#wheel');
          return [parseFloat(w.style.transform.slice(7)),getComputedStyle(w).transform];
        });
        await p.waitForTimeout(350);
        const a=await sample();
        await p.waitForTimeout(800);
        const b=await sample();
        assert.notEqual(a[1],b[1]);
        assert.ok(b[0]>a[0]);
        assert.equal(b[0]<360,reducedMotion==='reduce');
        await p.waitForSelector('#answers input:visible');
        assert.equal(await p.locator('#wheel.spinning').count(),0);
        const letter=await p.innerText('#letter');
        assert.equal([...letter.trim()].length,1);
        console.log(process.platform,channel,browser.version(),reducedMotion,round,a[0],b[0],letter);
        await p.locator('#answers input').first().fill(letter+'a');
        await p.click('#finishBtn');
        await p.waitForSelector('.vote-player:visible');
        for(const el of await p.locator('[data-vote-action=yes]:visible').all()) await el.click();
        await p.click('#finishBtn');
        await p.waitForSelector('.result-hero:visible');
        assert.equal(Object.keys(await p.evaluate(()=>netScores)).length,2);
        await p.click('.result-next');
      }
      await p.waitForSelector('.final-hero:visible');
      assert.deepEqual(errors,[]);
      console.log('PASS bot final',await p.innerText('.leaderboard:visible'));
      await p.close();
    }
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
