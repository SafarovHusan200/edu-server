// src/modules/psych-tests/psychTestQuestion.model.js

const mongoose = require('mongoose');

const optionSchema = new mongoose.Schema(
  {
    label: { type: String, required: true, trim: true },
    // PsychTest.types[].code dan biri (servisda tekshiriladi). O'quvchiga HECH QACHON berilmaydi
    typeCode: { type: String, required: true, trim: true, uppercase: true },
  },
  { _id: false }
);

const psychTestQuestionSchema = new mongoose.Schema(
  {
    test: { type: mongoose.Schema.Types.ObjectId, ref: 'PsychTest', required: true },
    order: { type: Number, required: true, min: 1 },
    optionA: { type: optionSchema, required: true },
    optionB: { type: optionSchema, required: true },
  },
  { timestamps: true }
);

psychTestQuestionSchema.index({ test: 1, order: 1 }, { unique: true });

module.exports = mongoose.model('PsychTestQuestion', psychTestQuestionSchema);
