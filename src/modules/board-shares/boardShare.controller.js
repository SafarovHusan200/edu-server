// src/modules/board-shares/boardShare.controller.js

const boardShareService = require('./boardShare.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');

// POST /api/v1/board-shares
const share = asyncHandler(async (req, res) => {
  const { kind, itemId, toTeacherPhone } = req.body;
  const created = await boardShareService.share(req.user, { kind, itemId, toTeacherPhone });
  res.status(201).json(new ApiResponse(201, 'Material ulashildi', { share: created }));
});

// GET /api/v1/board-shares/incoming
const getIncoming = asyncHandler(async (req, res) => {
  const { status, kind } = req.query;
  const shares = await boardShareService.getIncoming(req.user._id, { status, kind });
  res.status(200).json(new ApiResponse(200, 'Sizga ulashilgan materiallar', { shares }));
});

// GET /api/v1/board-shares/outgoing
const getOutgoing = asyncHandler(async (req, res) => {
  const { status, kind } = req.query;
  const shares = await boardShareService.getOutgoing(req.user._id, { status, kind });
  res.status(200).json(new ApiResponse(200, 'Siz ulashgan materiallar', { shares }));
});

// PATCH /api/v1/board-shares/:id/accept
const accept = asyncHandler(async (req, res) => {
  const result = await boardShareService.accept(req.params.id, req.user);
  res.status(200).json(new ApiResponse(200, 'Material qabul qilindi, nusxa yaratildi', result));
});

// PATCH /api/v1/board-shares/:id/reject
const reject = asyncHandler(async (req, res) => {
  const rejected = await boardShareService.reject(req.params.id, req.user);
  res.status(200).json(new ApiResponse(200, 'Material rad etildi', { share: rejected }));
});

module.exports = { share, getIncoming, getOutgoing, accept, reject };
