// Optional integration smoke test. Never log request headers, prompts or upstream errors.
import {handleAi} from '../cloudflare/ai-info.js';
import assert from 'node:assert/strict';
const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.log('SKIP Gemini integration (no test key configured)');
  process.exit(0);
}
let calls = 0;
const fetchImpl = async (url, init) => {
  assert.equal(new URL(url).origin,'https://generativelanguage.googleapis.com');
  calls++;
  return fetch(url,init);
};
for(const [category,answer,letter] of [
  ['Eşya','Şemsiye','Ş'], ['Eşya','şemsiye','ş'], ['Hayvan','Kalem','K'],
  ['Hayvan','Kaplumbaa','K'], ['Bitki','Çay','Ç']
]){
  const before=calls;
  const res=await handleAi(new Request('https://example.test/api/ai-info',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({category,answer,letter})
  }),{GEMINI_API_KEY:key},null,{fetchImpl,edgeCache:null});
  const data=await res.json();
  const verdict=data.analysis?.uygunluk;
  console.log(category,answer,res.status,res.headers.get('x-ai-cache'),verdict);
  assert.equal(res.status,200);
  assert.ok(['Uygun görünüyor','Uygun görünmüyor','Tartışmalı'].includes(verdict));
  if(answer==='Şemsiye'){assert.ok(calls>0);assert.equal(verdict,'Uygun görünüyor')}
  if(answer==='şemsiye'){assert.equal(calls,before);assert.equal(res.headers.get('x-ai-cache'),'HIT-MEMORY')}
  if(answer==='Kalem')assert.equal(verdict,'Uygun görünmüyor');
}
