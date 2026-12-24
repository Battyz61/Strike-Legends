import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
const extract=name=>html.match(new RegExp('function '+name+'\\([^\\n]*\\)\\{[\\s\\S]*?\\n\\}'))?.[0];
const json=x=>JSON.parse(JSON.stringify(x));
test('Host roster is separate from human participants; guest restores real bot names and avatars',()=>{
 const scope=vm.createContext({bots:[{name:'Bot 3',avatar:7,score:5,answers:[{cat:'İsim',val:'Ali'}]}], onlinePlayers:{Host:{avatar:0},Guest:{avatar:2}},netAnswers:{'Bot 3':[{cat:'İsim',val:'Ali'}]},isHost:true});
 vm.runInContext(html.split('\n').find(line=>line.startsWith('function botRoster(){'))+'\n'+extract('applyBotRoster')+'\n'+extract('playerSnapshot'),scope);
 const snap=json(vm.runInContext('playerSnapshot()',scope));
 assert.deepEqual(snap.players,['Host','Guest']);
 assert.deepEqual(snap.bots,[{name:'Bot 3',avatar:7,score:5}]);
 scope.isHost=false;scope.bots=[];scope.snapshot=snap;
 vm.runInContext('applyBotRoster(snapshot.bots)',scope);
 assert.equal(scope.bots[0].name,'Bot 3');assert.equal(scope.bots[0].answers[0].val,'Ali');
 vm.runInContext('applyBotRoster(undefined)',scope);
 assert.equal(scope.bots.length,1);
 vm.runInContext('applyBotRoster([])',scope);assert.equal(scope.bots.length,0);
});
test('Bot identity remains canonical after removing an earlier numbered bot',()=>{
 const scope=vm.createContext({bots:[{name:'Bot 2',avatar:6},{name:'Bot 4',avatar:1}],me:'Host',onlinePlayers:{Host:{}},myAvatar:0,remoteVotes:{},letterNow:'A',esc:s=>String(s),avatarSvg:()=>'',avatarIdFor:()=>0,row:{dataset:{owner:'bot0',answer:'Bot 2'}}});
 vm.runInContext(extract('canonicalAnswerOwner')+'\n'+extract('localAnswerOwner')+'\n'+extract('voteRow'),scope);
 assert.equal(vm.runInContext('canonicalAnswerOwner(row)',scope),'Bot 2');
 assert.equal(vm.runInContext("localAnswerOwner('Bot 4')",scope),'bot1');
 const markup=vm.runInContext("voteRow('bot0',{cat:'İsim',val:'Ali'})",scope);
 assert.match(markup,/data-answer="Bot 2"/);
 assert.match(markup,/data-voter="Bot 4"/);
 assert.doesNotMatch(markup,/data-voter="Bot 1"/);
});
test('Guest submission cannot overwrite voting and completed guest votes are rejected by host',()=>{
 assert.match(html,/if\(roundState\?\.phase==='waiting-players'\)\$\('status'\)\.textContent='✅ Host cevabını aldı/);
 assert.match(html,/onlinePlayers\[data\.voter\]\?\.conn!==conn\|\|votingDone\[data\.voter\]/);
 assert.match(html,/if\(isHost\)bots\.forEach\(b=>\{if\(!netAnswers\[b\.name\]\)/);
});
