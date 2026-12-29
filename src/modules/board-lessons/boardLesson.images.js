// src/modules/board-lessons/boardLesson.images.js
// AI qoralamasidagi slaydlarga Pixabay'dan surat topadi va o'z serverimizga saqlaydi
// (Pixabay rasm havolasini to'g'ridan-to'g'ri ishlatishga ruxsat bermaydi).
// Rasm — qo'shimcha bezak: har qanday xatoda slayd rasmsiz qoladi, dars yaratish yiqilmaydi.

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { UPLOADS_ROOT, toPublicPath } = require('../../middleware/upload');

const API_URL = 'https://pixabay.com/api/';
const IMAGE_DIR = path.join(UPLOADS_ROOT, 'board-lessons');
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_WIDTH = 1280;
const CANDIDATES = 30;
const MIN_BUDGET_MS = 2000;

// Pixabay qoidasi: bir xil qidiruv natijasi 24 soat keshlanadi
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 500;
const searchCache = new Map();

const words = (text) =>
  String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
    .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));

// safesearch bularni o'tkazib yuboradi (masalan pitsa yonidagi pivo) — maktab darsiga mos emas
const BLOCKED_TAGS = new Set(
  words(
    'alcohol alcoholic beer wine whiskey whisky vodka champagne cocktail liquor drunk ' +
      'cigarette cigar smoking tobacco vape hookah drug marijuana cannabis casino gambling ' +
      'gun pistol rifle blood corpse sexy nude naked erotic lingerie bikini'
  )
);

const search = async (query, signal) => {
  const key = words(query).join(' ');
  if (!key) return [];
  const cached = searchCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.hits;

  const url = new URL(API_URL);
  url.search = new URLSearchParams({
    key: process.env.PIXABAY_API_KEY.trim(),
    q: query.slice(0, 100),
    safesearch: 'true',
    orientation: 'horizontal',
    per_page: String(CANDIDATES),
  });
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Pixabay qidiruv: HTTP ${res.status}`);
  const { hits } = await res.json();

  const list = Array.isArray(hits) ? hits : [];
  if (searchCache.size >= CACHE_MAX) searchCache.delete(searchCache.keys().next().value);
  searchCache.set(key, { hits: list, expires: Date.now() + CACHE_TTL_MS });
  return list;
};

// Pixabay so'zlardan biriga mos kelganini ham qaytaradi ("water cycle" → velosiped). Shuning
// uchun qidiruvdagi HAMMA so'z rasm teglarida bo'lishi shart. AI yaratgan rasmlar olinmaydi —
// darsda noto'g'ri tasvir (masalan xato anatomiya) ko'rsatib qo'ymaslik uchun.
const pickHit = (hits, query, usedIds) => {
  const wanted = words(query);
  return hits.find((hit) => {
    if (!Number.isInteger(hit?.id) || usedIds.has(hit.id) || hit.isAiGenerated) return false;
    const tags = new Set(words(hit.tags));
    if ([...tags].some((t) => BLOCKED_TAGS.has(t))) return false;
    return wanted.every((w) => tags.has(w));
  });
};

const isPixabayUrl = (value) => {
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === 'https:' && (hostname === 'pixabay.com' || hostname.endsWith('.pixabay.com'));
  } catch {
    return false;
  }
};

// Fayl nomi rasm id'sidan: bir xil surat boshqa darsda qayta yuklanmaydi va joy egallamaydi
const saveHit = async (hit, signal) => {
  const file = path.join(IMAGE_DIR, `pixabay_${hit.id}.webp`);
  const exists = await fs.access(file).then(() => true, () => false);
  if (exists) return toPublicPath(file);

  const source = hit.largeImageURL || hit.webformatURL;
  if (!isPixabayUrl(source)) throw new Error("Pixabay rasm manzili noto'g'ri");
  const res = await fetch(source, { signal });
  if (!res.ok) throw new Error(`Pixabay rasm: HTTP ${res.status}`);
  if (Number(res.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new Error('Pixabay rasm juda katta');
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_IMAGE_BYTES) throw new Error('Pixabay rasm juda katta');

  // Qayta kodlash: haqiqatan rasm ekanini tekshiradi va hajmini kichraytiradi
  const webp = await sharp(data)
    .rotate()
    .resize({ width: MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();

  await fs.mkdir(IMAGE_DIR, { recursive: true });
  // Yarim yozilgan fayl ko'rinib qolmasligi uchun avval vaqtinchalik nomga
  const temp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(temp, webp);
  await fs.rename(temp, file);
  return toPublicPath(file);
};

const logError = (query, err) =>
  console.error(`[board-lessons/images] "${query}":`, String(err?.message ?? err).slice(0, 200));

/**
 * @param {(string|null)[]} queries har slayd uchun inglizcha qidiruv so'zi (null — rasm kerak emas)
 * @param {number} budgetMs hamma rasmlar uchun umumiy vaqt
 * @returns {Promise<(string|null)[]>} /uploads/... yo'llari, topilmaganlari null
 */
const findSlideImages = async (queries, budgetMs) => {
  if (!process.env.PIXABAY_API_KEY?.trim() || budgetMs < MIN_BUDGET_MS) return queries.map(() => null);
  const signal = AbortSignal.timeout(budgetMs);

  const results = await Promise.all(
    queries.map((query) =>
      query
        ? search(query, signal).catch((err) => {
            logError(query, err);
            return [];
          })
        : []
    )
  );

  // Tanlash ketma-ket — bitta surat ikki slaydda takrorlanmasin
  const usedIds = new Set();
  const picked = results.map((hits, i) => {
    const hit = queries[i] ? pickHit(hits, queries[i], usedIds) : undefined;
    if (hit) usedIds.add(hit.id);
    return hit;
  });

  return Promise.all(
    picked.map((hit, i) =>
      hit
        ? saveHit(hit, signal).catch((err) => {
            logError(queries[i], err);
            return null;
          })
        : null
    )
  );
};

module.exports = { findSlideImages, searchCache };
