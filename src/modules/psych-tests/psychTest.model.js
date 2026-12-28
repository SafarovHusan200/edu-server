// src/modules/psych-tests/psychTest.model.js
// Psixologik / kasbga yo'naltirish testi. Tiplar (masalan RIASEC) testning o'zida saqlanadi —
// ularning soni, kodi va kasblari ixtiyoriy, kodda hech narsa qotirilmagan.

const mongoose = require('mongoose');

// Kod natijadagi scores Map'ining kaliti bo'ladi — Mongo kalitida "." va "$" ishlatib bo'lmaydi
const TYPE_CODE_RE = /^[A-Z0-9_-]{1,10}$/;

const MAX_TYPES = 30;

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
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PsychTest', psychTestSchema);
module.exports.TYPE_CODE_RE = TYPE_CODE_RE;
module.exports.MAX_TYPES = MAX_TYPES;
