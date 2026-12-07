// src/modules/zakovat/zakovat.model.js
// Super-ustoz → Zakovat: o'qituvchining savollar to'plami. Jamoalar va ballar o'yin
// paytida doskada (brauzerda) yuritiladi — bazada faqat savollar saqlanadi.
// Savol, javob va izoh oddiy matn (HTML emas): frontend ularni matn sifatida chiqaradi.

const mongoose = require('mongoose');

const SECONDS = [30, 60, 90, 120];
const MAX_QUESTIONS = 100;
const TEXT_MAX = 1000;
const ANSWER_MAX = 300;

const questionSchema = new mongoose.Schema(
  {
    text: { type: String, required: true, trim: true, maxlength: TEXT_MAX },
    answer: { type: String, required: true, trim: true, maxlength: ANSWER_MAX },
    comment: { type: String, trim: true, maxlength: TEXT_MAX, default: '' },
  },
  { _id: true }
);

const zakovatSetSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 120 },
    subject: { type: String, trim: true, maxlength: 60, default: null },
    grade: { type: Number, min: 1, max: 11, default: null },
    // Har bir savolga o'ylash vaqti (soniya)
    seconds: { type: Number, enum: SECONDS, default: 60 },
    questions: {
      type: [questionSchema],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length >= 1 && arr.length <= MAX_QUESTIONS,
        message: `Savollar soni 1-${MAX_QUESTIONS} ta bo'lishi kerak`,
      },
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
  },
  { timestamps: true }
);

zakovatSetSchema.index({ createdBy: 1, updatedAt: -1 });

module.exports = mongoose.model('ZakovatSet', zakovatSetSchema);
module.exports.SECONDS = SECONDS;
module.exports.MAX_QUESTIONS = MAX_QUESTIONS;
module.exports.TEXT_MAX = TEXT_MAX;
module.exports.ANSWER_MAX = ANSWER_MAX;
