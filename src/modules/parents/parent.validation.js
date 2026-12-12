// src/modules/parents/parent.validation.js

const { body, query, param } = require('express-validator');
const { CODE_LENGTH } = require('./parentLinkCode.model');

const PHONE = /^\+?[0-9]{9,15}$/;

const linkByCodeValidation = [
  body('code')
    .isString()
    .withMessage('Kod kiritilishi shart')
    .bail()
    .trim()
    .toUpperCase()
    .isLength({ min: CODE_LENGTH, max: CODE_LENGTH })
    .withMessage(`Kod ${CODE_LENGTH} ta belgidan iborat bo'lishi kerak`),
];

const studentIdValidation = [param('studentId').isMongoId().withMessage("studentId noto'g'ri")];

const childAttemptsValidation = [
  ...studentIdValidation,
  query('page').optional().isInt({ min: 1 }).withMessage("page noto'g'ri"),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage("limit 1-100 oralig'ida bo'lishi kerak"),
];

const listLinksValidation = [
  query('parent').optional().isMongoId().withMessage("parent noto'g'ri"),
  query('student').optional().isMongoId().withMessage("student noto'g'ri"),
];

const adminLinkValidation = [
  body('parentId').optional().isMongoId().withMessage("parentId noto'g'ri"),
  body('parentPhone').optional().trim().matches(PHONE).withMessage("Ota-ona telefon raqami formati noto'g'ri"),
  body('studentId').optional().isMongoId().withMessage("studentId noto'g'ri"),
  body('studentPhone').optional().trim().matches(PHONE).withMessage("O'quvchi telefon raqami formati noto'g'ri"),
  body('parentId')
    .if((value, { req }) => !req.body.parentPhone)
    .notEmpty()
    .withMessage('parentId yoki parentPhone kiritilishi shart'),
  body('studentId')
    .if((value, { req }) => !req.body.studentPhone)
    .notEmpty()
    .withMessage('studentId yoki studentPhone kiritilishi shart'),
];

const linkIdValidation = [param('id').isMongoId().withMessage("id noto'g'ri")];

module.exports = {
  linkByCodeValidation,
  studentIdValidation,
  childAttemptsValidation,
  listLinksValidation,
  adminLinkValidation,
  linkIdValidation,
};
