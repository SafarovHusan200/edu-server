// src/modules/parents/parent.routes.js
// Ota-onalar: o'quvchi kod beradi, ota-ona kod bilan ulanadi yoki admin qo'lda ulaydi.
// Ota-ona faqat o'z farzandlarining natijalarini ko'radi (faqat o'qish).

const express = require('express');
const router = express.Router();

const controller = require('./parent.controller');
const authenticate = require('../../middleware/authenticate');
const authorize = require('../../middleware/authorize');
const validate = require('../../middleware/validate');
const { authLimiter } = require('../../middleware/rateLimiter');
const {
  linkByCodeValidation,
  studentIdValidation,
  childAttemptsValidation,
  listLinksValidation,
  adminLinkValidation,
  linkIdValidation,
} = require('./parent.validation');

router.use(authenticate);

const student = authorize('student');
const parent = authorize('parent');
const admin = authorize('admin', 'superadmin');

/**
 * @swagger
 * /parents/my-code:
 *   get:
 *     summary: "O'quvchi: ota-onaga beriladigan faol ulanish kodi (bo'lmasa null)"
 *     tags: [Parents]
 *     responses:
 *       200: { description: "data.code: { code, expiresAt } | null" }
 *   post:
 *     summary: "O'quvchi: yangi ulanish kodi yaratish (eskisi bekor bo'ladi, 7 kun amal qiladi, bir martalik)"
 *     tags: [Parents]
 *     responses:
 *       201: { description: "data.code: { code, expiresAt }" }
 */
router.get('/my-code', student, controller.getMyCode);
router.post('/my-code', student, controller.regenerateMyCode);

/**
 * @swagger
 * /parents/my-parents:
 *   get:
 *     summary: "O'quvchi: unga ulangan ota-onalar"
 *     tags: [Parents]
 *     responses:
 *       200: { description: "data.parents: [{ _id, parent: { _id, name, phone, avatar }, via, createdAt }]" }
 */
router.get('/my-parents', student, controller.getMyParents);

/**
 * @swagger
 * /parents/link:
 *   post:
 *     summary: "Ota-ona: o'quvchi bergan kod orqali farzandni ulash"
 *     tags: [Parents]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code: { type: string, minLength: 6, maxLength: 6, example: 'K7M2QX' }
 *     responses:
 *       201: { description: "data: { linkId, child }" }
 *       400: { description: "Kod noto'g'ri/muddati tugagan, allaqachon ulangan yoki limit" }
 */
router.post('/link', parent, authLimiter, linkByCodeValidation, validate, controller.linkByCode);

/**
 * @swagger
 * /parents/children:
 *   get:
 *     summary: "Ota-ona: farzandlar ro'yxati va qisqa test ko'rsatkichlari"
 *     tags: [Parents]
 *     responses:
 *       200: { description: "data.children: [{ linkId, child, linkedAt, quizStats }]" }
 */
router.get('/children', parent, controller.getChildren);

/**
 * @swagger
 * /parents/children/{studentId}:
 *   get:
 *     summary: "Ota-ona: farzand bo'yicha hisobot (statistika, 14 kunlik faollik, oxirgi natijalar)"
 *     tags: [Parents]
 *     parameters:
 *       - { name: studentId, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "data: { child, stats, quizStats, activity, recentAttempts }" }
 *       404: { description: 'Farzand topilmadi yoki ulanmagan' }
 *   delete:
 *     summary: "Ota-ona: farzandni o'zidan uzish"
 *     tags: [Parents]
 *     parameters:
 *       - { name: studentId, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Uzildi }
 */
router.get('/children/:studentId', parent, studentIdValidation, validate, controller.getChildSummary);
router.delete('/children/:studentId', parent, studentIdValidation, validate, controller.unlinkChild);

/**
 * @swagger
 * /parents/children/{studentId}/attempts:
 *   get:
 *     summary: "Ota-ona: farzandning yakunlangan test urinishlari (sahifalab)"
 *     tags: [Parents]
 *     parameters:
 *       - { name: studentId, in: path, required: true, schema: { type: string } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 100 } }
 *     responses:
 *       200: { description: "data: { attempts, meta }" }
 */
