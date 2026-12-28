// src/modules/psych-tests/psychTestResult.model.js
// Natija — snapshot: test, tiplar yoki savollar keyin o'zgarsa/o'chirilsa ham qayta hisoblanmaydi.
// Shuning uchun test nomi va tiplarning o'sha paytdagi nomi/kasblari ham shu yerda saqlanadi.

const mongoose = require('mongoose');

const psychTestResultSchema = new mongoose.Schema(
  {
    test: { type: mongoose.Schema.Types.ObjectId, ref: 'PsychTest', required: true },
    student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    testTitle: { type: String, required: true },
    // Topshirgan paytdagi sinf. Faqat student rolida to'ladi — statistika shu bo'yicha olinadi,
    // ya'ni psixolog yoki adminning sinab ko'rgan natijasi statistikani buzmaydi
    grade: {
      number: { type: Number, default: null },
      letter: { type: String, default: null },
    },
    answers: [
      {
        _id: false,
        question: { type: mongoose.Schema.Types.ObjectId, ref: 'PsychTestQuestion', required: true },
        choice: { type: String, enum: ['A', 'B'], required: true },
      },
    ],
    // Topshirilgan paytdagi savollar soni. answers bundan kam bo'lsa — vaqt tugab qolgan
    questionCount: { type: Number, default: null },
    scores: { type: Map, of: Number, required: true },
    topTypeCode: { type: String, required: true },
    // Balli bo'yicha kamayish tartibida
    ranked: [
      {
        _id: false,
        code: { type: String, required: true },
        name: { type: String, required: true },
        description: { type: String, default: '' },
        professions: { type: [String], default: [] },
        score: { type: Number, required: true },
      },
    ],
  },
  { timestamps: true }
);

psychTestResultSchema.index({ test: 1, student: 1, createdAt: -1 });
psychTestResultSchema.index({ student: 1, createdAt: -1 });

module.exports = mongoose.model('PsychTestResult', psychTestResultSchema);
