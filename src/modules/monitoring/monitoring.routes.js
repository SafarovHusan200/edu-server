// src/modules/monitoring/monitoring.routes.js

const express = require('express');
const router = express.Router();

const authenticate = require('../../middleware/authenticate');
const authorize = require('../../middleware/authorize');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');
const monitoringService = require('./monitoring.service');

/**
 * @swagger
 * /monitoring/pageview:
 *   post:
 *     summary: Frontend sahifasi ochilganini qayd etish
 *     tags: [Monitoring]
 *     description: >
 *       Ochiq endpoint (token ixtiyoriy — berilsa rol va "bugun faol" hisobiga qo'shiladi).
 *       Frontend har bir sahifa almashganda chaqiradi. Id'lar shablonga aylantiriladi
 *       (/courses/665f... → /courses/:id). Har bir ochilish alohida saqlanmaydi — kunlik yig'indi.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [path]
 *             properties:
 *               path: { type: string, maxLength: 200, example: '/student/courses' }
 *     responses:
 *       204: { description: Qayd etildi }
 *       400: { description: "path noto'g'ri" }
 */
router.post(
  '/pageview',
  authenticate.optional,
  asyncHandler(async (req, res) => {
    const ok = await monitoringService.recordPageView(req.user, req.body?.path);
    if (!ok) return res.status(400).json(new ApiResponse(400, "path noto'g'ri"));
    res.status(204).end();
  })
);

router.use(authenticate, authorize('superadmin'));

/**
 * @swagger
 * /monitoring/server:
 *   get:
 *     summary: Server holati (jonli)
 *     tags: [Monitoring]
 *     description: >
 *       Ruxsat: superadmin. status — 'ok' | 'warn' | 'critical' (checks'dagi eng yomoni).
 *       process.cpuPercent — Node jarayoni (100% = bitta yadro to'liq band), eventLoop.p99Ms —
 *       oxirgi 10 soniyadagi kechikish. traffic — API so'rovlari (oxirgi 60 daqiqa, server
 *       ishga tushgandan beri xotirada; qayta ishga tushsa nolga qaytadi).
 *     responses:
 *       200: { description: "data: { health }" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get(
  '/server',
  asyncHandler(async (req, res) => {
    const health = await monitoringService.getServerHealth();
    res.status(200).json(new ApiResponse(200, 'Server holati', { health }));
  })
);

/**
 * @swagger
 * /monitoring/overview:
 *   get:
 *     summary: Platforma faolligi (kirishlar, faol foydalanuvchilar, sahifalar)
 *     tags: [Monitoring]
 *     description: >
 *       Ruxsat: superadmin. series — oxirgi `days` (7–30, default 14) Toshkent kuni bo'yicha:
 *       logins, uniqueLogins, activeUsers (sahifa ochgan login qilgan userlar), registrations,
 *       quizAttempts, pageViews. topPages — oxirgi 7 kunda eng ko'p ochilgan 15 ta sahifa.
 *     parameters:
 *       - { name: days, in: query, schema: { type: integer, minimum: 7, maximum: 30, default: 14 } }
 *     responses:
 *       200: { description: "data: { overview }" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const days = Math.min(30, Math.max(7, Number(req.query.days) || 14));
    const overview = await monitoringService.getOverview({ days });
    res.status(200).json(new ApiResponse(200, 'Platforma faolligi', { overview }));
  })
);

module.exports = router;
