export const MODEL_CANDIDATES = ['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
export const AI_CACHE_VERSION = 'v17';

const DEFAULT_MEMORY_TTL_MS = 24 * 60 * 60 * 1000;
const UNCERTAIN_MEMORY_TTL_MS = 6 * 60 * 60 * 1000;
const MEMORY_CACHE_MAX_ENTRIES = 500;
const EDGE_CACHE_TTL_SECONDS = 86400;
const EDGE_UNCERTAIN_TTL_SECONDS = 21600;
const HELIUM_TIMEOUT_MS = 4500;
const GEMINI_ATTEMPT_TIMEOUT_MS = 3500;
// A single bounded attempt per model keeps three attempts below the 14s client timeout.
const RETRY_DELAYS_MS = [0];
const MODEL_429_COOLDOWN_MS = 45 * 1000;
const MODEL_404_COOLDOWN_MS = 10 * 60 * 1000;
const IP_RATE_WINDOW_MS = 60 * 1000;
const IP_RATE_MAX_UNCACHED = 24;

const memoryCache = new Map();
const inFlightRequests = new Map();
const modelCooldownUntil = new Map();
const ipRateBuckets = new Map();

export function resetAiRuntimeState() {
  memoryCache.clear();
  inFlightRequests.clear();
  modelCooldownUntil.clear();
  ipRateBuckets.clear();
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...extraHeaders
    }
  });
}

