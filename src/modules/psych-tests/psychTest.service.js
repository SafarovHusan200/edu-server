// src/modules/psych-tests/psychTest.service.js

const PsychTest = require('./psychTest.model');
const PsychTestQuestion = require('./psychTestQuestion.model');
const PsychTestResult = require('./psychTestResult.model');
const scorePsychTest = require('./scorePsychTest');
const { getAccess, assertAccess, assertSchedule, SUBMIT_GRACE_MS } = require('./psychTestSchedule');
const { parseQuestionsXlsx } = require('./psychTestImport');
const ApiError = require('../../utils/ApiError');
const pick = require('../../utils/pick');
const User = require('../users/user.model');
const { withTransaction } = require('../../utils/transaction');
const { getPagination, buildMeta } = require('../../utils/paginate');
const { escapeRegex } = require('../../utils/escapeRegex');

const SCHEDULE_FIELDS = ['targetGrades', 'availableFrom', 'availableUntil'];
const TEST_FIELDS = ['title', 'description', 'types', 'isActive', ...SCHEDULE_FIELDS];

const isAdmin = (user) => user.role === 'admin' || user.role === 'superadmin';
const isManager = (user) =>
  isAdmin(user) || (user.role === 'teacher' && user.subRole === 'psychologist');

const findTest = async (testId) => {
  const test = await PsychTest.findById(testId);
  if (!test) throw new ApiError(404, 'Test topilmadi');
  return test;
};

// Har bir o'quvchining natijasi — shaxsiy ma'lumot: uni testni yaratgan psixolog va adminlargina
// ko'radi. Umumiy statistika esa barcha boshqaruvchilarga ochiq. test null — o'chirilgan test
const canViewResults = (test, user) =>
  isAdmin(user) || (isManager(user) && Boolean(test) && String(test.createdBy) === String(user._id));

// Psixolog faqat o'zi yaratgan testni (va uning savollarini) o'zgartiradi, admin — hammasini
const findEditableTest = async (testId, user) => {
  const test = await findTest(testId);
  if (!isAdmin(user) && String(test.createdBy) !== String(user._id)) {
    throw new ApiError(403, "Faqat o'zingiz yaratgan testni o'zgartira olasiz");
  }
  return test;
};

// Bir vaqtda kelgan ikki so'rov tekshiruvdan birga o'tib ketsa, unique indeks ushlaydi
const rethrowDuplicate = (error) => {
  if (error.code === 11000) throw new ApiError(400, 'Bu tartib raqamli savol allaqachon bor');
  throw error;
};

