// src/modules/parents/parent.notifier.js
// Ota-onalarga farzandi haqida xabarlar: test natijasi (darhol) va haftalik hisobot.
// notificationService ilova ichidagi bildirishnoma yaratadi va ota-onaning Telegrami
// ulangan bo'lsa, xabarni botga ham yuboradi.

const mongoose = require('mongoose');
const ParentLink = require('./parentLink.model');
const User = require('../users/user.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const Quiz = require('../quizzes/quiz.model');
const DiamondTransaction = require('../diamond-ledger/diamondTransaction.model');
const notificationService = require('../notifications/notification.service');
const { frontendLinks } = require('../../config/frontendLinks');
const { formatGrade } = require('../user-activity/userActivity.service');
const { findMatchingTargetGrade, getEffectiveAvailability } = require('../quizzes/quiz.service');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const getParentIds = async (studentId) =>
  (await ParentLink.find({ student: studentId }).select('parent').lean()).map((l) => l.parent);

const sendToParents = (parentIds, payload) =>
  Promise.all(
    parentIds.map((parentId) =>
      notificationService.createNotification({ userId: parentId, type: 'quiz', ...payload }).catch((error) =>
        console.error('❌ Ota-onaga xabar yuborilmadi:', error.message)
      )
    )
  );

const resultLine = (attempt, correctCount, totalQuestions) => {
  if (attempt.status === 'expired') return '⌛ Vaqt tugadi — javob yuborilmagan (0%)';
  const counts = totalQuestions ? `${correctCount}/${totalQuestions} to'g'ri, ` : '';
  return `📊 Natija: ${counts}${attempt.scorePercent}% (${attempt.earnedPoints}/${attempt.totalPoints} ball)`;
};

const verdictLine = (attempt) => {
  if (attempt.status === 'expired') return "📌 Farzandingiz bilan test vaqtini rejalashtirishni gaplashib oling";
  return attempt.passed ? "🎉 Testdan muvaffaqiyatli o'tdi!" : "📌 O'tish balidan past — qo'llab-quvvatlang";
};

// Test yakuniy baholanganda (avtomatik, ustoz tekshiruvidan keyin yoki vaqt tugab)
// farzandga ulangan barcha ota-onalarga xabar yuboradi. Xatolar asosiy oqimni to'xtatmaydi.
const notifyParentsOfAttempt = async (
  attempt,
  { quizTitle, teacherName, correctCount = 0, totalQuestions = 0 } = {}
) => {
  try {
    const studentId = attempt.student?._id ?? attempt.student;
    const parentIds = await getParentIds(studentId);
    if (parentIds.length === 0) return;

    const student = await User.findById(studentId).select('name grade').lean();
    const grade = formatGrade(student?.grade);
    const violations = attempt.violations?.length ?? 0;

    const lines = [
      `👤 ${student?.name ?? 'Farzandingiz'}${grade ? ` (${grade})` : ''}`,
      `📚 Test: "${quizTitle}"`,
      teacherName ? `👨‍🏫 O'qituvchi: ${teacherName}` : null,
      resultLine(attempt, correctCount, totalQuestions),
      violations > 0 ? `⚠️ Test vaqtida ${violations} marta boshqa oynaga o'tgan` : null,
      verdictLine(attempt),
    ].filter(Boolean);

    await sendToParents(parentIds, {
      title:
        attempt.status === 'expired'
          ? '⌛ Test topshirilmadi'
          : attempt.passed
            ? "🏆 Farzandingiz testdan o'tdi"
            : '📊 Farzandingiz test topshirdi',
      message: lines.join('\n'),
      meta: { studentId, quizId: attempt.quiz?._id ?? attempt.quiz, attemptId: attempt._id },
      url: frontendLinks.parentChild(studentId),
      buttonText: "📊 Batafsil ko'rish",
    });
  } catch (error) {
    console.error('❌ Ota-onalarga natija xabari yuborilmadi:', error.message);
  }
};

// Bitta farzand bo'yicha oxirgi 7 kun ko'rsatkichlari
const weeklyStatsFor = async (studentIds, since) => {
  const rows = await QuizAttempt.aggregate([
    {
      $match: {
        student: { $in: studentIds.map((id) => new mongoose.Types.ObjectId(String(id))) },
        status: { $in: ['submitted', 'reviewed', 'expired'] },
        submittedAt: { $gte: since },
      },
    },
    {
      $group: {
        _id: '$student',
        count: { $sum: 1 },
        graded: { $sum: { $cond: [{ $in: ['$status', ['reviewed', 'expired']] }, 1, 0] } },
        scoreSum: { $sum: { $cond: [{ $in: ['$status', ['reviewed', 'expired']] }, '$scorePercent', 0] } },
        passed: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'reviewed'] }, '$passed'] }, 1, 0] } },
        missed: { $sum: { $cond: [{ $eq: ['$status', 'expired'] }, 1, 0] } },
        pending: { $sum: { $cond: [{ $eq: ['$status', 'submitted'] }, 1, 0] } },
      },
    },
  ]);
  return new Map(rows.map((r) => [r._id.toString(), r]));
};

