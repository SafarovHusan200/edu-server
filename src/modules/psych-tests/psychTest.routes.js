// src/modules/psych-tests/psychTest.routes.js

const express = require('express');
const multer = require('multer');
const router = express.Router();

const controller = require('./psychTest.controller');
const authenticate = require('../../middleware/authenticate');
const requirePsychTestManager = require('../../middleware/requirePsychTestManager');
const validate = require('../../middleware/validate');
const ApiError = require('../../utils/ApiError');
const {
  idParams,
  createTestValidation,
  updateTestValidation,
  questionValidation,
  submitValidation,
  statsValidation,
  resultsValidation,
} = require('./psychTest.validation');

// Excel xotirada o'qiladi, diskka yozilmaydi. Tur brauzer yuborgan mimetype'dan emas (Excel
// o'rnatilmagan kompyuterda u bo'sh keladi), fayl nomi va mazmunidan tekshiriladi
const xlsxUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) =>
    /\.xlsx$/i.test(file.originalname)
      ? cb(null, true)
      : cb(new ApiError(400, 'Faqat .xlsx fayl yuklash mumkin')),
}).single('file');

const uploadXlsx = (req, res, next) =>
  xlsxUpload(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Fayl hajmi 1 MB dan oshmasin'
          : "Bitta .xlsx fayl 'file' maydonida yuborilishi kerak";
      return next(new ApiError(400, message));
    }
    next(err);
  });

const manager = requirePsychTestManager;
const testId = [...idParams('testId'), validate];
const questionId = [...idParams('testId', 'qId'), validate];

router.use(authenticate);

/**
 * @swagger
 * /psych-tests:
 *   get:
 *     summary: Faol psixologik testlar (savoli borlari)
 *     tags: [PsychTests]
 *     description: "Ruxsat: istalgan login qilgan foydalanuvchi. lastResult — so'rovchining oxirgi natijasi yoki null"
 *     responses:
 *       200: { description: "data.tests" }
 *   post:
 *     summary: Yangi test yaratish
 *     tags: [PsychTests]
 *     description: "Ruxsat: admin, superadmin, psixolog o'qituvchi"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/PsychTestInput' }
 *     responses:
 *       201: { description: "data.test" }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       422: { $ref: '#/components/responses/ValidationError' }
 * /psych-tests/manage:
 *   get:
 *     summary: Barcha testlar (boshqaruv ro'yxati)
 *     tags: [PsychTests]
 *     description: "Ruxsat: admin, superadmin, psixolog. Hammaga umumiy ko'rinadi"
 *     responses:
 *       200: { description: "data.tests — questionCount va participants bilan" }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get('/', controller.getActiveTests);
router.post('/', manager, createTestValidation, validate, controller.createTest);
// /:testId dan OLDIN turishi shart
router.get('/manage', manager, controller.getManageTests);

/**
 * @swagger
 * /psych-tests/{testId}:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *   get:
 *     summary: Test savollari (typeCode'siz)
 *     tags: [PsychTests]
 *     responses:
 *       200: { description: "data.test, data.questions" }
 *       404: { $ref: '#/components/responses/NotFound' }
 *   put:
 *     summary: Testni tahrirlash (yuborilmagan maydon o'zgarmaydi)
 *     tags: [PsychTests]
 *     description: "Ruxsat: admin, superadmin yoki testni yaratgan psixolog"
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/PsychTestInput' }
 *     responses:
 *       200: { description: "data.test" }
 *       400: { description: "Savollarda ishlatilgan tip o'chirilgan" }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *   delete:
 *     summary: Test va savollarini o'chirish (natijalar saqlanib qoladi)
 *     tags: [PsychTests]
 *     responses:
 *       200: { description: "O'chirildi" }
 *       403: { $ref: '#/components/responses/Forbidden' }
 * /psych-tests/{testId}/manage:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *   get:
 *     summary: Test tiplari va typeCode'li savollari bilan (boshqaruv uchun)
 *     tags: [PsychTests]
 *     responses:
 *       200: { description: "data.test, data.questions" }
 *       403: { $ref: '#/components/responses/Forbidden' }
 * /psych-tests/{testId}/stats:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *   get:
 *     summary: Tiplar bo'yicha statistika (har o'quvchining oxirgi natijasi)
 *     tags: [PsychTests]
 *     parameters:
 *       - { name: grade, in: query, schema: { type: integer, minimum: 1, maximum: 11 } }
 *       - { name: gradeLetter, in: query, schema: { type: string } }
 *     responses:
 *       200: { description: "data.participants, data.types: [{ code, name, topCount, avgScore }], data.canViewResults" }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.get('/:testId', testId, controller.getTestForStudent);
router.put('/:testId', manager, testId, updateTestValidation, validate, controller.updateTest);
router.delete('/:testId', manager, testId, controller.deleteTest);
router.get('/:testId/manage', manager, testId, controller.getManageTest);
router.get('/:testId/stats', manager, testId, statsValidation, validate, controller.getStats);

/**
 * @swagger
 * /psych-tests/{testId}/questions:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *   post:
 *     summary: Bitta savol qo'shish
 *     tags: [PsychTests]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/PsychQuestionInput' }
 *     responses:
 *       201: { description: "data.question" }
 *       400: { description: "Tip testda yo'q yoki tartib raqami band" }
 * /psych-tests/{testId}/questions/bulk-import:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *   post:
 *     summary: Savollarni Excel'dan yuklash
 *     tags: [PsychTests]
 *     description: "Ustunlar: order, optionA_label, optionA_type, optionB_label, optionB_type. Bitta xato bo'lsa ham hech narsa yozilmaydi. Testda tip bo'lmasa, tiplar fayldagi kodlardan yaratiladi (nomi = kodi)"
 *     requestBody:
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file: { type: string, format: binary }
 *     responses:
 *       201: { description: "data.added" }
 *       422: { $ref: '#/components/responses/ValidationError' }
 * /psych-tests/{testId}/questions/{qId}:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *     - { name: qId, in: path, required: true, schema: { type: string } }
 *   put:
 *     summary: Savolni tahrirlash
 *     tags: [PsychTests]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/PsychQuestionInput' }
 *     responses:
 *       200: { description: "data.question" }
 *   delete:
 *     summary: Savolni o'chirish
 *     tags: [PsychTests]
 *     responses:
 *       200: { description: "O'chirildi" }
 */
