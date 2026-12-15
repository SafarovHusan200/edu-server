// src/modules/parents/parent.controller.js

const parentService = require('./parent.service');
const asyncHandler = require('../../utils/asyncHandler');
const ApiResponse = require('../../utils/ApiResponse');

// ── O'quvchi ──
const getMyCode = asyncHandler(async (req, res) => {
  const code = await parentService.getMyCode(req.user._id);
  res.status(200).json(new ApiResponse(200, 'Ota-ona kodi', { code }));
});

const regenerateMyCode = asyncHandler(async (req, res) => {
  const code = await parentService.regenerateMyCode(req.user._id);
  res.status(201).json(new ApiResponse(201, 'Yangi ota-ona kodi yaratildi', { code }));
});

const getMyParents = asyncHandler(async (req, res) => {
  const parents = await parentService.getMyParents(req.user._id);
  res.status(200).json(new ApiResponse(200, 'Ulangan ota-onalar', { parents }));
});

// ── Ota-ona ──
const linkByCode = asyncHandler(async (req, res) => {
  const result = await parentService.linkByCode(req.user, req.body.code);
  res.status(201).json(new ApiResponse(201, 'Farzand ulandi', result));
});

const getChildren = asyncHandler(async (req, res) => {
  const children = await parentService.getChildren(req.user._id);
  res.status(200).json(new ApiResponse(200, 'Farzandlar', { children }));
});

const getChildSummary = asyncHandler(async (req, res) => {
  const summary = await parentService.getChildSummary(req.user._id, req.params.studentId);
  res.status(200).json(new ApiResponse(200, 'Farzand hisoboti', summary));
});

const getChildAttempts = asyncHandler(async (req, res) => {
  const result = await parentService.getChildAttempts(req.user._id, req.params.studentId, req.query);
  res.status(200).json(new ApiResponse(200, 'Test natijalari', result));
});

const getChildDiamonds = asyncHandler(async (req, res) => {
  const result = await parentService.getChildDiamonds(req.user._id, req.params.studentId, req.query);
  res.status(200).json(new ApiResponse(200, 'Olmoslar tarixi', result));
});

const getChildRewards = asyncHandler(async (req, res) => {
  const result = await parentService.getChildRewards(req.user._id, req.params.studentId, req.query);
  res.status(200).json(new ApiResponse(200, "Sovg'alar", result));
});

const getChildCourses = asyncHandler(async (req, res) => {
  const result = await parentService.getChildCourses(req.user._id, req.params.studentId, req.query);
  res.status(200).json(new ApiResponse(200, 'Kurslar', result));
});

const getChildCertificates = asyncHandler(async (req, res) => {
  const result = await parentService.getChildCertificates(req.user._id, req.params.studentId, req.query);
  res.status(200).json(new ApiResponse(200, 'Sertifikatlar', result));
});

const unlinkChild = asyncHandler(async (req, res) => {
  await parentService.unlinkChild(req.user._id, req.params.studentId);
  res.status(200).json(new ApiResponse(200, 'Farzand uzildi'));
});

// ── Admin ──
const listLinks = asyncHandler(async (req, res) => {
  const links = await parentService.listLinks(req.query);
  res.status(200).json(new ApiResponse(200, "Bog'lanishlar", { links }));
});

const adminLink = asyncHandler(async (req, res) => {
  const link = await parentService.adminLink(req.body, req.user);
  res.status(201).json(new ApiResponse(201, "Ota-ona o'quvchiga ulandi", { link }));
});

const adminUnlink = asyncHandler(async (req, res) => {
  await parentService.adminUnlink(req.params.id);
  res.status(200).json(new ApiResponse(200, "Bog'lanish o'chirildi"));
});

module.exports = {
  getMyCode,
  regenerateMyCode,
  getMyParents,
  linkByCode,
  getChildren,
  getChildSummary,
  getChildAttempts,
  getChildDiamonds,
  getChildRewards,
  getChildCourses,
  getChildCertificates,
  unlinkChild,
  listLinks,
  adminLink,
  adminUnlink,
};
