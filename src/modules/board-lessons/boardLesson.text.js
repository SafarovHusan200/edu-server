// src/modules/board-lessons/boardLesson.text.js
// Slayd va mashq matni HTML (frontendda Jodit muharriri). Rasmlar matn ichida
// <img src="/uploads/board-lessons/..."> — faqat o'zimiz yuklagan fayllar.
// Tekshiruv va tozalash qoidalari (va nega base64/tashqi rasm rad etiladi): src/utils/richText.js

const richText = require('../../utils/richText');

const IMAGE_PREFIX = '/uploads/board-lessons/';
const UPLOAD_HINT = 'POST /board-lessons/upload-image';
const { TEXT_MAX_LENGTH, HTML_MAX_LENGTH, MAX_IMAGES } = richText;

const isOwnImage = (url) => richText.isOwnImage(url, IMAGE_PREFIX);

// Xato bo'lsa — matn, bo'lmasa null. label — xabardagi nom ("Mashq matni", "Slayd matni")
const checkLessonText = (text, { label = 'Matn', required = false } = {}) =>
  richText.checkRichText(text, { label, required, imagePrefix: IMAGE_PREFIX, uploadHint: UPLOAD_HINT });

const sanitizeLessonText = (text) => richText.sanitizeRichText(text, { imagePrefix: IMAGE_PREFIX });

const markdownToLessonHtml = (markdown) => richText.markdownToHtml(markdown, { imagePrefix: IMAGE_PREFIX });

module.exports = {
  checkLessonText,
  sanitizeLessonText,
  markdownToLessonHtml,
  isOwnImage,
  TEXT_MAX_LENGTH,
  HTML_MAX_LENGTH,
  MAX_IMAGES,
  IMAGE_PREFIX,
  UPLOAD_HINT,
};
