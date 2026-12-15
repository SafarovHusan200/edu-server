// src/modules/parents/parent.service.js

const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../users/user.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const DiamondTransaction = require('../diamond-ledger/diamondTransaction.model');
const RewardRedemption = require('../rewards/redemption.model');
const Enrollment = require('../enrollment/enrollment.model');
const Certificate = require('../certificates/certificate.model');
const { countLessonsByCourse } = require('../../utils/lessonsCount');
const ParentLink = require('./parentLink.model');
const ParentLinkCode = require('./parentLinkCode.model');
const ApiError = require('../../utils/ApiError');
const { getPagination, buildMeta } = require('../../utils/paginate');
const statsService = require('../stats/stats.service');
const notificationService = require('../notifications/notification.service');
const { FRONTEND_URL } = require('../../config/frontendLinks');

const { MAX_PARENTS_PER_STUDENT, MAX_CHILDREN_PER_PARENT } = ParentLink;
const { CODE_TTL_MS, CODE_ALPHABET, CODE_LENGTH, CODE_PATTERN } = ParentLinkCode;

// Telegram bot havolasi: t.me/<bot>?start=p_KOD
const PARENT_START_PREFIX = 'p_';

const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));

const STUDENT_PUBLIC_FIELDS = 'name avatar grade diamonds streakCount lastLogin';
const PARENT_PUBLIC_FIELDS = 'name phone avatar';

// Yakunlangan urinishlar: 'submitted' — ochiq savollar ustoz tekshiruvini kutmoqda,
// 'reviewed' — yakuniy baho, 'expired' — vaqt tugagan (0 ball)
const FINISHED_STATUSES = ['submitted', 'reviewed', 'expired'];
const GRADED_STATUSES = ['reviewed', 'expired'];

const ACTIVITY_DAYS = 14;

const generateCode = () => {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
};

const serializeCode = (doc) => (doc ? { code: doc.code, expiresAt: doc.expiresAt } : null);

// ─────────────────────────────────────────
// O'QUVCHI
// ─────────────────────────────────────────

// GET /parents/my-code — faol kod (bo'lmasa null)
const getMyCode = async (studentId) => {
  const doc = await ParentLinkCode.findOne({ student: studentId, expiresAt: { $gt: new Date() } });
  return serializeCode(doc);
};

// POST /parents/my-code — yangi kod yaratadi (eskisi bekor bo'ladi)
const regenerateMyCode = async (studentId) => {
  // Kod unikal indeksiga to'qnashsa (juda kam ehtimol) — qayta urinamiz
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const doc = await ParentLinkCode.findOneAndUpdate(
        { student: studentId },
        { code: generateCode(), expiresAt: new Date(Date.now() + CODE_TTL_MS) },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
      );
      return serializeCode(doc);
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  throw new ApiError(500, "Kod yaratib bo'lmadi, qayta urinib ko'ring");
};

// GET /parents/my-parents — o'quvchiga ulangan ota-onalar (shaffoflik uchun)
const getMyParents = async (studentId) => {
  const links = await ParentLink.find({ student: studentId })
    .sort({ createdAt: 1 })
    .populate('parent', PARENT_PUBLIC_FIELDS);
  return links
    .filter((l) => l.parent)
    .map((l) => ({ _id: l._id, parent: l.parent, via: l.via, createdAt: l.createdAt }));
};

// ─────────────────────────────────────────
// Bog'lash (kod va admin uchun umumiy)
// ─────────────────────────────────────────
const createLink = async ({ parent, student, via, linkedBy }) => {
  if (parent.role !== 'parent') throw new ApiError(400, "Tanlangan foydalanuvchi ota-ona emas");
  if (student.role !== 'student') throw new ApiError(400, "Tanlangan foydalanuvchi o'quvchi emas");

  const existing = await ParentLink.findOne({ parent: parent._id, student: student._id });
  if (existing) throw new ApiError(400, "Bu o'quvchi allaqachon ulangan");

  const [parentsCount, childrenCount] = await Promise.all([
    ParentLink.countDocuments({ student: student._id }),
    ParentLink.countDocuments({ parent: parent._id }),
  ]);
  if (parentsCount >= MAX_PARENTS_PER_STUDENT) {
    throw new ApiError(400, `Bu o'quvchiga ${MAX_PARENTS_PER_STUDENT} tadan ortiq ota-ona ulab bo'lmaydi`);
  }
  if (childrenCount >= MAX_CHILDREN_PER_PARENT) {
    throw new ApiError(400, `${MAX_CHILDREN_PER_PARENT} tadan ortiq farzand ulab bo'lmaydi`);
  }

  try {
    return await ParentLink.create({ parent: parent._id, student: student._id, via, linkedBy });
  } catch (error) {
    if (error?.code === 11000) throw new ApiError(400, "Bu o'quvchi allaqachon ulangan");
    throw error;
  }
};

