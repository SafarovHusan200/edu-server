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
const idParam = [param('id').isMongoId().withMessage("ID noto'g'ri formatda")];

const opts = (req) => ({
  days: Number(req.query.days) || DEFAULT_DAYS,
  search: req.query.search,
  gradeNumber: req.query.gradeNumber,
  gradeLetter: req.query.gradeLetter,
  page: req.query.page,
  limit: req.query.limit,
});

const sendPdf = (res, pdf, name) => {
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${date}.pdf"`);
  res.setHeader('Content-Length', pdf.length);
  res.status(200).end(pdf);
};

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
 *     summary: "Sinflar jamlanmasi — PDF"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF, content: { application/pdf: { schema: { type: string, format: binary } } } }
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
 *     summary: "O'quvchilar ro'yxati (filtr bilan) — PDF"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF }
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
 *     summary: "Bitta o'quvchi hisoboti — PDF"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF }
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
 *     summary: "O'qituvchilar ro'yxati — PDF"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF }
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
 *     summary: "Bitta o'qituvchi hisoboti — PDF"
 *     tags: [Reports]
 *     responses:
 *       200: { description: PDF }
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
  validate,
  asyncHandler(async (req, res) => sendPdf(res, await reportService.exportOverviewPdf(opts(req)), 'maktab-hisoboti'))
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
  validate,
  asyncHandler(async (req, res) => {
    const { gradeNumber, gradeLetter } = req.query;
    const suffix = gradeNumber ? `-${gradeNumber}${gradeLetter ?? ''}` : '';
    sendPdf(res, await reportService.exportStudentsPdf(opts(req)), `oquvchilar${suffix}`);
  })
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
  validate,
  asyncHandler(async (req, res) =>
    sendPdf(res, await reportService.exportStudentPdf(req.params.id, opts(req)), 'oquvchi-hisoboti')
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
  validate,
  asyncHandler(async (req, res) => sendPdf(res, await reportService.exportTeachersPdf(opts(req)), 'oqituvchilar'))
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
  validate,
  asyncHandler(async (req, res) =>
    sendPdf(res, await reportService.exportTeacherPdf(req.params.id, opts(req)), 'oqituvchi-hisoboti')
  )
);

module.exports = router;
