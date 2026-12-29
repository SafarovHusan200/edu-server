// src/modules/users/user.controller.js

const userService = require('./user.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');
const ApiError = require('../../utils/ApiError');
const { toPublicPath } = require('../../middleware/upload');

// PATCH /api/v1/users/me
const updateMe = asyncHandler(async (req, res) => {
  // grade ataylab olinmaydi — o'z sinfini o'zgartirish mumkin emas (body'da kelsa e'tiborsiz)
  const { name } = req.body;

  const user = await userService.updateMe(req.user.id, { name });

  res.status(200).json(new ApiResponse(200, 'Profil yangilandi', { user }));
});

// PATCH /api/v1/users/me/password
const changePassword = asyncHandler(async (req, res) => {
  const { oldPassword, newPassword } = req.body;

  const { token } = await userService.changePassword(req.user.id, { oldPassword, newPassword });

  res
    .status(200)
    .json(new ApiResponse(200, "Parol muvaffaqiyatli o'zgartirildi. Boshqa qurilmalardagi sessiyalar tugatildi", { token }));
});

// POST /api/v1/users/me/avatar
const uploadAvatar = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, 'Rasm fayli yuborilishi shart');

  const user = await userService.setAvatar(req.user.id, toPublicPath(req.file.path));

  res.status(200).json(new ApiResponse(200, 'Avatar yuklandi', { user }));
});

// DELETE /api/v1/users/me/avatar
const deleteMyAvatar = asyncHandler(async (req, res) => {
  const user = await userService.deleteMyAvatar(req.user.id);

  res.status(200).json(new ApiResponse(200, "Avatar o'chirildi", { user }));
});

// POST /api/v1/users/:id/avatar — superadmin
const setUserAvatar = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, 'Rasm fayli yuborilishi shart');

  const user = await userService.setUserAvatar(req.params.id, toPublicPath(req.file.path));

  res.status(200).json(new ApiResponse(200, 'Avatar yangilandi', { user }));
});

// DELETE /api/v1/users/:id/avatar — superadmin
const deleteUserAvatar = asyncHandler(async (req, res) => {
  const user = await userService.deleteUserAvatar(req.params.id, req.user.id);

  res.status(200).json(new ApiResponse(200, "Avatar o'chirildi", { user }));
});

// POST /api/v1/users — superadmin
const createUser = asyncHandler(async (req, res) => {
  const { name, phone, password, role, tarif, grade } = req.body;

  const user = await userService.createUser({ name, phone, password, role, tarif, grade }, req.user.id);

  res.status(201).json(new ApiResponse(201, 'Foydalanuvchi yaratildi', { user }));
});

// GET /api/v1/users — admin
const getUsers = asyncHandler(async (req, res) => {
  const { page, limit, role, tarif, search, isVerified, isBlocked, grade, gradeLetter } =
    req.query;

  const { users, meta } = await userService.getUsers({
    page,
    limit,
    role,
    tarif,
    search,
    isVerified,
    isBlocked,
    grade,
    gradeLetter,
  });

  res.status(200).json(new ApiResponse(200, "Foydalanuvchilar ro'yxati", { users, meta }));
});

// GET /api/v1/users/:id — admin
const getUserById = asyncHandler(async (req, res) => {
  const user = await userService.getUserById(req.params.id);

  res.status(200).json(new ApiResponse(200, "Foydalanuvchi ma'lumotlari", { user }));
});

// PATCH /api/v1/users/:id/verify — admin, superadmin
const verifyUser = asyncHandler(async (req, res) => {
  const user = await userService.verifyUser(req.params.id, req.user.id);

  res.status(200).json(new ApiResponse(200, 'Foydalanuvchi tasdiqlandi', { user }));
});

// PATCH /api/v1/users/:id/reset-password — superadmin
const resetPassword = asyncHandler(async (req, res) => {
  const { newPassword } = req.body;

  const user = await userService.resetPassword(req.params.id, newPassword, req.user.id);

  res.status(200).json(new ApiResponse(200, 'Parol muvaffaqiyatli tiklandi', { user }));
});

// PATCH /api/v1/users/:id/block — admin
const setBlocked = asyncHandler(async (req, res) => {
  const { isBlocked } = req.body;

  const user = await userService.setBlocked(req.params.id, Boolean(isBlocked), req.user.id);

  res
    .status(200)
    .json(new ApiResponse(200, isBlocked ? 'Foydalanuvchi bloklandi' : 'Blok olib tashlandi', { user }));
});

// PATCH /api/v1/users/:id/sub-role — admin, superadmin
const setSubRole = asyncHandler(async (req, res) => {
  const user = await userService.setSubRole(req.params.id, req.body.subRole, req.user.id);

  res.status(200).json(new ApiResponse(200, 'Sub-rol yangilandi', { user }));
});

// PATCH /api/v1/users/:id — superadmin
const updateUser = asyncHandler(async (req, res) => {
  const { name, phone, role, tarif, grade } = req.body;

  const user = await userService.updateUser(
    req.params.id,
    { name, phone, role, tarif, grade },
    req.user.id
  );

  res.status(200).json(new ApiResponse(200, 'Foydalanuvchi yangilandi', { user }));
});

// DELETE /api/v1/users/:id — superadmin
const deleteUser = asyncHandler(async (req, res) => {
  await userService.deleteUser(req.params.id, req.user.id);

  res.status(200).json(new ApiResponse(200, "Foydalanuvchi o'chirildi"));
});

// POST /api/v1/users/me/telegram/link
const linkTelegram = asyncHandler(async (req, res) => {
  const { token, deepLink, expiresAt } = await userService.createTelegramLinkToken(req.user.id);

  res
    .status(200)
    .json(new ApiResponse(200, "Telegramni ulash uchun havola tayyor", { token, deepLink, expiresAt }));
});

// DELETE /api/v1/users/me/telegram
const unlinkTelegram = asyncHandler(async (req, res) => {
  const user = await userService.unlinkTelegram(req.user.id);

  res.status(200).json(new ApiResponse(200, 'Telegram uzildi', { user }));
});

// GET /api/v1/users/leaderboard
const getLeaderboard = asyncHandler(async (req, res) => {
  const { page, limit, grade, gradeLetter } = req.query;

  const { leaderboard, me, classes, meta } = await userService.getLeaderboard(
    { page, limit, grade, gradeLetter },
    req.user.id,
    req.user.role
  );

  res.status(200).json(new ApiResponse(200, 'Reyting', { leaderboard, me, classes, meta }));
});

// GET /api/v1/users/teachers — testni ulashish uchun o'qituvchi tanlash (select/qidiruv)
const searchTeachers = asyncHandler(async (req, res) => {
  const { search } = req.query;

  const teachers = await userService.searchTeachers(req.user.id, search);

  res.status(200).json(new ApiResponse(200, "O'qituvchilar ro'yxati", { teachers }));
});

// GET /api/v1/users/class-roster — teacher, admin, superadmin
const getClassRoster = asyncHandler(async (req, res) => {
  const { grade, gradeLetter } = req.query;

  const students = await userService.getClassRoster(grade, gradeLetter);

  res.status(200).json(new ApiResponse(200, "Sinf o'quvchilari", { students }));
});

module.exports = {
  updateMe,
  changePassword,
  uploadAvatar,
  deleteMyAvatar,
  setUserAvatar,
  deleteUserAvatar,
  createUser,
  verifyUser,
  resetPassword,
  getUsers,
  getUserById,
  setBlocked,
  setSubRole,
  updateUser,
  deleteUser,
  linkTelegram,
  unlinkTelegram,
  getLeaderboard,
  searchTeachers,
  getClassRoster,
};
