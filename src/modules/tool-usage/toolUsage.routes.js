// src/modules/tool-usage/toolUsage.routes.js

const express = require('express');
const router = express.Router();

const authenticate = require('../../middleware/authenticate');
const authorize = require('../../middleware/authorize');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');
const toolUsageService = require('./toolUsage.service');

router.use(authenticate, authorize('teacher', 'admin', 'superadmin'));

/**
 * @swagger
 * /tool-usage:
 *   get:
 *     summary: Super-ustoz asboblaridan joriy oydagi foydalanish
 *     tags: [ToolUsage]
 *     description: >
 *       Ruxsat: teacher, admin, superadmin. Standart tarifdagi o'qituvchi har bir asbobni
 *       (live_quiz, typing_race, board_lesson, ai_lesson) oyiga `limit` marta ishlatadi; premium va
 *       admin uchun `unlimited: true`, `remaining: null`. Hisob `resetsAt`da (keyingi oyning
 *       1-kuni, Toshkent vaqti) nolga qaytadi. Bir xil viktorina/dars/xona 2 soat ichida qayta
 *       ishga tushirilsa yangi foydalanish hisoblanmaydi. Limit tugaganda asbobni ishga
 *       tushiruvchi so'rov 403 va `code: PREMIUM_REQUIRED` qaytaradi.
 *     responses:
 *       200:
 *         description: "data: { usage: { unlimited, limit, resetsAt, tools: { live_quiz: { used, remaining }, typing_race: {...}, board_lesson: {...}, ai_lesson: {...} } } }"
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const usage = await toolUsageService.getUsage(req.user);
    res.status(200).json(new ApiResponse(200, 'Asboblardan foydalanish', { usage }));
  })
);

module.exports = router;
