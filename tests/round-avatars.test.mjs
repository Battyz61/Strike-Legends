import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
function element(initial=[]){
 const classes=new Set(initial);
 return {innerHTML:'',classList:{add(...s){s.forEach(x=>classes.add(x))},remove(...s){s.forEach(x=>classes.delete(x))},contains:s=>classes.has(s),toggle(s,state){state?classes.add(s):classes.delete(s)}}};
}
function fixture(){
 const els={livePlayerProgress:element(),roundPlayerAvatars:element(['hidden']),game:element(),wheel:element(),answers:element()};
 const ctx=vm.createContext({$:id=>els[id],window:{},me:'Sen',onlinePlayers:{Sen:{avatar:0}},bots:[],AVATARS:[0,1,2,3,4],roundState:{phase:'round'},submittedPlayers:{},netAnswers:{},votingDone:{},avatarSvg:id=>'<svg data-id="'+id+'"></svg>',avatarIdFor:n=>ctx.onlinePlayers[n]?.avatar??0});
 vm.runInContext(html.slice(html.indexOf('function esc(s)'),html.indexOf('function esc(s)')+html.slice(html.indexOf('function esc(s)')).indexOf('\n')),ctx);
 const source=html.slice(html.indexOf('function renderLiveProgress()'),html.indexOf('\nfunction ',html.indexOf('function renderLiveProgress()')+1));
 vm.runInContext(source,ctx);
 return {ctx,els,avatars:els.roundPlayerAvatars,box:els.livePlayerProgress};
}
test('Round HUD is empty in solo game and excludes current player in multiplayer',()=>{
 const {ctx,avatars,box}=fixture();
 ctx.renderLiveProgress();assert.ok(avatars.classList.contains('hidden'));assert.ok(box.classList.contains('hidden'));
 ctx.onlinePlayers['Misafir & "1"']={avatar:3};ctx.bots=[{name:'Bot 1',avatar:4}];
 ctx.renderLiveProgress();assert.ok(!avatars.classList.contains('hidden'));assert.ok(box.classList.contains('hidden'));
 assert.match(avatars.innerHTML,/data-round-player="Misafir &amp; &quot;1&quot;"/);assert.match(avatars.innerHTML,/data-id="3"/);
 assert.match(avatars.innerHTML,/data-round-player="Bot 1"/);assert.doesNotMatch(avatars.innerHTML,/data-round-player="Sen"|round-submitted-tick|Yazıyor/);
 ctx.submittedPlayers['Misafir & "1"']=true;ctx.roundState.phase='waiting-players';ctx.renderLiveProgress();
 assert.equal((avatars.innerHTML.match(/round-submitted-tick/g)||[]).length,1);
 assert.match(avatars.innerHTML,/data-submitted="true"/);
 ctx.submittedPlayers={};ctx.roundState.phase='round';ctx.renderLiveProgress();assert.doesNotMatch(avatars.innerHTML,/round-submitted-tick/);
 ctx.netAnswers['Bot 1']=[{cat:'İsim',val:'Ali'}];ctx.renderLiveProgress();assert.equal((avatars.innerHTML.match(/round-submitted-tick/g)||[]).length,1);
});
test('Crowded HUD wraps and clears for wheel, vote and results',()=>{
 const {ctx,els,avatars,box}=fixture();
 for(let i=1;i<10;i++)ctx.onlinePlayers['Oyuncu '+i]={avatar:i};
 ctx.renderLiveProgress();assert.ok(avatars.classList.contains('many-players'));assert.equal((avatars.innerHTML.match(/data-round-player=/g)||[]).length,9);
 els.answers.classList.add('hidden-answers');ctx.renderLiveProgress();assert.ok(avatars.classList.contains('hidden'));assert.equal(avatars.innerHTML,'');
 els.answers.classList.remove('hidden-answers');ctx.roundState.phase='voting';ctx.renderLiveProgress();assert.ok(avatars.classList.contains('hidden'));assert.ok(!box.classList.contains('hidden'));assert.match(box.innerHTML,/Oyluyor/);
 ctx.roundState.phase='results';ctx.renderLiveProgress();assert.ok(box.classList.contains('hidden'));
});
test('Avatar group is inside timer HUD, exactly 28px with green tick and paper theme',()=>{
 assert.match(html,/id="timerFill"[^>]*><\/div><\/div><div id="roundPlayerAvatars"/);
 assert.match(html,/\.round-player-avatar\{[^}]*width:28px;height:28px/);
 assert.match(html,/\.round-submitted-tick\{[^}]*background:#23834d/);
 assert.match(html,/name="theme-color" content="#FBFAF4"/);
 assert.match(html,/id="muteBtn"[^>]*><svg class="sound-ink"/);
});
