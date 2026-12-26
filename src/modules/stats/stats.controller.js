// src/modules/stats/stats.controller.js

const statsService = require('./stats.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');

// GET /api/v1/stats/teacher
const getTeacherStats = asyncHandler(async (req, res) => {
  const stats = await statsService.getTeacherStats(req.user.id);

  res.status(200).json(new ApiResponse(200, 'Umumiy statistika', { stats }));
});

// GET /api/v1/stats/teacher/quizzes?days=30
const getTeacherQuizTrends = asyncHandler(async (req, res) => {
  const days = Number(req.query.days) || 30;
  const trends = await statsService.getTeacherQuizTrends(req.user.id, days);

  res.status(200).json(new ApiResponse(200, "Testlar natijasi davr bo'yicha", { trends }));
});

// GET /api/v1/stats/top-teachers
const getTopTeachers = asyncHandler(async (req, res) => {
  const { page, limit } = req.query;

  const { teachers, me, meta } = await statsService.getTopTeachers(
    { page, limit },
    req.user.id,
    req.user.role
  );

  res.status(200).json(new ApiResponse(200, "Eng faol o'qituvchilar", { teachers, me, meta }));
});

// GET /api/v1/stats/admin
const getAdminStats = asyncHandler(async (req, res) => {
  const stats = await statsService.getAdminStats();

  res.status(200).json(new ApiResponse(200, 'Admin dashboard statistikasi', { stats }));
});

// GET /api/v1/stats/payments-monthly?months=12
const getMonthlyPayments = asyncHandler(async (req, res) => {
  const months = await statsService.getMonthlyPayments({ months: req.query.months });

  res.status(200).json(new ApiResponse(200, "Oylik to'lovlar statistikasi", { months }));
});

// GET /api/v1/stats/payments-daily?days=30
const getDailyPayments = asyncHandler(async (req, res) => {
  const days = await statsService.getDailyPayments({ days: req.query.days });

  res.status(200).json(new ApiResponse(200, "Kunlik to'lovlar statistikasi", { days }));
});

// GET /api/v1/stats/student
const getStudentStats = asyncHandler(async (req, res) => {
  const stats = await statsService.getStudentStats(req.user.id);

  res.status(200).json(new ApiResponse(200, "O'quvchi dashboard statistikasi", { stats }));
});

module.exports = {
  getTeacherStats,
  getTopTeachers,
  getAdminStats,
  getMonthlyPayments,
  getDailyPayments,
  getTeacherQuizTrends,
  getStudentStats,
};
