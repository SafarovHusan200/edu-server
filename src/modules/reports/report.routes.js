// src/modules/reports/report.routes.js
// Direktor hisobotlari — faqat o'qish. Ruxsat: director, superadmin.

const express = require('express');
const { query, param } = require('express-validator');
const router = express.Router();

const authenticate = require('../../middleware/authenticate');
const authorize = require('../../middleware/authorize');
const validate = require('../../middleware/validate');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');
const reportService = require('./report.service');
const { FORMATS } = require('../../utils/tableExport');

const REPORT_ROLES = ['director', 'superadmin'];
const PERIODS = [7, 30, 90, 365];
const DEFAULT_DAYS = 30;

router.use(authenticate, authorize(...REPORT_ROLES));

const commonQuery = [
  query('days').optional().isIn(PERIODS.map(String)).withMessage(`days: ${PERIODS.join(', ')}`),
  query('search').optional().isString().isLength({ max: 100 }).withMessage("Qidiruv so'zi juda uzun"),
  query('gradeNumber').optional({ values: 'falsy' }).isInt({ min: 1, max: 11 }).withMessage("Sinf 1–11 bo'lishi kerak"),
  query('gradeLetter')
    .optional({ values: 'falsy' })
    .isIn(['A', 'B', 'V', 'C', 'D', 'E', 'F'])
    .withMessage("Sinf harfi noto'g'ri"),
];
const formatQuery = [
  query('format').optional().isIn(FORMATS).withMessage(`format: ${FORMATS.join(', ')}`),
];
// Tanlangan testlar: vergul bilan ajratilgan ID lar (jurnal eksporti uchun)
const quizIdsQuery = [
  query('quizIds')
    .optional({ values: 'falsy' })
    .isString()
    .custom((v) => {
      const ids = v.split(',');
      return ids.length <= 100 && ids.every((id) => /^[a-f\d]{24}$/i.test(id));
    })
    .withMessage("Testlar ro'yxati noto'g'ri"),
];
const idParam = [param('id').isMongoId().withMessage("ID noto'g'ri formatda")];

const opts = (req) => ({
  days: Number(req.query.days) || DEFAULT_DAYS,
  search: req.query.search,
  gradeNumber: req.query.gradeNumber,
  gradeLetter: req.query.gradeLetter,
  page: req.query.page,
  limit: req.query.limit,
  format: req.query.format || 'pdf',
  quizIds: req.query.quizIds ? [...new Set(req.query.quizIds.split(','))] : undefined,
});

// Fayl nomi: "${name}-2026-12-19.pdf" yoki ".xlsx"
const sendFile = (res, { buffer, contentType, ext }, name) => {
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${date}.${ext}"`);
  res.setHeader('Content-Length', buffer.length);
  res.status(200).end(buffer);
};

const gradeSuffix = ({ gradeNumber, gradeLetter }) => (gradeNumber ? `-${gradeNumber}${gradeLetter ?? ''}` : '');