router.get(
  '/children/:studentId/attempts',
  parent,
  childAttemptsValidation,
  validate,
  controller.getChildAttempts
);

/**
 * @swagger
 * /parents/children/{studentId}/diamonds:
 *   get:
 *     summary: "Ota-ona: farzandning olmoslar tarixi (qayerdan kelgan / nimaga sarflangan)"
 *     tags: [Parents]
 *     parameters:
 *       - { name: studentId, in: path, required: true, schema: { type: string } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 100 } }
 *     responses:
 *       200: { description: "data: { history: [{ amount, type, source, title, balanceAfter, createdAt }], summary: { totalEarned, totalSpent, balance }, meta }" }
 */
router.get(
  '/children/:studentId/diamonds',
  parent,
  childAttemptsValidation,
  validate,
  controller.getChildDiamonds
);

/**
 * @swagger
 * /parents/children/{studentId}/rewards:
 *   get:
 *     summary: "Ota-ona: farzand so'ragan sovg'alar va ularning holati"
 *     tags: [Parents]
 *     parameters:
 *       - { name: studentId, in: path, required: true, schema: { type: string } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 100 } }
 *     responses:
 *       200: { description: "data: { redemptions: [{ reward: { title, image }, diamondsSpent, status, rejectReason, createdAt, approvedAt, deliveredAt, rejectedAt }], meta }" }
 */
router.get(
  '/children/:studentId/rewards',
  parent,
  childAttemptsValidation,
  validate,
  controller.getChildRewards
);

/**
 * @swagger
 * /parents/children/{studentId}/courses:
 *   get:
 *     summary: "Ota-ona: farzand yozilgan kurslar va o'zlashtirish foizi"
 *     tags: [Parents]
 *     parameters:
 *       - { name: studentId, in: path, required: true, schema: { type: string } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 100 } }
 *     responses:
 *       200: { description: "data: { courses: [{ course: { title, thumbnail }, status, progress, completedLessonsCount, totalLessons, enrolledAt, lastLessonAt }], meta }" }
 */
router.get(
  '/children/:studentId/courses',
  parent,
  childAttemptsValidation,
  validate,
  controller.getChildCourses
);

/**
 * @swagger
 * /parents/children/{studentId}/certificates:
 *   get:
 *     summary: "Ota-ona: farzand olgan sertifikatlar (yuklab olish: GET /certificates/{id}/download)"
 *     tags: [Parents]
 *     parameters:
 *       - { name: studentId, in: path, required: true, schema: { type: string } }
 *       - { name: page, in: query, schema: { type: integer, minimum: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 100 } }
 *     responses:
 *       200: { description: "data: { certificates: [{ certificateNumber, course: { title }, issuedAt }], meta }" }
 */
router.get(
  '/children/:studentId/certificates',
  parent,
  childAttemptsValidation,
  validate,
  controller.getChildCertificates
);

/**
 * @swagger
 * /parents/links:
 *   get:
 *     summary: "Admin: ota-ona ↔ o'quvchi bog'lanishlari"
 *     tags: [Parents]
 *     parameters:
 *       - { name: parent, in: query, schema: { type: string } }
 *       - { name: student, in: query, schema: { type: string } }
 *     responses:
 *       200: { description: "data.links" }
 *   post:
 *     summary: "Admin: ota-onani o'quvchiga qo'lda ulash (id yoki telefon raqam bo'yicha)"
 *     tags: [Parents]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               parentId: { type: string }
 *               parentPhone: { type: string }
 *               studentId: { type: string }
 *               studentPhone: { type: string }
 *     responses:
 *       201: { description: "data.link" }
 */
router.get('/links', admin, listLinksValidation, validate, controller.listLinks);
router.post('/links', admin, adminLinkValidation, validate, controller.adminLink);

/**
 * @swagger
 * /parents/links/{id}:
 *   delete:
 *     summary: "Admin: bog'lanishni o'chirish"
 *     tags: [Parents]
 *     parameters:
 *       - { name: id, in: path, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "O'chirildi" }
 */
router.delete('/links/:id', admin, linkIdValidation, validate, controller.adminUnlink);

module.exports = router;
