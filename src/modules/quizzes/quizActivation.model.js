// src/modules/quizzes/quizActivation.model.js
// Test birinchi marta faollashtirilganda bitta yozuv — haftalik limit shu bo'yicha sanaladi.
// Test o'chirilsa ham yozuv qoladi: aks holda testni o'chirib limitni qaytarib olish mumkin edi.

const mongoose = require('mongoose');

const quizActivationSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    quiz: { type: mongoose.Schema.Types.ObjectId, ref: 'Quiz', required: true, unique: true },

    // Hafta dushanbasi 'YYYY-MM-DD', Toshkent vaqti. null — limit joriy etilishidan
    // oldin faollashtirilgan test (hech qaysi haftaga sanalmaydi)
    week: { type: String, default: null },
  },
  { timestamps: true }
);

quizActivationSchema.index({ user: 1, week: 1 });

module.exports = mongoose.model('QuizActivation', quizActivationSchema);
