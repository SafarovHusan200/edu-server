// src/modules/psych-tests/psychTest.model.js
// Psixologik / kasbga yo'naltirish testi. Tiplar (masalan RIASEC) testning o'zida saqlanadi —
// ularning soni, kodi va kasblari ixtiyoriy, kodda hech narsa qotirilmagan.

const mongoose = require('mongoose');
const User = require('../users/user.model');

// Kod natijadagi scores Map'ining kaliti bo'ladi — Mongo kalitida "." va "$" ishlatib bo'lmaydi
const TYPE_CODE_RE = /^[A-Z0-9_-]{1,10}$/;

const MAX_TYPES = 30;
const GRADE_LETTERS = User.schema.path('grade.letter').enumValues.filter(Boolean);

const psychTypeSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, trim: true, uppercase: true, match: TYPE_CODE_RE },
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    professions: { type: [{ type: String, trim: true }], default: [] },
  },
  { _id: false }
);

const psychTestSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    types: { type: [psychTypeSchema], default: [] },
    isActive: { type: Boolean, default: true },
    // Bo'sh — hamma sinfga. letter null — shu raqamdagi barcha parallellar. Yozuvda
    // ko'rsatilmagan sozlama o'rniga pastdagi umumiysi ishlaydi (psychTestSchedule.js)
    targetGrades: {
      type: [
        {
          _id: false,
          number: { type: Number, required: true, min: 1, max: 11 },
          letter: { type: String, enum: [...GRADE_LETTERS, null], default: null },
          availableFrom: { type: Date, default: null },
          availableUntil: { type: Date, default: null },
          maxAttempts: { type: Number, default: null, min: 1 },
          timeLimit: { type: Number, default: null, min: 1 },
        },
      ],
      default: [],
    },
    availableFrom: { type: Date, default: null },
    availableUntil: { type: Date, default: null },
    // null — cheklanmagan. timeLimit daqiqada
    maxAttempts: { type: Number, default: null, min: 1 },
    timeLimit: { type: Number, default: null, min: 1 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PsychTest', psychTestSchema);
module.exports.TYPE_CODE_RE = TYPE_CODE_RE;
module.exports.MAX_TYPES = MAX_TYPES;
module.exports.GRADE_LETTERS = GRADE_LETTERS;
