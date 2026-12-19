// src/utils/pdfThumb.js
// PDF jadvaliga qo'yish uchun yuklangan rasmning kichik nusxasi (JPEG). pdfkit faqat JPEG/PNG'ni
// chiza oladi (WebP'ni emas), asl rasmlar esa katta bo'lishi mumkin — shuning uchun sharp bilan
// kichraytirib, oq fonli kvadratga joylaymiz.

const path = require('path');
const sharp = require('sharp');

const UPLOADS_ROOT = path.join(__dirname, '..', '..', 'uploads');
// Fayllarni ochiq ushlab turmasin (eksport kam ishlatiladi, kesh foyda bermaydi)
sharp.cache(false);

const SIZE = 96; // px — PDF'da ~26pt kvadrat uchun yetarli aniqlik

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
  try {
    return await sharp(file)
      .rotate()
      .resize(SIZE, SIZE, { fit: 'contain', background: '#ffffff' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
  } catch {
    return null;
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
