import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import worker from '../cloudflare/worker.js';
import {
  handleAi,
  resetAiRuntimeState,
  checkStartingLetter,
  evaluateDeterministic,
  postProcessAiResult,
  buildAiCacheKey,
  letterCount,
  MODEL_CANDIDATES
} from '../cloudflare/ai-info.js';

beforeEach(() => {
  resetAiRuntimeState();
});

function makeAiRequest(body, headers = {}, url = 'https://isim-sehir.example.test/api/ai-info') {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
}

function geminiOkResponse(payloadObj) {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify(payloadObj) }]
          }
        }
      ]
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

function makeFakeEdgeCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      store.set(req.url, res.clone());
    }
  };
}

// ============================================================================
// 1. Turkish Starting Letter & Diacritic Normalization
// ============================================================================

test('Turkish starting-letter checks handle İ/I, circumflexes, combining marks, and outer punctuation', () => {
  assert.equal(checkStartingLetter('İstanbul', 'İ').status, 'EXACT_MATCH');
  assert.equal(checkStartingLetter('istanbul', 'İ').status, 'EXACT_MATCH');
  assert.equal(checkStartingLetter('I\u0307stanbul', 'İ').status, 'EXACT_MATCH');
  assert.equal(checkStartingLetter('i\u0307zmir', 'İ').status, 'EXACT_MATCH');
  assert.equal(checkStartingLetter('Isparta', 'I').status, 'EXACT_MATCH');
  assert.equal(checkStartingLetter('ısparta', 'I').status, 'EXACT_MATCH');
  assert.equal(checkStartingLetter('Âdem', 'A').status, 'EXACT_MATCH');
  assert.equal(checkStartingLetter('Îsa', 'İ').status, 'EXACT_MATCH');
  assert.equal(checkStartingLetter('"Ankara"', 'A').status, 'EXACT_MATCH');

  // Possible ASCII-keyboard omission or I/İ dot typo
  assert.equal(checkStartingLetter('Istanbul', 'İ').status, 'DIACRITIC_TYPO_POSSIBLE');
  assert.equal(checkStartingLetter('Canakkale', 'Ç').status, 'DIACRITIC_TYPO_POSSIBLE');
  assert.equal(checkStartingLetter('Sanliurfa', 'Ş').status, 'DIACRITIC_TYPO_POSSIBLE');
  assert.equal(checkStartingLetter('İsparta', 'I').status, 'DIACRITIC_TYPO_POSSIBLE');

  // Strict mismatches
  assert.equal(checkStartingLetter('Bursa', 'A').status, 'MISMATCH');
  assert.equal(checkStartingLetter('Şeftali', 'S').status, 'MISMATCH');
  assert.equal(checkStartingLetter('Çilek', 'C').status, 'MISMATCH');
  assert.equal(checkStartingLetter('Ördek', 'O').status, 'MISMATCH');
  assert.equal(checkStartingLetter('Üzüm', 'U').status, 'MISMATCH');
  assert.equal(checkStartingLetter('12345', 'A').status, 'NO_LETTERS_IN_ANSWER');
});

// ============================================================================
// 2. Deterministic Turkish Category Verification (Zero API Calls)
// ============================================================================

