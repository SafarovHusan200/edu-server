// src/modules/quiz-attempts/quizAttempt.model.js

const mongoose = require('mongoose');

const quizAttemptSchema = new mongoose.Schema(
  {
    quiz: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Quiz',
      required: true,
    },

    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    // quiz.questionsPerAttempt bo'lsa — shu urinish uchun tasodifiy tanlangan savollar.
    // Bo'sh — testdagi barcha savollar (eski urinishlar ham shunday)
    questions: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Question' }],
      default: undefined,
    },

    // Har bir savolga javob
    answers: [
      {
        question: { type: mongoose.Schema.Types.ObjectId, ref: 'Question' },
        // multiple_choice → 0,1,2,3 (option index)
        // true_false      → true/false
        // open_ended      → string javob (teacher o'zi tekshiradi)
        givenAnswer: { type: mongoose.Schema.Types.Mixed, default: null },
        isCorrect: { type: Boolean, default: false },
        pointsEarned: { type: Number, default: 0 },
        // open_ended savolni ustoz tekshirganda qoldiradigan izohi (ixtiyoriy)
        feedback: { type: String, trim: true, default: null },
      },
    ],

    // Natija
    totalPoints: { type: Number, default: 0 }, // maksimal ball
    earnedPoints: { type: Number, default: 0 }, // olingan ball
    scorePercent: { type: Number, default: 0 }, // % (earnedPoints/totalPoints*100)
    passed: { type: Boolean, default: false },

    // Diamond (natijaga proportsional) faqat bir marta berilishi uchun himoya
    diamondsAwarded: { type: Boolean, default: false },
    // Shu urinish uchun haqiqatda berilgan olmos (premium koeffitsiyenti bilan) — urinish
    // o'chirilganda aynan shu miqdor qaytarib olinadi. Berilmagan bo'lsa null
    diamondsEarned: { type: Number, default: null },

    // Holat
    status: {
      type: String,
      enum: ['in_progress', 'submitted', 'reviewed', 'expired'],
      default: 'in_progress',
    },

    // Urinish raqami (1, 2, 3 ...)
    attemptNumber: {
      type: Number,
      required: true,
    },

    // Test vaqtida qayd etilgan qoidabuzarliklar (quiz.antiCheat yoqilgan bo'lsa) —
    // o'quvchi test oynasidan chiqqan har bir holat: boshqa tab/ilovaga o'tish
    // (tab_hidden), boshqa oynaga o'tish — Alt+Tab (window_blur), to'liq ekrandan
    // chiqish (fullscreen_exit). durationMs — test oynasidan tashqarida o'tgan vaqt
    violations: {
      type: [
        {
          _id: false,
          kind: {
            type: String,
            enum: ['tab_hidden', 'window_blur', 'fullscreen_exit'],
            required: true,
          },
          at: { type: Date, default: Date.now },
          durationMs: { type: Number, default: null, min: 0 },
        },
      ],
      default: [],
    },

    // Test o'quvchi tugmasi bilan emas, avtomatik yakunlangan bo'lsa — sababi:
    // 'violations' (qoidabuzarliklar limiti), 'time' (vaqt tugadi)
    autoSubmitReason: { type: String, enum: ['violations', 'time', null], default: null },

    // Test davomida (in_progress) frontend saqlab boradigan, hali baholanmagan javoblar.
    // O'quvchi yubormay ketsa (tab yopildi, internet uzildi) vaqt tugagach shular
    // bo'yicha baholanadi; boshqa qurilmadan qaytganda javoblar shulardan tiklanadi.
    // Urinish yakunlangach tozalanadi (baholangan javoblar — `answers`'da)
    draftAnswers: {
      type: [
        {
          _id: false,
          question: { type: mongoose.Schema.Types.ObjectId, ref: 'Question', required: true },
          givenAnswer: { type: mongoose.Schema.Types.Mixed, default: null },
        },
      ],
      default: [],
    },
    draftSavedAt: { type: Date, default: null },

    startedAt: { type: Date, default: Date.now },
    submittedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Parallel start: only one active attempt and one record per attempt number.
quizAttemptSchema.index({ quiz: 1, student: 1, attemptNumber: -1 }, { unique: true });
quizAttemptSchema.index(
  { quiz: 1, student: 1 },
  { unique: true, partialFilterExpression: { status: 'in_progress' } }
);

// Test qancha vaqtda ishlanganini soniyada beradi — hali topshirilmagan
// (in_progress) bo'lsa null. Frontend buni daqiqa/soniyaga o'zi formatlaydi.
quizAttemptSchema.virtual('durationSeconds').get(function () {
  if (!this.submittedAt || !this.startedAt) return null;
  return Math.round((this.submittedAt - this.startedAt) / 1000);
});

module.exports = mongoose.model('QuizAttempt', quizAttemptSchema);
