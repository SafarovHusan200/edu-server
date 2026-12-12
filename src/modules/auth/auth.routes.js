const express = require('express');
const router = express.Router();
const { validationResult } = require('express-validator');

const authController = require('./auth.controller');
const authenticate = require('../../middleware/authenticate');
const { authLimiter, authIpLimiter, otpLimiter } = require('../../middleware/rateLimiter');
const {
  registerValidation,
  loginValidation,
  telegramAuthValidation,
  telegramWebAppValidation,
  verifyOtpValidation,
  qrStatusValidation,
} = require('./auth.validation');

// ─────────────────────────────────────────
// Validation middleware
// ─────────────────────────────────────────
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({
      success: false,
      statusCode: 422,
      message: 'Validatsiya xatosi',
      errors: errors.array().map((err) => ({
        field: err.path,
        message: err.msg,
      })),
    });
  }
  next();
};

// ─────────────────────────────────────────
// Routes
// ─────────────────────────────────────────

/**
 * @swagger
 * /auth/register:
 *   post:
 *     summary: Ro'yxatdan o'tish
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, phone, password, role]
 *             properties:
 *               name: { type: string, minLength: 2, maxLength: 50, example: 'Aliyev Vali' }
 *               phone: { type: string, example: '+998901234567' }
 *               password: { type: string, minLength: 6, format: password }
 *               role: { type: string, enum: [student, teacher, parent] }
 *               grade:
 *                 type: object
 *                 description: role='student' bo'lsa majburiy
 *                 properties:
 *                   number: { type: integer, minimum: 1, maximum: 11 }
 *                   letter: { type: string, enum: [A, B, C, D, E] }
 *     responses:
 *       201:
 *         description: >
 *           Ro'yxatdan o'tildi, lekin hisob hali tasdiqlanmagan (isVerified=false).
 *           Admin/superadmin tasdiqlaguncha login qilib bo'lmaydi — shuning uchun token qaytarilmaydi.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         user: { $ref: '#/components/schemas/User' }
 *       400: { description: "Telefon raqam allaqachon ro'yxatdan o'tgan" }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
// POST /api/v1/auth/register
router.post('/register', authIpLimiter, authLimiter, registerValidation, validate, authController.register);

/**
 * @swagger
 * /auth/login:
 *   post:
 *     summary: Telefon va parol orqali tizimga kirish
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [phone, password]
 *             properties:
 *               phone: { type: string, example: '+998901234567' }
 *               password: { type: string, format: password }
 *     responses:
 *       200:
 *         description: Muvaffaqiyatli kirildi
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/AuthPayload' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { description: "Hisob bloklangan yoki hali admin tomonidan tasdiqlanmagan" }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
// POST /api/v1/auth/login
router.post('/login', authIpLimiter, authLimiter, loginValidation, validate, authController.login);

/**
 * @swagger
 * /auth/telegram:
 *   post:
 *     summary: Telegram bot yuborgan kirish havolasi (tg_code) orqali kirish
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code: { type: string, minLength: 32, maxLength: 32, description: "Bot havolasidagi tg_code (6 xonali kod endi qabul qilinmaydi)" }
 *     responses:
 *       200:
 *         description: Muvaffaqiyatli kirildi
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/AuthPayload' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
// POST /api/v1/auth/telegram/verify
router.post(
  '/telegram',
  otpLimiter,
  authIpLimiter,
  authLimiter,
  verifyOtpValidation,
  validate,
  authController.verifyTelegramOtp
);

/**
 * @swagger
 * /auth/telegram-webapp:
 *   post:
 *     summary: Telegram Mini App orqali kirish (initData tasdiqlanadi)
 *     tags: [Auth]
 *     security: []
 *     description: >
 *       Telegram Mini App ichida `window.Telegram.WebApp.initData` shu yerga
 *       yuboriladi, backend uni bot tokeni bilan HMAC orqali tasdiqlaydi.
 *       Yangi hisob yaratilmaydi — foydalanuvchi avval botdan (/start) ro'yxatdan
 *       o'tgan bo'lishi shart (telegramId orqali qidiriladi).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [initData]
 *             properties:
 *               initData: { type: string, description: 'Telegram WebApp.initData (xom query-string)' }
 *     responses:
 *       200:
 *         description: Muvaffaqiyatli kirildi
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/AuthPayload' }
 *       400: { description: "initData formati noto'g'ri" }
 *       401: { description: "initData imzosi noto'g'ri yoki muddati tugagan" }
 *       403: { description: 'Hisob bloklangan' }
 *       404: { description: "Foydalanuvchi topilmadi — avval botdan ro'yxatdan o'tishi kerak" }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
// POST /api/v1/auth/telegram-webapp
router.post(
  '/telegram-webapp',
  authIpLimiter,
  authLimiter,
  telegramWebAppValidation,
  validate,
  authController.verifyTelegramWebApp
);

/**
 * @swagger
 * /auth/qr:
 *   post:
 *     summary: QR orqali kirish sessiyasini yaratish
 *     tags: [Auth]
 *     security: []
 *     description: >
 *       Sayt `botUrl`ni QR qilib ko'rsatadi. Foydalanuvchi uni telefonda skanerlab, botda
 *       tasdiqlaydi. `pollSecret` faqat shu brauzerda saqlanadi — JWT'ni faqat u bilan olish mumkin.
 *     responses:
 *       201:
 *         description: Sessiya yaratildi
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         token: { type: string }
 *                         pollSecret: { type: string }
 *                         botUrl: { type: string, example: 'https://t.me/edu_platform_uz_bot?start=qr_xxx' }
 *                         expiresAt: { type: string, format: date-time }
 */
// POST /api/v1/auth/qr
router.post('/qr', authIpLimiter, authController.createQrLogin);

/**
 * @swagger
 * /auth/qr/status:
 *   post:
 *     summary: QR sessiya holati (long-polling, ~25 soniyagacha kutadi)
 *     tags: [Auth]
 *     security: []
 *     description: >
 *       `knownStatus` berilsa, holat undan farq qilguncha (yoki ~25 soniya) javob kutadi.
 *       Holat `approved` bo'lganda javobda `user` va `token` (JWT) bo'ladi — faqat bir marta.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token, pollSecret]
 *             properties:
 *               token: { type: string }
 *               pollSecret: { type: string }
 *               knownStatus: { type: string, enum: [pending, scanned] }
 *     responses:
 *       200:
 *         description: "status: pending | scanned | rejected | expired | approved (+ user, token)"
 *       403: { description: 'Hisob bloklangan yoki tasdiqlanmagan' }
 *       404: { description: 'Sessiya topilmadi' }
 *       410: { description: 'QR koddan allaqachon foydalanilgan' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
// POST /api/v1/auth/qr/status
router.post('/qr/status', authIpLimiter, qrStatusValidation, validate, authController.pollQrLogin);

/**
 * @swagger
 * /auth/me:
 *   get:
 *     summary: Joriy foydalanuvchi profilini olish
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: Profil ma'lumotlari
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/SuccessResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         user: { $ref: '#/components/schemas/User' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
// GET /api/v1/auth/me  ← Private
router.get('/me', authenticate, authController.getMe);

/**
 * @swagger
 * /auth/logout:
 *   post:
 *     summary: Tizimdan chiqish (barcha eski tokenlar bekor qilinadi)
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: Tizimdan chiqildi
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/SuccessResponse' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
// POST /api/v1/auth/logout  ← Private
router.post('/logout', authenticate, authController.logout);

module.exports = router;