test('Deterministic fast-path validates Turkish provinces, districts, countries, continents, and products with 0 API calls', async () => {
  let apiCalls = 0;
  const fetchImpl = async () => {
    apiCalls++;
    throw new Error('Gemini should not be called for deterministic cases');
  };
  const env = { GEMINI_API_KEY: 'test-key' };
  const run = (category, letter, answer) =>
    handleAi(makeAiRequest({ category, letter, answer }), env, null, { fetchImpl, edgeCache: null });

  // Valid Turkish province
  let res = await run('Şehir', 'A', 'Ankara');
  let json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-ai-cache'), 'DETERMINISTIC');
  assert.equal(json.analysis.uygunluk, 'Uygun görünüyor');
  assert.equal(json.analysis.guven, 'Yüksek');

  // Turkish I/İ traps on provinces
  json = await (await run('Şehir', 'I', 'Istanbul')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');
  assert.match(json.analysis.gerekce, /İ/);

  json = await (await run('Şehir', 'I', 'Izmir')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');

  json = await (await run('Şehir', 'İ', 'Isparta')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');

  json = await (await run('Şehir', 'C', 'Canakkale')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');

  // Valid ASCII-folded diacritic typos on provinces
  json = await (await run('Şehir', 'İ', 'Istanbul')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünüyor');
  assert.equal(json.analysis.guven, 'Orta');
  assert.match(json.analysis.gerekce, /İstanbul/);

  json = await (await run('Şehir', 'Ç', 'Canakkale')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünüyor');
  assert.match(json.analysis.gerekce, /Çanakkale/);

  json = await (await run('Şehir', 'I', 'İsparta')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünüyor');
  assert.match(json.analysis.gerekce, /Isparta/);

  // Province under Ülke -> rejected
  json = await (await run('Ülke', 'T', 'Trabzon')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');

  // Districts under Şehir -> rejected
  for (const [letter, dist] of [['A', 'Alanya'], ['B', 'Bodrum'], ['K', 'Kadıköy'], ['T', 'Tarsus']]) {
    json = await (await run('Şehir', letter, dist)).json();
    assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor', `${dist} should be rejected as district`);
    assert.match(json.analysis.gerekce, /ilçe/i);
  }

  // Continents -> rejected for Ülke and Şehir, while Avustralya is valid for Ülke
  json = await (await run('Ülke', 'A', 'Avrupa')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');
  json = await (await run('Ülke', 'A', 'Avustralya')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünüyor');

  // Country under Şehir -> rejected
  json = await (await run('Şehir', 'A', 'Almanya')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');

  // Animal/Plant products & fruit-tree ambiguity
  json = await (await run('Hayvan', 'S', 'Süt')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');
  json = await (await run('Bitki', 'U', 'Un')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');
  json = await (await run('Bitki', 'E', 'Elma')).json();
  assert.equal(json.analysis.uygunluk, 'Tartışmalı');
  json = await (await run('Bitki', 'S', 'Seftali')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');

  // Wrong letter & gibberish & non-letter answers
  json = await (await run('Hayvan', 'A', 'Kedi')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');
  json = await (await run('İsim', 'A', 'aaaa')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');
  json = await (await run('İsim', 'A', '123')).json();
  assert.equal(json.analysis.uygunluk, 'Uygun görünmüyor');

  assert.equal(apiCalls, 0);
});

test('3 harfli kelime and 8 harfli kelime enforce exact Unicode letter counts and reject gibberish properly', () => {
  assert.equal(letterCount('arı'), 3);
  assert.equal(letterCount('a-b-c'), 3);
  assert.equal(letterCount('sandalye'), 8);
  assert.equal(letterCount('İ\u0307stanbul'), 8);

  // Wrong lengths, spaces, digits -> deterministic reject
  assert.equal(evaluateDeterministic('3 harfli kelime', 'elma', 'E')?.analysis.uygunluk, 'Uygun görünmüyor');
  assert.equal(evaluateDeterministic('3 harfli kelime', 'el a', 'E')?.analysis.uygunluk, 'Uygun görünmüyor');
  assert.equal(evaluateDeterministic('3 harfli kelime', 'a12', 'A')?.analysis.uygunluk, 'Uygun görünmüyor');
  assert.equal(evaluateDeterministic('3 harfli kelime', 'aaa', 'A')?.analysis.uygunluk, 'Uygun görünmüyor');
  assert.equal(evaluateDeterministic('8 harfli kelime', 'sandaly', 'S')?.analysis.uygunluk, 'Uygun görünmüyor');

  // Valid length proceeds to AI (deterministic returns null)
  assert.equal(evaluateDeterministic('3 harfli kelime', 'arı', 'A'), null);
  assert.equal(evaluateDeterministic('8 harfli kelime', 'sandalye', 'S'), null);

  // Guardrail repairs false letter-count claim by Gemini for a valid word
  const repaired = postProcessAiResult(
    {
      uygunluk: 'Uygun görünmüyor',
      guven: 'Yüksek',
      biliniyorMu: true,
      yazimHatasiVarMi: false,
      duzeltilmisHali: 'arı',
      gerekce: 'Arı 4 harfli olduğu için uygun değil.',
      bilgi: 'Arı bal yapan bir böcektir.'
    },
    '3 harfli kelime',
    'arı',
    'A',
    checkStartingLetter('arı', 'A')
  );
  assert.equal(repaired.analysis.uygunluk, 'Uygun görünüyor');

  // Guardrail MUST NOT override a gibberish rejection just because "3 harfli" appears in explanation
  const keptReject = postProcessAiResult(
    {
      uygunluk: 'Uygun görünmüyor',
      guven: 'Yüksek',
      biliniyorMu: false,
      yazimHatasiVarMi: false,
      duzeltilmisHali: '',
      gerekce: '3 harfli olsa da Türkçede anlamlı bir kelime değildir.',
      bilgi: 'Bkl Türkçede geçerli bir kelime değildir.'
    },
    '3 harfli kelime',
    'bkl',
    'B',
    checkStartingLetter('bkl', 'B')
  );
  assert.equal(keptReject.analysis.uygunluk, 'Uygun görünmüyor');
});

// ============================================================================
// 3. Anti-Hallucination & Rare/Uncertain Words
// ============================================================================

test('Rare/unknown words and low-confidence answers are marked Tartışmalı without hallucinated certainty', () => {
  // biliniyorMu: false must force Tartışmalı + Düşük and avoid fabricated certainty
  const rare = postProcessAiResult(
    {
      uygunluk: 'Uygun görünüyor',
      guven: 'Orta',
      biliniyorMu: false,
      yazimHatasiVarMi: false,
      duzeltilmisHali: '',
      gerekce: 'Yöresel bir bitki adı olabilir.',
      bilgi: 'Kıvrımpat, Anadolu dağlarında yetişen sarı çiçekli bir bitkidir.'
    },
    'Bitki',
    'Kıvrımpat',
    'K',
    checkStartingLetter('Kıvrımpat', 'K')
  );
  assert.equal(rare.analysis.uygunluk, 'Tartışmalı');
  assert.equal(rare.analysis.guven, 'Düşük');
  assert.match(rare.text, /doğrulanabilir bilgi bulunamadı/i);
  assert.equal(rare.text.includes('Anadolu dağlarında'), false);

  // Low confidence with hard fit verdict -> downgraded to Tartışmalı
  const lowConf = postProcessAiResult(
    {
      uygunluk: 'Uygun görünüyor',
      guven: 'Düşük',
      biliniyorMu: true,
      yazimHatasiVarMi: false,
      duzeltilmisHali: 'Zerdali',
      gerekce: 'Bitki olarak kullanılabilir.',
      bilgi: 'Zerdali kayısının bir türüdür.'
    },
    'Bitki',
    'Zerdali',
    'Z',
    checkStartingLetter('Zerdali', 'Z')
  );
  assert.equal(lowConf.analysis.uygunluk, 'Tartışmalı');
  assert.equal(lowConf.analysis.guven, 'Düşük');

  // Contradiction between gerekce and bilgi -> forced Tartışmalı
  const contra = postProcessAiResult(
    {
      uygunluk: 'Uygun görünmüyor',
      guven: 'Yüksek',
      biliniyorMu: true,
      yazimHatasiVarMi: false,
      duzeltilmisHali: 'Lale',
      gerekce: 'Lale bir bitki değildir.',
      bilgi: 'Lale soğanlı bir bitki türüdür.'
    },
    'Bitki',
    'Lale',
    'L',
    checkStartingLetter('Lale', 'L')
  );
  assert.equal(contra.analysis.uygunluk, 'Tartışmalı');
  assert.equal(contra.analysis.guven, 'Düşük');
});

// ============================================================================
// 4. Typo Evaluation & Canonical Turkish First-Letter Enforcement
// ============================================================================

test('Typo guardrails handle minor misspellings fairly while catching canonical first-letter mismatches', () => {
  // Minor typo unfairly rejected only for spelling -> softened to Tartışmalı
  const softTypo = postProcessAiResult(
    {
      uygunluk: 'Uygun görünmüyor',
      guven: 'Orta',
      biliniyorMu: true,
      yazimHatasiVarMi: true,
      duzeltilmisHali: 'Kaplumbağa',
      gerekce: 'Yazım hatası nedeniyle yanlış yazılmış.',
      bilgi: 'Kaplumbağa kabuklu bir sürüngen hayvandır.'
    },
    'Hayvan',
    'Kaplumbga',
    'K',
    checkStartingLetter('Kaplumbga', 'K')
  );
  assert.equal(softTypo.analysis.uygunluk, 'Tartışmalı');
  assert.match(softTypo.analysis.gerekce, /Kaplumbağa/);

  // ASCII diacritic omission on first letter when canonical word starts with target letter ('Sempanze' -> 'Şempanze' for 'Ş')
  const firstLetterTypo = postProcessAiResult(
    {
      uygunluk: 'Uygun görünmüyor',
      guven: 'Orta',
      biliniyorMu: true,
      yazimHatasiVarMi: true,
      duzeltilmisHali: 'Şempanze',
      gerekce: 'S harfiyle yazılmış.',
      bilgi: 'Şempanze primatlar takımından zeki bir memeli hayvandır.'
    },
    'Hayvan',
    'Sempanze',
    'Ş',
    checkStartingLetter('Sempanze', 'Ş')
  );
  assert.equal(firstLetterTypo.analysis.uygunluk, 'Uygun görünüyor');
  assert.equal(firstLetterTypo.analysis.guven, 'Orta');

  // Canonical word starts with WRONG letter ('Cem' under 'Ç') -> rejected!
  const wrongCanonical = postProcessAiResult(
    {
      uygunluk: 'Uygun görünüyor',
      guven: 'Yüksek',
      biliniyorMu: true,
      yazimHatasiVarMi: false,
      duzeltilmisHali: 'Cem',
      gerekce: 'Yaygın bir erkek ismidir.',
      bilgi: 'Cem Türkçede yaygın bir erkek ismidir.'
    },
    'İsim',
    'Cem',
    'Ç',
    checkStartingLetter('Cem', 'Ç')
  );
  assert.equal(wrongCanonical.analysis.uygunluk, 'Uygun görünmüyor');
  assert.match(wrongCanonical.analysis.gerekce, /Ç/);
});

// ============================================================================
// 5. Caching, In-Flight Deduplication & Free API Quota Protection
// ============================================================================

test('Multi-tier cache (memory + edge) and in-flight deduplication protect Gemini quota', async () => {
  let geminiCalls = 0;
  let releaseFirst;
  const gate = new Promise(resolve => {
    releaseFirst = resolve;
  });

  const fetchImpl = async () => {
    geminiCalls++;
    await gate;
    return geminiOkResponse({
      uygunluk: 'Uygun görünüyor',
      guven: 'Yüksek',
      biliniyorMu: true,
      yazimHatasiVarMi: false,
      duzeltilmisHali: 'Kaplumbağa',
      gerekce: 'Kaplumbağa K harfiyle başlayan bir hayvandır.',
      bilgi: 'Kaplumbağa, sert kabuğuyla tanınan bir sürüngen türüdür.'
    });
  };

  const env = { GEMINI_API_KEY: 'test-key' };
  const edgeCache = makeFakeEdgeCache();

  // 5 concurrent identical requests (with case/whitespace/quote variations) -> 1 Gemini call!
  const concurrent = [
    handleAi(makeAiRequest({ category: 'Hayvan', letter: 'K', answer: 'Kaplumbağa' }), env, null, { fetchImpl, edgeCache }),
    handleAi(makeAiRequest({ category: 'hayvan', letter: 'k', answer: '  kaplumbağa ' }), env, null, { fetchImpl, edgeCache }),
    handleAi(makeAiRequest({ category: 'HAYVAN', letter: 'K', answer: '"KAPLUMBAĞA"' }), env, null, { fetchImpl, edgeCache }),
    handleAi(makeAiRequest({ category: 'Hayvan', letter: 'K', answer: 'Kaplumbağa' }), env, null, { fetchImpl, edgeCache }),
    handleAi(makeAiRequest({ category: 'Hayvan', letter: 'K', answer: 'kaplumbağa' }), env, null, { fetchImpl, edgeCache })
  ];
  releaseFirst();
  const responses = await Promise.all(concurrent);
  assert.equal(geminiCalls, 1);
  for (const r of responses) {
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.analysis.uygunluk, 'Uygun görünüyor');
  }
  assert.equal(responses[0].headers.get('x-ai-cache'), 'MISS');
  assert.equal(responses[1].headers.get('x-ai-cache'), 'DEDUP');

  // Next request hits isolate memory cache -> 0 new calls
  const memRes = await handleAi(
    makeAiRequest({ category: 'Hayvan', letter: 'K', answer: 'kaplumbağa' }),
    env,
    null,
    { fetchImpl, edgeCache }
  );
  assert.equal(memRes.headers.get('x-ai-cache'), 'HIT-MEMORY');
  assert.equal(geminiCalls, 1);

  // Simulate cold isolate (memory cleared) -> hits Edge Cache -> 0 new calls!
  resetAiRuntimeState();
  const edgeRes = await handleAi(
    makeAiRequest({ category: 'Hayvan', letter: 'K', answer: 'Kaplumbağa' }),
    env,
    null,
    { fetchImpl, edgeCache }
  );
  assert.equal(edgeRes.headers.get('x-ai-cache'), 'HIT-EDGE');
  assert.equal(geminiCalls, 1);
});

test('Model 429 cooldown skips rate-limited primary model and protects quota on subsequent calls', async () => {
  const callsByModel = [];
  let now = 1_000_000;
  const fetchImpl = async url => {
    const model = MODEL_CANDIDATES.find(m => url.includes(m)) || 'unknown';
    callsByModel.push(model);
    if (model === MODEL_CANDIDATES[0]) {
      return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), {
        status: 429,
        headers: { 'retry-after': '30' }
      });
    }
    return geminiOkResponse({
      uygunluk: 'Uygun görünüyor',
      guven: 'Yüksek',
      biliniyorMu: true,
      yazimHatasiVarMi: false,
      duzeltilmisHali: 'Kalem',
      gerekce: 'Kalem K harfiyle başlayan bir eşyadır.',
      bilgi: 'Kalem yazı yazmaya veya çizim yapmaya yarayan bir araçtır.'
    });
  };

  const env = { GEMINI_API_KEY: 'test-key' };
  // First call tries model[0] (gets 429 -> cooled down), falls back to model[1] (succeeds)
  const r1 = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'K', answer: 'Kalem' }), env, null, {
    fetchImpl,
    nowFn: () => now,
    sleepFn: async () => {},
    edgeCache: null
  });
  assert.equal(r1.status, 200);
  assert.deepEqual(callsByModel, [MODEL_CANDIDATES[0], MODEL_CANDIDATES[1]]);

  // Second uncached call 5 seconds later skips cooled-down model[0] directly!
  now += 5000;
  const r2 = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'K', answer: 'Kitap' }), env, null, {
    fetchImpl,
    nowFn: () => now,
    sleepFn: async () => {},
    edgeCache: null
  });
  assert.equal(r2.status, 200);
  assert.deepEqual(callsByModel, [MODEL_CANDIDATES[0], MODEL_CANDIDATES[1], MODEL_CANDIDATES[1]]);
});

test('Errors are never cached, timeout falls back cleanly, and per-IP burst rate limit only limits uncached Gemini calls', async () => {
  let failOnce = true;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (failOnce) {
      return new Response(JSON.stringify({ error: { message: 'Temporary error' } }), { status: 500 });
    }
    return geminiOkResponse({
      uygunluk: 'Uygun görünüyor',
      guven: 'Yüksek',
      biliniyorMu: true,
      yazimHatasiVarMi: false,
      duzeltilmisHali: 'Masa',
      gerekce: 'Masa M harfiyle başlayan bir eşyadır.',
      bilgi: 'Masa üzerinde çalışılan veya yemek yenilen mobilyadır.'
    });
  };

  const env = { GEMINI_API_KEY: 'test-key' };
  const edgeCache = makeFakeEdgeCache();
  const rErr = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'M', answer: 'Masa' }), env, null, {
    fetchImpl,
    sleepFn: async () => {},
    edgeCache
  });
  assert.equal(rErr.status, 502);
  assert.equal(edgeCache.store.size, 0);

  // Retry succeeds after outage clears
  failOnce = false;
  const rOk = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'M', answer: 'Masa' }), env, null, {
    fetchImpl,
    sleepFn: async () => {},
    edgeCache
  });
  assert.equal(rOk.status, 200);

  // Per-IP burst limit blocks excess uncached calls with 429, while deterministic & cached stay 200
  const ipHeaders = { 'cf-connecting-ip': '203.0.113.42' };
  for (let i = 0; i < 24; i++) {
    const r = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'M', answer: `Mobilya${i}` }, ipHeaders), env, null, {
      fetchImpl,
      sleepFn: async () => {},
      edgeCache
    });
    assert.equal(r.status, 200);
  }
  const limited = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'M', answer: 'MobilyaOverflow' }, ipHeaders), env, null, {
    fetchImpl,
    sleepFn: async () => {},
    edgeCache
  });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, 'AI_RATE_LIMITED');

  // Cached and deterministic still succeed immediately despite IP burst limit!
  const detStillOk = await handleAi(makeAiRequest({ category: 'Şehir', letter: 'A', answer: 'Ankara' }, ipHeaders), env, null, {
    fetchImpl,
    edgeCache
  });
  assert.equal(detStillOk.status, 200);
  const cachedStillOk = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'M', answer: 'Masa' }, ipHeaders), env, null, {
    fetchImpl,
    edgeCache
  });
  assert.equal(cachedStillOk.status, 200);
});