// { testId: savollar soni }
const countQuestions = async (testIds) => {
  const rows = await PsychTestQuestion.aggregate([
    { $match: { test: { $in: testIds } } },
    { $group: { _id: '$test', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.count]));
};

// ─────────────── Boshqaruv ───────────────

const createTest = async (user, data) => {
  const test = new PsychTest({ ...pick(data, TEST_FIELDS), createdBy: user._id });
  assertSchedule(test);
  return test.save();
};

const getManageTests = async () => {
  const tests = await PsychTest.find().populate('createdBy', 'name role').sort({ createdAt: -1 }).lean();
  const ids = tests.map((t) => t._id);
  const [questionCounts, resultRows] = await Promise.all([
    countQuestions(ids),
    PsychTestResult.aggregate([
      { $match: { test: { $in: ids }, 'grade.number': { $ne: null } } },
      { $group: { _id: { test: '$test', student: '$student' } } },
      { $group: { _id: '$_id.test', count: { $sum: 1 } } },
    ]),
  ]);
  const participants = new Map(resultRows.map((r) => [String(r._id), r.count]));

  return tests.map((t) => ({
    ...t,
    questionCount: questionCounts.get(String(t._id)) ?? 0,
    participants: participants.get(String(t._id)) ?? 0,
  }));
};

// Bitta test barcha savollari bilan, typeCode ham bor — faqat boshqaruvchilarga
const getManageTest = async (testId) => {
  const test = await findTest(testId);
  await test.populate('createdBy', 'name role');
  const questions = await PsychTestQuestion.find({ test: testId }).sort({ order: 1 });
  return { test, questions };
};

const updateTest = async (testId, user, data) => {
  const test = await findEditableTest(testId, user);

  if (data.types) {
    const kept = new Set(data.types.map((t) => t.code));
    const [inA, inB] = await Promise.all([
      PsychTestQuestion.distinct('optionA.typeCode', { test: testId }),
      PsychTestQuestion.distinct('optionB.typeCode', { test: testId }),
    ]);
    const lost = [...new Set([...inA, ...inB])].filter((code) => !kept.has(code));
    if (lost.length) {
      throw new ApiError(
        400,
        `Savollarda ishlatilgan tipni o'chirib yoki kodini o'zgartirib bo'lmaydi: ${lost.join(', ')}`
      );
    }
  }

  Object.assign(test, pick(data, TEST_FIELDS));
  assertSchedule(test);
  await test.save();
  return test;
};

// Natijalar o'chirilmaydi: ular snapshot, o'quvchi o'z natijasini keyin ham ko'ra oladi
const deleteTest = async (testId, user) => {
  const test = await findEditableTest(testId, user);
  await withTransaction(async (session) => {
    await PsychTestQuestion.deleteMany({ test: test._id }, { session });
    await PsychTest.deleteOne({ _id: test._id }, { session });
  });
};

const assertQuestion = async (test, { order, optionA, optionB }, exceptId = null) => {
  const codes = test.types.map((t) => t.code);
  if (!codes.length) throw new ApiError(400, "Avval testga tip qo'shing yoki savollarni Excel'dan yuklang");
  for (const { typeCode } of [optionA, optionB]) {
    if (!codes.includes(typeCode)) {
      throw new ApiError(400, `"${typeCode}" tipi testda yo'q. Mavjudlari: ${codes.join(', ')}`);
    }
  }
  const taken = await PsychTestQuestion.exists({ test: test._id, order, _id: { $ne: exceptId } });
  if (taken) throw new ApiError(400, `${order}-tartib raqamli savol allaqachon bor`);
};

const questionFields = ({ order, optionA, optionB }) => ({
  order,
  optionA: pick(optionA, ['label', 'typeCode']),
  optionB: pick(optionB, ['label', 'typeCode']),
});

const addQuestion = async (testId, user, data) => {
  const test = await findEditableTest(testId, user);
  await assertQuestion(test, data);
  return PsychTestQuestion.create({ ...questionFields(data), test: test._id }).catch(rethrowDuplicate);
};

const findQuestion = async (test, questionId) => {
  const question = await PsychTestQuestion.findOne({ _id: questionId, test: test._id });
  if (!question) throw new ApiError(404, 'Savol topilmadi');
  return question;
};

const updateQuestion = async (testId, questionId, user, data) => {
  const test = await findEditableTest(testId, user);
  const question = await findQuestion(test, questionId);
  await assertQuestion(test, data, question._id);
  question.set(questionFields(data));
  await question.save().catch(rethrowDuplicate);
  return question;
};

const deleteQuestion = async (testId, questionId, user) => {
  const test = await findEditableTest(testId, user);
  const question = await findQuestion(test, questionId);
  await question.deleteOne();
};

// Hammasi yoki hech narsa: bitta qatorda xato bo'lsa ham bazaga yozilmaydi
const importQuestions = async (testId, user, buffer) => {
  const test = await findEditableTest(testId, user);
  const { rows, codes, errors } = parseQuestionsXlsx(buffer, test.types.map((t) => t.code));
  if (errors.length) return { added: 0, errors };

  const taken = await PsychTestQuestion.find({
    test: test._id,
    order: { $in: rows.map((r) => r.order) },
  }).distinct('order');
  if (taken.length) {
    const orders = taken.sort((a, b) => a - b).join(', ');
    return {
      added: 0,
      errors: [{ field: 'order', message: `Bu tartib raqamli savollar testda allaqachon bor: ${orders}` }],
    };
  }

  await withTransaction(async (session) => {
    // Tipsiz test: tiplar fayldagi kodlardan yaraladi, nomini boshqaruvchi keyin yozadi
    if (!test.types.length) {
      const { matchedCount } = await PsychTest.updateOne(
        { _id: test._id, 'types.0': { $exists: false } },
        { $set: { types: codes.map((code) => ({ code, name: code })) } },
        { session }
      );
      if (!matchedCount) throw new ApiError(409, "Test hozirgina o'zgartirildi. Faylni qayta yuklang");
    }
    await PsychTestQuestion.insertMany(
      rows.map((row) => ({ ...row, test: test._id })),
      { session }
    );
  }).catch(rethrowDuplicate);
  return { added: rows.length, errors: [] };
};

const resultsMatch = (test, { grade, gradeLetter }) => ({
  test: test._id,
  'grade.number': grade ? Number(grade) : { $ne: null },
  ...(gradeLetter && { 'grade.letter': gradeLetter }),
});

// Har bir o'quvchining faqat OXIRGI natijasi olinadi — qayta topshirgan ikki marta sanalmaydi
const getStats = async (testId, user, filters) => {
  const test = await findTest(testId);
  const match = resultsMatch(test, filters);

  const results = await PsychTestResult.aggregate([
    { $match: match },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: '$student', scores: { $first: '$scores' }, top: { $first: '$topTypeCode' } } },
  ]);

  const names = new Map(test.types.map((t) => [t.code, t.name]));
  const codes = new Set(names.keys());
  results.forEach((r) => Object.keys(r.scores).forEach((code) => codes.add(code)));

  const types = [...codes].map((code) => {
    // Tip testga keyin qo'shilgan bo'lsa, eski natijalarda u yo'q — o'rtachaga kirmaydi
    const scored = results.filter((r) => code in r.scores);
    const sum = scored.reduce((acc, r) => acc + r.scores[code], 0);
    return {
      code,
      name: names.get(code) ?? code,
      topCount: results.filter((r) => r.top === code).length,
      avgScore: scored.length ? Math.round((sum / scored.length) * 10) / 10 : 0,
    };
  });

  return {
    test: { _id: test._id, title: test.title },
    participants: results.length,
    types,
    canViewResults: canViewResults(test, user),
  };
};

