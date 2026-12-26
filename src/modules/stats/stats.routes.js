// src/modules/stats/stats.routes.js

const express = require('express');
const { query } = require('express-validator');
const router = express.Router();

const statsController = require('./stats.controller');
const authenticate = require('../../middleware/authenticate');
const authorize = require('../../middleware/authorize');
const validate = require('../../middleware/validate');
const { TEACHER_QUIZ_PERIODS } = require('./stats.service');

/**
 * @swagger
 * /stats/teacher:
 *   get:
 *     summary: O'qituvchi statistikasini olish (kurslar, o'quvchilar, daromad)
 *     tags: [Stats]
 *     description: "Ruxsat: teacher, admin, superadmin"
 *     responses:
 *       200:
 *         description: Statistika
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/SuccessResponse' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
// GET /api/v1/stats/teacher
router.get(
  '/teacher',
  authenticate,
  authorize('teacher', 'admin', 'superadmin'),
  statsController.getTeacherStats
);

/**
 * @swagger
 * /stats/teacher/quizzes:
 *   get:
 *     summary: O'qituvchi testlarining natijalari davr bo'yicha (grafik va testlar kesimi)
 *     tags: [Stats]
 *     description: >
 *       Ruxsat: teacher, admin, superadmin (faqat o'z testlari). Kunlar Asia/Tashkent bo'yicha,
 *       bugun ham kiradi. 7 va 30 kun — kunlik, 90 kun — haftalik nuqtalar. previous — undan
 *       oldingi xuddi shuncha kun. Urinish bo'lmasa avgScore va passRate null.
 *     parameters:
 *       - { name: days, in: query, schema: { type: integer, enum: [7, 30, 90], default: 30 } }
 *     responses:
 *       200: { description: "data: { trends: { days, bucket, summary, previous, timeline[{ from, to, attempts, avgScore, passRate }], quizzes[{ quiz, attempts, avgScore, passRate }] } }" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { description: "days noto'g'ri" }
 */
// GET /api/v1/stats/teacher/quizzes
router.get(
  '/teacher/quizzes',
  authenticate,
  authorize('teacher', 'admin', 'superadmin'),
  query('days')
    .optional()
    .isIn(TEACHER_QUIZ_PERIODS.map(String))
    .withMessage(`days: ${TEACHER_QUIZ_PERIODS.join(', ')}`),
  validate,
  statsController.getTeacherQuizTrends
);

