import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
const formatter=html.match(/function formatPoints\(value\)\{[\s\S]*?\n\}/)?.[0];
const statusExpr=html.split('\n').find(line=>line.includes('2. oyuncuyla fark:')&&line.includes("$('status').textContent"));
assert.ok(formatter && statusExpr);
test('Leader gap display rounds floating-point differences without changing scores',()=>{
 const status={};const leader={name:'Bot 5',score:25.33};const scope=vm.createContext({$:()=>status,esc:x=>x,roomParticipants:new Set(['Host','Bot 5']),iAmLeader:true,leader,myScore:32,gap:32-25.33});
 vm.runInContext(formatter+'\n'+statusExpr,scope);
 assert.equal(status.textContent,'🔥 Lider sensin · 2. oyuncuyla fark: 6.67 puan');
 assert.equal(scope.myScore,32);
 scope.iAmLeader=false;scope.leader={name:'Bot 5',score:32};scope.myScore=25.33;
 vm.runInContext(statusExpr,scope);
 assert.equal(status.textContent,'📊 Lider: Bot 5 · Liderle fark: 6.67 puan');
 assert.equal(vm.runInContext('formatPoints(2.000000000000002)',scope),'2');
 scope.roomParticipants=new Set(['Host']);vm.runInContext(statusExpr,scope);assert.equal(status.textContent,'');
});