/**
 * @swagger
 * tags:
 *   - name: Reports
 *     description: "Direktor hisobotlari (faqat o'qish). Ruxsat: director, superadmin"
 *
 * /reports/overview:
 *   get:
 *     summary: "Umumiy raqamlar va sinflar bo'yicha jamlanma"
 *     tags: [Reports]
 *     description: >
 *       days (7/30/90/365, default 30) test natijalari va faollikka qo'llanadi. Kurs o'zlashtirishi —
 *       hozirgi holat. Faol kunlar 2026-12 dan (monitoring qo'shilgandan) hisoblanadi.
 *     parameters:
 *       - { name: days, in: query, schema: { type: integer, enum: [7, 30, 90, 365] } }
 *     responses:
 *       200: { description: "data: { overview: { days, totals, classes[] } }" }
 *
 * /reports/overview/export:
 *   get:
 *     summary: "Sinflar jamlanmasi — PDF yoki Excel"
 *     tags: [Reports]
 *     description: "Barcha eksportlar format=pdf (standart) yoki format=xlsx qabul qiladi."
 *     parameters:
 *       - { name: days, in: query, schema: { type: integer, enum: [7, 30, 90, 365] } }
 *       - { name: format, in: query, schema: { type: string, enum: [pdf, xlsx] } }
 *     responses:
 *       200: { description: PDF yoki XLSX, content: { application/pdf: { schema: { type: string, format: binary } } } }
 *
 * /reports/students:
 *   get:
 *     summary: "O'quvchilar ko'rsatkichlari (sinf va ism bo'yicha tartiblangan)"
 *     tags: [Reports]
 *     parameters:
 *       - { name: days, in: query, schema: { type: integer, enum: [7, 30, 90, 365] } }
 *       - { name: gradeNumber, in: query, schema: { type: integer } }
 *       - { name: gradeLetter, in: query, schema: { type: string } }
 *       - { name: search, in: query, schema: { type: string } }
 *       - { name: page, in: query, schema: { type: integer } }
 *       - { name: limit, in: query, schema: { type: integer, maximum: 100 } }
 *     responses:
 *       200: { description: "data: { students[], meta, days }" }
 *
 * /reports/students/export:
 *   get:
 *     summary: "O'quvchilar ro'yxati (sinf / parallel / qidiruv filtri bilan) — PDF yoki Excel"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF yoki XLSX }
 *
 * /reports/classes/journal:
 *   get:
 *     summary: "Sinf test jurnali — sahifada ko'rsatish uchun"
 *     tags: [Reports]
 *     description: gradeNumber majburiy. Export bilan bir xil ma'lumot, oxirgi 100 tagacha test.
 *     responses:
 *       200: { description: "data: { journal: { quizzes[], students[{ scores, taken, avg }], average, totalQuizzes, days } }" }
 *       422: { description: Sinf tanlanmagan }
 *
 * /reports/classes/journal/export:
 *   get:
 *     summary: "Sinf test jurnali: o'quvchi × test, katakda eng yaxshi natija — PDF yoki Excel"
 *     tags: [Reports]
 *     description: >
 *       gradeNumber majburiy; gradeLetter berilmasa — butun parallel. Oxirgi 100 tagacha test;
 *       PDF'da 12 tadan ko'p bo'lsa, bir nechta jadvalga bo'linadi (har birida o'quvchilar ismi).
 *       O'quvchining o'rtachasi davrdagi barcha testlardan. quizIds (vergul bilan) berilsa —
 *       faqat shu testlar, o'rtacha ham ular bo'yicha.
 *     parameters:
 *       - { name: gradeNumber, in: query, required: true, schema: { type: integer } }
 *       - { name: gradeLetter, in: query, schema: { type: string } }
 *       - { name: days, in: query, schema: { type: integer, enum: [7, 30, 90, 365] } }
 *       - { name: format, in: query, schema: { type: string, enum: [pdf, xlsx] } }
 *     responses:
 *       200: { description: PDF yoki XLSX }
 *
 * /reports/students/{id}:
 *   get:
 *     summary: "Bitta o'quvchi: ko'rsatkichlar, kurslar, testlar"
 *     tags: [Reports]
 *     responses:
 *       200: { description: "data: { report: { student, courses[], attempts[], days } }" }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /reports/students/{id}/export:
 *   get:
 *     summary: "Bitta o'quvchi hisoboti — PDF yoki Excel"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF yoki XLSX }
 *
 * /reports/teachers:
 *   get:
 *     summary: "O'qituvchilar ko'rsatkichlari: kontent, o'quvchilari natijasi, faollik"
 *     tags: [Reports]
 *     responses:
 *       200: { description: "data: { teachers[], meta, days }" }
 *
 * /reports/teachers/export:
 *   get:
 *     summary: "O'qituvchilar ro'yxati — PDF yoki Excel"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF yoki XLSX }
 *
 * /reports/teachers/{id}:
 *   get:
 *     summary: "Bitta o'qituvchi: kurslari va testlari natijalari"
 *     tags: [Reports]
 *     responses:
 *       200: { description: "data: { report: { teacher, courses[], quizzes[], days } }" }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /reports/teachers/{id}/export:
 *   get:
 *     summary: "Bitta o'qituvchi hisoboti — PDF yoki Excel"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF yoki XLSX }
 */

