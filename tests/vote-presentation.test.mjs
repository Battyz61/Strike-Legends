import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
const fn=name=>html.match(new RegExp('function '+name+'\\([^\\n]*\\)\\{[\\s\\S]*?\\n\\}'))?.[0];
function makeRow(){
 const chip=(voter,state)=>({dataset:{voter},classList:{contains:s=>s===state},setAttribute(k,v){this[k]=v}});
 const buttons=['yes','no'].map(action=>({dataset:{voteAction:action},count:{},querySelector:()=>null,setAttribute(k,v){this[k]=v}}));
 for(const b of buttons)b.querySelector=()=>b.count;
 const chips=[chip('Bot 1','yes'),chip('Ayşe','no'),chip('Sen','pending')];
 const row={dataset:{answer:'Batuhan'},querySelectorAll:s=>s==='.player-vote'?chips:buttons};
 return {row,chips,buttons};
}
test('Vote presentation shows real names, hides scores before voting and exposes selection',()=>{
 const {row,chips,buttons}=makeRow();
 const votingDone={};const scope=vm.createContext({row,votingDone,me:'Batuhan'});
 vm.runInContext(fn('updateVotePresentation')+'\nupdateVotePresentation(row)',scope);
 assert.equal(buttons[0].count.hidden,true);
 assert.equal(chips[0].textContent,'✓ Bot 1');
 assert.equal(chips[1]['aria-label'],'Ayşe: Ret');
 assert.equal(chips[2].textContent,'· Sen');
 row.dataset.vote='no';
 chips[2].classList.contains=s=>s==='no';
 vm.runInContext('updateVotePresentation(row)',scope);
 assert.equal(buttons[0].count.hidden,false);
 assert.equal(buttons[0].count.textContent,'1');
 assert.equal(buttons[1].count.textContent,'2');
 assert.equal(buttons[1]['aria-pressed'],'true');
 assert.equal(buttons[0]['aria-pressed'],'false');
 votingDone.Batuhan=true;
 vm.runInContext('updateVotePresentation(row)',scope);
 assert.ok(buttons.every(b=>b.disabled));
 assert.equal(row.dataset.vote,'no');
});
test('Late submission status cannot overwrite voting or results',()=>{
 const status={textContent:'Değerlendirmen: 1/8'};
 const scope=vm.createContext({$:()=>status,onlinePlayers:{Batuhan:{}},submittedPlayers:{Batuhan:true},roundState:{phase:'voting'},isHost:false,me:'Batuhan'});
 vm.runInContext(fn('updateSubmissionStatus')+'\nupdateSubmissionStatus()',scope);
 assert.equal(status.textContent,'Değerlendirmen: 1/8');
 scope.roundState.phase='waiting-players';
 vm.runInContext('updateSubmissionStatus()',scope);
 assert.match(status.textContent,/1\/1 oyuncu gönderdi/);
});
test('Votes cannot be changed locally after submission',()=>{
 const scope=vm.createContext({roundState:{phase:'voting'},votingDone:{Batuhan:true},me:'Batuhan',btn:{closest(){throw Error('Should not reach row')}}});
 vm.runInContext(fn('vote')+'\nvote(btn,true)',scope);
 assert.match(fn('completeVoting'),/votingDone\[me\]=true;\s*myRows\.forEach\(updateVotePresentation\)/);
});