test('Worker preserves non-AI routing (/legacy redirect, /api/ai-info method guard, 503 when unconfigured)', async () => {
  const redirectRes = await worker.fetch(new Request('https://isim-sehir.example.test/legacy?room=123456'), {});
  assert.equal(redirectRes.status, 301);
  assert.equal(redirectRes.headers.get('location'), 'https://isim-sehir.example.test/?room=123456');

  const getRes = await worker.fetch(new Request('https://isim-sehir.example.test/api/ai-info', { method: 'GET' }), {});
  assert.equal(getRes.status, 405);

  const deterministicRes = await worker.fetch(makeAiRequest({ category: 'Şehir', letter: 'S', answer: 'Samsun' }), {});
  assert.equal(deterministicRes.status, 200);
  assert.equal(deterministicRes.headers.get('x-ai-cache'), 'DETERMINISTIC');
  assert.equal((await deterministicRes.json()).analysis.uygunluk, 'Uygun görünüyor');
  const unconfRes = await worker.fetch(makeAiRequest({ category: 'Eşya', letter: 'M', answer: 'Masa' }), {});
  assert.equal(unconfRes.status, 503);
  assert.equal((await unconfRes.json()).error, 'AI_NOT_CONFIGURED');
});

// ============================================================================
// 6. Client-Side legacy.html AI Bilgisi Caching, Dedup & Error Resilience
// ============================================================================