export function cleanText(value, maxLen = 160) {
  return String(value || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function stripOuterPunctuation(value) {
  return String(value || '')
    .normalize('NFC')
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .trim();
}

export function normalizeTrUpper(value) {
  return String(value || '')
    .normalize('NFC')
    .replace(/I\u0307/g, 'İ')
    .replace(/i\u0307/g, 'i')
    .replace(/[Ââ]/g, 'A')
    .replace(/[Îî]/g, 'İ')
    .replace(/[Ûû]/g, 'U')
    .toLocaleUpperCase('tr-TR')
    .replace(/İ\u0307/g, 'İ')
    .trim();
}

export function normalizeTrLower(value) {
  return String(value || '')
    .normalize('NFC')
    .replace(/I\u0307/g, 'i')
    .replace(/i\u0307/g, 'i')
    .replace(/[Ââ]/g, 'a')
    .replace(/[Îî]/g, 'i')
    .replace(/[Ûû]/g, 'u')
    .toLocaleLowerCase('tr-TR')
    .replace(/\u0307/g, '')
    .trim();
}

export function foldTrAscii(value) {
  return normalizeTrUpper(value)
    .replace(/Ç/g, 'C')
    .replace(/Ğ/g, 'G')
    .replace(/İ/g, 'I')
    .replace(/Ö/g, 'O')
    .replace(/Ş/g, 'S')
    .replace(/Ü/g, 'U');
}

export function extractLetters(value) {
  return Array.from(normalizeTrUpper(value)).filter(ch => /\p{L}/u.test(ch));
}

export function letterCount(value) {
  return extractLetters(value).length;
}

export function firstLetterOf(value) {
  return extractLetters(value)[0] || '';
}

export function categoryKey(value) {
  return normalizeTrLower(cleanText(value, 80));
}

export function normalizeLookupKey(value) {
  return normalizeTrLower(stripOuterPunctuation(cleanText(value, 160)))
    .replace(/[’'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildAiCacheKey(category, letter, answer) {
  const cat = categoryKey(category);
  const letNorm = firstLetterOf(letter);
  const ansNorm = normalizeTrLower(stripOuterPunctuation(cleanText(answer, 160))).replace(/\s+/g, ' ');
  return `${AI_CACHE_VERSION}:${cat}|${letNorm}|${ansNorm}`;
}

export function checkStartingLetter(answer, letter) {
  const targetLetter = firstLetterOf(letter);
  const actualFirst = firstLetterOf(answer);

  if (!targetLetter) {
    return {
      targetLetter: '',
      actualFirst,
      status: 'NO_LETTER',
      matchesExact: true,
      matchesFolded: true
    };
  }

  if (!actualFirst) {
    return {
      targetLetter,
      actualFirst: '',
      status: 'NO_LETTERS_IN_ANSWER',
      matchesExact: false,
      matchesFolded: false
    };
  }

  if (actualFirst === targetLetter) {
    return {
      targetLetter,
      actualFirst,
      status: 'EXACT_MATCH',
      matchesExact: true,
      matchesFolded: true
    };
  }

  const targetFolded = foldTrAscii(targetLetter);
  const actualFolded = foldTrAscii(actualFirst);

  if (targetFolded !== actualFolded) {
    return {
      targetLetter,
      actualFirst,
      status: 'MISMATCH',
      matchesExact: false,
      matchesFolded: false
    };
  }

  const isTargetDiacritic = targetLetter !== targetFolded;
  const isActualAscii = actualFirst === actualFolded;

  // ASCII keyboard omission (e.g. Istanbul for İ, Canakkale for Ç, Sanliurfa for Ş)
  // or Turkish I/İ dot confusion (e.g. İsparta for I).
  if ((isTargetDiacritic && isActualAscii) || (targetLetter === 'I' && actualFirst === 'İ')) {
    return {
      targetLetter,
      actualFirst,
      status: 'DIACRITIC_TYPO_POSSIBLE',
      matchesExact: false,
      matchesFolded: true
    };
  }

  // Player explicitly typed Turkish diacritic (Ç/Ö/Ş/Ü/Ğ) when target is ASCII (C/O/S/U/G).
  return {
    targetLetter,
    actualFirst,
    status: 'MISMATCH',
    matchesExact: false,
    matchesFolded: true
  };
}

// --- Verified Turkish Reference Knowledge (zero-hallucination fast paths) ---

const TR_PROVINCE_LIST = [
  ['Adana', 'Akdeniz'],
  ['Adıyaman', 'Güneydoğu Anadolu'],
  ['Afyonkarahisar', 'Ege'],
  ['Ağrı', 'Doğu Anadolu'],
  ['Aksaray', 'İç Anadolu'],
  ['Amasya', 'Karadeniz'],
  ['Ankara', 'İç Anadolu'],
  ['Antalya', 'Akdeniz'],
  ['Ardahan', 'Doğu Anadolu'],
  ['Artvin', 'Karadeniz'],
  ['Aydın', 'Ege'],
  ['Balıkesir', 'Marmara'],
  ['Bartın', 'Karadeniz'],
  ['Batman', 'Güneydoğu Anadolu'],
  ['Bayburt', 'Karadeniz'],
  ['Bilecik', 'Marmara'],
  ['Bingöl', 'Doğu Anadolu'],
  ['Bitlis', 'Doğu Anadolu'],
  ['Bolu', 'Karadeniz'],
  ['Burdur', 'Akdeniz'],
  ['Bursa', 'Marmara'],
  ['Çanakkale', 'Marmara'],
  ['Çankırı', 'İç Anadolu'],
  ['Çorum', 'Karadeniz'],
  ['Denizli', 'Ege'],
  ['Diyarbakır', 'Güneydoğu Anadolu'],
  ['Düzce', 'Karadeniz'],
  ['Edirne', 'Marmara'],
  ['Elazığ', 'Doğu Anadolu'],
  ['Erzincan', 'Doğu Anadolu'],
  ['Erzurum', 'Doğu Anadolu'],
  ['Eskişehir', 'İç Anadolu'],
  ['Gaziantep', 'Güneydoğu Anadolu'],
  ['Giresun', 'Karadeniz'],
  ['Gümüşhane', 'Karadeniz'],
  ['Hakkari', 'Doğu Anadolu'],
  ['Hatay', 'Akdeniz'],
  ['Iğdır', 'Doğu Anadolu'],
  ['Isparta', 'Akdeniz'],
  ['İstanbul', 'Marmara'],
  ['İzmir', 'Ege'],
  ['Kahramanmaraş', 'Akdeniz'],
  ['Karabük', 'Karadeniz'],
  ['Karaman', 'İç Anadolu'],
  ['Kars', 'Doğu Anadolu'],
  ['Kastamonu', 'Karadeniz'],
  ['Kayseri', 'İç Anadolu'],
  ['Kırıkkale', 'İç Anadolu'],
  ['Kırklareli', 'Marmara'],
  ['Kırşehir', 'İç Anadolu'],
  ['Kilis', 'Güneydoğu Anadolu'],
  ['Kocaeli', 'Marmara'],
  ['Konya', 'İç Anadolu'],
  ['Kütahya', 'Ege'],
  ['Malatya', 'Doğu Anadolu'],
  ['Manisa', 'Ege'],
  ['Mardin', 'Güneydoğu Anadolu'],
  ['Mersin', 'Akdeniz'],
  ['Muğla', 'Ege'],
  ['Muş', 'Doğu Anadolu'],
  ['Nevşehir', 'İç Anadolu'],
  ['Niğde', 'İç Anadolu'],
  ['Ordu', 'Karadeniz'],
  ['Osmaniye', 'Akdeniz'],
  ['Rize', 'Karadeniz'],
  ['Sakarya', 'Marmara'],
  ['Samsun', 'Karadeniz'],
  ['Siirt', 'Güneydoğu Anadolu'],
  ['Sinop', 'Karadeniz'],
  ['Sivas', 'İç Anadolu'],
  ['Şanlıurfa', 'Güneydoğu Anadolu'],
  ['Şırnak', 'Güneydoğu Anadolu'],
  ['Tekirdağ', 'Marmara'],
  ['Tokat', 'Karadeniz'],
  ['Trabzon', 'Karadeniz'],
  ['Tunceli', 'Doğu Anadolu'],
  ['Uşak', 'Ege'],
  ['Van', 'Doğu Anadolu'],
  ['Yalova', 'Marmara'],
  ['Yozgat', 'İç Anadolu'],
  ['Zonguldak', 'Karadeniz']
];

const TR_DISTRICT_LIST = [
  ['Akçaabat', 'Trabzon'],
  ['Akhisar', 'Manisa'],
  ['Alanya', 'Antalya'],
  ['Anamur', 'Mersin'],
  ['Ayvalık', 'Balıkesir'],
  ['Bafra', 'Samsun'],
  ['Bakırköy', 'İstanbul'],
  ['Bandırma', 'Balıkesir'],
  ['Bergama', 'İzmir'],
  ['Beşiktaş', 'İstanbul'],
  ['Beypazarı', 'Ankara'],
  ['Biga', 'Çanakkale'],
  ['Bodrum', 'Muğla'],
  ['Bornova', 'İzmir'],
  ['Bozüyük', 'Bilecik'],
  ['Ceyhan', 'Adana'],
  ['Cizre', 'Şırnak'],
  ['Çankaya', 'Ankara'],
  ['Çeşme', 'İzmir'],
  ['Çorlu', 'Tekirdağ'],
  ['Datça', 'Muğla'],
  ['Didim', 'Aydın'],
  ['Doğubayazıt', 'Ağrı'],
  ['Edremit', 'Balıkesir'],
  ['Elbistan', 'Kahramanmaraş'],
  ['Erciş', 'Van'],
  ['Fatsa', 'Ordu'],
  ['Fethiye', 'Muğla'],
  ['Foça', 'İzmir'],
  ['Gebze', 'Kocaeli'],
  ['Gelibolu', 'Çanakkale'],
  ['Gemlik', 'Bursa'],
  ['İnegöl', 'Bursa'],
  ['İskenderun', 'Hatay'],
  ['Kadıköy', 'İstanbul'],
  ['Kandıra', 'Kocaeli'],
  ['Karşıyaka', 'İzmir'],
  ['Kaş', 'Antalya'],
  ['Keçiören', 'Ankara'],
  ['Kemer', 'Antalya'],
  ['Kozan', 'Adana'],
  ['Kuşadası', 'Aydın'],
  ['Lapseki', 'Çanakkale'],
  ['Lüleburgaz', 'Kırklareli'],
  ['Manavgat', 'Antalya'],
  ['Marmaris', 'Muğla'],
  ['Merzifon', 'Amasya'],
  ['Midyat', 'Mardin'],
  ['Milas', 'Muğla'],
  ['Mudanya', 'Bursa'],
  ['Nazilli', 'Aydın'],
  ['Nizip', 'Gaziantep'],
  ['Of', 'Trabzon'],
  ['Polatlı', 'Ankara'],
  ['Safranbolu', 'Karabük'],
  ['Salihli', 'Manisa'],
  ['Sapanca', 'Sakarya'],
  ['Silifke', 'Mersin'],
  ['Silivri', 'İstanbul'],
  ['Siverek', 'Şanlıurfa'],
  ['Sürmene', 'Trabzon'],
  ['Şile', 'İstanbul'],
  ['Tarsus', 'Mersin'],
  ['Tatvan', 'Bitlis'],
  ['Turgutlu', 'Manisa'],
  ['Urla', 'İzmir'],
  ['Ünye', 'Ordu'],
  ['Ürgüp', 'Nevşehir'],
  ['Üsküdar', 'İstanbul']
];

const COUNTRY_LIST = [
  'Afganistan', 'Almanya', 'Amerika Birleşik Devletleri', 'Andorra', 'Angola', 'Arjantin', 'Arnavutluk',
  'Avustralya', 'Avusturya', 'Azerbaycan', 'Bahreyn', 'Bangladeş', 'Belarus', 'Belçika', 'Birleşik Arap Emirlikleri',
  'Birleşik Krallık', 'Bolivya', 'Bosna Hersek', 'Brezilya', 'Bulgaristan', 'Cezayir', 'Çekya', 'Çin',
  'Danimarka', 'Dominik Cumhuriyeti', 'Ekvador', 'Endonezya', 'Ermenistan', 'Estonya', 'Etiyopya', 'Fas',
  'Fildişi Sahili', 'Filipinler', 'Filistin', 'Finlandiya', 'Fransa', 'Gana', 'Guatemala', 'Güney Afrika',
  'Güney Kore', 'Gürcistan', 'Hırvatistan', 'Hindistan', 'Hollanda', 'Irak', 'İngiltere', 'İran', 'İrlanda',
  'İspanya', 'İsrail', 'İsveç', 'İsviçre', 'İtalya', 'İzlanda', 'Jamaika', 'Japonya', 'Kamboçya', 'Kamerun',
  'Kanada', 'Karadağ', 'Katar', 'Kazakistan', 'Kenya', 'Kıbrıs', 'Kırgızistan', 'Kolombiya', 'Kosova',
  'Kosta Rika', 'Kuveyt', 'Kuzey Kore', 'Kuzey Makedonya', 'Küba', 'Letonya', 'Libya', 'Litvanya', 'Lübnan',
  'Lüksemburg', 'Macaristan', 'Madagaskar', 'Malezya', 'Malta', 'Meksika', 'Mısır', 'Moğolistan', 'Moldova',
  'Monako', 'Nepal', 'Nijerya', 'Norveç', 'Özbekistan', 'Pakistan', 'Panama', 'Paraguay', 'Peru', 'Polonya',
  'Portekiz', 'Romanya', 'Rusya', 'San Marino', 'Senegal', 'Sırbistan', 'Singapur', 'Slovakya', 'Slovenya',
  'Somali', 'Sri Lanka', 'Sudan', 'Suriye', 'Suudi Arabistan', 'Şili', 'Tacikistan', 'Tanzanya', 'Tayland',
  'Tayvan', 'Tunus', 'Türkiye', 'Türkmenistan', 'Uganda', 'Ukrayna', 'Umman', 'Uruguay', 'Ürdün', 'Vatikan',
  'Venezuela', 'Vietnam', 'Yemen', 'Yeni Zelanda', 'Yunanistan'
];

const CITY_OR_COUNTRY_HOMONYMS = new Set([
  'singapur', 'monako', 'vatikan', 'meksika', 'cezayir', 'tunus',
  'kuveyt', 'lüksemburg', 'panama', 'guatemala', 'san marino', 'andorra'
]);

const CONTINENT_LIST = [
  'Avrupa', 'Asya', 'Afrika', 'Amerika', 'Kuzey Amerika', 'Güney Amerika', 'Antarktika', 'Okyanusya'
];

const ANIMAL_PRODUCTS = new Set([
  'süt', 'yün', 'deri', 'yumurta', 'bal', 'peynir', 'tereyağı', 'yoğurt',
  'kaymak', 'sucuk', 'pastırma', 'kıyma', 'et', 'post', 'tüy', 'boynuz'
]);

const PLANT_PROCESSED_PRODUCTS = new Set([
  'un', 'yağ', 'salça', 'şeker', 'reçel', 'pekmez', 'sirke', 'ekmek',
  'makarna', 'bulgur', 'turşu', 'tahin', 'helva', 'zeytinyağı', 'komposto'
]);

const AMBIGUOUS_FRUIT_PLANTS = [
  'Armut', 'Ayva', 'Badem', 'Ceviz', 'Çilek', 'Dut', 'Elma', 'Erik', 'Fındık',
  'İncir', 'Karpuz', 'Kavun', 'Kayısı', 'Kestane', 'Kiraz', 'Kivi', 'Limon',
  'Mandalina', 'Muz', 'Nar', 'Portakal', 'Şeftali', 'Üzüm', 'Vişne', 'Zeytin'
];

const NO_SINGLE_LETTER_CATEGORIES = new Set([
  'isim', 'erkek ismi', 'yabancı isim', 'şehir', 'ülke', 'hayvan', 'bitki', 'eşya',
  'meslek', 'ünlü', 'sanatçı', 'futbolcu', 'yemek malzemesi', 'yiyecek', 'tatlı',
  'renk', 'makyaj malzemesi'
]);

function buildLookupIndex(entries, getCanonical) {
  const exact = new Map();
  const folded = new Map();
  for (const entry of entries) {
    const canonical = getCanonical(entry);
    const exactKey = normalizeLookupKey(canonical);
    const foldedKey = foldTrAscii(exactKey);
    exact.set(exactKey, entry);
    if (!folded.has(foldedKey)) {
      folded.set(foldedKey, entry);
    }
  }
  return { exact, folded };
}

const PROVINCE_INDEX = buildLookupIndex(TR_PROVINCE_LIST, ([name]) => name);
const DISTRICT_INDEX = buildLookupIndex(TR_DISTRICT_LIST, ([name]) => name);
const COUNTRY_INDEX = buildLookupIndex(COUNTRY_LIST, name => name);
const CONTINENT_INDEX = buildLookupIndex(CONTINENT_LIST, name => name);
const FRUIT_PLANT_INDEX = buildLookupIndex(AMBIGUOUS_FRUIT_PLANTS, name => name);

function lookupIndexed(index, answer) {
  const key = normalizeLookupKey(answer);
  if (!key) return null;
  if (index.exact.has(key)) {
    return { entry: index.exact.get(key), exactSpell: true };
  }
  const foldedKey = foldTrAscii(key);
  if (index.folded.has(foldedKey)) {
    return { entry: index.folded.get(foldedKey), exactSpell: false };
  }
  return null;
}

function makeResult(uygunluk, guven, gerekce, bilgi) {
  return {
    text: String(bilgi || '').trim().slice(0, 260),
    analysis: {
      uygunluk,
      guven,
      gerekce: String(gerekce || '').trim().slice(0, 180)
    }
  };
}

function evaluateCanonicalLetterFit(canonical, exactSpell, targetLetter, validReason, validFact, typoReason) {
  const canonicalFirst = firstLetterOf(canonical);
  if (targetLetter && canonicalFirst !== targetLetter) {
    return makeResult(
      'Uygun görünmüyor',
      'Yüksek',
      `'${canonical}' seçilen '${targetLetter}' harfiyle değil, '${canonicalFirst}' harfiyle başlar.`,
      validFact
    );
  }
  if (!exactSpell) {
    return makeResult(
      'Uygun görünüyor',
      'Orta',
      typoReason || `'${canonical}' kastedildiği açık; küçük harf/yazım hatasına rağmen kurala uyuyor.`,
      validFact
    );
  }
  return makeResult('Uygun görünüyor', 'Yüksek', validReason, validFact);
}

export function evaluateDeterministic(cleanCategory, cleanAnswer, cleanLetter) {
  const cat = categoryKey(cleanCategory);
  const stripped = stripOuterPunctuation(cleanAnswer);
  const letterCheck = checkStartingLetter(cleanAnswer, cleanLetter);
  const letters = extractLetters(cleanAnswer);
  const targetLetter = letterCheck.targetLetter;

  // 1. No valid letters at all (numbers, symbols only)
  if (letters.length === 0) {
    return makeResult(
      'Uygun görünmüyor',
      'Yüksek',
      'Cevap geçerli bir harf veya kelime içermiyor.',
      'Yalnızca rakam veya noktalama işaretlerinden oluşan girişler İsim Şehir kategorilerinde geçerli cevap sayılmaz.'
    );
  }

  // 2. Repeated identical character gibberish (e.g., "aaa", "kkkkk")
  const foldedCompact = foldTrAscii(letters.join(''));
  if (foldedCompact.length >= 3 && /^(.)\1+$/u.test(foldedCompact)) {
    return makeResult(
      'Uygun görünmüyor',
      'Yüksek',
      'Cevap anlamlı bir kelime değil, aynı harfin tekrarından oluşuyor.',
      `'${cleanAnswer}' anlamlı bir kelime veya isim değildir; yalnızca tekrar eden harflerden oluşmaktadır.`
    );
  }

  // 3. Definite starting-letter mismatch (unrelated letter or explicit Turkish diacritic for ASCII target)
  if (letterCheck.status === 'MISMATCH') {
    return makeResult(
      'Uygun görünmüyor',
      'Yüksek',
      `Cevap seçilen '${targetLetter}' harfiyle değil, '${letterCheck.actualFirst}' harfiyle başlıyor.`,
      `'${cleanAnswer}' cevabı '${targetLetter}' başlangıç harfi kuralına uymadığı için geçersiz görünmektedir.`
    );
  }

  // 4. Exact N-letter word category checks (3 harfli kelime, 8 harfli kelime, etc.)
  const nLetterMatch = cat.match(/(?:^|\b)(\d+)\s*harfli\s+kelime(?:\b|$)/i);
  if (nLetterMatch) {
    const requiredLen = Number(nLetterMatch[1]);
    if (/\s/.test(stripped)) {
      return makeResult(
        'Uygun görünmüyor',
        'Yüksek',
        `Bu kategori tam ${requiredLen} harfli tek bir kelime ister; birden fazla kelime girilmiş.`,
        `'${cleanAnswer}' birden fazla kelimeden oluştuğu için ${requiredLen} harfli kelime kuralına uymaz.`
      );
    }
    if (/\d/.test(stripped)) {
      return makeResult(
        'Uygun görünmüyor',
        'Yüksek',
        'Kelime kategorisinde rakam içeren ifadeler kabul edilmez.',
        `'${cleanAnswer}' rakam içerdiği için geçerli bir ${requiredLen} harfli kelime sayılmaz.`
      );
    }
    if (letters.length !== requiredLen) {
      return makeResult(
        'Uygun görünmüyor',
        'Yüksek',
        `'${cleanAnswer}' ${letters.length} harflidir; bu kategori tam ${requiredLen} harfli kelime ister.`,
        `Harf sayımı sonucu '${cleanAnswer}' ifadesinde ${letters.length} harf bulunduğu için ${requiredLen} harf kuralı sağlanmıyor.`
      );
    }
  }

  // 5. Single-letter answer on standard categories
  if (letters.length === 1 && NO_SINGLE_LETTER_CATEGORIES.has(cat)) {
    return makeResult(
      'Uygun görünmüyor',
      'Yüksek',
      'Tek harfli bir giriş bu kategori için geçerli bir cevap değildir.',
      `'${cleanAnswer}' yalnızca tek bir harften oluştuğu için '${cleanCategory}' kategorisine uygun sayılmaz.`
    );
  }

  // 6. Verified Turkish Provinces (81 iller)
  if (cat === 'şehir' || cat === 'ülke') {
    const provMatch = lookupIndexed(PROVINCE_INDEX, cleanAnswer);
    if (provMatch) {
      const [canonical, region] = provMatch.entry;
      const fact = canonical === 'Ankara'
        ? 'Ankara, Türkiye’nin başkenti ve İç Anadolu Bölgesi’nde yer alan bir ildir.'
        : `${canonical}, Türkiye’nin ${region} Bölgesi’nde yer alan bir ildir.`;
      if (cat === 'ülke') {
        return makeResult(
          'Uygun görünmüyor',
          'Yüksek',
          `'${canonical}' bir ülke değil, Türkiye’nin bir ilidir.`,
          `${fact} Bağımsız bir ülke değildir.`
        );
      }
      return evaluateCanonicalLetterFit(
        canonical,
        provMatch.exactSpell,
        targetLetter,
        `'${canonical}' seçilen harfle başlayan, Türkiye’nin bir ilidir.`,
        fact,
        `Yazım hatası ('${canonical}' olmalı), ancak kastedilen il '${targetLetter}' harfiyle başlıyor.`
      );
    }
  }

  // 7. Verified Turkish Districts (not cities/provinces)
  if (cat === 'şehir') {
    const distMatch = lookupIndexed(DISTRICT_INDEX, cleanAnswer);
    if (distMatch) {
      const [canonical, province] = distMatch.entry;
      return makeResult(
        'Uygun görünmüyor',
        'Yüksek',
        `'${canonical}' bir il/şehir değil, ${province} iline bağlı bir ilçedir.`,
        `${canonical}, Türkiye’de ${province} iline bağlı bir ilçedir; İsim Şehir oyununda ilçe ve alt yerleşimler şehir sayılmaz.`
      );
    }
  }

  // 8. Continents (not countries or cities)
  if (cat === 'ülke' || cat === 'şehir') {
    const contMatch = lookupIndexed(CONTINENT_INDEX, cleanAnswer);
    if (contMatch) {
      const canonical = contMatch.entry;
      return makeResult(
        'Uygun görünmüyor',
        'Yüksek',
        `'${canonical}' bir ${cat} değil, kıta adıdır.`,
        `${canonical} bir kıta veya coğrafi bölgedir; tek başına ülke ya da şehir kategorisine girmez.`
      );
    }
  }

  // 9. Verified Countries
  if (cat === 'ülke' || cat === 'şehir') {
    const countryMatch = lookupIndexed(COUNTRY_INDEX, cleanAnswer);
    if (countryMatch) {
      const canonical = countryMatch.entry;
      const canonicalLower = normalizeLookupKey(canonical);
      if (cat === 'ülke') {
        return evaluateCanonicalLetterFit(
          canonical,
          countryMatch.exactSpell,
          targetLetter,
          `'${canonical}' seçilen harfle başlayan bir ülkedir.`,
          `${canonical}, dünya üzerinde tanınan bir ülkedir.`,
          `Yazım hatası ('${canonical}' olmalı), ancak kastedilen ülke '${targetLetter}' harfiyle başlıyor.`
        );
      }
      if (!CITY_OR_COUNTRY_HOMONYMS.has(canonicalLower)) {
        return makeResult(
          'Uygun görünmüyor',
          'Yüksek',
          `'${canonical}' bir şehir değil, ülke adıdır.`,
          `${canonical} bir ülkedir; Şehir kategorisi için şehir veya il adı gereklidir.`
        );
      }
    }
  }

  // 10. Animal products under Hayvan
  const answerLower = normalizeLookupKey(cleanAnswer);
  if (cat === 'hayvan' && ANIMAL_PRODUCTS.has(answerLower)) {
    return makeResult(
      'Uygun görünmüyor',
      'Yüksek',
      'Cevap bir hayvanın kendisi değil, hayvansal bir üründür.',
      `'${cleanAnswer}' bir hayvan türü değildir; hayvandan elde edilen bir ürün veya parçadır.`
    );
  }

  // 11. Processed plant products under Bitki
  if (cat === 'bitki' && PLANT_PROCESSED_PRODUCTS.has(answerLower)) {
    return makeResult(
      'Uygun görünmüyor',
      'Yüksek',
      'Cevap bitkinin kendisi değil, işlenmiş bitkisel bir üründür.',
      `'${cleanAnswer}' doğrudan bir bitki değil, bitkilerden elde edilen işlenmiş bir üründür.`
    );
  }

  // 12. Fruit/tree dual-meaning answers under Bitki
  if (cat === 'bitki') {
    const fruitMatch = lookupIndexed(FRUIT_PLANT_INDEX, cleanAnswer);
    if (fruitMatch) {
      const canonical = fruitMatch.entry;
      const canonicalFirst = firstLetterOf(canonical);
      if (targetLetter && canonicalFirst !== targetLetter) {
        return makeResult(
          'Uygun görünmüyor',
          'Yüksek',
          `'${canonical}' seçilen '${targetLetter}' harfiyle değil, '${canonicalFirst}' harfiyle başlar.`,
          `${canonical}, hem meyve hem de bitki/ağaç adı olarak kullanılan bir kelimedir; ancak '${canonicalFirst}' harfiyle başlar.`
        );
      }
      return makeResult(
        'Tartışmalı',
        'Orta',
        fruitMatch.exactSpell
          ? 'Hem bitkinin/ağacın adını hem de meyvesini ifade edebilir; oyuncular karar vermelidir.'
          : `'${canonical}' kastediliyor; hem bitki hem meyve anlamı taşıdığı için oyuncular karar vermelidir.`,
        `${canonical}, hem yetiştiği bitkiyi/ağacı hem de meyvesini ifade edebildiği için İsim Şehir oyununda grup kuralına göre değerlendirilir.`
      );
    }
  }

  return null;
}

// --- Category-Specific Concise Prompt Rules ---

const CATEGORY_GUIDANCE = {
  'isim': 'Kategori: İsim. Gerçek insan ön adı olmalı (kadın, erkek veya unisex). Soyadı, nesne, şehir veya uydurma kelime ise reddet.',
  'erkek ismi': 'Kategori: Erkek ismi. Erkek insan adı olmalı. Yalnızca kadın ismi ise reddet; unisex veya nadir erkek kullanımında Tartışmalı seç.',
  'yabancı isim': 'Kategori: Yabancı isim. Yabancı kültürlere ait insan ön adı olmalı. Geleneksel Türkçe/Türkiye’de yerleşik Türk isimlerini reddet; iki kültürde ortak sınır isimleri Tartışmalı seç.',
  'şehir': 'Kategori: Şehir. İl, şehir veya büyük kent olmalı. Mahalle, semt, köy, ilçe, belde, kasaba, mezra veya ülke adlarını reddet.',
  'ülke': 'Kategori: Ülke. Bağımsız ülke/devlet olmalı. Şehir, il, ilçe, eyalet veya kıta adlarını reddet; tarihi veya kısmen tanınan yapıları Tartışmalı seç.',
  'hayvan': 'Kategori: Hayvan. Hayvan türü/cinsi olmalı. Hayvansal ürünleri (süt, bal, yumurta vb.), yemekleri veya kurgu yaratıkları reddet.',
  'bitki': 'Kategori: Bitki. Bitki, ağaç, çiçek, ot veya sebze bitkisi olmalı. İşlenmiş bitkisel ürünleri reddet; yalnızca meyvesi/ağacı çift anlamlı ise Tartışmalı seç.',
  'eşya': 'Kategori: Eşya. Somut, günlük yaşamda kullanılan nesne/araç-gereç olmalı. Canlılar, soyut kavramlar, yemekler veya yer adları eşya değildir.',
  'ünlü': 'Kategori: Ünlü. Gerçek ve tanınmış bir kişi olmalı. Kurgu karakterleri reddet veya Tartışmalı seç; kişiyi güvenilir biçimde tanımıyorsan asla biyografi uydurma.',
  'sanatçı': 'Kategori: Sanatçı. Müzik, sinema, tiyatro, edebiyat veya görsel sanatlarda tanınmış gerçek kişi olmalı. Kişiyi kesin tanımıyorsan bilgi uydurma.',
  'futbolcu': 'Kategori: Futbolcu. Gerçek profesyonel futbolcu (aktif veya emekli) olmalı. Kulüp veya kariyer uydurma; emin değilsen biliniyorMu=false ve Tartışmalı seç.',
  'meslek': 'Kategori: Meslek. Gerçek bir meslek veya iş unvanı olmalı. Kurum adı, sıfat veya hobi tek başına meslek değildir.',
  'dizi/film': 'Kategori: Dizi/Film. Gerçek bir dizi veya film adı olmalı. Yalnızca oyuncu veya şarkı adı ise reddet; emin değilsen uydurma yapma.',
  'şarkı': 'Kategori: Şarkı. Gerçek bir şarkı, türkü veya müzik eseri adı olmalı. Yalnızca şarkıcı adı ise reddet; emin değilsen uydurma yapma.',
  'yemek malzemesi': 'Kategori: Yemek malzemesi. Yemek yapımında kullanılan gıda maddesi, baharat veya temel malzeme olmalı.',
  'yiyecek': 'Kategori: Yiyecek. Yenilebilir yemek, meyve, sebze veya atıştırmalık olmalı. Sadece içecek ise Tartışmalı seç.',
  'tatlı': 'Kategori: Tatlı. Bilinen bir tatlı türü olmalı. Tuzlu yemekleri, sade meyveleri veya tek başına şeker gibi ham malzemeleri reddet.',
  'renk': 'Kategori: Renk. Bilinen bir renk veya yerleşik renk tonu olmalı. Renk anlamı yerleşmemiş nesne adlarını Tartışmalı veya uygun değil seç.',
  'makyaj malzemesi': 'Kategori: Makyaj malzemesi. Kozmetik makyaj ürünü veya uygulama aracı olmalı. Temizlik/kıyafet ürünlerini reddet; sınırda cilt bakım ürünlerini Tartışmalı seç.'
};

function getCategoryRuleText(cleanCategory) {
  const cat = categoryKey(cleanCategory);
  if (CATEGORY_GUIDANCE[cat]) return CATEGORY_GUIDANCE[cat];
  const nMatch = cat.match(/(?:^|\b)(\d+)\s*harfli\s+kelime(?:\b|$)/i);
  if (nMatch) {
    const n = Number(nMatch[1]);
    return `Kategori: ${n} harfli kelime. Harf sayısı deterministik olarak ${n} doğrulandı. Türkçede geçerli ve anlamlı bir kelime olup olmadığını değerlendir; özel isim veya kısaltma ise Tartışmalı, anlamsız uydurma harf dizisi ise Uygun görünmüyor seç.`;
  }
  return `Kategori: ${cleanCategory}. Cevabın bu kategoriye gerçekten uyup uymadığını tarafsız değerlendir; belirsizlik varsa Tartışmalı seç.`;
}

export function buildGeminiPrompt(cleanCategory, cleanAnswer, cleanLetter, letterCheck) {
  const catRule = getCategoryRuleText(cleanCategory);
  const count = letterCount(cleanAnswer);
  const letterStatusText =
    letterCheck.status === 'NO_LETTER'
      ? 'Başlangıç harfi belirtilmedi.'
      : letterCheck.status === 'EXACT_MATCH'
        ? `Seçilen harf: '${letterCheck.targetLetter}'. Yazılı ilk harf '${letterCheck.actualFirst}' ile eşleşiyor; ancak kelimenin doğru Türkçe yazılışının gerçekten '${letterCheck.targetLetter}' harfiyle başladığını da kontrol et (ör. I harfinde 'Istanbul' aslında 'İstanbul' olduğu için I ile başlamaz).`
        : `Seçilen harf: '${letterCheck.targetLetter}'. Oyuncu '${letterCheck.actualFirst}' yazmış (klavye/diyakritik hatası olabilir). Kastedilen kelimenin doğru Türkçe yazılışını duzeltilmisHali alanına yaz; doğru yazılış gerçekten '${letterCheck.targetLetter}' ile başlıyorsa yazım hatasını not et, başlamıyorsa reddet.`;

  return [
    'Sen İsim Şehir oyununun tarafsız yardımcı hakemisin; kesin karar oyuncudadır. Türkçe ve kısa JSON döndür.',
    catRule,
    letterStatusText,
    'Yazım hatası kuralı: Küçük ve kastedilen kelimesi açık yazım hatalarını (eksik/yer değişmiş harf, Türkçe karakter eksikliği) doğru Türkçe karşılığıyla duzeltilmisHali alanına yaz. Doğru kelime kategoriye ve seçilen harfe uyuyorsa sırf küçük yazım hatası yüzünden kesin red verme; gerekçede doğru yazılışı kısaca belirt. Ağır veya birden fazla kelimeye çekilebilen yazım hatalarında Tartışmalı seç.',
    'Nadir/belirsiz kelime ve uydurma yasağı: Cevabı güvenilir biçimde tanımıyorsan ASLA tanım, biyografi, kulüp, yer veya eser bilgisi uydurma. Emin olmadığın nadir/yöresel/belirsiz cevaplarda biliniyorMu=false, uygunluk="Tartışmalı", guven="Düşük" seç ve bilgide doğrulanamadığını dürüstçe yaz.',
    'Örnek başka cevapları gerekçene taşıma. Bilgi ve gerekçe çelişmesin. gerekce en fazla 20 kelime, bilgi en fazla 35 kelime olsun.',
    `Girdi -> Kategori: "${cleanCategory}" | Harf: "${cleanLetter || 'Yok'}" | Cevap: "${cleanAnswer}" | Harf sayısı: ${count}`
  ].join(' ');
}

export function buildGeminiRequestBody(prompt) {
  return {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 360,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'object',
        properties: {
          uygunluk: {
            type: 'string',
            enum: ['Uygun görünüyor', 'Uygun görünmüyor', 'Tartışmalı']
          },
          guven: {
            type: 'string',
            enum: ['Yüksek', 'Orta', 'Düşük']
          },
          biliniyorMu: { type: 'boolean' },
          yazimHatasiVarMi: { type: 'boolean' },
          duzeltilmisHali: { type: 'string' },
          gerekce: { type: 'string' },
          bilgi: { type: 'string' }
        },
        required: ['uygunluk', 'guven', 'biliniyorMu', 'yazimHatasiVarMi', 'duzeltilmisHali', 'gerekce', 'bilgi']
      }
    }
  };
}

// --- Post-Processing Guardrails ---

function forceNotFit(parsed, reason) {
  parsed.uygunluk = 'Uygun görünmüyor';
  parsed.guven = 'Yüksek';
  parsed.gerekce = reason;
}

function forceMaybe(parsed, reason, confidence = 'Orta') {
  parsed.uygunluk = 'Tartışmalı';
  parsed.guven = confidence;
  parsed.gerekce = reason;
}

function doubtfulCorrection(parsed, cleanAnswer) {
  if (!parsed || typeof parsed !== "object" || typeof cleanAnswer !== "string") {
    return false;
  }
  const norm = (s) =>
    String(s ?? "")
      .normalize("NFC")
      .toLocaleLowerCase("tr-TR")
      .normalize("NFC")
      .trim()
      .replace(/\s+/g, " ");

  const target = norm(cleanAnswer);
  if (!target) return false;

  let suggestion = typeof parsed.duzeltilmisHali === "string" ? norm(parsed.duzeltilmisHali) : "";
  if (!suggestion) {
    const text = norm(`${parsed.gerekce ?? ""} ${parsed.bilgi ?? ""}`);
    const match = text.match(
      /(?:doğrusu|dogrusu)\s*[:\-]?\s*["'“”‘’«»]?([^"'“”‘’«».,;:!?()]+?)["'“”‘’«»]?\s+olmal[ıi](?:d[ıi]r)?/u
    );
    if (match) suggestion = match[1].trim();
  }
  if (!suggestion || suggestion === target) return false;

  const a = Array.from(suggestion);
  const b = Array.from(target);
  const m = a.length;
  const n = b.length;
  const limit = Math.max(m, n) < 7 ? 1 : 2;
  if (Math.abs(m - n) > limit) return true;

  const dp = Array.from({ length: m + 1 }, (_, i) => {
    const row = new Int32Array(n + 1);
    row[0] = i;
    return row;
  });
  for (let j = 1; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = d;
    }
  }

  return dp[m][n] > limit;
}

function isPlausibleCorrection(correction, originalAnswer) {
  const clean = stripOuterPunctuation(cleanText(correction, 80));
  if (!clean) return false;
  // Ignore sentence-like explanations accidentally put in duzeltilmisHali
  if (clean.split(/\s+/).length > Math.max(4, cleanText(originalAnswer, 80).split(/\s+/).length + 2)) {
    return false;
  }
  return extractLetters(clean).length > 0;
}

export function postProcessAiResult(rawParsed, cleanCategory, cleanAnswer, cleanLetter, letterCheck) {
  const parsed = {
    uygunluk: String(rawParsed?.uygunluk || 'Tartışmalı'),
    guven: String(rawParsed?.guven || 'Düşük'),
    biliniyorMu: rawParsed?.biliniyorMu !== false,
    yazimHatasiVarMi: Boolean(rawParsed?.yazimHatasiVarMi),
    duzeltilmisHali: String(rawParsed?.duzeltilmisHali || '').trim(),
    gerekce: String(rawParsed?.gerekce || '').trim(),
    bilgi: String(rawParsed?.bilgi || '').trim()
  };

  const cat = categoryKey(cleanCategory);
  const targetLetter = letterCheck.targetLetter;
  const count = letterCount(cleanAnswer);
  if (letterCheck.status !== 'MISMATCH' && doubtfulCorrection(parsed, cleanAnswer)) {
    return {
      text: 'Bu cevap için güvenilir bir yazım önerisi bulunamadı.',
      analysis: { uygunluk: 'Tartışmalı', guven: 'Düşük', gerekce: 'Cevabın kategoriye uygunluğunu oyuncular değerlendirmeli.' }
    };
  }
    const evidence = `${parsed.gerekce} ${parsed.bilgi}`;
  const evidenceLower = normalizeTrLower(evidence);
  const hasCorrection = isPlausibleCorrection(parsed.duzeltilmisHali, cleanAnswer);
  const canonicalText = hasCorrection ? stripOuterPunctuation(cleanText(parsed.duzeltilmisHali, 80)) : '';
  const canonicalFirst = canonicalText ? firstLetterOf(canonicalText) : '';
  const canonicalDiffers =
    Boolean(canonicalText) &&
    normalizeLookupKey(canonicalText) !== normalizeLookupKey(cleanAnswer);

  // 1. Canonical Turkish first-letter check (catches e.g. 'Istanbul' under 'I', 'Canakkale' under 'C', 'Irmak' under 'İ')
  if (targetLetter && canonicalFirst && canonicalFirst !== targetLetter) {
    if (foldTrAscii(canonicalFirst) === foldTrAscii(targetLetter)) {
      forceNotFit(
        parsed,
        `'${canonicalText}' seçilen '${targetLetter}' harfiyle değil, '${canonicalFirst}' harfiyle başlar.`
      );
    }
  }

  // 2. If starting letter was DIACRITIC_TYPO_POSSIBLE (e.g. 'Canakkale' for 'Ç' or 'Cem' for 'Ç'):
  if (letterCheck.status === 'DIACRITIC_TYPO_POSSIBLE') {
    if (canonicalFirst === targetLetter) {
      // Intended Turkish word DOES start with the target letter (ASCII/diacritic typo on first letter)
      const semanticReject = /(?:kategori\w* (?:uygun değil|girmez)|bir .* değil|ürünüdür|ilçedir|mahalledir|anlamsız)/i.test(evidenceLower);
      if (!semanticReject && parsed.uygunluk === 'Uygun görünmüyor') {
        parsed.uygunluk = 'Uygun görünüyor';
        parsed.guven = 'Orta';
        parsed.gerekce = `Yazım hatası ('${canonicalText}' olmalı), ancak kastedilen cevap '${targetLetter}' harfiyle başlıyor.`;
      }
    } else if (!canonicalFirst || canonicalFirst !== targetLetter) {
      // Model did not confirm a canonical spelling starting with targetLetter
      if (parsed.uygunluk === 'Uygun görünüyor') {
        forceNotFit(
          parsed,
          `Cevap seçilen '${targetLetter}' harfiyle değil, '${letterCheck.actualFirst}' harfiyle başlıyor.`
        );
      }
    }
  }

  // 3. Anti-hallucination for unknown/rare words
  const isGibberishReject =
    parsed.uygunluk === 'Uygun görünmüyor' &&
    parsed.guven === 'Yüksek' &&
    /(?:anlamsız|uydurma|rastgele|geçerli bir kelime değil|böyle bir kelime yok)/i.test(evidenceLower);

  if (!parsed.biliniyorMu && !isGibberishReject) {
    forceMaybe(
      parsed,
      'Cevap güvenilir biçimde doğrulanamadı; nadir veya yerel bir ifade olabilir, oyuncular karar vermelidir.',
      'Düşük'
    );
    if (
      !parsed.bilgi ||
      !/(?:doğrulanamad|emin değil|bilgi bulunamad|bilinmi|kesin değil|nadir|yerel|yeterli bilgi)/i.test(normalizeTrLower(parsed.bilgi))
    ) {
      parsed.bilgi = `'${cleanAnswer}' hakkında kesin ve doğrulanabilir bilgi bulunamadı; nadir, yöresel veya hatalı yazılmış bir cevap olabilir.`;
    }
  }

  // 4. Uncertainty / hedging in text should never pair with a hard "Uygun görünüyor" or "Yüksek" confidence
  const uncertaintyMarkers = /(?:doğrulanamad|emin değilim|kesin bilgi yok|yeterli bilgi yok|bilinmemektedir|rastlanmadı|kesin olarak bilinmi)/i;
  if (uncertaintyMarkers.test(evidenceLower) && !isGibberishReject) {
    if (parsed.uygunluk === 'Uygun görünüyor' || parsed.guven === 'Yüksek') {
      forceMaybe(
        parsed,
        parsed.gerekce || 'Cevap kesin olarak doğrulanamadığı için tartışmalı bırakıldı.',
        'Düşük'
      );
    }
  }

  // 5. Low confidence must never output a hard fit/not-fit verdict (unless deterministic letter mismatch already ran)
  const hardLetterReject =
    targetLetter &&
    canonicalFirst &&
    canonicalFirst !== targetLetter &&
    foldTrAscii(canonicalFirst) === foldTrAscii(targetLetter);

  if (parsed.guven === 'Düşük' && parsed.uygunluk !== 'Tartışmalı' && !hardLetterReject) {
    parsed.uygunluk = 'Tartışmalı';
  }

  // 6. N-letter category: only override if model wrongly claimed a DIFFERENT letter count (never override gibberish rejections!)
  const nLetterMatch = cat.match(/(?:^|\b)(\d+)\s*harfli\s+kelime(?:\b|$)/i);
  if (nLetterMatch && letterCheck.matchesExact) {
    const requiredLen = Number(nLetterMatch[1]);
    if (count === requiredLen && parsed.uygunluk === 'Uygun görünmüyor') {
      const saysInvalidWord = /(?:anlamlı.*değil|anlamsız|kelime değil|uydurma|rastgele|geçerli.*kelime değil|türkçede.*yok)/i.test(evidenceLower);
      const numberWords = {
        bir: 1, iki: 2, üç: 3, dört: 4, beş: 5,
        altı: 6, yedi: 7, sekiz: 8, dokuz: 9, on: 10
      };
      const claimedCounts = Array.from(
        evidenceLower.matchAll(/\b(\d+|bir|iki|üç|dört|beş|altı|yedi|sekiz|dokuz|on)\s*harf(?:li|ten)/gi)
      ).map(m => {
        const token = m[1].toLocaleLowerCase('tr-TR');
        return /^\d+$/.test(token) ? Number(token) : numberWords[token];
      });
      const claimsWrongCount =
        new RegExp(`\\b${requiredLen}\\s*harf(?:li)?\\s*değil`, 'i').test(evidenceLower) ||
        claimedCounts.some(n => Number.isFinite(n) && n !== requiredLen);
      if (claimsWrongCount && !saysInvalidWord) {
        parsed.uygunluk = 'Uygun görünüyor';
        parsed.guven = 'Yüksek';
        parsed.gerekce = `Cevap seçilen harfle başlıyor ve tam ${requiredLen} harflidir.`;
      }
    }
  }

  // 7. Typo fairness: do not hard-reject a clearly understood minor typo solely because of spelling
  if (
    !nLetterMatch &&
    !hardLetterReject &&
    (parsed.yazimHatasiVarMi || canonicalDiffers) &&
    parsed.uygunluk === 'Uygun görünmüyor'
  ) {
    const mentionsTypo = /(?:yazım hatası|yanlış yazıl|eksik harf|harf hatası|kastedil)/i.test(evidenceLower);
    const semanticReject = /(?:kategori\w* (?:uygun değil|girmez)|değil(?:dir)?|ilçe|mahalle|köy|ürünüdür|ülke değil|şehir değil|hayvan değil|bitki değil|anlamsız|uydurma|başlamıyor|harfiyle başlar)/i.test(
      evidenceLower.replace(/doğru yazıl\w* değil(?:dir)?/gi, '')
    );
    if (mentionsTypo && !semanticReject) {
      forceMaybe(
        parsed,
        canonicalDiffers
          ? `Yazım hatası var ('${canonicalText}' olmalı); kastedilen cevap netse oyuncular kabul edebilir.`
          : 'Küçük yazım hatası bulunuyor; kastedilen cevap netse oyuncular kabul edebilir.',
        'Orta'
      );
    }
  }

  // 8. Category semantic safety checks
  if (
    cat === 'şehir' &&
    /(?:mahalle\w*|semt\w*|köy\w*|ilçe\w*|belde\w*|kasaba\w*|mezra\w*)/i.test(evidenceLower) &&
    /(?:değil|ilçesi|mahallesi|semti|köyü|beldesi|ilçedir|köydür|mahalledir)/i.test(evidenceLower)
  ) {
    forceNotFit(parsed, 'Cevap bir il/şehir değil, ilçe veya alt yerleşim birimidir.');
  }

  if (
    cat === 'ülke' &&
    /(?:bir (?:şehir|il|ilçe|kıta|eyalet)(?:dir|dır|tir|tır)|ülke değil)/i.test(evidenceLower)
  ) {
    forceNotFit(parsed, 'Cevap bağımsız bir ülke değildir.');
  }

  // 9. Prevent false starting-letter rejection when starting letter actually matched
  if (
    letterCheck.status === 'EXACT_MATCH' &&
    !hardLetterReject &&
    parsed.uygunluk === 'Uygun görünmüyor' &&
    /(?:başlamıyor|başlamamaktadır|harf\w*\s*uyuşm|seçilen harfle başlam)/i.test(evidenceLower)
  ) {
    const hasOtherReason = /(?:kategori|ilçe|mahalle|ürün|anlamsız|uydurma|ülke değil|şehir değil|hayvan değil|bitki değil|aslında .* harfiyle)/i.test(evidenceLower);
    if (!hasOtherReason) {
      forceMaybe(parsed, 'Cevap seçilen harfle başlıyor; kategori uygunluğunu oyuncular değerlendirmelidir.', 'Orta');
    }
  }

  // 10. Contradiction check between bilgi and gerekce
  // Only explicit positive and negative assertions for the SAME type conflict.
  // A negative phrase contains "bir hayvan", but is not a positive assertion.
  const negativeTypes = new Set(Array.from(evidenceLower.matchAll(
    /(?:^|[^\p{L}])bir (isim|şehir|il|hayvan|bitki|ülke|meslek|renk|tatlı|futbolcu|sanatçı|eşya)(?: (?:türü|adı))? değil(?:dir)?(?=$|[^\p{L}])/gu), m => m[1]));
  const positiveTypes = Array.from(evidenceLower.matchAll(
    /(?:^|[^\p{L}])bir (isim|şehir|il|hayvan|bitki|ülke|meslek|renk|tatlı|futbolcu|sanatçı|eşya)(?:(?:s?[iıuü])?(?:dır|dir|dur|dür|tır|tir|tur|tür)| (?:türüdür|adıdır))(?=$|[^\p{L}])/gu), m => m[1]);
  const contradiction = positiveTypes.some(type => negativeTypes.has(type));

  if (contradiction) {
    forceMaybe(
      parsed,
      'Bilgi ve gerekçe arasında çelişki oluştu; kesin karar vermek yerine tartışmalı bırakıldı.',
      'Düşük'
    );
  }

  // Final enum & length sanitization
  const allowedFit = new Set(['Uygun görünüyor', 'Uygun görünmüyor', 'Tartışmalı']);
  const allowedConfidence = new Set(['Yüksek', 'Orta', 'Düşük']);

  const uygunluk = allowedFit.has(parsed.uygunluk) ? parsed.uygunluk : 'Tartışmalı';
  const guven = allowedConfidence.has(parsed.guven) ? parsed.guven : 'Düşük';
  const gerekce = parsed.gerekce.slice(0, 180);
  const bilgi = parsed.bilgi.slice(0, 260);

  if (!bilgi) return null;

  return {
    text: bilgi,
    analysis: { uygunluk, guven, gerekce }
  };
}

// --- Caching & Quota Helpers ---

function getMemoryCached(key, now = Date.now()) {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    memoryCache.delete(key);
    return null;
  }
  // Refresh LRU order
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry.payload;
}

