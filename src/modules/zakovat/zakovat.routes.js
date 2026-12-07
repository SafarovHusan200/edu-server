// src/modules/zakovat/zakovat.routes.js
// Super-ustoz → Zakovat: jamoaviy intellektual o'yin uchun savollar to'plamlari.

const express = require('express');
const router = express.Router();

const controller = require('./zakovat.controller');
const authenticate = require('../../middleware/authenticate');
const authorize = require('../../middleware/authorize');
const validate = require('../../middleware/validate');
const { createZakovatValidation, updateZakovatValidation } = require('./zakovat.validation');

router.use(authenticate, authorize('teacher', 'admin', 'superadmin'));

/**
 * @swagger
 * components:
 *   schemas:
 *     ZakovatQuestion:
 *       type: object
 *       required: [text, answer]
 *       properties:
 *         text: { type: string, maxLength: 1000, description: "Oddiy matn (HTML emas)" }
 *         answer: { type: string, maxLength: 300 }
 *         comment: { type: string, maxLength: 1000, default: '' }
 *     ZakovatSetInput:
 *       type: object
 *       required: [title, questions]
 *       properties:
 *         title: { type: string, maxLength: 120 }
 *         subject: { type: string, nullable: true, maxLength: 60 }
 *         grade: { type: integer, nullable: true, minimum: 1, maximum: 11 }
 *         seconds: { type: integer, enum: [30, 60, 90, 120], default: 60, description: "Har bir savolga o'ylash vaqti" }
 *         questions: { type: array, minItems: 1, maxItems: 100, items: { $ref: '#/components/schemas/ZakovatQuestion' } }
 *     ZakovatSetSummary:
 *       type: object
 *       properties:
 *         _id: { type: string }
 *         title: { type: string }
 *         subject: { type: string, nullable: true }
 *         grade: { type: integer, nullable: true }
 *         seconds: { type: integer }
 *         questionCount: { type: integer }
 *         updatedAt: { type: string, format: date-time }
 *     ZakovatSet:
 *       allOf:
 *         - $ref: '#/components/schemas/ZakovatSetSummary'
 *         - type: object
 *           properties:
 *             questions: { type: array, items: { $ref: '#/components/schemas/ZakovatQuestion' } }
 *             createdBy: { type: string }
 *             createdAt: { type: string, format: date-time }
 */

/**
 * @swagger
 * /zakovat/{id}/duplicate:
 *   post:
 *     summary: To'plamdan nusxa olish
 *     tags: [Zakovat]
 *     description: "Ruxsat: to'plam egasi, admin, superadmin. Nusxa joriy foydalanuvchi nomiga, nomi \"<title> (nusxa)\"."
 *     parameters:
 *       - { $ref: '#/components/parameters/IdParam' }
 *     responses:
 *       201: { description: "data: { set }" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.post('/:id/duplicate', controller.duplicateSet);

/**
 * @swagger
 * /zakovat:
 *   get:
 *     summary: Zakovat savollar to'plamlari ro'yxati
 *     tags: [Zakovat]
 *     description: "Ruxsat: teacher, admin, superadmin. Odatda faqat o'z to'plamlari; admin/superadmin `all=true` bilan hammaniki. Savollar qaytarilmaydi — faqat questionCount. Tartib: updatedAt kamayish bo'yicha."
 *     parameters:
 *       - { name: search, in: query, schema: { type: string } }
 *       - { name: grade, in: query, schema: { type: integer, minimum: 1, maximum: 11 } }
 *       - { name: all, in: query, schema: { type: boolean }, description: "Faqat admin/superadmin uchun" }
 *       - { name: page, in: query, schema: { type: integer, default: 1 } }
 *       - { name: limit, in: query, schema: { type: integer, default: 10 } }
 *     responses:
 *       200: { description: "data: { sets: ZakovatSetSummary[], meta: { total, page, limit, totalPages } }" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   post:
 *     summary: To'plam yaratish
 *     tags: [Zakovat]
 *     description: "Validatsiya xatolarida field nomlari `questions[2].answer`, `title` ko'rinishida."
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ZakovatSetInput' }
 *     responses:
 *       201: { description: "data: { set: ZakovatSet }" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 */
router.get('/', controller.getSets);
router.post('/', createZakovatValidation, validate, controller.createSet);

/**
 * @swagger
 * /zakovat/{id}:
 *   get:
 *     summary: To'plamni savollari bilan olish (muharrir va doska uchun)
 *     tags: [Zakovat]
 *     description: "Ruxsat: to'plam egasi, admin, superadmin"
 *     parameters:
 *       - { $ref: '#/components/parameters/IdParam' }
 *     responses:
 *       200: { description: "data: { set: ZakovatSet }" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   patch:
 *     summary: To'plamni tahrirlash
 *     tags: [Zakovat]
 *     description: "Body POST bilan bir xil — questions TO'LIQ almashtiriladi."
 *     parameters:
 *       - { $ref: '#/components/parameters/IdParam' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ZakovatSetInput' }
 *     responses:
 *       200: { description: "data: { set: ZakovatSet }" }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 *   delete:
 *     summary: To'plamni o'chirish
 *     tags: [Zakovat]
 *     parameters:
 *       - { $ref: '#/components/parameters/IdParam' }
 *     responses:
 *       200: { description: O'chirildi }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/:id', controller.getSetById);
router.patch('/:id', updateZakovatValidation, validate, controller.updateSet);
router.delete('/:id', controller.deleteSet);

module.exports = router;