test('legacy.html client AI logic normalizes Turkish cache keys, deduplicates concurrent clicks, prunes storage, and fails safely', async () => {
  const html = readFileSync(new URL('../isim-sehir/legacy.html', import.meta.url), 'utf8');
  const start = html.indexOf("const AI_INFO_CACHE_PREFIX='isimSehirAiV17:';");
  const end = html.indexOf('function voteRow(', start);
  assert.ok(start > 0 && end > start, 'Could not locate AI client block in legacy.html');
  const snippet = html.slice(start, end);

  const storageMap = new Map([['hostSession', '{"roomId":"123456"}']]);
  const localStorage = {
    get length() {
      return storageMap.size;
    },
    key(i) {
      return Array.from(storageMap.keys())[i] ?? null;
    },
    getItem(k) {
      return storageMap.has(k) ? storageMap.get(k) : null;
    },
    setItem(k, v) {
      storageMap.set(k, String(v));
    },
    removeItem(k) {
      storageMap.delete(k);
    }
  };

  let fetchCalls = 0;
  let fetchHandler = async () =>
    new Response(
      JSON.stringify({
        text: 'Kaplumbağa bir sürüngendir.',
        analysis: { uygunluk: 'Uygun görünüyor', guven: 'Yüksek', gerekce: 'K harfiyle başlayan bir hayvandır.' }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );

  const scope = {
    letterNow: 'K',
    esc: s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    localStorage,
    AbortController,
    setTimeout,
    clearTimeout,
    Map,
    Date,
    fetch: (...args) => {
      fetchCalls++;
      return fetchHandler(...args);
    }
  };
  vm.runInNewContext(snippet, scope);

  // Turkish-normalized cache keys match across case/spacing while preserving İ vs I
  assert.equal(
    scope.buildClientAiCacheKey('Şehir', 'İ', ' İstanbul '),
    scope.buildClientAiCacheKey('şehir', 'i', 'istanbul')
  );
  assert.notEqual(
    scope.buildClientAiCacheKey('Şehir', 'İ', 'İstanbul'),
    scope.buildClientAiCacheKey('Şehir', 'I', 'Isparta')
  );

  // Helper to create fake button + box + panel matching legacy.html DOM
  function makeButton(category, answer, letter = 'K') {
    const classes = new Set();
    const panel = { innerHTML: '' };
    const box = {
      dataset: {},
      isConnected: true,
      classList: {
        contains: c => classes.has(c),
        add: c => classes.add(c),
        toggle: (c, force) => {
          const next = force === undefined ? !classes.has(c) : Boolean(force);
          if (next) classes.add(c);
          else classes.delete(c);
          return next;
        }
      },
      querySelector: sel => (sel === '.ai-info-panel' ? panel : null)
    };
    const btn = {
      disabled: false,
      isConnected: true,
      textContent: '✦ AI Bilgisi',
      dataset: {
        aiCategory: encodeURIComponent(category),
        aiAnswer: encodeURIComponent(answer),
        aiLetter: encodeURIComponent(letter)
      },
      closest: sel => (sel === '.ai-info' ? box : null)
    };
    return { btn, box, panel };
  }

  // Concurrent clicks on two rows with same answer -> only 1 fetch!
  let release;
  const hold = new Promise(r => {
    release = r;
  });
  fetchHandler = async () => {
    await hold;
    return new Response(
      JSON.stringify({
        text: 'Kaplumbağa bir sürüngendir.',
        analysis: { uygunluk: 'Uygun görünüyor', guven: 'Yüksek', gerekce: 'Uygun.' }
      }),
      { status: 200 }
    );
  };
  const row1 = makeButton('Hayvan', 'Kaplumbağa', 'K');
  const row2 = makeButton('Hayvan', ' kaplumbağa ', 'K');
  const p1 = scope.toggleAiInfo(row1.btn);
  const p2 = scope.toggleAiInfo(row2.btn);
  release();
  await Promise.all([p1, p2]);
  assert.equal(fetchCalls, 1);
  assert.equal(row1.btn.textContent, '✦ Bilgiyi Gizle');
  assert.equal(row2.btn.textContent, '✦ Bilgiyi Gizle');
  assert.match(row1.panel.innerHTML, /YARDIMCI HAKEM/);
  assert.match(row1.panel.innerHTML, /Uygun görünüyor/);

  // Simulated 429 quota error -> graceful helper-referee notice, retryable, never throws
  fetchHandler = async () =>
    new Response(JSON.stringify({ error: 'AI_RATE_LIMITED' }), { status: 429 });
  const rowErr = makeButton('Eşya', 'Koltuk', 'K');
  await scope.toggleAiInfo(rowErr.btn);
  assert.equal(rowErr.btn.textContent, '✦ Tekrar Dene');
  assert.equal(rowErr.box.dataset.retry, '1');
  assert.match(rowErr.panel.innerHTML, /Oylamaya normal şekilde devam edebilirsin/);

  // Retry succeeds
  fetchHandler = async () =>
    new Response(
      JSON.stringify({
        text: 'Koltuk oturma eşyasıdır.',
        analysis: { uygunluk: 'Uygun görünüyor', guven: 'Yüksek', gerekce: 'K ile başlayan eşyadır.' }
      }),
      { status: 200 }
    );
  await scope.toggleAiInfo(rowErr.btn);
  assert.equal(rowErr.btn.textContent, '✦ Bilgiyi Gizle');
  assert.equal(rowErr.box.dataset.loaded, '1');

  // Disconnected DOM after round change does not crash
  const rowDetached = makeButton('İsim', 'Kerem', 'K');
  fetchHandler = async () => {
    rowDetached.box.isConnected = false;
    rowDetached.btn.isConnected = false;
    return new Response(JSON.stringify({ error: 'AI_REQUEST_FAILED' }), { status: 502 });
  };
  await scope.toggleAiInfo(rowDetached.btn);

  // Storage pruning preserves non-AI keys (e.g. multiplayer hostSession) and bounds AI keys
  for (let i = 0; i < 140; i++) {
    scope.writeClientAiCache(`isimSehirAiV17:eşya|K|test${i}`, {
      text: 'Test',
      analysis: { uygunluk: 'Uygun görünüyor', guven: 'Yüksek', gerekce: 'Test' }
    });
  }
  assert.equal(localStorage.getItem('hostSession'), '{"roomId":"123456"}');
  const aiKeys = Array.from(storageMap.keys()).filter(k => k.startsWith('isimSehirAiV'));
  assert.ok(aiKeys.length <= 120, `Expected <=120 AI cache keys, got ${aiKeys.length}`);
});

test('buildAiCacheKey preserves Turkish İ vs I distinction while normalizing case and whitespace', () => {
  assert.equal(
    buildAiCacheKey('Şehir', 'İ', '  İstanbul  '),
    buildAiCacheKey('şehir', 'i', '"istanbul"')
  );
  assert.notEqual(
    buildAiCacheKey('Şehir', 'İ', 'Istanbul'),
    buildAiCacheKey('Şehir', 'İ', 'İstanbul')
  );
  assert.notEqual(
    buildAiCacheKey('Şehir', 'I', 'Istanbul'),
    buildAiCacheKey('Şehir', 'İ', 'Istanbul')
  );
});

test('Upstream timeout falls back to secondary model and returns 504 AI_TIMEOUT if all models time out', async () => {
  const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
  let attempt = 0;
  const fallbackFetch = async url => {
    attempt++;
    if (url.includes(MODEL_CANDIDATES[0])) throw abortErr;
    return geminiOkResponse({
      uygunluk: 'Uygun görünüyor',
      guven: 'Yüksek',
      biliniyorMu: true,
      yazimHatasiVarMi: false,
      duzeltilmisHali: 'Keman',
      gerekce: 'Keman K harfiyle başlayan bir eşyadır.',
      bilgi: 'Keman yaylı bir müzik aletidir.'
    });
  };
  const env = { GEMINI_API_KEY: 'test-key' };
  const okRes = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'K', answer: 'Keman' }), env, null, {
    fetchImpl: fallbackFetch,
    sleepFn: async () => {},
    edgeCache: null
  });
  assert.equal(okRes.status, 200);
  assert.ok(attempt >= 2);

  resetAiRuntimeState();
  const allTimeoutRes = await handleAi(makeAiRequest({ category: 'Eşya', letter: 'K', answer: 'Keman' }), env, null, {
    fetchImpl: async () => {
      throw abortErr;
    },
    sleepFn: async () => {},
    edgeCache: null
  });
  assert.equal(allTimeoutRes.status, 504);
  assert.equal((await allTimeoutRes.json()).error, 'AI_TIMEOUT');
});