function setMemoryCached(key, payload, now = Date.now()) {
  const isUncertain =
    payload?.analysis?.uygunluk === 'Tartışmalı' || payload?.analysis?.guven === 'Düşük';
  const ttlMs = isUncertain ? UNCERTAIN_MEMORY_TTL_MS : DEFAULT_MEMORY_TTL_MS;
  if (memoryCache.has(key)) memoryCache.delete(key);
  memoryCache.set(key, { payload, expiresAt: now + ttlMs });
  if (memoryCache.size > MEMORY_CACHE_MAX_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) memoryCache.delete(oldestKey);
  }
}

function getEdgeCache(cacheOverride) {
  if (cacheOverride !== undefined) return cacheOverride;
  if (typeof caches !== 'undefined' && caches?.default) return caches.default;
  return null;
}

function makeEdgeCacheRequest(cacheKey) {
  return new Request(`https://ai-cache.isim-sehir.internal/${encodeURIComponent(cacheKey)}`, {
    method: 'GET'
  });
}

async function readEdgeCache(cacheKey, cacheOverride) {
  const edgeCache = getEdgeCache(cacheOverride);
  if (!edgeCache) return null;
  try {
    const match = await edgeCache.match(makeEdgeCacheRequest(cacheKey));
    if (!match || !match.ok) return null;
    const data = await match.json().catch(() => null);
    if (data && data.text && data.analysis) return data;
  } catch {
    // Cache read failure must never disrupt AI evaluation.
  }
  return null;
}

