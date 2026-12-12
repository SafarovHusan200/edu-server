// src/modules/parents/parent.notifier.js
// Ota-onalarga farzandi haqida xabarlar: test natijasi (darhol) va haftalik hisobot.
// notificationService ilova ichidagi bildirishnoma yaratadi va ota-onaning Telegrami
// ulangan bo'lsa, xabarni botga ham yuboradi.

const mongoose = require('mongoose');
const ParentLink = require('./parentLink.model');
const User = require('../users/user.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const notificationService = require('../notifications/notification.service');
const { frontendLinks } = require('../../config/frontendLinks');
const { formatGrade } = require('../user-activity/userActivity.service');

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

const childReportLines = (child, s) => {
  const grade = formatGrade(child.grade);
  const header = `👤 ${child.name}${grade ? ` (${grade})` : ''}`;
  if (!s) return [header, "   📭 Bu hafta birorta ham test topshirmadi"];
  const avg = s.graded ? Math.round(s.scoreSum / s.graded) : null;
  return [
    header,
    `   📝 Testlar: ${s.count} ta${s.graded ? ` · o'tdi: ${s.passed}/${s.graded}` : ''}`,
    avg != null ? `   📊 O'rtacha ball: ${avg}%` : null,
    s.missed ? `   ⌛ Topshirilmagan: ${s.missed} ta` : null,
    s.pending ? `   ⏳ Ustoz tekshiruvida: ${s.pending} ta` : null,
  ].filter(Boolean);
};

// Har bir ota-onaga farzandlari bo'yicha bitta haftalik hisobot. { parents, sent } qaytaradi.
const sendWeeklyReports = async ({ now = new Date() } = {}) => {
  const since = new Date(now.getTime() - WEEK_MS);
  const links = await ParentLink.find().select('parent student').lean();
  if (links.length === 0) return { parents: 0, sent: 0 };

  const studentIds = [...new Set(links.map((l) => l.student.toString()))];
  const parentIds = [...new Set(links.map((l) => l.parent.toString()))];

  const [students, parents, statsMap] = await Promise.all([
    User.find({ _id: { $in: studentIds }, role: 'student' }).select('name grade').lean(),
    User.find({ _id: { $in: parentIds }, role: 'parent', isBlocked: false, isVerified: true })
      .select('_id')
      .lean(),
    weeklyStatsFor(studentIds, since),
  ]);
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
      childReportLines(child, statsMap.get(child._id.toString())).join('\n')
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
