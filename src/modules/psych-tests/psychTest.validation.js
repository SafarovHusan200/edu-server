// src/modules/psych-tests/psychTest.validation.js

const { body, param, query } = require('express-validator');
const User = require('../users/user.model');
const { TYPE_CODE_RE, MAX_TYPES } = require('./psychTest.model');

const GRADE_LETTERS = User.schema.path('grade.letter').enumValues.filter(Boolean);

const idParams = (...names) =>
  names.map((name) => param(name).isMongoId().withMessage(`${name} noto'g'ri formatda`));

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

module.exports = {
  idParams,
  createTestValidation: testValidation({ partial: false }),
  updateTestValidation: testValidation({ partial: true }),
  questionValidation,
  submitValidation,
  statsValidation,
};
