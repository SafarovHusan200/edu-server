// src/modules/zakovat/zakovat.validation.js
// DIQQAT: wildcard ("questions.*.x") zanjirlarida .bail() ishlatilmaydi — express-validator 7 da
// bitta elementdagi xato bail orqali qolgan elementlar tekshiruvini ham to'xtatadi.
// Xato field nomlari: "questions[2].answer" — frontend xatoni tegishli kartaga bog'laydi.

const { body } = require('express-validator');
const { SECONDS, MAX_QUESTIONS, TEXT_MAX, ANSWER_MAX } = require('./zakovat.model');

const requiredText = (field, label, max) =>
  body(field).custom((value) => {
    if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} kiritilishi shart`);
    if (value.trim().length > max) throw new Error(`${label} ${max} ta belgidan oshmasligi kerak`);
    return true;
  });

const zakovatValidation = [
  body('title')
    .isString()
    .withMessage("To'plam nomi kiritilishi shart")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("To'plam nomi kiritilishi shart")
    .bail()
    .isLength({ max: 120 })
    .withMessage('Nom 120 ta belgidan oshmasligi kerak'),

  body('subject')
    .optional({ values: 'null' })
    .isString()
    .withMessage("Fan nomi matn bo'lishi kerak")
    .bail()
    .trim()
    .isLength({ max: 60 })
    .withMessage('Fan nomi 60 ta belgidan oshmasligi kerak'),

  body('grade')
    .optional({ values: 'null' })
    .isInt({ min: 1, max: 11 })
    .withMessage("Sinf 1-11 oralig'ida bo'lishi kerak")
    .toInt(),

  body('seconds')
    .optional()
    .isIn(SECONDS)
    .withMessage(`Vaqt ${SECONDS.join(', ')} soniyadan biri bo'lishi kerak`)
    .bail()
    .isInt()
    .withMessage(`Vaqt ${SECONDS.join(', ')} soniyadan biri bo'lishi kerak`)
    .toInt(),

  body('questions')
    .isArray({ min: 1, max: MAX_QUESTIONS })
    .withMessage(`Savollar soni 1-${MAX_QUESTIONS} ta bo'lishi kerak`),

  body('questions.*').custom((q) => {
    if (!q || typeof q !== 'object' || Array.isArray(q)) throw new Error("Savol obyekt bo'lishi kerak");
    return true;
  }),

  requiredText('questions.*.text', 'Savol matni', TEXT_MAX),
  requiredText('questions.*.answer', 'Javob', ANSWER_MAX),

  body('questions.*.comment')
    .optional({ values: 'null' })
    .custom((value) => {
      if (typeof value !== 'string') throw new Error("Izoh matn bo'lishi kerak");
      if (value.trim().length > TEXT_MAX) throw new Error(`Izoh ${TEXT_MAX} ta belgidan oshmasligi kerak`);
      return true;
    }),
];

// POST va PATCH bir xil body qabul qiladi (questions to'liq almashtiriladi)
module.exports = {
  createZakovatValidation: zakovatValidation,
  updateZakovatValidation: zakovatValidation,
};
