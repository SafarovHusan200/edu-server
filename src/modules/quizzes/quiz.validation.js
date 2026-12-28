// src/modules/quizzes/quiz.validation.js

const { body } = require('express-validator');

const quizValidation = [
  body('title')
    .trim()
    .notEmpty()
    .withMessage('Quiz nomi kiritilishi shart')
    .bail()
    .isLength({ min: 3, max: 100 })
    .withMessage("Nom 3-100 ta belgi bo'lishi kerak"),

  body('targetType')
    .notEmpty()
    .withMessage('targetType kiritilishi shart')
    .bail()
    .isIn(['course', 'lesson', 'standalone'])
    .withMessage("targetType: course, lesson yoki standalone bo'lishi kerak"),

  body('targetId')
    .if(body('targetType').isIn(['course', 'lesson']))
    .notEmpty()
    .withMessage('Course yoki Lesson uchun targetId kiritilishi shart')
    .bail()
    .isMongoId()
    .withMessage("targetId noto'g'ri format"),

  body('passingScore')
    .optional()
    .isInt({ min: 0, max: 100 })
    .withMessage("passingScore 0-100 oralig'ida bo'lishi kerak"),

  body('maxAttempts')
    .optional()
    .isInt({ min: 1 })
    .withMessage("maxAttempts kamida 1 bo'lishi kerak"),

  body('questionsPerAttempt')
    .optional({ values: 'null' })
    .isInt({ min: 1, max: 500 })
    .withMessage("questionsPerAttempt 1-500 oralig'ida bo'lishi kerak")
    .toInt(),

  body('timeLimit')
    .notEmpty()
    .withMessage('timeLimit kiritilishi shart')
    .bail()
    .isInt({ min: 1 })
    .withMessage("timeLimit kamida 1 daqiqa bo'lishi kerak"),

  body('audience')
    .optional()
    .isIn(['students', 'teachers'])
    .withMessage("audience: students yoki teachers bo'lishi kerak"),

  body('allTeachers')
    .optional()
    .isBoolean()
    .withMessage("allTeachers true/false bo'lishi kerak")
    .bail()
    .toBoolean(),

  body('targetTeachers')
    .if((_value, { req }) => req.body.audience === 'teachers' && req.body.allTeachers !== true)
    .isArray({ min: 1, max: 200 })
    .withMessage("Kamida 1 ta o'qituvchi tanlanishi shart (ko'pi bilan 200 ta)"),

  body('targetTeachers.*')
    .if((_value, { req }) => req.body.audience === 'teachers' && req.body.allTeachers !== true)
    .isMongoId()
    .withMessage("O'qituvchi ID'si noto'g'ri formatda"),

  body('targetGrades')
    .if((_value, { req }) => req.body.audience !== 'teachers')
    .isArray({ min: 1 })
    .withMessage("Kamida 1 ta sinf (masalan 3-A) tanlanishi shart"),

  body('targetGrades.*.number')
    .notEmpty()
    .withMessage('Sinf raqami kiritilishi shart')
    .bail()
    .isInt({ min: 1, max: 11 })
    .withMessage("Sinf raqami 1-11 oralig'ida bo'lishi kerak"),

  body('targetGrades.*.letter')
    .optional({ values: 'falsy' })
    .isIn(['A', 'B', 'V', 'C', 'D', 'E', 'F'])
    .withMessage("Sinf harfi A, B, V, C, D, E, F dan biri bo'lishi kerak (bo'sh qoldirilsa — shu raqamdagi barcha parallel sinflar)"),

  body('targetGrades.*.availableFrom')
    .optional()
    .isISO8601()
    .withMessage("targetGrades.availableFrom sana-vaqt formatida bo'lishi kerak"),

  body('targetGrades.*.availableUntil')
    .optional()
    .isISO8601()
    .withMessage("targetGrades.availableUntil sana-vaqt formatida bo'lishi kerak"),

  body('targetGrades.*.maxAttempts')
    .optional({ values: 'falsy' })
    .isInt({ min: 1 })
    .withMessage("targetGrades.maxAttempts kamida 1 bo'lishi kerak"),

  body('targetGrades.*.timeLimit')
    .optional({ values: 'falsy' })
    .isInt({ min: 1 })
    .withMessage("targetGrades.timeLimit kamida 1 daqiqa bo'lishi kerak"),

  body('antiCheat.enabled')
    .optional()
    .isBoolean()
    .withMessage("antiCheat.enabled true/false bo'lishi kerak"),

  body('antiCheat.maxViolations')
    .optional()
    .isInt({ min: 0, max: 20 })
    .withMessage("antiCheat.maxViolations 0-20 oralig'ida bo'lishi kerak"),

  // Masalan: "2026-08-10T09:00:00+05:00" (Toshkent vaqti bilan, offset ko'rsatilgan holda)
  body('availableFrom')
    .optional()
    .isISO8601()
    .withMessage("availableFrom sana-vaqt formatida bo'lishi kerak (masalan: 2026-08-10T09:00:00+05:00)"),

  body('availableUntil')
    .optional()
    .isISO8601()
    .withMessage("availableUntil sana-vaqt formatida bo'lishi kerak (masalan: 2026-08-10T17:00:00+05:00)")
    .bail()
    .custom((value, { req }) => {
      if (req.body.availableFrom && new Date(value) <= new Date(req.body.availableFrom)) {
        throw new Error("availableUntil availableFrom dan keyin bo'lishi kerak");
      }
      return true;
    }),
];

