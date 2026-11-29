// src/modules/quiz-attempts/quizAttempt.controller.js

const quizAttemptService = require('./quizAttempt.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');

// ─────────────────────────────────────────
// POST /api/v1/quiz-attempts/:quizId/start
// ─────────────────────────────────────────
const startAttempt = asyncHandler(async (req, res) => {
  const attempt = await quizAttemptService.startAttempt(req.params.quizId, req.user.id);

  res.status(201).json(new ApiResponse(201, 'Quiz boshlandi', { attempt }));
});

// ─────────────────────────────────────────
// POST /api/v1/quiz-attempts/:attemptId/submit
// ─────────────────────────────────────────
const submitAttempt = asyncHandler(async (req, res) => {
  const { answers, autoSubmitReason } = req.body;

  const attempt = await quizAttemptService.submitAttempt(
    req.params.attemptId,
    req.user.id,
    answers,
    { autoSubmitReason }
  );

  res.status(200).json(new ApiResponse(200, 'Quiz yakunlandi', { attempt }));
});

// ─────────────────────────────────────────
// PUT /api/v1/quizzes/attempts/:attemptId/answers
// ─────────────────────────────────────────
const saveDraftAnswers = asyncHandler(async (req, res) => {
  const data = await quizAttemptService.saveDraftAnswers(
    req.params.attemptId,
    req.user.id,
    req.body.answers
  );

  res.status(200).json(new ApiResponse(200, 'Javoblar saqlandi', data));
});

// ─────────────────────────────────────────
// POST /api/v1/quizzes/attempts/:attemptId/violations
// ─────────────────────────────────────────
const logViolation = asyncHandler(async (req, res) => {
  const { kind, durationMs } = req.body;

  const data = await quizAttemptService.logViolation(req.params.attemptId, req.user.id, {
    kind,
    durationMs,
  });

  res.status(200).json(new ApiResponse(200, 'Qoidabuzarlik qayd etildi', data));
});

// ─────────────────────────────────────────
// GET /api/v1/quiz-attempts/:quizId/my
// ─────────────────────────────────────────
const getMyAttempts = asyncHandler(async (req, res) => {
  const data = await quizAttemptService.getMyAttempts(req.params.quizId, req.user.id);

  res.status(200).json(new ApiResponse(200, 'Sizning natijalaringiz', data));
});

// ─────────────────────────────────────────
// GET /api/v1/quiz-attempts/:quizId/results  (teacher/admin)
// ─────────────────────────────────────────
const getQuizResults = asyncHandler(async (req, res) => {
  const attempts = await quizAttemptService.getQuizResults(
    req.params.quizId,
    req.user.id,
    req.user.role
  );

  res.status(200).json(new ApiResponse(200, 'Barcha natijalar', { attempts }));
});

// ─────────────────────────────────────────
// PATCH /api/v1/quiz-attempts/:attemptId/review  (teacher)
// ─────────────────────────────────────────
const reviewOpenEnded = asyncHandler(async (req, res) => {
  const { reviewedAnswers } = req.body;

  const attempt = await quizAttemptService.reviewOpenEnded(
    req.params.attemptId,
    req.user.id,
    reviewedAnswers
  );

  res.status(200).json(new ApiResponse(200, 'Javoblar baholandi', { attempt }));
});

const getAttemptById = asyncHandler(async (req, res) => {
  const attempt = await quizAttemptService.getAttemptById(
    req.params.attemptId,
    req.user.id,
    req.user.role
  );

  res.status(200).json(new ApiResponse(200, "Attempt ma'lumotlari", { attempt }));
});

// ─────────────────────────────────────────
// DELETE /api/v1/quiz-attempts/:attemptId  (superadmin)
// ─────────────────────────────────────────
const deleteAttempt = asyncHandler(async (req, res) => {
  await quizAttemptService.deleteAttempt(req.params.attemptId, req.user.id);

  res.status(200).json(new ApiResponse(200, "Urinish o'chirildi"));
});

// ─────────────────────────────────────────
// GET /api/v1/quizzes/pending-reviews  (teacher/admin/superadmin)
// ─────────────────────────────────────────
const getPendingReviews = asyncHandler(async (req, res) => {
  const { quizId, page, limit } = req.query;

  const { items, total } = await quizAttemptService.getPendingReviews(
    { quizId, page, limit },
    req.user.id,
    req.user.role
  );

  res.status(200).json(new ApiResponse(200, 'Tekshirish navbati', { items, total }));
});

// ─────────────────────────────────────────
// GET /api/v1/quizzes/pending-reviews/count  (teacher/admin/superadmin)
// ─────────────────────────────────────────
const getPendingReviewsCount = asyncHandler(async (req, res) => {
  const count = await quizAttemptService.getPendingReviewsCount(req.user.id, req.user.role);

  res.status(200).json(new ApiResponse(200, 'Tekshirish navbati soni', { count }));
});

module.exports = {
  startAttempt,
  submitAttempt,
  saveDraftAnswers,
  logViolation,
  getMyAttempts,
  getQuizResults,
  reviewOpenEnded,
  getAttemptById,
  deleteAttempt,
  getPendingReviews,
  getPendingReviewsCount,
};