test('legacy.html inline scripts parse cleanly without syntax errors', () => {
  const html = readFileSync(new URL('../isim-sehir/legacy.html', import.meta.url), 'utf8');
  const scriptMatches = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const inlineScripts = scriptMatches.map(m => m[1].trim()).filter(Boolean);
  assert.ok(inlineScripts.length >= 1);
  for (const code of inlineScripts) {
    new vm.Script(code);
  }
});

test('Negative-only category statements stay rejected; a real same-type contradiction is uncertain', () => {
  const cases = [
    ['Hayvan', 'Kalem', 'K', 'Kalem bir hayvan değildir.', 'Yazı yazmak için kullanılan bir eşyadır.', 'Uygun görünmüyor'],
    ['Bitki', 'Kedi', 'K', 'Kedi bir bitki değildir.', 'Kedi gerçek bir hayvandır.', 'Uygun görünmüyor'],
    ['Hayvan', 'Kedi', 'K', 'Kedi bir hayvan değildir.', 'Kedi bir hayvandır.', 'Tartışmalı'],
    ['Bitki', 'Lale', 'L', 'Lale bir bitki türü değildir.', 'Lale soğanlı bir bitki türüdür.', 'Tartışmalı'],
    ['Şehir', 'Ankara', 'A', 'Ankara bir il değildir.', 'Ankara Türkiye’nin bir ilidir.', 'Tartışmalı']
  ];
  for (const [category, answer, letter, gerekce, bilgi, expected] of cases) {
    const result = postProcessAiResult({
      uygunluk: 'Uygun görünmüyor', guven: 'Yüksek', biliniyorMu: true,
      yazimHatasiVarMi: false, duzeltilmisHali: answer, gerekce, bilgi
    }, category, answer, letter, checkStartingLetter(answer, letter));
    assert.equal(result.analysis.uygunluk, expected);
  }
});
test('Upstream stalled body is aborted, uses at most one attempt per model, and stays below client 14s timeout', async () => {
  const html = readFileSync(new URL('../isim-sehir/legacy.html', import.meta.url), 'utf8');
  const clientTimeoutMatch = html.match(/const AI_INFO_TIMEOUT_MS=(\d+);/);
  assert.ok(clientTimeoutMatch, 'Could not read AI_INFO_TIMEOUT_MS from legacy.html');
  const clientTimeoutMs = Number(clientTimeoutMatch[1]);
  const aiInfoSource = readFileSync(new URL('../cloudflare/ai-info.js', import.meta.url), 'utf8');
  const attemptMatch = aiInfoSource.match(/const GEMINI_ATTEMPT_TIMEOUT_MS\s*=\s*(\d+);/);
  assert.ok(attemptMatch, 'Could not read GEMINI_ATTEMPT_TIMEOUT_MS from ai-info.js');
  const worstCaseUpstreamMs = (MODEL_CANDIDATES.length - 1) * Number(attemptMatch[1])
    + Number(aiInfoSource.match(/const HELIUM_TIMEOUT_MS = (\d+);/)[1]);
  assert.ok(
    worstCaseUpstreamMs < clientTimeoutMs,
    `Worst-case upstream timeout (${worstCaseUpstreamMs}ms) must stay below client timeout (${clientTimeoutMs}ms)`
  );

  let calls = 0;
  const fetchImpl = async (_url, {signal}) => {
    calls++;
    return {ok:true, status:200, json:()=>new Promise((_, reject)=>{
      signal.addEventListener('abort', ()=>reject(Object.assign(new Error('Aborted'), {name:'AbortError'})), {once:true});
    })};
  };
  const res = await handleAi(makeAiRequest({category:'Eşya',letter:'M',answer:'Masa'}), {GEMINI_API_KEY:'test-key'}, null,
    {fetchImpl,edgeCache:null,attemptTimeoutMs:5});
  assert.equal(res.status, 504);
  assert.equal(calls, MODEL_CANDIDATES.length);
});

