// src/modules/board-shares/boardShare.validation.js

const { body, query, param } = require('express-validator');
const { KINDS } = require('./boardShare.model');

const STATUSES = ['pending', 'accepted', 'rejected'];

const shareValidation = [
  body('kind').isIn(KINDS).withMessage(`kind quyidagilardan biri bo'lishi kerak: ${KINDS.join(', ')}`),
  body('itemId').isMongoId().withMessage("itemId noto'g'ri"),
  body('toTeacherPhone')
    .trim()
    .notEmpty()
    .withMessage("Qabul qiluvchi o'qituvchining telefon raqami kiritilishi shart")
    .bail()
    .matches(/^\+?[0-9]{9,15}$/)
    .withMessage("Telefon raqam formati noto'g'ri"),
];

const listValidation = [
  query('status').optional().isIn(STATUSES).withMessage("status noto'g'ri"),
  query('kind').optional().isIn(KINDS).withMessage("kind noto'g'ri"),
];

const idValidation = [param('id').isMongoId().withMessage("id noto'g'ri")];

module.exports = { shareValidation, listValidation, idValidation };
