// src/modules/live-quiz/liveSession.model.js
// Yakunlangan jonli viktorina natijasi (tarix). O'yin davomida holat xotirada turadi
// (liveGame.manager.js), bu yozuv faqat o'yin tugaganda bir marta saqlanadi.

const mongoose = require('mongoose');

const liveSessionSchema = new mongoose.Schema(
  {
    // Slayd testida — dars id'si (alohida LiveQuiz yo'q), boardLesson ham to'ldiriladi
    quiz: { type: mongoose.Schema.Types.ObjectId, ref: 'LiveQuiz', required: true },
    boardLesson: { type: mongoose.Schema.Types.ObjectId, ref: 'BoardLesson', default: null },
    host: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

    // O'yin paytidagi identifikator (doska "Batafsil natijalar" havolasi shuni ishlatadi)
    sessionId: { type: String, default: null },
    pin: { type: String, required: true },
    quizTitle: { type: String, default: '' },

    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },

    // Saralangan (1-o'rin birinchi). user — platformadagi akkaunt bilan qo'shilgan bo'lsa
    players: [
      {
        _id: false,
        name: String,
        avatar: { type: String, default: null }, // ikonka kaliti (rasmni frontend chizadi)
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        score: Number,
        correctCount: Number,
        rank: Number,
      },
    ],

    questions: [
      {
        _id: false,
        text: String,
        image: String,
        options: [String],
        correctIndex: Number,
        distribution: [Number], // har bir variantni nechta o'yinchi tanlagani
        answeredCount: Number,
        correctCount: Number,
      },
    ],
  },
  { timestamps: true }
);

liveSessionSchema.index({ quiz: 1, createdAt: -1 });
liveSessionSchema.index({ host: 1, createdAt: -1 });
liveSessionSchema.index({ sessionId: 1 }, { unique: true, partialFilterExpression: { sessionId: { $type: 'string' } } });

module.exports = mongoose.model('LiveSession', liveSessionSchema);
