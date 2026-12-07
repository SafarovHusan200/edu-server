// src/modules/zakovat/zakovat.controller.js

const zakovatService = require('./zakovat.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');

// POST /api/v1/zakovat
const createSet = asyncHandler(async (req, res) => {
  const set = await zakovatService.createSet(req.user, req.body);
  res.status(201).json(new ApiResponse(201, "Savollar to'plami yaratildi", { set }));
});

// GET /api/v1/zakovat
const getSets = asyncHandler(async (req, res) => {
  const { page, limit, search, grade, all } = req.query;
  const { sets, meta } = await zakovatService.getSets(req.user, { page, limit, search, grade, all });
  res.status(200).json(new ApiResponse(200, "Zakovat to'plamlari", { sets, meta }));
});

// GET /api/v1/zakovat/:id
const getSetById = asyncHandler(async (req, res) => {
  const set = await zakovatService.getSetById(req.params.id, req.user);
  res.status(200).json(new ApiResponse(200, "Savollar to'plami", { set }));
});

// PATCH /api/v1/zakovat/:id
const updateSet = asyncHandler(async (req, res) => {
  const set = await zakovatService.updateSet(req.params.id, req.user, req.body);
  res.status(200).json(new ApiResponse(200, "To'plam yangilandi", { set }));
});

// DELETE /api/v1/zakovat/:id
const deleteSet = asyncHandler(async (req, res) => {
  await zakovatService.deleteSet(req.params.id, req.user);
  res.status(200).json(new ApiResponse(200, "To'plam o'chirildi"));
});

// POST /api/v1/zakovat/:id/duplicate
const duplicateSet = asyncHandler(async (req, res) => {
  const set = await zakovatService.duplicateSet(req.params.id, req.user);
  res.status(201).json(new ApiResponse(201, "To'plam nusxalandi", { set }));
});

module.exports = { createSet, getSets, getSetById, updateSet, deleteSet, duplicateSet };
