import test from 'node:test';
import assert from 'node:assert/strict';
import { postProcessAiResult, checkStartingLetter } from '../cloudflare/ai-info.js';

const answer = 'Zürfek';

test('Zürfek with gerekce correction returns Tartışmalı without Zürafa', () => {
  const rawParsed = {
    analysis: {
      uygunluk: 'Uygun Değil',
      gerekce: 'doğrusu Zürafa olmalıdır',
    },
  };

  const result = postProcessAiResult(
    rawParsed.analysis,
    'Hayvan',
    answer,
    'Z',
    checkStartingLetter(answer, 'Z')
  );

  assert.equal(result.analysis.uygunluk, 'Tartışmalı');
  assert.doesNotMatch(JSON.stringify(result), /Zürafa/);
});

test('Zürfek with structured duzeltilmisHali returns Tartışmalı without Zürafa', () => {
  const rawParsed = {
    analysis: {
      uygunluk: 'Uygun Değil',
      gerekce: 'Bu isim hayvan kategorisinde doğrulanamadı.',
      duzeltilmisHali: 'Zürafa',
    },
  };

  const result = postProcessAiResult(
    rawParsed.analysis,
    'Hayvan',
    answer,
    'Z',
    checkStartingLetter(answer, 'Z')
  );

  assert.equal(result.analysis.uygunluk, 'Tartışmalı');
  assert.doesNotMatch(JSON.stringify(result), /Zürafa/);
});
