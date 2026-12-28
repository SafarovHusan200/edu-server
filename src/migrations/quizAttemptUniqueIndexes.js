// src/migrations/quizAttemptUniqueIndexes.js
// QuizAttempt'ning unikal indekslarini yaratadi. Indekslardan oldingi kodda test ikki marta
// tez boshlansa bir xil attemptNumber'li ikki urinish paydo bo'lardi — avval shular tartiblanadi.
//
// Hech narsa o'chirilmaydi, ball va olmoslar o'zgarmaydi: takror raqamli urinishlar faqat
// qayta raqamlanadi (1, 1, 2 -> 1, 2, 3). Qayta ishga tushirish xavfsiz.

const QuizAttempt = require('../modules/quiz-attempts/quizAttempt.model');
const Quiz = require('../modules/quizzes/quiz.model');

const STALE_MS = 24 * 60 * 60 * 1000;
const time = (date) => (date ? new Date(date).getTime() : 0);

// Bir xil raqamlilar ichida: olmos berilgani birinchi — aks holda 1-raqamda berilmagani
// qolib, u baholanganda olmos ikkinchi marta berilardi. Keyin yakunlangani, keyin eskisi
const byOrder = (a, b) =>
  (a.attemptNumber ?? 0) - (b.attemptNumber ?? 0) ||
  Number(Boolean(b.diamondsAwarded)) - Number(Boolean(a.diamondsAwarded)) ||
  Number(a.status === 'in_progress') - Number(b.status === 'in_progress') ||
  time(a.startedAt) - time(b.startedAt) ||
  String(a._id).localeCompare(String(b._id));

const findGroups = (match, key) =>
  QuizAttempt.aggregate([
    { $match: match },
    { $group: { _id: key, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
  ]).allowDiskUse(true);

const renumberDuplicates = async () => {
  const groups = await findGroups({}, {
    quiz: '$quiz',
    student: '$student',
    attemptNumber: '$attemptNumber',
  });
  // Bitta o'quvchi-test juftligida bir nechta takror raqam bo'lishi mumkin
  const pairs = new Map(groups.map(({ _id: g }) => [`${g.quiz}:${g.student}`, g]));
  const result = { renumbered: 0, doubleAwarded: 0 };

  for (const { quiz, student } of pairs.values()) {
    const attempts = await QuizAttempt.find({ quiz, student })
      .select('attemptNumber diamondsAwarded status startedAt')
      .lean();
    attempts.sort(byOrder);
    if (attempts.filter((a) => a.diamondsAwarded).length > 1) result.doubleAwarded += 1;

    let last = 0;
    const updates = [];
    for (const { _id, attemptNumber } of attempts) {
      last = Math.max(last + 1, attemptNumber ?? 0);
      if (last !== attemptNumber) {
        updates.push({ updateOne: { filter: { _id }, update: { $set: { attemptNumber: last } } } });
      }
    }
    // Katta raqamdan boshlab yoziladi: yarmida uzilsa ham yangi takror paydo bo'lmaydi
    await QuizAttempt.bulkWrite(updates.reverse(), { ordered: true });
    result.renumbered += updates.length;
  }
  return result;
};

// Bir testda bir vaqtda ikkita ochiq urinish: ortiqchasi faqat yo'qotadigan narsa bo'lmasa
// (test o'chirilgan yoki 24 soatdan eski va saqlangan javobsiz) 'expired' qilinadi
const closeExtraActive = async () => {
  const groups = await findGroups({ status: 'in_progress' }, { quiz: '$quiz', student: '$student' });
  const extras = [];
  const blocked = [];

  for (const { _id: pair } of groups) {
    const quizExists = await Quiz.exists({ _id: pair.quiz });
    const active = await QuizAttempt.find({ ...pair, status: 'in_progress' })
      .select('draftAnswers startedAt')
      .lean();
    const saved = (a) => Number((a.draftAnswers?.length ?? 0) > 0);
    active.sort((a, b) => saved(b) - saved(a) || time(b.startedAt) - time(a.startedAt));

    for (const attempt of active.slice(1)) {
      const stale = Date.now() - time(attempt.startedAt) > STALE_MS;
      if (!quizExists || (stale && !saved(attempt))) extras.push(attempt);
      else blocked.push(String(attempt._id));
    }
  }

  if (blocked.length > 0) {
    throw new Error(
      `Bir testda ikkita ochiq urinish bor, ulardan biri hali ishlanayotgan bo'lishi mumkin: ${blocked.join(', ')}. ` +
        "Test vaqti tugagach ular o'zi yopiladi — keyin deploy'ni qayta ishga tushiring."
    );
  }
  for (const { _id, startedAt } of extras) {
    await QuizAttempt.updateOne(
      { _id, status: 'in_progress' },
      { $set: { status: 'expired', submittedAt: startedAt ?? new Date(), autoSubmitReason: 'time' }, $inc: { __v: 1 } }
    );
  }
  return extras.length;
};

const migrateQuizAttemptUniqueIndexes = async () => {
  const closed = await closeExtraActive();
  const { renumbered, doubleAwarded } = await renumberDuplicates();
  await QuizAttempt.createIndexes();
  return { renumbered, closed, doubleAwarded };
};

module.exports = { migrateQuizAttemptUniqueIndexes };