const toObjectIds = (ids) => ids.map((id) => new mongoose.Types.ObjectId(String(id)));
const inRange = (date, since, now) => !!date && date >= since && date <= now;

// Shu hafta farzandga "berilgan" testlar: sinfiga mos, faol va shu hafta ochilgan
// (boshlanish vaqti yoki — u bo'lmasa — yaratilgan vaqti shu hafta) yoki muddati shu hafta
// tugagan. Muddatsiz eski testlar har hafta qayta "berilgan" deb sanalmaydi.
// Natija: studentId → [{ _id, title }]
const weeklyGivenQuizzesFor = async (students, since, now) => {
  const gradeNumbers = [...new Set(students.map((s) => s.grade?.number).filter(Boolean))];
  if (gradeNumbers.length === 0) return new Map();

  const quizzes = await Quiz.find({
    isActive: true,
    createdAt: { $lte: now },
    'targetGrades.number': { $in: gradeNumbers },
    $or: [
      { createdAt: { $gte: since } },
      { availableFrom: { $gte: since } },
      { availableUntil: { $gte: since } },
      { 'targetGrades.availableFrom': { $gte: since } },
      { 'targetGrades.availableUntil': { $gte: since } },
    ],
  })
    .select('title targetGrades availableFrom availableUntil createdAt')
    .lean();

  const result = new Map();
  for (const student of students) {
    const given = quizzes.filter((quiz) => {
      const matched = findMatchingTargetGrade(quiz, student.grade);
      if (!matched) return false;
      const { availableFrom, availableUntil } = getEffectiveAvailability(quiz, matched);
      if (availableFrom && availableFrom > now) return false; // hali ochilmagan
      return inRange(availableFrom ?? quiz.createdAt, since, now) || inRange(availableUntil, since, now);
    });
    if (given.length) result.set(student._id.toString(), given);
  }
  return result;
};

// studentId → shu testlardan qaysilariga umuman kirmagan (urinish yo'q)
const notTakenFor = async (givenMap) => {
  const studentIds = [...givenMap.keys()];
  const quizIds = [...new Set([...givenMap.values()].flat().map((q) => q._id.toString()))];
  if (!quizIds.length) return new Map();

  const tried = await QuizAttempt.aggregate([
    { $match: { student: { $in: toObjectIds(studentIds) }, quiz: { $in: toObjectIds(quizIds) } } },
    { $group: { _id: { student: '$student', quiz: '$quiz' } } },
  ]);
  const triedSet = new Set(tried.map((t) => `${t._id.student}:${t._id.quiz}`));

  const result = new Map();
  for (const [studentId, quizzes] of givenMap) {
    const missed = quizzes.filter((q) => !triedSet.has(`${studentId}:${q._id}`));
    if (missed.length) result.set(studentId, missed);
  }
  return result;
};

// studentId → { earned, spent } — shu haftadagi olmos harakati
const weeklyDiamondsFor = async (studentIds, since) => {
  const rows = await DiamondTransaction.aggregate([
    { $match: { user: { $in: toObjectIds(studentIds) }, createdAt: { $gte: since } } },
    { $group: { _id: { user: '$user', type: '$type' }, sum: { $sum: '$amount' } } },
  ]);
  const result = new Map();
  for (const r of rows) {
    const key = r._id.user.toString();
    const entry = result.get(key) ?? { earned: 0, spent: 0 };
    if (r._id.type === 'earn') entry.earned += r.sum;
    else entry.spent += r.sum;
    result.set(key, entry);
  }
  return result;
};

const MAX_TITLES = 3;
const titlesList = (quizzes) => {
  const names = quizzes.slice(0, MAX_TITLES).map((q) => q.title);
  const rest = quizzes.length - names.length;
  return rest > 0 ? `${names.join(', ')} va yana ${rest} ta` : names.join(', ');
};