const notifyStudentLinked = (student, parent) =>
  notificationService
    .createNotification({
      userId: student._id,
      type: 'system',
      title: 'Ota-ona ulandi',
      message: `${parent.name} sizning natijalaringizni kuzatish uchun ulandi`,
      meta: { parentId: parent._id },
    })
    .catch((error) => console.error("❌ Ota-ona ulanishi haqida xabar yuborilmadi:", error.message));

// ─────────────────────────────────────────
// OTA-ONA
// ─────────────────────────────────────────

// POST /parents/link — o'quvchi bergan kod orqali farzandni ulash
const linkByCode = async (parent, rawCode) => {
  const code = String(rawCode).trim().toUpperCase();
  const codeDoc = await ParentLinkCode.findOne({ code, expiresAt: { $gt: new Date() } });
  if (!codeDoc) throw new ApiError(400, "Kod noto'g'ri yoki muddati tugagan");

  const student = await User.findById(codeDoc.student);
  if (!student || student.role !== 'student' || student.isBlocked) {
    throw new ApiError(400, "Kod noto'g'ri yoki muddati tugagan");
  }

  const link = await createLink({ parent, student, via: 'code', linkedBy: parent._id });

  // Kod bir martalik — boshqa birov qayta ishlata olmasin
  await ParentLinkCode.deleteOne({ _id: codeDoc._id });
  notifyStudentLinked(student, parent);

  return { linkId: link._id, child: await User.findById(student._id).select(STUDENT_PUBLIC_FIELDS) };
};

const assertLinked = async (parentId, studentId) => {
  if (!mongoose.isValidObjectId(studentId)) throw new ApiError(404, 'Farzand topilmadi');
  const link = await ParentLink.exists({ parent: parentId, student: studentId });
  // Begona o'quvchi borligini ham oshkor qilmaslik uchun 404
  if (!link) throw new ApiError(404, 'Farzand topilmadi');
};

// O'quvchilar bo'yicha test ko'rsatkichlari (bir nechta o'quvchi uchun bitta so'rov)
const aggregateQuizStats = async (studentIds) => {
  if (studentIds.length === 0) return new Map();
  const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const rows = await QuizAttempt.aggregate([
    { $match: { student: { $in: studentIds.map(toObjectId) }, status: { $in: FINISHED_STATUSES } } },
    {
      $group: {
        _id: '$student',
        finishedCount: { $sum: 1 },
        gradedCount: { $sum: { $cond: [{ $in: ['$status', GRADED_STATUSES] }, 1, 0] } },
        scoreSum: { $sum: { $cond: [{ $in: ['$status', GRADED_STATUSES] }, '$scorePercent', 0] } },
        passedCount: {
          $sum: { $cond: [{ $and: [{ $in: ['$status', GRADED_STATUSES] }, '$passed'] }, 1, 0] },
        },
        pendingReviewCount: { $sum: { $cond: [{ $eq: ['$status', 'submitted'] }, 1, 0] } },
        last30DaysCount: { $sum: { $cond: [{ $gte: ['$submittedAt', since30] }, 1, 0] } },
        lastAttemptAt: { $max: '$submittedAt' },
      },
    },
  ]);

  return new Map(
    rows.map((r) => [
      r._id.toString(),
      {
        finishedCount: r.finishedCount,
        averageScore: r.gradedCount ? Math.round(r.scoreSum / r.gradedCount) : null,
        passedCount: r.passedCount,
        gradedCount: r.gradedCount,
        pendingReviewCount: r.pendingReviewCount,
        last30DaysCount: r.last30DaysCount,
        lastAttemptAt: r.lastAttemptAt,
      },
    ])
  );
};

const EMPTY_QUIZ_STATS = {
  finishedCount: 0,
  averageScore: null,
  passedCount: 0,
  gradedCount: 0,
  pendingReviewCount: 0,
  last30DaysCount: 0,
  lastAttemptAt: null,
};

// GET /parents/children — ota-onaning farzandlari va qisqa ko'rsatkichlar
const getChildren = async (parentId) => {
  const links = await ParentLink.find({ parent: parentId })
    .sort({ createdAt: 1 })
    .populate('student', STUDENT_PUBLIC_FIELDS);
  const valid = links.filter((l) => l.student);
  const statsMap = await aggregateQuizStats(valid.map((l) => l.student._id));

  return valid.map((l) => ({
    linkId: l._id,
    child: l.student,
    linkedAt: l.createdAt,
    quizStats: statsMap.get(l.student._id.toString()) ?? EMPTY_QUIZ_STATS,
  }));
};