test('Gemini credentials stay out of request URLs and upstream errors stay private', async () => {
  const apiKey = 'fake-secret-for-regression';
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({url, headers: new Headers(init.headers)});
    return Response.json({error: {message: 'provider diagnostic ' + apiKey}}, {status: 403});
  };
  const res = await handleAi(makeAiRequest({category:'Eşya', letter:'M', answer:'Masa'}),
    {GEMINI_API_KEY: apiKey}, null, {fetchImpl, edgeCache: null});
  assert.equal(res.status, 502);
  assert.ok(requests.length);
  for (const {url, headers} of requests) {
    assert.ok(!url.includes(apiKey));
    assert.equal(headers.get('x-goog-api-key'), apiKey);
  }
  const text = await res.text();
  assert.ok(!text.includes(apiKey) && !text.includes('provider diagnostic'));
});

test('Gemini fetch uses a redirect mode that Cloudflare Workers supports', async () => {
  resetAiRuntimeState();
  const modes = [];
  const fetchImpl = async (url, init) => {
    modes.push(init.redirect);
    if (!['follow', 'manual'].includes(init.redirect)) throw new TypeError('Invalid redirect value');
    return new Response('{}', { status: 302 });
  };
  const res = await handleAi(makeAiRequest({ category: 'Hayvan', letter: 'K', answer: 'Kirpi' }),
    { GEMINI_API_KEY: 'test' }, null, { fetchImpl, edgeCache: null });
  const body = await res.json();
  assert.deepEqual(modes, MODEL_CANDIDATES.map(() => 'manual'));
  assert.ok(body.attempts.every(a => a.kind === 'upstream_http' && a.status === 302));
});