function writeEdgeCache(cacheKey, payload, ctx, cacheOverride) {
  const edgeCache = getEdgeCache(cacheOverride);
  if (!edgeCache) return;
  const isUncertain =
    payload?.analysis?.uygunluk === 'Tartışmalı' || payload?.analysis?.guven === 'Düşük';
  const maxAge = isUncertain ? EDGE_UNCERTAIN_TTL_SECONDS : EDGE_CACHE_TTL_SECONDS;
  const response = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${maxAge}`
    }
  });
  const putOp = edgeCache.put(makeEdgeCacheRequest(cacheKey), response).catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(putOp);
  }
}

function parseRetryAfterMs(response, fallbackMs) {
  const raw = response?.headers?.get?.('retry-after');
  if (!raw) return fallbackMs;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.max(seconds * 1000, 15000), 120000);
  }
  return fallbackMs;
}

function checkIpRateLimit(request, now = Date.now()) {
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    '';
  if (!ip) return { allowed: true, retryAfterSec: 0 };

  let bucket = ipRateBuckets.get(ip);
  if (!bucket) {
    bucket = [];
    ipRateBuckets.set(ip, bucket);
  }
  const cutoff = now - IP_RATE_WINDOW_MS;
  while (bucket.length && bucket[0] <= cutoff) {
    bucket.shift();
  }
  if (bucket.length >= IP_RATE_MAX_UNCACHED) {
    const oldest = bucket[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + IP_RATE_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  bucket.push(now);

  // Keep bucket map bounded
  if (ipRateBuckets.size > 1000) {
    for (const [key, stamps] of ipRateBuckets) {
      if (!stamps.length || stamps[stamps.length - 1] <= cutoff) {
        ipRateBuckets.delete(key);
      }
      if (ipRateBuckets.size <= 500) break;
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    // Keep the timeout active during body consumption, not only until headers arrive.
    const data = await response.json().catch(error => {
      if (controller.signal.aborted || error?.name === 'AbortError') throw error;
      return {};
    });
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
}

function parseGeminiJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    const cleaned = raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
}

// Per isolate: don't stall each vote on a slow primary. Respect any longer quota cooldown.
function pauseSlowPrimary(model, now) {
  if (model === 'gemini-helium') {
    modelCooldownUntil.set(model, Math.max(modelCooldownUntil.get(model) || 0, now + 30000));
  }
}

async function callGeminiWithFallback({
  cleanCategory,
  cleanAnswer,
  cleanLetter,
  letterCheck,
  apiKey,
  fetchImpl,
  nowFn,
  sleepFn,
  heliumTimeoutMs,
  attemptTimeoutMs
}) {
  const prompt = buildGeminiPrompt(cleanCategory, cleanAnswer, cleanLetter, letterCheck);
  const requestBody = buildGeminiRequestBody(prompt);
  const bodyJson = JSON.stringify(requestBody);

  let lastStatus = 502;
  let timedOut = false;
  const modelsTried = [];
  // Yalnızca güvenli tanı alanları: ham hata metni, URL veya anahtar yok.
  const attempts = [];
  let allCoolingDown = true;

  for (const model of MODEL_CANDIDATES) {
    const now = nowFn();
    const cooldownUntil = modelCooldownUntil.get(model) || 0;
    if (cooldownUntil > now) {
      continue;
    }
    allCoolingDown = false;
    modelsTried.push(model);

    let response = null;
    let data = {};

    for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt++) {
      if (RETRY_DELAYS_MS[attempt] > 0) {
        await sleepFn(RETRY_DELAYS_MS[attempt]);
      }

      try {
        ({ response, data } = await fetchWithTimeout(
          fetchImpl,
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
            // Workers 'error' değerini desteklemez; 3xx aşağıda !response.ok olarak reddedilir.
            redirect: 'manual',
            body: model === 'gemini-helium'
              ? JSON.stringify({
                  ...requestBody,
                  generationConfig: {
                    ...requestBody.generationConfig,
                    thinkingConfig: { thinkingLevel: 'MINIMAL' }
                  }
                })
              : bodyJson
          },
          model === 'gemini-helium' ? heliumTimeoutMs : attemptTimeoutMs
        ));
      } catch (err) {
        attempts.push(err?.name === 'AbortError'
          ? { model, kind: 'timeout' }
          : { model, kind: 'fetch_exception', errorName: err?.name === 'TypeError' ? 'TypeError' : 'Error' });
        if (err?.name === 'AbortError') {
          pauseSlowPrimary(model, nowFn());
          timedOut = true;
          lastStatus = 504;
        } else {
          lastStatus = 502;
        }
        continue;
      }

      if (response.ok) {
        const raw = String(
          data?.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text || '').join('') || ''
        ).trim();
        if (!raw) {
          lastStatus = 502;
          attempts.push({ model, kind: 'empty_response' });
          break;
        }
        const parsed = parseGeminiJson(raw);
        if (!parsed) {
          lastStatus = 502;
          attempts.push({ model, kind: 'invalid_response' });
          break;
        }
        const processed = postProcessAiResult(parsed, cleanCategory, cleanAnswer, cleanLetter, letterCheck);
        if (!processed) {
          lastStatus = 502;
          attempts.push({ model, kind: 'empty_response' });
          break;
        }
        return { ok: true, payload: processed, model, attempts };
      }

      lastStatus = response.status || 502;
      attempts.push({ model, kind: 'upstream_http', status: lastStatus });

      if (response.status === 503) pauseSlowPrimary(model, nowFn());
      if (response.status === 429) {
        const waitMs = parseRetryAfterMs(response, MODEL_429_COOLDOWN_MS);
        modelCooldownUntil.set(model, nowFn() + waitMs);
        break;
      }
      if (response.status === 404) {
        modelCooldownUntil.set(model, nowFn() + MODEL_404_COOLDOWN_MS);
        break;
      }
      if (response.status < 500) {
        break;
      }
    }
  }

  if (allCoolingDown || lastStatus === 429) {
    return {
      ok: false,
      status: 429,
      error: 'AI_RATE_LIMITED',
      upstreamStatus: 429,
      modelsTried
    };
  }

  return {
    ok: false,
    status: timedOut && lastStatus === 504 ? 504 : 502,
    error: timedOut && lastStatus === 504 ? 'AI_TIMEOUT' : 'AI_REQUEST_FAILED',
    upstreamStatus: lastStatus,
    modelsTried,
    attempts
  };
}

export async function handleAi(request, env, ctx = null, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.nowFn || (() => Date.now());
  const sleepFn = options.sleepFn || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const attemptTimeoutMs = options.attemptTimeoutMs ?? GEMINI_ATTEMPT_TIMEOUT_MS;
  const edgeCacheOverride = options.edgeCache;

  try {
    const body = await request.json().catch(() => ({}));
    const cleanCategory = cleanText(body.category, 80);
    const cleanAnswer = cleanText(body.answer, 160);
    const cleanLetter = cleanText(body.letter, 3);

    if (!cleanCategory || !cleanAnswer || cleanAnswer === 'Cevap yok') {
      return jsonResponse({ error: 'category and answer are required' }, 400);
    }

    const host = new URL(request.url).hostname;
    const canProxyPreview =
      !env?.GEMINI_API_KEY &&
      env?.PREVIEW_AI === 'enabled' &&
      /^isim-sehir-ws-preview\.[a-z0-9-]+\.workers\.dev$/.test(host);

    // Known answers do not need Gemini keys, including on the isolated preview.
    const deterministic = evaluateDeterministic(cleanCategory, cleanAnswer, cleanLetter);
    if (deterministic) {
      return jsonResponse(deterministic, 200, { 'x-ai-cache': 'DETERMINISTIC' });
    }

    if (!env?.GEMINI_API_KEY && !canProxyPreview) {
      return jsonResponse({ error: 'AI_NOT_CONFIGURED' }, 503);
    }

    // Edge caches can be shared across Workers in the same account. Scope every
    // cached or in-flight answer to the request hostname so preview and live
    // never reuse each other’s results, even for identical normalized answers.
    const cacheKey = `${host}:${buildAiCacheKey(cleanCategory, cleanLetter, cleanAnswer)}`;
    const now = nowFn();

    // 2. Isolate memory cache
    const memHit = getMemoryCached(cacheKey, now);
    if (memHit) {
      return jsonResponse(memHit, 200, { 'x-ai-cache': 'HIT-MEMORY' });
    }

    // 3. Cloudflare Edge cache
    const edgeHit = await readEdgeCache(cacheKey, edgeCacheOverride);
    if (edgeHit) {
      setMemoryCached(cacheKey, edgeHit, now);
      return jsonResponse(edgeHit, 200, { 'x-ai-cache': 'HIT-EDGE' });
    }

    // 4. Isolated preview proxy (only after local deterministic & cache checks)
    if (canProxyPreview) {
      try {
        const { response: upstream, data: proxied } = await fetchWithTimeout(
          fetchImpl,
          'https://isim-sehir.batuhantysz.workers.dev/api/ai-info',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ category: cleanCategory, answer: cleanAnswer, letter: cleanLetter })
          },
          attemptTimeoutMs * 2
        );
        if (upstream.ok) {
          if (proxied?.text && proxied?.analysis) {
            setMemoryCached(cacheKey, proxied, nowFn());
            writeEdgeCache(cacheKey, proxied, ctx, edgeCacheOverride);
            return jsonResponse(proxied, 200, { 'x-ai-cache': 'PROXY' });
          }
        }
      } catch {
        // Keep network errors and service details out of the public response.
      }
      return jsonResponse({ error: 'AI_UNAVAILABLE' }, 502);
    }

    // 5. In-flight deduplication (concurrent clicks on same answer share 1 Gemini request)
    if (inFlightRequests.has(cacheKey)) {
      const shared = await inFlightRequests.get(cacheKey);
      if (shared.ok) {
        return jsonResponse(shared.payload, 200, { 'x-ai-cache': 'DEDUP' });
      }
      return jsonResponse(
        {
          error: shared.error,
          upstreamStatus: shared.upstreamStatus || shared.status,
          modelsTried: shared.modelsTried || MODEL_CANDIDATES
        },
        shared.status || 502
      );
    }

    // 6. Soft per-IP rate guard (uncached Gemini calls only; cached/deterministic are never limited)
    const rate = checkIpRateLimit(request, now);
    if (!rate.allowed) {
      return jsonResponse(
        { error: 'AI_RATE_LIMITED', retryAfter: rate.retryAfterSec },
        429,
        { 'retry-after': String(rate.retryAfterSec) }
      );
    }

    const letterCheck = checkStartingLetter(cleanAnswer, cleanLetter);

    const started = Date.now();
    const pending = callGeminiWithFallback({
      cleanCategory,
      cleanAnswer,
      cleanLetter,
      letterCheck,
      apiKey: env.GEMINI_API_KEY,
      fetchImpl,
      nowFn,
      sleepFn,
      heliumTimeoutMs: options.attemptTimeoutMs ?? HELIUM_TIMEOUT_MS,
      attemptTimeoutMs
    });

    inFlightRequests.set(cacheKey, pending);

    let outcome;
    try {
      outcome = await pending;
    } finally {
      inFlightRequests.delete(cacheKey);
    }

    if (!outcome.ok) {
      const extraHeaders = outcome.status === 429 ? { 'retry-after': '45' } : {};
      return jsonResponse(
        {
          error: outcome.error,
          upstreamStatus: outcome.upstreamStatus || outcome.status,
          modelsTried: outcome.modelsTried || MODEL_CANDIDATES,
          attempts: outcome.attempts
        },
        outcome.status || 502,
        extraHeaders
      );
    }

    setMemoryCached(cacheKey, outcome.payload, nowFn());
    writeEdgeCache(cacheKey, outcome.payload, ctx, edgeCacheOverride);

    return jsonResponse(outcome.payload, 200, { 'x-ai-cache': 'MISS', 'x-ai-model': outcome.model,
      'server-timing': 'gemini;dur=' + (Date.now() - started),
      'x-ai-retry': outcome.attempts.map(a => a.status || a.kind).join(',') || 'none' });
  } catch (error) {
    console.error('Cloudflare AI info error', error);
    return jsonResponse({ error: 'AI_SERVER_ERROR' }, 500);
  }
}
