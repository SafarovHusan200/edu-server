// src/modules/zakovat/zakovat.service.js

const ZakovatSet = require('./zakovat.model');
const ApiError = require('../../utils/ApiError');
const { getPagination, buildMeta } = require('../../utils/paginate');

const STAFF_ROLES = ['admin', 'superadmin'];
const TITLE_MAX = 120;
const COPY_SUFFIX = ' (nusxa)';

const canManage = (set, user) =>
  STAFF_ROLES.includes(user.role) || set.createdBy.toString() === user._id.toString();

const findManageable = async (id, user) => {
  const set = await ZakovatSet.findById(id);
  if (!set) throw new ApiError(404, "Savollar to'plami topilmadi");
  if (!canManage(set, user)) throw new ApiError(403, "Bu to'plam sizga tegishli emas");
  return set;
};

const toSetResponse = (doc) => {
  const set = doc.toObject();
  return {
    _id: set._id,
    title: set.title,
    subject: set.subject,
    grade: set.grade,
    seconds: set.seconds,
    questionCount: set.questions.length,
    questions: set.questions,
    createdBy: set.createdBy,
    createdAt: set.createdAt,
    updatedAt: set.updatedAt,
  };
};

// Body'dan faqat ruxsat etilgan maydonlar; savoldan ham faqat text/answer/comment
const pickFields = ({ title, subject, grade, seconds, questions }) => {
  const fields = {
    title,
    subject,
    grade,
    seconds,
    questions: Array.isArray(questions)
      ? questions.map(({ text, answer, comment }) => ({ text, answer, comment: comment ?? '' }))
      : undefined,
  };
  Object.keys(fields).forEach((k) => fields[k] === undefined && delete fields[k]);
  return fields;
};

const createSet = async (user, body) => {
  const set = await ZakovatSet.create({ ...pickFields(body), createdBy: user._id });
  return toSetResponse(set);
};

const getSets = async (user, { page, limit, search, grade, all }) => {
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });

  // admin/superadmin all=true bilan hammaning to'plamlarini ko'radi
  const filter = STAFF_ROLES.includes(user.role) && all === 'true' ? {} : { createdBy: user._id };

  const term = typeof search === 'string' ? search.trim() : '';
  if (term) {
    filter.title = { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  }

  const gradeNum = Number(grade);
  if (grade !== undefined && grade !== '' && Number.isInteger(gradeNum)) filter.grade = gradeNum;

  const [sets, total] = await Promise.all([
    ZakovatSet.aggregate([
      { $match: filter },
      { $sort: { updatedAt: -1 } },
      { $skip: skip },
      { $limit: pageLimit },
      // Ro'yxatda savollar (javoblar bilan) qaytarilmaydi — faqat soni
      {
        $project: {
          title: 1,
          subject: 1,
          grade: 1,
          seconds: 1,
          updatedAt: 1,
          questionCount: { $size: '$questions' },
        },
      },
    ]),
    ZakovatSet.countDocuments(filter),
  ]);

  return { sets, meta: buildMeta(total, currentPage, pageLimit) };
};

const getSetById = async (id, user) => toSetResponse(await findManageable(id, user));

const updateSet = async (id, user, body) => {
  const set = await findManageable(id, user);
  set.set(pickFields(body));
  await set.save();
  return toSetResponse(set);
};

const deleteSet = async (id, user) => {
  const set = await findManageable(id, user);
  await set.deleteOne();
};

const duplicateSet = async (id, user) => {
  const source = await findManageable(id, user);
  const { title, subject, grade, seconds, questions } = source.toObject();
  const baseTitle = title.slice(0, TITLE_MAX - COPY_SUFFIX.length).trimEnd();

  const copy = await ZakovatSet.create({
    title: `${baseTitle}${COPY_SUFFIX}`,
    subject,
    grade,
    seconds,
    questions: questions.map(({ text, answer, comment }) => ({ text, answer, comment })),
    createdBy: user._id,
  });
  return toSetResponse(copy);
};

module.exports = { createSet, getSets, getSetById, updateSet, deleteSet, duplicateSet };