const questionValidation = [
  body('text').trim().notEmpty().withMessage('Savol matni kiritilishi shart'),

  body('type')
    .notEmpty()
    .withMessage('Savol turi kiritilishi shart')
    .bail()
    .isIn(['multiple_choice', 'true_false', 'open_ended'])
    .withMessage("Noto'g'ri savol turi"),

  body('options')
    .if(body('type').equals('multiple_choice'))
    .isArray({ min: 2 })
    .withMessage('Multiple choice uchun kamida 2 ta variant kerak'),

  body('correctAnswer')
    .if(body('type').isIn(['multiple_choice', 'true_false']))
    .notEmpty()
    .withMessage("To'g'ri javob kiritilishi shart"),

  // ← qo'shildi
  body('sampleAnswer')
    .if(body('type').equals('open_ended'))
    .optional()
    .isString()
    .withMessage("sampleAnswer matn bo'lishi kerak")
    .bail()
    .isLength({ max: 1000 })
    .withMessage('sampleAnswer 1000 ta belgidan oshmasligi kerak'),

  body('points').optional().isInt({ min: 1 }).withMessage("Ball kamida 1 bo'lishi kerak"),
];

// Bo'sh ro'yxat ham mumkin: o'quvchi hech narsa belgilamay yakunlashi mumkin —
// javobsiz savollar 0 ball bilan baholanadi
const submitValidation = [
  body('answers').isArray({ max: 500 }).withMessage("answers ro'yxat bo'lishi kerak"),

  body('answers.*.questionId')
    .notEmpty()
    .withMessage('questionId kiritilishi shart')
    .bail()
    .isMongoId()
    .withMessage("questionId noto'g'ri format"),

  // Bo'sh qiymat ('' / -1 / null) — "javob berilmagan" deb qabul qilinadi (servisda tashlanadi)
  body('answers.*.givenAnswer')
    .custom(
      (value) => value === null || ['number', 'string', 'boolean'].includes(typeof value)
    )
    .withMessage("givenAnswer son, matn yoki true/false bo'lishi kerak")
    .bail()
    .custom((value) => typeof value !== 'string' || value.length <= 10000)
    .withMessage('Javob juda uzun'),

  body('autoSubmitReason')
    .optional({ values: 'null' })
    .isIn(['violations', 'time'])
    .withMessage("autoSubmitReason: violations yoki time bo'lishi kerak"),
];

// Test davomida saqlanadigan (baholanmagan) javoblar — bo'sh ro'yxat ham mumkin
// (o'quvchi javobini olib tashlagan bo'lsa)
const draftAnswersValidation = [
  body('answers').isArray({ max: 500 }).withMessage("answers ro'yxat bo'lishi kerak"),

  body('answers.*.questionId')
    .notEmpty()
    .withMessage('questionId kiritilishi shart')
    .bail()
    .isMongoId()
    .withMessage("questionId noto'g'ri format"),

  body('answers.*.givenAnswer')
    .custom((value) => ['number', 'string', 'boolean'].includes(typeof value))
    .withMessage("givenAnswer son, matn yoki true/false bo'lishi kerak")
    .bail()
    .custom((value) => typeof value !== 'string' || value.length <= 10000)
    .withMessage('Javob juda uzun'),
];

const VIOLATION_KINDS =['tab_hidden', 'window_blur', 'fullscreen_exit'];

const violationValidation = [
  body('kind')
    .isIn(VIOLATION_KINDS)
    .withMessage(`kind: ${VIOLATION_KINDS.join(', ')} dan biri bo'lishi kerak`),

  body('durationMs')
    .optional({ values: 'null' })
    .isInt({ min: 0 })
    .withMessage("durationMs musbat butun son bo'lishi kerak"),
];

const shareQuizValidation = [
  body('toTeacherPhone')
    .trim()
    .notEmpty()
    .withMessage("Qabul qiluvchi o'qituvchining telefon raqami kiritilishi shart")
    .bail()
    .matches(/^\+?[0-9]{9,15}$/)
    .withMessage("Telefon raqam formati noto'g'ri"),
];

module.exports = {
  quizValidation,
  questionValidation,
  submitValidation,
  draftAnswersValidation,
  violationValidation,
  shareQuizValidation,
};
