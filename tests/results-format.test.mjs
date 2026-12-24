import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../isim-sehir/legacy.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('function formatPoints(value)'),html.indexOf('function showResults('));
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const scope=vm.createContext({esc,me:'Host'});
vm.runInContext(source,scope);
test('Point display rounds fractional results without changing underlying values',()=>{
 assert.equal(scope.formatPoints(32-25.33),'6.67');
 assert.equal(scope.formatPoints(2.000000000000002),'2');
 assert.equal(scope.formatPoints(10/3),'3.33');
});
test('Round ranking uses cumulative scores, highlights only own row and hides for solo',()=>{
 const rows=[{name:'Other',score:150},{name:'Host',score:150},{name:'<test>',score:80.33333}];
 const result=scope.renderRoundRanking(rows,3);
 assert.match(result,/Other<\/span><span class="leader-gain">150/);
 assert.match(result,/is-self" aria-current="true"><span class="rank">1\.<\/span><span class="leader-name">Sen/);
 assert.match(result,/3\.<\/span><span class="leader-name">&lt;test&gt;<\/span><span class="leader-gain">80\.33/);
 assert.equal(scope.renderRoundRanking(rows,1),'');
 assert.equal(rows[2].score,80.33333);
});
test('Answer summary displays vote counts, duplicate and points; zero and blank remain visible',()=>{
 let row=scope.renderRoundAnswer({cat:'Şehir',answer:'Yalova',points:5,yes:2,no:0,duplicateCount:2});
 assert.match(row,/Şehir · <strong>Yalova<\/strong>/);
 assert.match(row,/2 kabul · 0 ret · aynı cevap/);
 assert.match(row,/answer-points correct">\+5/);
 assert.doesNotMatch(row,/Kabul edildi|Çoğunluk doğru|Puan bölündü/);
 row=scope.renderRoundAnswer({cat:'Hayvan',answer:'<x>',points:0,yes:0,no:2});
 assert.match(row,/&lt;x&gt;/);assert.match(row,/answer-points wrong">0/);assert.match(row,/0 kabul · 2 ret/);
 row=scope.renderRoundAnswer({cat:'Eşya',answer:'Cevap yok',points:0});
 assert.match(row,/Cevap yok/);assert.match(row,/0 kabul · 0 ret/);
});
test('Theme color and line icons match notebook paper',()=>{
 assert.deepEqual([...html.matchAll(/<meta name="theme-color" content="([^"]+)"/g)].map(m=>m[1]),['#FBFAF4']);
 const rules=scope.renderRoundRules();
 assert.equal((rules.match(/<svg/g)||[]).length,2);
 assert.doesNotMatch(rules,/✨|👥/);
 assert.match(rules,/Benzersiz doğru/);assert.match(rules,/puan bölünür/);
});