const serializeAttempt = (a) => ({
  _id: a._id,
  quiz: a.quiz
    ? {
        _id: a.quiz._id,
        title: a.quiz.title,
        passingScore: a.quiz.passingScore,
        teacher: a.quiz.createdBy ? { _id: a.quiz.createdBy._id, name: a.quiz.createdBy.name } : null,
      }
    : null,
  status: a.status,
  attemptNumber: a.attemptNumber,
  scorePercent: a.scorePercent,
  earnedPoints: a.earnedPoints,
  totalPoints: a.totalPoints,
  passed: a.passed,
  autoSubmitReason: a.autoSubmitReason,
  violationsCount: a.violations?.length ?? 0,
  durationSeconds: a.durationSeconds,
  submittedAt: a.submittedAt,
});

const findAttempts = (filter) =>
  QuizAttempt.find(filter)
    .select('quiz status attemptNumber scorePercent earnedPoints totalPoints passed autoSubmitReason violations startedAt submittedAt')
    .populate({ path: 'quiz', select: 'title passingScore createdBy', populate: { path: 'createdBy', select: 'name' } });

// Toshkent bo'yicha oxirgi N kun: har kuni nechta test yakunlangani va o'rtacha balli
const getDailyActivity = async (studentId) => {
  const days = [];
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent' });
  for (let i = ACTIVITY_DAYS - 1; i >= 0; i -= 1) {
    days.push(fmt.format(new Date(Date.now() - i * 24 * 60 * 60 * 1000)));
  }
  const since = new Date(Date.now() - (ACTIVITY_DAYS + 1) * 24 * 60 * 60 * 1000);

  const rows = await QuizAttempt.aggregate([
    { $match: { student: toObjectId(studentId), status: { $in: FINISHED_STATUSES }, submittedAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$submittedAt', timezone: 'Asia/Tashkent' } },
        count: { $sum: 1 },
        gradedCount: { $sum: { $cond: [{ $in: ['$status', GRADED_STATUSES] }, 1, 0] } },
        scoreSum: { $sum: { $cond: [{ $in: ['$status', GRADED_STATUSES] }, '$scorePercent', 0] } },
      },
    },
  ]);
  const byDay = new Map(rows.map((r) => [r._id, r]));

  return days.map((date) => {
    const r = byDay.get(date);
    return {
      date,
      attempts: r?.count ?? 0,
      averageScore: r?.gradedCount ? Math.round(r.scoreSum / r.gradedCount) : null,
    };
  });
};

// ─────────────────────────────────────────
// TELEGRAM BOT ORQALI ULASH
// ─────────────────────────────────────────

// "/start p_K7M2QX" → "K7M2QX". Prefiks bor-u kod yaroqsiz bo'lsa '' (bot "kod noto'g'ri" deydi),
// prefiks yo'q bo'lsa null (bu ota-ona havolasi emas)
const parseParentStartParam = (param) => {
  if (!param || !param.startsWith(PARENT_START_PREFIX)) return null;
  const code = param.slice(PARENT_START_PREFIX.length).trim().toUpperCase();
  return CODE_PATTERN.test(code) ? code : '';
};

const isActiveCode = async (code) =>
  !!code && !!(await ParentLinkCode.exists({ code, expiresAt: { $gt: new Date() } }));

// Tasdiqlanmagan ota-ona: kod saqlanadi, tasdiqlangach linkPendingCode ulaydi
const savePendingCode = (userId, code) =>
  User.updateOne({ _id: userId }, { pendingParentCode: code });

// Admin ota-onani tasdiqlaganda chaqiriladi. Kod shu orada eskirgan/ishlatilgan bo'lsa —
// ota-onaga yangi kod so'rashi kerakligi aytiladi. Natija bildirishnoma (va Telegram) orqali
const linkPendingCode = async (parent) => {
  const code = parent?.pendingParentCode;
  if (!code) return null;
  await User.updateOne({ _id: parent._id }, { pendingParentCode: null });
  if (parent.role !== 'parent') return null;

  try {
    const { child } = await linkByCode(parent, code);
    await notificationService.createNotification({
      userId: parent._id,
      type: 'system',
      title: 'Farzandingiz ulandi',
      message: `${child.name} hisobingizga ulandi. Test natijalari va haftalik hisobot shu yerga keladi`,
      meta: { studentId: child._id },
      url: `${FRONTEND_URL}/parent/children/${child._id}`,
      buttonText: "📊 Natijalarni ko'rish",
    });
    return { child };
  } catch (error) {
    await notificationService.createNotification({
      userId: parent._id,
      type: 'system',
      title: "Farzandni ulab bo'lmadi",
      message: `${error.message}. Farzandingizdan yangi QR kod yoki 6 belgili kod so'rang`,
    });
    return { error };
  }
};

