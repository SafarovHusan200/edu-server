// src/modules/live-quiz/liveQuiz.text.js
// Savol matni HTML (frontendda Jodit muharriri). Rasmlar matn ichida
// <img src="/uploads/live-quiz/..."> — faqat o'zimiz yuklagan fayllar.
// Tekshiruv va tozalash qoidalari (va nega base64/tashqi rasm rad etiladi): src/utils/richText.js

const richText = require('../../utils/richText');

const IMAGE_PREFIX = '/uploads/live-quiz/';
const UPLOAD_HINT = 'POST /live-quizzes/upload-image';
const { TEXT_MAX_LENGTH, HTML_MAX_LENGTH, MAX_IMAGES } = richText;

const isOwnImage = (url) => richText.isOwnImage(url, IMAGE_PREFIX);

// Xato bo'lsa — matn, bo'lmasa null
const checkQuestionText = (text) =>
  richText.checkRichText(text, {
    label: 'Savol matni',
    required: true,
    imagePrefix: IMAGE_PREFIX,
    uploadHint: UPLOAD_HINT,
  });

const sanitizeQuestionText = (text) => richText.sanitizeRichText(text, { imagePrefix: IMAGE_PREFIX });

const markdownToQuestionHtml = (markdown) => richText.markdownToHtml(markdown, { imagePrefix: IMAGE_PREFIX });

module.exports = {
  checkQuestionText,
  sanitizeQuestionText,
  markdownToQuestionHtml,
  isOwnImage,
  TEXT_MAX_LENGTH,
  HTML_MAX_LENGTH,
  MAX_IMAGES,
  IMAGE_PREFIX,
};