const fmt = (n) => Math.round(n).toLocaleString('ru-RU').replace(/\u00a0/g, ' ');

// Bitta farzand bloki. Test bo'yicha qator faqat test topshirgan yoki unga test berilgan
// bo'lsa chiqadi; test umuman berilmagan haftada faqat olmoslar haqida yoziladi
const childReportLines = (child, { stats, notTaken, diamonds }) => {
  const grade = formatGrade(child.grade);
  const lines = [`👤 ${child.name}${grade ? ` (${grade})` : ''}`];

  if (stats) {
    const avg = stats.graded ? Math.round(stats.scoreSum / stats.graded) : null;
    lines.push(
      `   📝 Testlar: ${stats.count} ta${stats.graded ? ` · o'tdi: ${stats.passed}/${stats.graded}` : ''}`
    );
    if (avg != null) lines.push(`   📊 O'rtacha ball: ${avg}%`);
    if (stats.missed) lines.push(`   ⌛ Vaqti tugab qolgan: ${stats.missed} ta`);
    if (stats.pending) lines.push(`   ⏳ Ustoz tekshiruvida: ${stats.pending} ta`);
  }
  if (notTaken?.length) {
    lines.push(`   ⚠️ ${notTaken.length} ta test ochiq edi, lekin topshirmadi: ${titlesList(notTaken)}`);
  }

  const earned = diamonds?.earned ?? 0;
  const spent = diamonds?.spent ?? 0;
  const balance = ` · jami: ${fmt(child.diamonds ?? 0)}`;
  lines.push(
    earned > 0
      ? `   💎 Bu hafta to'plagan olmoslari: +${fmt(earned)}${balance}`
      : `   💎 Bu hafta olmos to'plamadi${balance}`
  );
  if (spent > 0) lines.push(`   🎁 Sovg'alarga sarfladi: ${fmt(spent)} olmos`);

  return lines;
};

// Har bir ota-onaga farzandlari bo'yicha bitta haftalik hisobot. { parents, sent } qaytaradi.
const sendWeeklyReports = async ({ now = new Date() } = {}) => {
  const since = new Date(now.getTime() - WEEK_MS);
  const links = await ParentLink.find().select('parent student').lean();
  if (links.length === 0) return { parents: 0, sent: 0 };

  const studentIds = [...new Set(links.map((l) => l.student.toString()))];
  const parentIds = [...new Set(links.map((l) => l.parent.toString()))];

  const [students, parents, statsMap, diamondsMap] = await Promise.all([
    User.find({ _id: { $in: studentIds }, role: 'student' }).select('name grade diamonds').lean(),
    User.find({ _id: { $in: parentIds }, role: 'parent', isBlocked: false, isVerified: true })
      .select('_id')
      .lean(),
    weeklyStatsFor(studentIds, since),
    weeklyDiamondsFor(studentIds, since),
  ]);
  const notTakenMap = await notTakenFor(await weeklyGivenQuizzesFor(students, since, now));
  const studentById = new Map(students.map((s) => [s._id.toString(), s]));
  const activeParents = new Set(parents.map((p) => p._id.toString()));

  const childrenByParent = new Map();
  for (const link of links) {
    const parentId = link.parent.toString();
    const child = studentById.get(link.student.toString());
    if (!activeParents.has(parentId) || !child) continue;
    if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
    childrenByParent.get(parentId).push(child);
  }

  let sent = 0;
  for (const [parentId, children] of childrenByParent) {
    const blocks = children.map((child) =>
      childReportLines(child, {
        stats: statsMap.get(child._id.toString()),
        notTaken: notTakenMap.get(child._id.toString()),
        diamonds: diamondsMap.get(child._id.toString()),
      }).join('\n')
    );
    try {
      await notificationService.createNotification({
        userId: parentId,
        type: 'system',
        title: '📅 Haftalik hisobot',
        message: blocks.join('\n\n'),
        meta: { kind: 'parent_weekly_report' },
        url: frontendLinks.parentHome(),
        buttonText: "📊 Batafsil ko'rish",
      });
      sent += 1;
    } catch (error) {
      console.error('❌ Haftalik hisobot yuborilmadi:', error.message);
    }
  }

  return { parents: childrenByParent.size, sent };
};

module.exports = { notifyParentsOfAttempt, sendWeeklyReports };