// GET /parents/children/:studentId — farzand bo'yicha batafsil hisobot
const getChildSummary = async (parentId, studentId) => {
  await assertLinked(parentId, studentId);

  const [child, stats, statsMap, activity, recent] = await Promise.all([
    User.findById(studentId).select(STUDENT_PUBLIC_FIELDS),
    statsService.getStudentStats(studentId),
    aggregateQuizStats([studentId]),
    getDailyActivity(studentId),
    findAttempts({ student: studentId, status: { $in: FINISHED_STATUSES } })
      .sort({ submittedAt: -1 })
      .limit(5),
  ]);
  if (!child) throw new ApiError(404, 'Farzand topilmadi');

  return {
    child,
    stats,
    quizStats: statsMap.get(String(studentId)) ?? EMPTY_QUIZ_STATS,
    activity,
    recentAttempts: recent.map(serializeAttempt),
  };
};

// GET /parents/children/:studentId/attempts — farzandning barcha test natijalari
const getChildAttempts = async (parentId, studentId, query) => {
  await assertLinked(parentId, studentId);
  const { page, limit, skip } = getPagination(query);
  const filter = { student: studentId, status: { $in: FINISHED_STATUSES } };

  const [attempts, total] = await Promise.all([
    findAttempts(filter).sort({ submittedAt: -1 }).skip(skip).limit(limit),
    QuizAttempt.countDocuments(filter),
  ]);
  return { attempts: attempts.map(serializeAttempt), meta: buildMeta(total, page, limit) };
};

// GET /parents/children/:studentId/diamonds — olmoslar qayerdan kelgani / nimaga sarflangani.
// Admin izohi (note) va kim qilgani (actor) ota-onaga ko'rsatilmaydi.
const getChildDiamonds = async (parentId, studentId, query) => {
  await assertLinked(parentId, studentId);
  const { page, limit, skip } = getPagination(query);
  const filter = { user: toObjectId(studentId) };

  const [items, total, totals, child] = await Promise.all([
    DiamondTransaction.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    DiamondTransaction.countDocuments(filter),
    DiamondTransaction.aggregate([
      { $match: filter },
      { $group: { _id: '$type', sum: { $sum: '$amount' } } },
    ]),
    User.findById(studentId).select('diamonds').lean(),
  ]);
  const sumOf = (type) => totals.find((t) => t._id === type)?.sum ?? 0;

  return {
    history: items.map((e) => ({
      _id: e._id,
      amount: e.amount,
      type: e.type,
      source: e.source,
      title: e.ref?.title ?? null,
      balanceAfter: e.balanceAfter,
      createdAt: e.createdAt,
    })),
    summary: { totalEarned: sumOf('earn'), totalSpent: sumOf('spend'), balance: child?.diamonds ?? 0 },
    meta: buildMeta(total, page, limit),
  };
};

// GET /parents/children/:studentId/rewards — farzand so'ragan sovg'alar va holati.
// Kim tasdiqlagani/topshirgani ko'rsatilmaydi, faqat holat, sana va rad etish sababi.
const getChildRewards = async (parentId, studentId, query) => {
  await assertLinked(parentId, studentId);
  const { page, limit, skip } = getPagination(query);
  const filter = { student: studentId };

  const [items, total] = await Promise.all([
    RewardRedemption.find(filter)
      .populate('reward', 'title image')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    RewardRedemption.countDocuments(filter),
  ]);

  return {
    redemptions: items.map((r) => ({
      _id: r._id,
      reward: r.reward ? { _id: r.reward._id, title: r.reward.title, image: r.reward.image ?? null } : null,
      diamondsSpent: r.diamondsSpent,
      status: r.status,
      rejectReason: r.status === 'rejected' ? r.rejectReason || null : null,
      createdAt: r.createdAt,
      approvedAt: r.approvedAt ?? null,
      deliveredAt: r.deliveredAt ?? null,
      rejectedAt: r.rejectedAt ?? null,
    })),
    meta: buildMeta(total, page, limit),
  };
};

