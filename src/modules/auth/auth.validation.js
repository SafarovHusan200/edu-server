// src/modules/auth/auth.validation.js

const { body } = require('express-validator');
const { LINK_TOKEN_PATTERN } = require('./otp.service');

const registerValidation = [
  body('name')
    .trim()
    .notEmpty()
    .withMessage('Ism kiritilishi shart')
    .bail()
    .isLength({ min: 2, max: 50 })
    .withMessage("Ism 2-50 ta belgi bo'lishi kerak"),

  body('phone')
    .trim()
    .notEmpty()
    .withMessage('Telefon raqam kiritilishi shart')
    .bail()
    .matches(/^\+?[0-9]{9,15}$/)
    .withMessage("Telefon raqam formati noto'g'ri"),

  body('password')
    .notEmpty()
    .withMessage('Parol kiritilishi shart')
    .bail()
    .isLength({ min: 6 })
    .withMessage("Parol kamida 6 ta belgi bo'lishi kerak"),

  body('role')
    .trim()
    .notEmpty()
    .withMessage('Role kiritilishi shart')
    .bail()
    .isIn(['student', 'teacher', 'parent'])
    .withMessage("Role faqat student, teacher yoki parent bo'lishi mumkin"),

  body('grade.number')
    .if(body('role').equals('student'))
    .notEmpty()
    .withMessage('Sinf raqami kiritilishi shart')
    .bail()
    .isInt({ min: 1, max: 11 })
    .withMessage("Sinf 1-11 oralig'ida bo'lishi kerak"),

  body('grade.letter')
    .if(body('role').equals('student'))
    .notEmpty()
    .withMessage('Sinf harfi kiritilishi shart')
    .bail()
    .isIn(['A', 'B', 'V', 'C', 'D', 'E', 'F'])
    .withMessage("Sinf harfi A, B, V, C, D, E, F dan biri bo'lishi kerak"),
];

const loginValidation = [
  body('phone')
    .trim()
    .notEmpty()
    .withMessage('Telefon raqam kiritilishi shart')
    .bail()
    .matches(/^\+?[0-9]{9,15}$/)
    .withMessage("Telefon raqam formati noto'g'ri"),

  body('password').notEmpty().withMessage('Parol kiritilishi shart'),
];

const telegramAuthValidation = [
  body('telegramId')
    .notEmpty()
    .withMessage('Telegram ID kiritilishi shart')
    .bail()
    .isNumeric()
    .withMessage("Telegram ID raqam bo'lishi kerak"),

  body('name')
    .trim()
    .notEmpty()
    .withMessage('Ism kiritilishi shart')
    .bail()
    .isLength({ min: 2, max: 50 })
    .withMessage("Ism 2-50 ta belgi bo'lishi kerak"),

  body('phone') // ← qo'shildi
    .trim()
    .notEmpty()
    .withMessage('Telefon raqam kiritilishi shart')
    .bail()
    .matches(/^\+?[0-9]{9,15}$/)
    .withMessage("Telefon raqam formati noto'g'ri"),

  body('telegramUsername')
    .optional()
    .trim()
    .isLength({ max: 50 })
    .withMessage('Username 50 ta belgidan oshmasligi kerak'),

  body('avatar').optional().isURL().withMessage("Avatar URL formati noto'g'ri"),
];

const telegramWebAppValidation = [
  body('initData').notEmpty().withMessage('initData kiritilishi shart'),
];

const verifyOtpValidation = [
  // Faqat "Saytda kirish" havolasidagi uzun token (tg_code). 6 xonali kod endi
  // qabul qilinmaydi — u hech qayerda ko'rsatilmaydi (otp.service.js)
  body('code')
    .isString()
    .withMessage('Kod kiritilishi shart')
    .bail()
    .trim()
    .notEmpty()
    .withMessage('Kod kiritilishi shart')
    .bail()
    .custom((value) => LINK_TOKEN_PATTERN.test(value))
    .withMessage("Kirish havolasi noto'g'ri. Botdan /login orqali yangisini oling"),
];

// QR orqali kirish: token va pollSecret — ikkalasi ham randomBytes(24) base64url (32 belgi)
const QR_SECRET_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const qrStatusValidation = [
  body('token')
    .isString()
    .bail()
    .matches(QR_SECRET_PATTERN)
    .withMessage("QR token noto'g'ri"),
  body('pollSecret')
    .isString()
    .bail()
    .matches(QR_SECRET_PATTERN)
    .withMessage("QR sir noto'g'ri"),
  body('knownStatus')
    .optional()
    .isIn(['pending', 'scanned'])
    .withMessage("knownStatus faqat pending yoki scanned bo'lishi mumkin"),
];

module.exports = {
  qrStatusValidation,
  registerValidation,
  loginValidation,
  telegramAuthValidation,
  telegramWebAppValidation,
  verifyOtpValidation,
};
