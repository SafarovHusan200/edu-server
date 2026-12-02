// src/utils/richText.js
// Jonli viktorina savollari va interaktiv dars (slayd/mashq) matni — HTML (frontendda Jodit
// muharriri). Matn saqlashdan oldin sanitizeRichText bilan tozalanadi (XSS himoyasi) va
// checkRichText bilan tekshiriladi.
//
// Rasmlar matn ichida <img src="/uploads/<papka>/..."> — faqat o'zimiz yuklagan fayllar.
// Base64 (data:) va tashqi havolalar rad etiladi: base64 har savolda 200 tagacha telefonga
// Socket.IO orqali ketib, maktab internetini bo'g'adi; tashqi rasm doskada nomaqbul kontent
// yoki kuzatuv pikseli bo'lib chiqishi mumkin.
//
// Eski yozuvlar markdown edi — markdownToHtml (migratsiya va AI qoralamasi uchun).

const sanitizeHtml = require('sanitize-html');
const { marked } = require('marked');

// Ko'rinadigan matn (teglarsiz) chegarasi — avvalgi markdown chegarasi bilan bir xil
const TEXT_MAX_LENGTH = 2000;
// Saqlanadigan HTML chegarasi: teglar va style'lar matndan bir necha barobar uzun bo'ladi
const HTML_MAX_LENGTH = 12000;
const MAX_IMAGES = 3;

const ALLOWED_TAGS = [
  'p', 'br', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'sub', 'sup',
  'h1', 'h2', 'h3', 'h4', 'blockquote', 'pre', 'code', 'ul', 'ol', 'li', 'hr', 'a', 'img',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
];

// Faqat xavfsiz va doska/telefon maketini buzmaydigan uslublar. font-size ATAYIN yo'q:
// telefon va doskada shrift ekranga sig'diriladi (frontend --q-fit), qat'iy o'lcham buni buzadi.
const COLOR = [/^#[0-9a-f]{3,8}$/i, /^rgba?\(\s*[\d.\s%,]+\)$/i, /^[a-z]{3,20}$/i];
const LENGTH = [/^\d{1,4}(\.\d+)?(px|%|em)$/, /^auto$/];
const ALLOWED_STYLES = {
  '*': {
    color: COLOR,
    'background-color': COLOR,
    'text-align': [/^(left|right|center|justify)$/],
    'font-weight': [/^(normal|bold|[1-9]00)$/],
    'font-style': [/^(normal|italic)$/],
    'text-decoration': [/^(none|underline|line-through)$/],
    'text-decoration-line': [/^(none|underline|line-through)$/],
    'padding-left': [/^\d{1,3}(px|em)$/],
    'margin-left': [/^\d{1,3}(px|em)$/],
  },
  img: { width: LENGTH, height: LENGTH },
  td: { width: LENGTH },
  th: { width: LENGTH },
};

const isOwnImage = (src, prefix) => typeof src === 'string' && src.startsWith(prefix) && !src.includes('..');

// <img ... src="..."> dagi src qiymatlari (tirnoqli yoki tirnoqsiz)
const IMG_SRC = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const imageSources = (html) => [...html.matchAll(IMG_SRC)].map((m) => (m[1] ?? m[2] ?? m[3] ?? '').trim());
const countImages = (html) => (html.match(/<img\b/gi) ?? []).length;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

// Teglarsiz ko'rinadigan matn (uzunlik, bo'shlik tekshiruvi va qisqa ko'rinish uchun)
const htmlToPlainText = (html) => {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/blockquote)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
      const key = name.toLowerCase();
      if (ENTITIES[key] !== undefined) return ENTITIES[key];
      if (key.startsWith('#x')) return String.fromCodePoint(parseInt(key.slice(2), 16));
      if (key.startsWith('#')) return String.fromCodePoint(Number(key.slice(1)));
      return whole;
    })
    .replace(/\s+/g, ' ')
    .trim();
};

// Bo'sh muharrir "<p><br></p>" kabi HTML qaytaradi — matn ham, rasm ham yo'q bo'lsa bo'sh
const isRichTextEmpty = (html) => !htmlToPlainText(html) && countImages(html ?? '') === 0;

const sanitizeRichText = (html, { imagePrefix }) => {
  if (typeof html !== 'string') return html;
  const clean = sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      '*': ['style'],
      a: ['href', 'title', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
    },
    allowedStyles: ALLOWED_STYLES,
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: [] },
    allowProtocolRelative: false,
    // O'zimiz yuklamagan rasm (base64, tashqi havola) butunlay olib tashlanadi
    exclusiveFilter: (frame) => frame.tag === 'img' && !isOwnImage(frame.attribs.src, imagePrefix),
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer nofollow' },
      }),
    },
  }).trim();
  return isRichTextEmpty(clean) ? '' : clean;
};

// Xato bo'lsa — matn, bo'lmasa null.
//   label       — xabardagi nom ("Savol matni", "Slayd matni")
//   imagePrefix — '/uploads/live-quiz/' yoki '/uploads/board-lessons/'
//   uploadHint  — 'POST /live-quizzes/upload-image'
const checkRichText = (html, { label = 'Matn', required = false, imagePrefix, uploadHint }) => {
  if (typeof html !== 'string') return `${label} matn ko'rinishida bo'lishi kerak`;
  if (isRichTextEmpty(html)) return required ? `${label} kiritilishi shart` : null;
  if (html.length > HTML_MAX_LENGTH) return `${label} juda uzun (formatlash bilan ${HTML_MAX_LENGTH} belgidan oshmasin)`;
  if (htmlToPlainText(html).length > TEXT_MAX_LENGTH) {
    return `${label} ${TEXT_MAX_LENGTH} ta belgidan oshmasligi kerak`;
  }

  if (/data:\s*image\//i.test(html)) return `Base64 rasm mumkin emas — rasmni ${uploadHint} orqali yuklang`;
  if (countImages(html) > MAX_IMAGES) return `${label}da ko'pi bilan ${MAX_IMAGES} ta rasm bo'lishi mumkin`;
  if (imageSources(html).some((src) => !isOwnImage(src, imagePrefix))) {
    return `Rasm ${uploadHint} orqali yuklangan bo'lishi kerak`;
  }
  return null;
};

// Eski yozuvlar markdown, yangilari HTML. Markdown odatda "<" bilan boshlanmaydi.
const isHtml = (text) => typeof text === 'string' && /^\s*</.test(text);

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Oddiy matn (masalan oddiy testdagi savol) -> HTML: qatorlar <br> bilan saqlanadi
const plainTextToHtml = (text) => {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) return '';
  return trimmed
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
};

// Markdown -> tozalangan HTML. breaks: true — o'qituvchilar bitta Enter bilan yangi qator kutadi
const markdownToHtml = (markdown, { imagePrefix }) => {
  if (typeof markdown !== 'string' || !markdown.trim()) return '';
  const html = marked.parse(markdown, { async: false, breaks: true, gfm: true });
  return sanitizeRichText(html, { imagePrefix });
};

module.exports = {
  TEXT_MAX_LENGTH,
  HTML_MAX_LENGTH,
  MAX_IMAGES,
  isOwnImage,
  isHtml,
  isRichTextEmpty,
  htmlToPlainText,
  sanitizeRichText,
  checkRichText,
  plainTextToHtml,
  markdownToHtml,
};