test('Preview and production never share memory, in-flight or edge AI cache entries', async () => {
  const edgeCache = makeFakeEdgeCache();
  const answer = { category: 'Eşya', letter: 'T', answer: 'Teleskop' };
  const preview = 'https://isim-sehir-preview.example.test/api/ai-info';
  const live = 'https://isim-sehir.example.test/api/ai-info';
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const fetchImpl = async (_url, init) => {
    calls++;
    const marker = init.headers['x-goog-api-key'] === 'preview-test-key' ? 'Önizleme' : 'Canlı';
    await gate;
    return geminiOkResponse({ uygunluk: 'Uygun görünüyor', guven: 'Yüksek',
      biliniyorMu: true, yazimHatasiVarMi: false, duzeltilmisHali: 'Teleskop',
      gerekce: 'T harfiyle başlayan bir eşyadır.', bilgi: `${marker}: Teleskop optik bir araçtır.` });
  };
  const request = (url, key, body = answer) => handleAi(makeAiRequest(body, {}, url),
    { GEMINI_API_KEY: key }, null, { fetchImpl, edgeCache });
  const firstPending = [request(preview, 'preview-test-key'), request(live, 'live-test-key')];
  release();
  const [p, l] = await Promise.all(firstPending);
  assert.equal(calls, 2, 'different hosts must not deduplicate each other');
  assert.equal(p.headers.get('x-ai-cache'), 'MISS');
  assert.equal(l.headers.get('x-ai-cache'), 'MISS');
  assert.match((await p.json()).text, /Önizleme/);
  assert.match((await l.json()).text, /Canlı/);
  assert.equal(edgeCache.store.size, 2);
  assert.ok([...edgeCache.store.keys()].every(key => !key.includes('test-key')));
  const memory = await request(preview, 'preview-test-key', {category:'eşya',letter:'t',answer:'teleskop'});
  assert.equal(memory.headers.get('x-ai-cache'), 'HIT-MEMORY');
  assert.match((await memory.json()).text, /Önizleme/);
  resetAiRuntimeState();
  const pEdge = await request(preview, 'preview-test-key');
  const lEdge = await request(live, 'live-test-key');
  assert.equal(pEdge.headers.get('x-ai-cache'), 'HIT-EDGE');
  assert.equal(lEdge.headers.get('x-ai-cache'), 'HIT-EDGE');
  assert.match((await pEdge.json()).text, /Önizleme/);
  assert.match((await lEdge.json()).text, /Canlı/);
  assert.equal(calls, 2);
});

