// src/modules/psych-tests/psychTestAttempt.model.js
// Vaqti cheklangan testdagi boshlangan urinish. Topshirilganda o'chadi va o'rnida natija
// (PsychTestResult) qoladi. Topshirilmay vaqti o'tgani esa qoladi: u ishlatilgan urinish.
// Vaqti cheklanmagan testda bu yozuv yaratilmaydi.

const mongoose = require('mongoose');

const psychTestAttemptSchema = new mongoose.Schema({
  test: { type: mongoose.Schema.Types.ObjectId, ref: 'PsychTest', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // Nechanchi urinish. Unique indeks bir vaqtda kelgan ikki "boshlash"dan bittasini o'tkazadi
  number: { type: Number, required: true },
  startedAt: { type: Date, required: true },
  // Boshlangan paytdagi limit bo'yicha: keyin sozlama o'zgarsa ham shu qoladi
  expiresAt: { type: Date, required: true },
});

psychTestAttemptSchema.index({ test: 1, student: 1, number: 1 }, { unique: true });

module.exports = mongoose.model('PsychTestAttempt', psychTestAttemptSchema);
