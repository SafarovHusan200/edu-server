// src/utils/pdfThumb.js
// PDF jadvaliga qo'yish uchun yuklangan rasmning kichik nusxasi (JPEG). pdfkit faqat JPEG/PNG'ni
// chiza oladi (WebP'ni emas), asl rasmlar esa katta bo'lishi mumkin — shuning uchun sharp bilan
// kichraytirib, oq fonli kvadratga joylaymiz.

const path = require('path');
const sharp = require('sharp');

const UPLOADS_ROOT = path.join(__dirname, '..', '..', 'uploads');
// Fayllarni ochiq ushlab turmasin (eksport kam ishlatiladi, kesh foyda bermaydi)
sharp.cache(false);

const SIZE = 160; // px — PDF'da ~42pt kvadrat uchun yetarli aniqlik

// "/uploads/rewards/x.jpg" → uploads papkasidagi fayl. Papkadan tashqariga chiqadigan yo'l — null
const resolveUpload = (publicPath) => {
  if (typeof publicPath !== 'string' || !publicPath.startsWith('/uploads/')) return null;
  const file = path.resolve(UPLOADS_ROOT, publicPath.slice('/uploads/'.length));
  return file.startsWith(UPLOADS_ROOT + path.sep) ? file : null;
};

// Rasm topilmasa yoki o'qib bo'lmasa — null (jadvalda bo'sh kvadrat chiqadi)
const loadThumb = async (publicPath) => {
  const file = resolveUpload(publicPath);
  if (!file) return null;
  const render = (trim) => {
    let img = sharp(file).rotate().flatten({ background: '#ffffff' });
    // Atrofdagi bo'sh (bir xil rangli) chetlar kesiladi — mayda buyum kvadratni to'ldirsin
    if (trim) img = img.trim({ threshold: 20 });
    const pad = Math.round(SIZE * 0.06); // ramkaga tegib turmasin
    return img
      .resize(SIZE - pad * 2, SIZE - pad * 2, { fit: 'contain', background: '#ffffff' })
      .extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
  };
  try {
    return await render(true);
  } catch {
    // Kesish uddalanmasa (masalan, bir xil rangli rasm) — kesmasdan
    return render(false).catch(() => null);
  }
};

// Bir xil rasm bir necha marta kerak bo'lsa, bir marta o'qiladi
const thumbLoader = () => {
  const cache = new Map();
  return (publicPath) => {
    if (!publicPath) return Promise.resolve(null);
    if (!cache.has(publicPath)) cache.set(publicPath, loadThumb(publicPath));
    return cache.get(publicPath);
  };
};

module.exports = { loadThumb, thumbLoader, resolveUpload };
