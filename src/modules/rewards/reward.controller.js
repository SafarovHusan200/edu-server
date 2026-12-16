// src/modules/rewards/reward.controller.js

const rewardService = require('./reward.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');
const ApiError = require('../../utils/ApiError');
const { toPublicPath } = require('../../middleware/upload');

// POST /api/v1/rewards
const createReward = asyncHandler(async (req, res) => {
  const { title, description, cost, stock, premiumOnly } = req.body;

  const reward = await rewardService.createReward({ title, description, cost, stock, premiumOnly });

  res.status(201).json(new ApiResponse(201, "Sovg'a yaratildi", { reward }));
});

// PATCH /api/v1/rewards/reorder
const reorderRewards = asyncHandler(async (req, res) => {
  await rewardService.reorderRewards(req.body.rewardIds);

  res.status(200).json(new ApiResponse(200, 'Tartib saqlandi'));
});

// GET /api/v1/rewards
const getRewards = asyncHandler(async (req, res) => {
  const { page, limit, search } = req.query;
  // Faolsiz sovg'alarni faqat admin/superadmin ko'ra oladi (admin katalogi uchun)
  const isStaff = ['admin', 'superadmin'].includes(req.user?.role);
  const includeInactive = isStaff && req.query.includeInactive === 'true';
  // Staff uchun holat filtri: ?isActive=true | false (berilmasa — barchasi)
  let isActive;
  if (includeInactive && (req.query.isActive === 'true' || req.query.isActive === 'false')) {
    isActive = req.query.isActive === 'true';
  }

  const { rewards, meta } = await rewardService.getRewards({
    page,
    limit,
    includeInactive,
    isActive,
    search,
  });

  res.status(200).json(new ApiResponse(200, "Sovg'alar ro'yxati", { rewards, meta }));
});

// GET /api/v1/rewards/:id
const getRewardById = asyncHandler(async (req, res) => {
  const reward = await rewardService.getRewardById(req.params.id);

  res.status(200).json(new ApiResponse(200, "Sovg'a ma'lumotlari", { reward }));
});

// PATCH /api/v1/rewards/:id
const updateReward = asyncHandler(async (req, res) => {
  const reward = await rewardService.updateReward(req.params.id, req.body);

  res.status(200).json(new ApiResponse(200, "Sovg'a yangilandi", { reward }));
});

// DELETE /api/v1/rewards/:id
const deleteReward = asyncHandler(async (req, res) => {
  await rewardService.deleteReward(req.params.id);

  res.status(200).json(new ApiResponse(200, "Sovg'a o'chirildi"));
});

// POST /api/v1/rewards/:id/image
const uploadImage = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, 'Rasm fayli yuborilishi shart');

  const reward = await rewardService.setImage(req.params.id, toPublicPath(req.file.path));

  res.status(200).json(new ApiResponse(200, 'Rasm yuklandi', { reward }));
});

// POST /api/v1/rewards/:id/redeem
const redeemReward = asyncHandler(async (req, res) => {
  const redemption = await rewardService.redeemReward(req.user.id, req.params.id);

  res.status(201).json(new ApiResponse(201, "Sovg'a so'rovi yuborildi", { redemption }));
});

// GET /api/v1/rewards/redemptions/my
const getMyRedemptions = asyncHandler(async (req, res) => {
  const { page, limit } = req.query;

  const { redemptions, meta } = await rewardService.getMyRedemptions(req.user.id, { page, limit });

  res.status(200).json(new ApiResponse(200, 'Sizning so\'rovlaringiz', { redemptions, meta }));
});

// GET /api/v1/rewards/redemptions — admin
const getAllRedemptions = asyncHandler(async (req, res) => {
  const { page, limit, status, search, userId } = req.query;

  const { redemptions, meta } = await rewardService.getAllRedemptions({
    page,
    limit,
    status,
    search,
    userId,
  });

  res.status(200).json(new ApiResponse(200, "Barcha so'rovlar", { redemptions, meta }));
});

// GET /api/v1/rewards/redemptions/grouped — admin, o'quvchi bo'yicha guruhlangan
const getGroupedRedemptions = asyncHandler(async (req, res) => {
  const { page, limit, status, search } = req.query;
  const { groups, meta } = await rewardService.getGroupedRedemptions({ page, limit, status, search });
  res.status(200).json(new ApiResponse(200, "O'quvchilar bo'yicha so'rovlar", { groups, meta }));
});

// POST /api/v1/rewards/redemptions/bulk — admin, bir nechta so'rovni birdaniga
const bulkUpdateRedemptions = asyncHandler(async (req, res) => {
  const { action, ids, note } = req.body;
  const result = await rewardService.bulkUpdateRedemptions({ action, ids, note, adminId: req.user.id });
  const verb = action === 'approve' ? 'tasdiqlandi' : 'topshirildi deb belgilandi';
  res.status(200).json(new ApiResponse(200, `${result.updated} ta so'rov ${verb}`, result));
});

// GET /api/v1/rewards/redemptions/export — admin, PDF fayl
const exportRedemptions = asyncHandler(async (req, res) => {
  const { status, search } = req.query;
  const pdf = await rewardService.exportRedemptionsPdf({ status, search });
  const date = new Date().toISOString().slice(0, 10);
  const stage = typeof status === 'string' && status ? status.replace(',', '-') : 'all';

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="mukofot-sorovlari-${stage}-${date}.pdf"`);
  res.setHeader('Content-Length', pdf.length);
  res.status(200).end(pdf);
});

// PATCH /api/v1/rewards/redemptions/:id/approve — admin
const approveRedemption = asyncHandler(async (req, res) => {
  const redemption = await rewardService.approveRedemption(req.params.id, req.user.id);

  res.status(200).json(new ApiResponse(200, "So'rov tasdiqlandi", { redemption }));
});

// PATCH /api/v1/rewards/redemptions/:id/reject — admin
const rejectRedemption = asyncHandler(async (req, res) => {
  const { reason } = req.body;

  const redemption = await rewardService.rejectRedemption(req.params.id, req.user.id, reason);

  res.status(200).json(new ApiResponse(200, "So'rov rad etildi", { redemption }));
});

// PATCH /api/v1/rewards/redemptions/:id/deliver — admin
const deliverRedemption = asyncHandler(async (req, res) => {
  const { note } = req.body;

  const redemption = await rewardService.deliverRedemption(req.params.id, req.user.id, note);

  res.status(200).json(new ApiResponse(200, "Sovg'a yetkazildi deb belgilandi", { redemption }));
});

module.exports = {
  createReward,
  reorderRewards,
  getRewards,
  getRewardById,
  updateReward,
  deleteReward,
  uploadImage,
  redeemReward,
  getMyRedemptions,
  getAllRedemptions,
  getGroupedRedemptions,
  bulkUpdateRedemptions,
  exportRedemptions,
  approveRedemption,
  rejectRedemption,
  deliverRedemption,
};
