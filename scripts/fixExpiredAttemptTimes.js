// scripts/fixExpiredAttemptTimes.js
// Eski "vaqt tugadi" (status: 'expired') urinishlarning submittedAt'ini tuzatadi.
//
// Avval urinish faqat o'quvchi testga qaytib "Yuborish"ni bosganda 'expired' qilinar
// va submittedAt'ga O'SHA PAYT yozilardi — testni ochib tashlab ketib, 2 kundan keyin
// qaytgan o'quvchida davomiylik 2871 daqiqa bo'lib chiqardi. Endi (quizAttempt.service)
// submittedAt = startedAt + vaqt limiti. Bu skript eski yozuvlarni shu qoidaga keltiradi.
//
// Faqat submittedAt vaqt limiti tugagan paytdan KEYIN bo'lgan urinishlar o'zgaradi.
// Ball, holat va boshqa maydonlarga tegilmaydi; hech narsa o'chirilmaydi.
// Vaqt limiti submit'dagi kabi hisoblanadi: o'quvchining hozirgi sinfi bo'yicha
// targetGrades'dagi timeLimit, bo'lmasa quiz.timeLimit.
//
// Ishlatilishi:
//   node scripts/fixExpiredAttemptTimes.js          — nimalar o'zgarishini ko'rsatadi (hech narsa yozilmaydi)
//   node scripts/fixExpiredAttemptTimes.js --yes    — bazaga yozadi

require('dotenv').config();
const mongoose = require('mongoose');

const QuizAttempt = require('../src/modules/quiz-attempts/quizAttempt.model');
const Quiz = require('../src/modules/quizzes/quiz.model');
const User = require('../src/modules/users/user.model');
const {
  getEffectiveTimeLimit,
  findMatchingTargetGrade,
} = require('../src/modules/quizzes/quiz.service');

const fmtMinutes = (ms) => `${Math.round(ms / 60000)} daq`;

async function main() {
  const confirmed = process.argv.includes('--yes');

  await mongoose.connect(process.env.MONGO_URI);
  console.log(`✅ Bazaga ulandi: ${mongoose.connection.name}\n`);

  const attempts = await QuizAttempt.find({
    status: 'expired',
    startedAt: { $ne: null },
    submittedAt: { $ne: null },
  })
    .select('quiz student startedAt submittedAt attemptNumber')
    .lean();
  console.log(`📋 'expired' urinishlar: ${attempts.length} ta`);

  const quizIds = [...new Set(attempts.map((a) => String(a.quiz)))];
  const studentIds = [...new Set(attempts.map((a) => String(a.student)))];
  const [quizzes, students] = await Promise.all([
    Quiz.find({ _id: { $in: quizIds } }).select('title timeLimit targetGrades').lean(),
    User.find({ _id: { $in: studentIds } }).select('name grade').lean(),
  ]);
  const quizById = new Map(quizzes.map((q) => [String(q._id), q]));
  const studentById = new Map(students.map((s) => [String(s._id), s]));

  const updates = [];
  const skipped = { noQuiz: 0, noLimit: 0, alreadyOk: 0 };

  for (const a of attempts) {
    const quiz = quizById.get(String(a.quiz));
    if (!quiz) {
      skipped.noQuiz += 1;
      continue;
    }
    const student = studentById.get(String(a.student));
    const limit = getEffectiveTimeLimit(quiz, findMatchingTargetGrade(quiz, student?.grade));
    if (!limit) {
      skipped.noLimit += 1;
      continue;
    }

    const startedAt = new Date(a.startedAt);
    const deadline = new Date(startedAt.getTime() + limit * 60 * 1000);
    if (new Date(a.submittedAt) <= deadline) {
      skipped.alreadyOk += 1;
      continue;
    }

    updates.push({ attempt: a, quiz, student, deadline });
  }

  console.log(`🛠  Tuzatiladigan: ${updates.length} ta`);
  console.log(`   to'g'ri turibdi:        ${skipped.alreadyOk}`);
  console.log(`   test o'chirilgan:       ${skipped.noQuiz}`);
  console.log(`   vaqt limiti yo'q:       ${skipped.noLimit}\n`);

  for (const { attempt: a, quiz, student, deadline } of updates.slice(0, 50)) {
    const before = new Date(a.submittedAt) - new Date(a.startedAt);
    const after = deadline - new Date(a.startedAt);
    console.log(
      `  • ${student?.name ?? a.student} — "${quiz.title}" (${a.attemptNumber ?? '?'}-urinish): ` +
        `${fmtMinutes(before)} → ${fmtMinutes(after)}`
    );
  }
  if (updates.length > 50) console.log(`  … va yana ${updates.length - 50} ta`);

  if (!confirmed) {
    console.log("\nℹ️ Hech narsa o'zgartirilmadi. Yozish uchun: node scripts/fixExpiredAttemptTimes.js --yes");
    return;
  }
  if (updates.length === 0) return;

  // Faqat hali ham 'expired' va o'zgarmagan yozuvlarga — skript ishlayotgan paytda
  // kimdir urinishni o'chirgan/o'zgartirgan bo'lsa tegmaymiz
  const result = await QuizAttempt.bulkWrite(
    updates.map(({ attempt: a, deadline }) => ({
      updateOne: {
        filter: { _id: a._id, status: 'expired', submittedAt: a.submittedAt },
        update: { $set: { submittedAt: deadline } },
      },
    }))
  );
  console.log(`\n✅ Tayyor: ${result.modifiedCount} ta urinish tuzatildi`);
}

main()
  .catch((err) => {
    console.error('❌ Xato:', err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
