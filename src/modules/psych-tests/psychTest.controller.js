// src/modules/psych-tests/psychTest.controller.js

const psychTestService = require('./psychTest.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');
const ApiError = require('../../utils/ApiError');

const send = (res, status, message, data) =>
  res.status(status).json(new ApiResponse(status, message, data));

// ─────────────── Boshqaruv (admin, superadmin, psixolog) ───────────────

const createTest = asyncHandler(async (req, res) => {
  const test = await psychTestService.createTest(req.user, req.body);
  send(res, 201, 'Test yaratildi', { test });
});

const getManageTests = asyncHandler(async (req, res) => {
  const tests = await psychTestService.getManageTests();
  send(res, 200, "Testlar ro'yxati", { tests });
});

const getManageTest = asyncHandler(async (req, res) => {
  send(res, 200, "Test ma'lumotlari", await psychTestService.getManageTest(req.params.testId));
});

const updateTest = asyncHandler(async (req, res) => {
  const test = await psychTestService.updateTest(req.params.testId, req.user, req.body);
  send(res, 200, 'Test yangilandi', { test });
});

const deleteTest = asyncHandler(async (req, res) => {
  await psychTestService.deleteTest(req.params.testId, req.user);
  send(res, 200, "Test o'chirildi");
});

const addQuestion = asyncHandler(async (req, res) => {
  const question = await psychTestService.addQuestion(req.params.testId, req.user, req.body);
  send(res, 201, "Savol qo'shildi", { question });
});

const updateQuestion = asyncHandler(async (req, res) => {
  const { testId, qId } = req.params;
  const question = await psychTestService.updateQuestion(testId, qId, req.user, req.body);
  send(res, 200, 'Savol yangilandi', { question });
});

const deleteQuestion = asyncHandler(async (req, res) => {
  await psychTestService.deleteQuestion(req.params.testId, req.params.qId, req.user);
  send(res, 200, "Savol o'chirildi");
});

const importQuestions = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, "Excel fayl yuborilishi shart (maydon nomi: file)");

  const { added, errors } = await psychTestService.importQuestions(
    req.params.testId,
    req.user,
    req.file.buffer
  );
  if (errors.length) {
    // middleware/validate.js bilan bir xil format
    return res.status(422).json({
      success: false,
      statusCode: 422,
      message:
        errors.length === 1
          ? errors[0].message
          : `Faylda ${errors.length} ta xato bor, hech bir savol qo'shilmadi`,
      errors,
    });
  }
  send(res, 201, `${added} ta savol qo'shildi`, { added });
});

const getStats = asyncHandler(async (req, res) => {
  const { grade, gradeLetter } = req.query;
  const stats = await psychTestService.getStats(req.params.testId, req.user, { grade, gradeLetter });
  send(res, 200, 'Test statistikasi', stats);
});

const getTestResults = asyncHandler(async (req, res) => {
  const data = await psychTestService.getTestResults(req.params.testId, req.user, req.query);
  send(res, 200, "O'quvchilar natijalari", data);
});

// ─────────────── Istalgan login qilgan foydalanuvchi ───────────────

const getActiveTests = asyncHandler(async (req, res) => {
  const tests = await psychTestService.getActiveTests(req.user);
  send(res, 200, 'Faol testlar', { tests });
});

const getTestForStudent = asyncHandler(async (req, res) => {
  send(res, 200, 'Test savollari', await psychTestService.getTestForStudent(req.params.testId, req.user));
});

const startTest = asyncHandler(async (req, res) => {
  send(res, 200, 'Test boshlandi', await psychTestService.startTest(req.params.testId, req.user));
});

const submitTest = asyncHandler(async (req, res) => {
  const result = await psychTestService.submitTest(req.params.testId, req.user, req.body.answers);
  send(res, 201, 'Natija saqlandi', { result });
});

const getResult = asyncHandler(async (req, res) => {
  const { testId, resultId } = req.params;
  const result = await psychTestService.getResult(testId, resultId, req.user);
  send(res, 200, 'Test natijasi', { result });
});

module.exports = {
  createTest,
  getManageTests,
  getManageTest,
  updateTest,
  deleteTest,
  addQuestion,
  updateQuestion,
  deleteQuestion,
  importQuestions,
  getStats,
  getTestResults,
  getActiveTests,
  getTestForStudent,
  startTest,
  submitTest,
  getResult,
};