/**
 * @swagger
 * /stats/top-teachers:
 *   get:
 *     summary: Eng faol o'qituvchilar reytingi (kurs/test/dars/kitob soniga qarab)
 *     tags: [Stats]
 *     parameters:
 *       - { name: page, in: query, schema: { type: integer, default: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, default: 10 } }
 *     responses:
 *       200:
 *         description: Reyting ro'yxati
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
 *                         teachers:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               rank: { type: integer }
 *                               _id: { type: string }
 *                               name: { type: string }
 *                               avatar: { type: string, nullable: true }
 *                               coursesCount: { type: integer }
 *                               quizzesCount: { type: integer }
 *                               lessonsCount: { type: integer }
 *                               booksCount: { type: integer }
 *                               studentsCount: { type: integer, description: "Noyob o'quvchilar soni" }
 *                               avgRating: { type: number }
 *                               activityScore: { type: number, description: "Saralash shu bo'yicha amalga oshadi" }
 *                         me:
 *                           type: object
 *                           nullable: true
 *                           description: "So'ragan foydalanuvchi teacher bo'lsa va reytingda bo'lsa — o'z o'rni"
 *                           properties:
 *                             rank: { type: integer }
 *                             activityScore: { type: number }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
// GET /api/v1/stats/top-teachers — istalgan login qilgan foydalanuvchi ko'ra oladi
router.get('/top-teachers', authenticate, statsController.getTopTeachers);

/**
 * @swagger
 * /stats/admin:
 *   get:
 *     summary: Admin dashboard statistikasi (7 ta alohida so'rov o'rniga bitta chaqiruv)
 *     tags: [Stats]
 *     description: "Ruxsat: admin, superadmin"
 *     responses:
 *       200:
 *         description: Statistika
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
 *                         stats:
 *                           type: object
 *                           properties:
 *                             students: { type: integer }
 *                             teachers: { type: integer }
 *                             pendingUsers: { type: integer, description: "isVerified=false" }
 *                             pendingRedemptions: { type: integer }
 *                             activePremium: { type: integer, description: "tarif='premium' VA muddati hali o'tmagan" }
 *                             paymentsThisMonth:
 *                               type: object
 *                               description: "Joriy kalendar oyi, Toshkent vaqti bo'yicha. Faqat karta (Multicard) orqali kirgan pul — balansdan qilingan to'lovlar qo'shilmaydi (ular hamyon to'ldirilganda allaqachon hisoblangan)"
 *                               properties:
 *                                 total: { type: integer, description: 'Tiyinda' }
 *                                 count: { type: integer }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
// GET /api/v1/stats/admin
router.get('/admin', authenticate, authorize('admin', 'superadmin'), statsController.getAdminStats);

/**
 * @swagger
 * /stats/payments-monthly:
 *   get:
 *     summary: Oxirgi N oy bo'yicha muvaffaqiyatli to'lovlar (tiyinda), maqsad kesimida
 *     tags: [Stats]
 *     description: "Ruxsat: admin, superadmin. Oylar Asia/Tashkent bo'yicha. Balansdan qilingan to'lovlar hisobga olinmaydi."
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: months
 *         schema: { type: integer, default: 12, minimum: 1, maximum: 36 }
 *     responses:
 *       200:
 *         description: OK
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
 *                         months:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               month: { type: string, example: '2026-12' }
 *                               total: { type: integer }
 *                               count: { type: integer }
 *                               wallet: { type: integer }
 *                               course: { type: integer }
 *                               premium: { type: integer }
 *                               donation: { type: integer }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
// GET /api/v1/stats/payments-monthly
router.get(
  '/payments-monthly',
  authenticate,
  authorize('admin', 'superadmin'),
  statsController.getMonthlyPayments
);

/**
 * @swagger
 * /stats/payments-daily:
 *   get:
 *     summary: Oxirgi N kun bo'yicha muvaffaqiyatli to'lovlar (tiyinda), maqsad kesimida
 *     tags: [Stats]
 *     description: "Ruxsat: admin, superadmin. Kunlar Asia/Tashkent bo'yicha. Balansdan qilingan to'lovlar hisobga olinmaydi."
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: days
 *         schema: { type: integer, default: 30, minimum: 1, maximum: 90 }
 *     responses:
 *       200:
 *         description: OK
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
 *                         days:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               date: { type: string, example: '2026-12-04' }
 *                               total: { type: integer }
 *                               count: { type: integer }
 *                               wallet: { type: integer }
 *                               course: { type: integer }
 *                               premium: { type: integer }
 *                               donation: { type: integer }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
// GET /api/v1/stats/payments-daily
router.get(
  '/payments-daily',
  authenticate,
  authorize('admin', 'superadmin'),
  statsController.getDailyPayments
);

/**
 * @swagger
 * /stats/student:
 *   get:
 *     summary: O'quvchi dashboard statistikasi
 *     tags: [Stats]
 *     description: "Ruxsat: login qilgan foydalanuvchi (amalda student uchun mo'ljallangan)"
 *     responses:
 *       200:
 *         description: Statistika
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
 *                         stats:
 *                           type: object
 *                           properties:
 *                             completedLessons: { type: integer }
 *                             certificatesCount: { type: integer }
 *                             rank: { type: integer, nullable: true, description: "Diamond reytingidagi o'rni" }
 *                             activeQuizzesCount: { type: integer, description: "O'z sinfiga mos, hozir ochiq (isActive, availableFrom/Until) va urinishi qolgan testlar soni" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
// GET /api/v1/stats/student
router.get('/student', authenticate, statsController.getStudentStats);

module.exports = router;
