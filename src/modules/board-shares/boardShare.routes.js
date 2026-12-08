// src/modules/board-shares/boardShare.routes.js
// Super-ustoz materiallarini o'qituvchilar orasida ulashish (nusxa orqali).

const express = require('express');
const router = express.Router();

const controller = require('./boardShare.controller');
const authenticate = require('../../middleware/authenticate');
const authorize = require('../../middleware/authorize');
const validate = require('../../middleware/validate');
const { shareValidation, listValidation, idValidation } = require('./boardShare.validation');

router.use(authenticate, authorize('teacher', 'admin', 'superadmin'));

/**
 * @swagger
 * /board-shares:
 *   post:
 *     summary: Interaktiv dars, Zakovat yoki jonli viktorinani o'qituvchiga ulashish
 *     tags: [BoardShares]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [kind, itemId, toTeacherPhone]
 *             properties:
 *               kind: { type: string, enum: [board-lesson, zakovat, live-quiz] }
 *               itemId: { type: string }
 *               toTeacherPhone: { type: string, example: "998901234567" }
 *     responses:
 *       201: { description: Ulashildi (qabul qiluvchi tasdiqlashi kutiladi) }
 *       403: { description: Material sizga tegishli emas }
 *       404: { description: Material yoki o'qituvchi topilmadi }
 */
router.post('/', shareValidation, validate, controller.share);

/**
 * @swagger
 * /board-shares/incoming:
 *   get:
 *     summary: Menga ulashilgan materiallar
 *     tags: [BoardShares]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, accepted, rejected] } }
 *       - { in: query, name: kind, schema: { type: string, enum: [board-lesson, zakovat, live-quiz] } }
 *     responses:
 *       200: { description: Ro'yxat (fromTeacher populatsiya qilingan) }
 */
router.get('/incoming', listValidation, validate, controller.getIncoming);

/**
 * @swagger
 * /board-shares/outgoing:
 *   get:
 *     summary: Men ulashgan materiallar
 *     tags: [BoardShares]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, accepted, rejected] } }
 *       - { in: query, name: kind, schema: { type: string, enum: [board-lesson, zakovat, live-quiz] } }
 *     responses:
 *       200: { description: Ro'yxat (toTeacher populatsiya qilingan) }
 */
router.get('/outgoing', listValidation, validate, controller.getOutgoing);

/**
 * @swagger
 * /board-shares/{id}/accept:
 *   patch:
 *     summary: Qabul qilish — o'zim uchun mustaqil nusxa yaratiladi
 *     tags: [BoardShares]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "Qabul qilindi: { share, clonedItem }" }
 *       410: { description: Asl material o'chirilgan }
 */
router.patch('/:id/accept', idValidation, validate, controller.accept);

/**
 * @swagger
 * /board-shares/{id}/reject:
 *   patch:
 *     summary: Rad etish
 *     tags: [BoardShares]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Rad etildi }
 */
router.patch('/:id/reject', idValidation, validate, controller.reject);

module.exports = router;