test('Helium invalid output and Flash Lite overload fall through to the last model', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url.split('/models/')[1].split(':')[0]);
    if (calls.length === 1) return Response.json({candidates:[{content:{parts:[{text:'???'}]}}]});
    if (calls.length === 2) return new Response('', {status:503});
    return geminiOkResponse({uygunluk:'Uygun görünüyor', guven:'Yüksek', gerekce:'Masa bir eşyadır.', bilgi:'Masa bir mobilyadır.'});
  };
  const response = await handleAi(makeAiRequest({category:'Eşya',letter:'M',answer:'Masa'}),
    {GEMINI_API_KEY:'test-key'},null,{fetchImpl,edgeCache:null});
  assert.deepEqual(calls,['gemini-helium','gemini-3.5-flash-lite','gemini-3.1-flash-lite']);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('x-ai-model'),calls[2]);
});

for (const failure of ['timeout','503']) test(`Helium ${failure} skips it briefly, then retries`, async () => {
  let now = 900000;
  const calls = [];
  const fetchImpl = async (url, init) => {
    const model = url.split('/models/')[1].split(':')[0];
    calls.push(model);
    if (calls.length === 1 && failure === '503') return new Response('', {status:503});
    if (calls.length === 1) throw Object.assign(new Error('slow'), {name:'AbortError'});
    if (model === 'gemini-helium') {
      assert.equal(JSON.parse(init.body).generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL');
      return geminiOkResponse({uygunluk:'Uygun görünüyor',guven:'Yüksek',gerekce:'Bir kuş türüdür.',bilgi:'İbibik göçmen bir kuştur.'});
    }
    return geminiOkResponse({uygunluk:'Tartışmalı',guven:'Düşük',gerekce:'Belirsiz.',bilgi:'Tanımlanamadı.'});
  };
  const ask = answer => handleAi(makeAiRequest({category:'Hayvan',letter:'İ',answer}),
    {GEMINI_API_KEY:'test'},null,{fetchImpl,edgeCache:null,nowFn:()=>now});
  await ask('İstavrit');
  now += 1000;
  await ask('İskete');
  now += 30000;
  const res = await ask('İbibik');
  assert.deepEqual(calls,['gemini-helium','gemini-3.5-flash-lite','gemini-3.5-flash-lite','gemini-helium']);
  assert.equal((await res.json()).analysis.uygunluk,'Uygun görünüyor');
});