router.post('/:testId/questions', manager, testId, questionValidation, validate, controller.addQuestion);
router.post('/:testId/questions/bulk-import', manager, testId, uploadXlsx, controller.importQuestions);
router.put('/:testId/questions/:qId', manager, questionId, questionValidation, validate, controller.updateQuestion);
router.delete('/:testId/questions/:qId', manager, questionId, controller.deleteQuestion);

/**
 * @swagger
 * /psych-tests/{testId}/start:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *   post:
 *     summary: Vaqti cheklangan testni boshlash yoki davom ettirish
 *     tags: [PsychTests]
 *     responses:
 *       200: { description: "data.attempt: { _id, remainingMs }, data.questions" }
 *       400: { description: "Test ochiq emas, urinishlar tugagan yoki vaqt cheklanmagan" }
 * /psych-tests/{testId}/submit:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *   post:
 *     summary: Javoblarni topshirish (har bir savolga bittadan, vaqt tugagan bo'lsa borlari)
 *     tags: [PsychTests]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               answers:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     question: { type: string }
 *                     choice: { type: string, enum: [A, B] }
 *     responses:
 *       201: { description: "data.result — scores, topTypeCode, ranked" }
 *       400: { description: "Javob yetishmaydi yoki test o'zgargan" }
 * /psych-tests/{testId}/results:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *   get:
 *     summary: O'quvchilar ro'yxati, har birining oxirgi natijasi bilan
 *     tags: [PsychTests]
 *     description: "Ruxsat: admin, superadmin yoki testni yaratgan psixolog"
 *     parameters:
 *       - { name: grade, in: query, schema: { type: integer, minimum: 1, maximum: 11 } }
 *       - { name: gradeLetter, in: query, schema: { type: string } }
 *       - { name: search, in: query, schema: { type: string }, description: "O'quvchi ismi" }
 *       - { name: page, in: query, schema: { type: integer } }
 *       - { name: limit, in: query, schema: { type: integer, maximum: 100 } }
 *     responses:
 *       200: { description: "data.results: [{ _id, student, grade, ranked, createdAt }], data.meta" }
 *       403: { $ref: '#/components/responses/Forbidden' }
 * /psych-tests/{testId}/results/{resultId}:
 *   parameters:
 *     - { name: testId, in: path, required: true, schema: { type: string } }
 *     - { name: resultId, in: path, required: true, schema: { type: string } }
 *   get:
 *     summary: Natijani qayta ko'rish (topshirgan o'quvchi, testni yaratgan psixolog, admin)
 *     tags: [PsychTests]
 *     responses:
 *       200: { description: "data.result" }
 *       403: { $ref: '#/components/responses/Forbidden' }
 */
router.post('/:testId/start', testId, controller.startTest);
router.post('/:testId/submit', testId, submitValidation, validate, controller.submitTest);
router.get('/:testId/results', manager, testId, resultsValidation, validate, controller.getTestResults);
router.get('/:testId/results/:resultId', idParams('testId', 'resultId'), validate, controller.getResult);

module.exports = router;