// O'quvchilar ro'yxati oxirgi natijasi bilan. Filtrlar getStats bilan bir xil ishlaydi
const getTestResults = async (testId, user, { search, ...query }) => {
  const test = await findTest(testId);
  if (!canViewResults(test, user)) {
    throw new ApiError(403, "O'quvchilar natijasini faqat testni yaratgan psixolog va admin ko'radi");
  }
  const { page, limit, skip } = getPagination(query);

  const [{ results, count }] = await PsychTestResult.aggregate([
    { $match: resultsMatch(test, query) },
    { $project: { student: 1, grade: 1, createdAt: 1, 'ranked.code': 1, 'ranked.name': 1, 'ranked.score': 1 } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: '$student', last: { $first: '$$ROOT' } } },
    { $lookup: { from: User.collection.name, localField: '_id', foreignField: '_id', as: 'user' } },
    // Hisobi o'chirilgan o'quvchida user bo'lmaydi
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
    {
      $project: {
        _id: '$last._id',
        student: { $cond: ['$user', { _id: '$user._id', name: '$user.name' }, null] },
        grade: '$last.grade',
        ranked: '$last.ranked',
        createdAt: '$last.createdAt',
      },
    },
    ...(search ? [{ $match: { 'student.name': { $regex: escapeRegex(search), $options: 'i' } } }] : []),
    { $sort: { 'grade.number': 1, 'grade.letter': 1, 'student.name': 1, _id: 1 } },
    { $facet: { results: [{ $skip: skip }, { $limit: limit }], count: [{ $count: 'total' }] } },
  ]);
  return { results, meta: buildMeta(count[0]?.total ?? 0, page, limit) };
};

