// src/modules/psych-tests/psychTest.validation.js

const { body, param, query } = require('express-validator');
const { TYPE_CODE_RE, MAX_TYPES, GRADE_LETTERS } = require('./psychTest.model');

const idParams = (...names) =>
  names.map((name) => param(name).isMongoId().withMessage(`${name} noto'g'ri formatda`));

// null — cheklov yo'q. Masalan: "2027-01-10T09:00:00+05:00"
const dateField = (name, label) =>
  body(name)
    .optional({ values: 'null' })
    .isISO8601({ strict: true })
    .withMessage(`${label} sana-vaqt formatida bo'lishi kerak`);

// null — cheklanmagan
const limitFields = (prefix = '') => [
  body(`${prefix}maxAttempts`)
    .optional({ values: 'null' })
    .isInt({ min: 1, max: 100 })
    .withMessage("Urinishlar soni 1-100 oralig'ida bo'lishi kerak")
    .toInt(),
  body(`${prefix}timeLimit`)
    .optional({ values: 'null' })
    .isInt({ min: 1, max: 600 })
    .withMessage("Ishlash vaqti 1-600 daqiqa oralig'ida bo'lishi kerak")
    .toInt(),
];

// POST va PUT uchun umumiy; PUT'da yuborilmagan maydon o'zgarishsiz qoladi
const testValidation = ({ partial }) => {
  const field = (name) => (partial ? body(name).optional() : body(name));
  return [
    field('title')
      .isString()
      .withMessage('Test nomi kiritilishi shart')
      .bail()
      .trim()
      .isLength({ min: 2, max: 150 })
      .withMessage("Test nomi 2-150 ta belgi bo'lishi kerak"),

    body('description')
      .optional()
      .isString()
      .trim()
      .isLength({ max: 2000 })
      .withMessage('Tavsif 2000 belgidan oshmasin'),

    body('isActive').optional().isBoolean({ strict: true }).withMessage("isActive true yoki false bo'lishi kerak"),

    dateField('availableFrom', 'Ochilish vaqti'),
    dateField('availableUntil', 'Tugash vaqti'),
    ...limitFields(),

    body('targetGrades')
      .optional()
      .isArray({ max: 100 })
      .withMessage("targetGrades ko'pi bilan 100 ta sinfdan iborat massiv bo'lsin"),
    body('targetGrades.*.number')
      .isInt({ min: 1, max: 11 })
      .withMessage("Sinf 1-11 oralig'ida bo'lishi kerak")
      .toInt(),
    body('targetGrades.*.letter')
      .customSanitizer((letter) => letter || null)
      .optional({ values: 'null' })
      .isIn(GRADE_LETTERS)
      .withMessage(`Sinf harfi ${GRADE_LETTERS.join(', ')} dan biri bo'lishi kerak`),
    dateField('targetGrades.*.availableFrom', 'Sinfning ochilish vaqti'),
    dateField('targetGrades.*.availableUntil', 'Sinfning tugash vaqti'),
    ...limitFields('targetGrades.*.'),

    // Bo'sh yoki yuborilmasa: tiplar birinchi Excel import paytida fayldan olinadi
    body('types')
      .optional()
      .custom((types) => Array.isArray(types) && types.length !== 1 && types.length <= MAX_TYPES)
      .withMessage(`Testda 2-${MAX_TYPES} ta tip bo'lishi kerak`)
      .bail()
      .custom((types) => {
        const codes = types.map((t) => String(t?.code ?? '').trim().toUpperCase());
        return new Set(codes).size === codes.length;
      })
      .withMessage('Tip kodlari takrorlanmasin'),

    body('types.*.code')
      .isString()
      .withMessage('Tip kodi kiritilishi shart')
      .bail()
      .trim()
      .toUpperCase()
      .matches(TYPE_CODE_RE)
      .withMessage("Tip kodi 1-10 ta lotin harfi yoki raqamdan iborat bo'lsin (masalan R)"),

    body('types.*.name')
      .isString()
      .withMessage('Tip nomi kiritilishi shart')
      .bail()
      .trim()
      .isLength({ min: 1, max: 150 })
      .withMessage("Tip nomi 1-150 ta belgi bo'lishi kerak"),

    body('types.*.description')
      .optional()
      .isString()
      .trim()
      .isLength({ max: 1000 })
      .withMessage('Tip tavsifi 1000 belgidan oshmasin'),

    body('types.*.professions')
      .optional()
      .isArray({ max: 50 })
      .withMessage("professions ko'pi bilan 50 ta kasbdan iborat massiv bo'lsin"),

    body('types.*.professions.*')
      .isString()
      .bail()
      .trim()
      .isLength({ min: 1, max: 100 })
      .withMessage("Kasb nomi 1-100 ta belgi bo'lishi kerak"),
  ];
};

const questionValidation = [
  body('order').isInt({ min: 1 }).withMessage("order musbat butun son bo'lishi kerak").toInt(),
  ...['optionA', 'optionB'].flatMap((side) => [
    body(`${side}.label`)
      .isString()
      .withMessage(`${side}.label kiritilishi shart`)
      .bail()
      .trim()
      .isLength({ min: 1, max: 200 })
      .withMessage(`${side}.label 1-200 ta belgi bo'lishi kerak`),
    body(`${side}.typeCode`)
      .isString()
      .withMessage(`${side}.typeCode kiritilishi shart`)
      .bail()
      .trim()
      .toUpperCase()
      .notEmpty()
      .withMessage(`${side}.typeCode kiritilishi shart`),
  ]),
];

const submitValidation = [
  body('answers').isArray({ min: 1, max: 1000 }).withMessage('answers massivi yuborilishi shart'),
  body('answers.*.question').isMongoId().withMessage("Savol ID noto'g'ri formatda"),
  body('answers.*.choice').isIn(['A', 'B']).withMessage("choice 'A' yoki 'B' bo'lishi kerak"),
];

const statsValidation = [
  query('grade')
    .optional({ values: 'falsy' })
    .isInt({ min: 1, max: 11 })
    .withMessage("Sinf 1-11 oralig'ida bo'lishi kerak"),
  query('gradeLetter')
    .optional({ values: 'falsy' })
    .isIn(GRADE_LETTERS)
    .withMessage(`Sinf harfi ${GRADE_LETTERS.join(', ')} dan biri bo'lishi kerak`),
];

const resultsValidation = [
  ...statsValidation,
  query('search')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 100 })
    .withMessage('Qidiruv matni 100 belgidan oshmasin'),
];

module.exports = {
  idParams,
  createTestValidation: testValidation({ partial: false }),
  updateTestValidation: testValidation({ partial: true }),
  questionValidation,
  submitValidation,
  statsValidation,
  resultsValidation,
};