router.get(
  '/overview',
  commonQuery,
  validate,
  asyncHandler(async (req, res) => {
    const overview = await reportService.getOverview(opts(req));
    res.status(200).json(new ApiResponse(200, 'Umumiy hisobot', { overview }));
  })
);

router.get(
  '/overview/export',
  commonQuery,
  formatQuery,
  validate,
  asyncHandler(async (req, res) => sendFile(res, await reportService.exportOverview(opts(req)), 'maktab-hisoboti'))
);

router.get(
  '/students',
  commonQuery,
  validate,
  asyncHandler(async (req, res) => {
    const { students, meta, days } = await reportService.listStudents(opts(req));
    res.status(200).json(new ApiResponse(200, "O'quvchilar hisoboti", { students, meta, days }));
  })
);

router.get(
  '/students/export',
  commonQuery,
  formatQuery,
  validate,
  asyncHandler(async (req, res) =>
    sendFile(res, await reportService.exportStudents(opts(req)), `oquvchilar${gradeSuffix(req.query)}`)
  )
);

router.get(
  '/classes/journal',
  query('gradeNumber').notEmpty().withMessage('Sinfni tanlang'),
  commonQuery,
  validate,
  asyncHandler(async (req, res) => {
    const journal = await reportService.getClassJournal(opts(req));
    res.status(200).json(new ApiResponse(200, 'Sinf test jurnali', { journal }));
  })
);

router.get(
  '/classes/journal/export',
  query('gradeNumber').notEmpty().withMessage('Sinfni tanlang'),
  commonQuery,
  formatQuery,
  quizIdsQuery,
  validate,
  asyncHandler(async (req, res) =>
    sendFile(res, await reportService.exportClassJournal(opts(req)), `test-jurnali${gradeSuffix(req.query)}`)
  )
);

router.get(
  '/students/:id',
  idParam,
  commonQuery,
  validate,
  asyncHandler(async (req, res) => {
    const report = await reportService.getStudentReport(req.params.id, opts(req));
    res.status(200).json(new ApiResponse(200, "O'quvchi hisoboti", { report }));
  })
);

router.get(
  '/students/:id/export',
  idParam,
  commonQuery,
  formatQuery,
  validate,
  asyncHandler(async (req, res) =>
    sendFile(res, await reportService.exportStudent(req.params.id, opts(req)), 'oquvchi-hisoboti')
  )
);

router.get(
  '/teachers',
  commonQuery,
  validate,
  asyncHandler(async (req, res) => {
    const { teachers, meta, days } = await reportService.listTeachers(opts(req));
    res.status(200).json(new ApiResponse(200, "O'qituvchilar hisoboti", { teachers, meta, days }));
  })
);

router.get(
  '/teachers/export',
  commonQuery,
  formatQuery,
  validate,
  asyncHandler(async (req, res) => sendFile(res, await reportService.exportTeachers(opts(req)), 'oqituvchilar'))
);

router.get(
  '/teachers/:id',
  idParam,
  commonQuery,
  validate,
  asyncHandler(async (req, res) => {
    const report = await reportService.getTeacherReport(req.params.id, opts(req));
    res.status(200).json(new ApiResponse(200, "O'qituvchi hisoboti", { report }));
  })
);

router.get(
  '/teachers/:id/export',
  idParam,
  commonQuery,
  formatQuery,
  validate,
  asyncHandler(async (req, res) =>
    sendFile(res, await reportService.exportTeacher(req.params.id, opts(req)), 'oqituvchi-hisoboti')
  )
);

module.exports = router;