// GET /parents/children/:studentId/courses — yozilgan kurslar va o'zlashtirish (bekor qilinganlarsiz)
const getChildCourses = async (parentId, studentId, query) => {
  await assertLinked(parentId, studentId);
  const { page, limit, skip } = getPagination(query);
  const filter = { student: toObjectId(studentId), status: { $ne: 'cancelled' } };

  const [items, total] = await Promise.all([
    Enrollment.find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate('course', 'title thumbnail')
      .lean(),
    Enrollment.countDocuments(filter),
  ]);
  const lessonCounts = await countLessonsByCourse(items.map((e) => e.course?._id).filter(Boolean));

  return {
    courses: items.map((e) => {
      const lessons = e.completedLessons ?? [];
      // Oxirgi tugatilgan dars vaqti — "oxirgi marta qachon o'qigan"
      const lastLessonAt = lessons.reduce(
        (max, l) => (l.completedAt && (!max || l.completedAt > max) ? l.completedAt : max),
        null
      );
      return {
        _id: e._id,
        course: e.course
          ? { _id: e.course._id, title: e.course.title, thumbnail: e.course.thumbnail ?? null }
          : null,
        status: e.status,
        progress: e.progress ?? 0,
        completedLessonsCount: lessons.length,
        totalLessons: e.course ? lessonCounts.get(String(e.course._id)) ?? 0 : 0,
        enrolledAt: e.enrolledAt ?? e.createdAt,
        lastLessonAt,
      };
    }),
    meta: buildMeta(total, page, limit),
  };
};

// GET /parents/children/:studentId/certificates — olingan sertifikatlar
const getChildCertificates = async (parentId, studentId, query) => {
  await assertLinked(parentId, studentId);
  const { page, limit, skip } = getPagination(query);
  const filter = { student: studentId };

  const [items, total] = await Promise.all([
    Certificate.find(filter)
      .sort({ issuedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate('course', 'title')
      .lean(),
    Certificate.countDocuments(filter),
  ]);

  return {
    certificates: items.map((c) => ({
      _id: c._id,
      certificateNumber: c.certificateNumber,
      course: c.course ? { _id: c.course._id, title: c.course.title } : null,
      issuedAt: c.issuedAt,
    })),
    meta: buildMeta(total, page, limit),
  };
};

// DELETE /parents/children/:studentId — ota-ona farzandni o'zidan uzadi
const unlinkChild = async (parentId, studentId) => {
  await assertLinked(parentId, studentId);
  await ParentLink.deleteOne({ parent: parentId, student: studentId });
};

// ─────────────────────────────────────────
// ADMIN
// ─────────────────────────────────────────

const findUserByIdOrPhone = async ({ id, phone }, label) => {
  let user = null;
  if (id) user = mongoose.isValidObjectId(id) ? await User.findById(id) : null;
  else if (phone) user = await User.findOne({ phone: String(phone).trim() });
  if (!user) throw new ApiError(404, `${label} topilmadi`);
  return user;
};

// GET /parents/links?parent=&student= — bog'lanishlar ro'yxati
const listLinks = async ({ parent, student }) => {
  const filter = {};
  if (parent) filter.parent = parent;
  if (student) filter.student = student;
  const links = await ParentLink.find(filter)
    .sort({ createdAt: -1 })
    .limit(200)
    .populate('parent', PARENT_PUBLIC_FIELDS)
    .populate('student', 'name phone avatar grade')
    .populate('linkedBy', 'name role');
  return links.filter((l) => l.parent && l.student);
};

// POST /parents/links — admin ota-onani o'quvchiga qo'lda ulaydi (id yoki telefon bo'yicha)
const adminLink = async ({ parentId, parentPhone, studentId, studentPhone }, admin) => {
  const [parent, student] = await Promise.all([
    findUserByIdOrPhone({ id: parentId, phone: parentPhone }, 'Ota-ona'),
    findUserByIdOrPhone({ id: studentId, phone: studentPhone }, "O'quvchi"),
  ]);
  const link = await createLink({ parent, student, via: 'admin', linkedBy: admin._id });
  notifyStudentLinked(student, parent);
  return ParentLink.findById(link._id)
    .populate('parent', PARENT_PUBLIC_FIELDS)
    .populate('student', 'name phone avatar grade')
    .populate('linkedBy', 'name role');
};

// DELETE /parents/links/:id
const adminUnlink = async (linkId) => {
  const deleted = await ParentLink.findByIdAndDelete(linkId);
  if (!deleted) throw new ApiError(404, "Bog'lanish topilmadi");
};

module.exports = {
  getMyCode,
  regenerateMyCode,
  getMyParents,
  linkByCode,
  parseParentStartParam,
  isActiveCode,
  savePendingCode,
  linkPendingCode,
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