// ─────────────── O'quvchi ───────────────

const getActiveTests = async (user) => {
  const tests = await PsychTest.find({ isActive: true })
    .select(['title', 'description', 'createdAt', ...SCHEDULE_FIELDS])
    .sort({ createdAt: -1 })
    .lean();
  const ids = tests.map((t) => t._id);
  const [counts, lastResults] = await Promise.all([
    countQuestions(ids),
    PsychTestResult.aggregate([
      { $match: { student: user._id, test: { $in: ids } } },
      { $sort: { createdAt: -1, _id: -1 } },
      { $group: { _id: '$test', resultId: { $first: '$_id' }, createdAt: { $first: '$createdAt' } } },
    ]),
  ]);
  const lastByTest = new Map(
    lastResults.map((r) => [String(r._id), { _id: r.resultId, createdAt: r.createdAt }])
  );

  return tests
    .map(({ targetGrades, ...t }) => {
      const { allowed, ...access } = getAccess({ ...t, targetGrades }, user);
      return {
        allowed,
        test: {
          ...t,
          ...access,
          questionCount: counts.get(String(t._id)) ?? 0,
          lastResult: lastByTest.get(String(t._id)) ?? null,
        },
      };
    })
    // Sinfi o'zgargan o'quvchi avval topshirgan testining natijasini yo'qotmasin
    .filter(({ allowed, test }) => test.questionCount > 0 && (allowed || test.lastResult))
    .map(({ test }) => test);
};

const findActiveTest = async (testId) => {
  const test = await PsychTest.findOne({ _id: testId, isActive: true });
  if (!test) throw new ApiError(404, 'Test topilmadi');
  return test;
};

// typeCode va tiplar javobga kirmaydi — o'quvchi qaysi javob nimaga ball berishini bilmasin
const getTestForStudent = async (testId, user) => {
  const test = await findActiveTest(testId);
  assertAccess(test, user);
  const questions = await PsychTestQuestion.find({ test: test._id })
    .select('order optionA.label optionB.label')
    .sort({ order: 1 })
    .lean();
  return {
    test: { _id: test._id, title: test.title, description: test.description },
    questions,
  };
};

const submitTest = async (testId, user, answers) => {
  const test = await findActiveTest(testId);
  assertAccess(test, user, { graceMs: SUBMIT_GRACE_MS });
  const { scores, topTypeCode, ranked } = await scorePsychTest(test._id, answers);

  return PsychTestResult.create({
    test: test._id,
    student: user._id,
    testTitle: test.title,
    grade:
      user.role === 'student'
        ? { number: user.grade?.number ?? null, letter: user.grade?.letter ?? null }
        : undefined,
    answers: answers.map(({ question, choice }) => ({ question, choice })),
    scores,
    topTypeCode,
    ranked,
  });
};

const getResult = async (testId, resultId, user) => {
  const result = await PsychTestResult.findOne({ _id: resultId, test: testId }).populate('student', 'name');
  if (!result) throw new ApiError(404, 'Natija topilmadi');
  // O'quvchi hisobi o'chirilgan bo'lsa populate null beradi
  const isOwn = String(result.student?._id) === String(user._id);
  if (!isOwn && !canViewResults(await PsychTest.findById(testId), user)) {
    throw new ApiError(403, 'Bu natijani ko\'rishga ruxsat yo\'q');
  }
  return result;
};

module.exports = {
  createTest,
  getManageTests,
  getManageTest,
  updateTest,
  deleteTest,
  addQuestion,
  updateQuestion,
  deleteQuestion,
  importQuestions,
  getStats,
  getTestResults,
  getActiveTests,
  getTestForStudent,
  submitTest,
  getResult,
};
