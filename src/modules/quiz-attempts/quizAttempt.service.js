// src/modules/quiz-attempts/quizAttempt.service.js

const QuizAttempt = require('./quizAttempt.model');
const Quiz = require('../quizzes/quiz.model');
const {
  getEffectiveMaxAttempts,
  getEffectiveTimeLimit,
  findMatchingTargetGrade,
  getEffectiveAvailability,
  GRADE_MISMATCH_MESSAGE,
} = require('../quizzes/quiz.service');
const Question = require('../questions/question.model');
const User = require('../users/user.model');
const { changeDiamonds } = require('../diamond-ledger/diamondLedger.service');
const notificationService = require('../notifications/notification.service');
const ApiError = require('../../utils/ApiError');
const { QUIZ_MAX_REWARD } = require('../../config/gamification');
const { applyDiamondMultiplier } = require('../../utils/diamonds');
const { frontendLinks } = require('../../config/frontendLinks');
const { getPagination } = require('../../utils/paginate');
const { formatGrade } = require('../user-activity/userActivity.service');

// O'qituvchiga boradigan "📥 Yangi natija" xabari matni — avtomatik baholangan test,
// saytda va botda ochiq savollarni baholash: uchala holatda ham bir xil shakl
const formatTeacherResultMessage = ({ student, quizTitle, correctCount, totalQuestions, scorePercent, passed }) => {
  const studentGrade = formatGrade(student?.grade);
  return (
    `👤 O'quvchi: ${student?.name ?? 'Talaba'}${studentGrade ? `\n🏫 Sinf: ${studentGrade}` : ''}\n` +
    `📚 Fan: "${quizTitle}"\n` +
    `✅ Natija: ${correctCount}/${totalQuestions} to'g'ri (${scorePercent}%)\n` +
    `${passed ? "🟢 Holat: o'tdi" : "🔴 Holat: o'ta olmadi"}`
  );
};
const TEACHER_RESULT_TITLE = '📥 Yangi natija';

// Xato xabarlarida vaqtni har doim Toshkent vaqti bilan, "10:10 01.01.2026"
// shaklida ko'rsatish uchun (server qaysi timezone'da ishlashidan qat'i nazar)
const formatTashkentTime = (date) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tashkent',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const get = (type) => parts.find((p) => p.type === type)?.value;

  return `${get('hour')}:${get('minute')} ${get('day')}.${get('month')}.${get('year')}`;
};

// attempt 'reviewed' bo'lganda diamond beradi — faqat bir marta va faqat birinchi
// urinishda (attemptNumber 1), qayta-qayta urinib diamond "farm" qilib olmaslik uchun.
// Miqdor natijaga proportsional (passed/failed'dan qat'i nazar):
// scorePercent/100 * QUIZ_MAX_REWARD — masalan 100% -> 10, 70% -> 7, 75% -> 7.5.
// (submitAttempt va reviewOpenEnded ikkalasi ham shu holatga olib kelishi mumkin)
const awardQuizDiamonds = async (attempt, quizTitle, teacherName) => {
  if (attempt.diamondsAwarded || attempt.attemptNumber !== 1) return;

  const student = await User.findById(attempt.student).select('tarif');
  const baseAmount = Math.round((attempt.scorePercent / 100) * QUIZ_MAX_REWARD * 100) / 100;
  const diamondAmount = applyDiamondMultiplier(baseAmount, student?.tarif);
  attempt.diamondsAwarded = true;

  if (diamondAmount <= 0) return;

  await changeDiamonds({
    userId: attempt.student,
    delta: diamondAmount,
    source: 'quiz',
    ref: { kind: 'attempt', id: attempt._id, title: quizTitle ?? null },
  });
  attempt.diamondsEarned = diamondAmount;

  await notificationService.createNotification({
    userId: attempt.student,
    type: 'quiz',
    title: "💎 Diamond qo'lga kiritdingiz!",
    message: `📚 Fan: "${quizTitle}"\n👨‍🏫 O'qituvchi: ${teacherName ?? '—'}\n💎 Mukofot: ${diamondAmount} diamond`,
    meta: { quizId: attempt.quiz._id ?? attempt.quiz, attemptId: attempt._id },
    url: frontendLinks.quizAttemptResult(attempt.quiz._id ?? attempt.quiz, attempt._id),
    buttonText: "📊 Natijani ko'rish",
  });
};

// ─────────────────────────────────────────
// START ATTEMPT
// ─────────────────────────────────────────
const startAttempt = async (quizId, studentId) => {
  const quiz = await Quiz.findById(quizId).populate('createdBy', 'tarif');
  if (!quiz) throw new ApiError(404, 'Quiz topilmadi');
  if (!quiz.isActive) throw new ApiError(400, 'Bu quiz faol emas');

  // Bu quiz studentning sinfi (grade.number/letter) uchun mo'ljallanganmi —
  // bir nechta sinf (masalan 3-A, 3-B, 4-A) tanlangan bo'lishi mumkin
  const student = await User.findById(studentId).select('grade');
  const matchedGrade = findMatchingTargetGrade(quiz, student?.grade);
  if (!matchedGrade) {
    throw new ApiError(403, GRADE_MISMATCH_MESSAGE);
  }

  // Har bir sinf (masalan 3-A va 3-B) o'zining alohida boshlash oralig'iga ega
  // bo'lishi mumkin — belgilanmagan bo'lsa quiz darajasidagi umumiy oraliq qo'llaniladi
  const { availableFrom, availableUntil } = getEffectiveAvailability(quiz, matchedGrade);

  // Faqat "boshlash"ni cheklaydi — allaqachon boshlangan attempt oraliq
  // tugagach ham submit qilinaveradi (pastdagi submitAttempt'da tekshirilmaydi)
  const now = new Date();
  if (availableFrom && now < availableFrom) {
    throw new ApiError(
      400,
      `Bu quiz hali boshlanmagan. Boshlanish vaqti: ${formatTashkentTime(availableFrom)} (Toshkent vaqti)`
    );
  }
  if (availableUntil && now > availableUntil) {
    throw new ApiError(
      400,
      `Bu quizni boshlash muddati tugagan. Muddat: ${formatTashkentTime(availableUntil)} (Toshkent vaqti)`
    );
  }

  // Necha marta uringan
  const attemptCount = await QuizAttempt.countDocuments({ quiz: quizId, student: studentId });

  // Standart tarifdagi o'qituvchining testida 1 martagacha, premiumda so'ralgan
  // qiymatgacha (matchedGrade'da alohida ko'rsatilgan bo'lsa o'sha, aks holda quiz.maxAttempts)
  const requestedMaxAttempts = matchedGrade.maxAttempts ?? quiz.maxAttempts;
  const effectiveMaxAttempts = getEffectiveMaxAttempts(quiz, quiz.createdBy?.tarif, matchedGrade);

  if (attemptCount >= effectiveMaxAttempts) {
    const premiumHint =
      effectiveMaxAttempts < requestedMaxAttempts
        ? " (ko'proq urinish uchun o'qituvchi premium tarifga o'tishi kerak)"
        : '';
    throw new ApiError(
      400,
      `Siz bu quizga ${effectiveMaxAttempts} martadan ko'p urina olmaysiz${premiumHint}`
    );
  }

  // Tugallanmagan attempt bormi
  const inProgress = await QuizAttempt.findOne({
    quiz: quizId,
    student: studentId,
    status: 'in_progress',
  });

  if (inProgress) return inProgress; // qayta boshlash o'rniga davom ettiradi

  const attempt = await QuizAttempt.create({
    quiz: quizId,
    student: studentId,
    attemptNumber: attemptCount + 1,
    startedAt: new Date(),
  });

  return attempt;
};

// ─────────────────────────────────────────
// SUBMIT ATTEMPT
// ─────────────────────────────────────────
const submitAttempt = async (attemptId, studentId, answers, { autoSubmitReason = null } = {}) => {
  // answers = [{ questionId, givenAnswer }, ...]

  const attempt = await QuizAttempt.findById(attemptId);
  if (!attempt) throw new ApiError(404, 'Attempt topilmadi');

  if (attempt.student.toString() !== studentId.toString()) {
    throw new ApiError(403, 'Bu attempt sizniki emas');
  }

  if (attempt.status !== 'in_progress') {
    throw new ApiError(400, 'Bu attempt allaqachon yakunlangan');
  }

  const quiz = await Quiz.findById(attempt.quiz);

  // Vaqt limiti tekshiruvi — tarmoq kechikishi uchun kichik zahira (GRACE) bilan.
  // Oshib ketgan bo'lsa attempt 'expired' deb yakunlanadi (0 ball, diamond berilmaydi,
  // bu urinish ham maxAttempts hisobiga kiradi) — aks holda student cheksiz vaqt
  // javob izlab, keyin oddiy submit qilib normal baho olishi mumkin edi.
  const GRACE_SECONDS = 20;
  const studentGradeDoc = await User.findById(studentId).select('grade');
  const matchedGrade = findMatchingTargetGrade(quiz, studentGradeDoc?.grade);
  const effectiveTimeLimit = getEffectiveTimeLimit(quiz, matchedGrade); // daqiqada
  const elapsedSeconds = (Date.now() - attempt.startedAt.getTime()) / 1000;

  if (elapsedSeconds > effectiveTimeLimit * 60 + GRACE_SECONDS) {
    attempt.status = 'expired';
    // Urinish vaqt tugagan paytda yopilgan deb yoziladi — o'quvchi testni ochib
    // tashlab ketib, kunlar o'tib qaytsa ham davomiylik vaqt limitidan oshmaydi
    attempt.submittedAt = new Date(
      attempt.startedAt.getTime() + effectiveTimeLimit * 60 * 1000
    );
    await attempt.save();
    throw new ApiError(
      400,
      `Vaqt tugagan (${effectiveTimeLimit} daqiqa) — bu urinish bekor qilindi`,
      'ATTEMPT_EXPIRED'
    );
  }

  const questions = await Question.find({ quiz: attempt.quiz });

  let totalPoints = 0;
  let earnedPoints = 0;

  const evaluatedAnswers = questions.map((question) => {
    totalPoints += question.points;

    const studentAnswer = answers.find((a) => a.questionId.toString() === question._id.toString());

    const givenAnswer = studentAnswer?.givenAnswer ?? null;

    let isCorrect = false;
    let pointsEarned = 0;

    if (question.type === 'open_ended') {
      // open_ended — teacher keyinroq tekshiradi
      isCorrect = false;
      pointsEarned = 0;
    } else {
      isCorrect = String(givenAnswer) === String(question.correctAnswer);
      if (isCorrect) {
        pointsEarned = question.points;
        earnedPoints += question.points;
      }
    }

    return {
      question: question._id,
      givenAnswer,
      isCorrect,
      pointsEarned,
    };
  });

  const scorePercent = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;

  const passed = scorePercent >= quiz.passingScore;

  // Open ended savollar bo'lsa — 'reviewed' kutadi
  const hasOpenEnded = questions.some((q) => q.type === 'open_ended');

  attempt.answers = evaluatedAnswers;
  attempt.totalPoints = totalPoints;
  attempt.earnedPoints = earnedPoints;
  attempt.scorePercent = scorePercent;
  attempt.passed = passed;
  attempt.status = hasOpenEnded ? 'submitted' : 'reviewed';
  attempt.submittedAt = new Date();
  attempt.autoSubmitReason = autoSubmitReason ?? null;

  const [student, teacher] = await Promise.all([
    User.findById(studentId).select('name grade'),
    User.findById(quiz.createdBy).select('name'),
  ]);

  // O'qituvchiga boradigan xabarlarda o'quvchi ismi bilan birga sinfi ham ko'rsatiladi
  const studentGrade = formatGrade(student?.grade);
  const studentLine = `👤 O'quvchi: ${student?.name ?? 'Talaba'}${studentGrade ? `\n🏫 Sinf: ${studentGrade}` : ''}`;

  const correctCount = evaluatedAnswers.filter((a) => a.isCorrect).length;
  const totalQuestions = evaluatedAnswers.length;

  if (attempt.status === 'reviewed') {
    // Avtomatik baholangan (ochiq savolsiz) — natija darhol tayyor,
    // shuning uchun ham studentga, ham testni tuzgan o'qituvchiga xabar boradi
    await awardQuizDiamonds(attempt, quiz.title, teacher?.name);

    await notificationService.createNotification({
      userId: attempt.student,
      type: 'quiz',
      title: passed ? "🏆 Test yakunlandi — o'tdingiz!" : '📊 Test yakunlandi',
      message: `📚 Fan: "${quiz.title}"\n👨‍🏫 O'qituvchi: ${teacher?.name ?? '—'}\n✅ Natija: ${correctCount}/${totalQuestions} ta savolga to'g'ri javob berdingiz (${scorePercent}%)\n${passed ? "🎉 Tabriklaymiz, testdan muvaffaqiyatli o'tdingiz!" : "💪 O'tish balidan past natija — qayta urinib ko'ring!"}`,
      meta: { quizId: quiz._id, attemptId: attempt._id },
      url: frontendLinks.quizAttemptResult(quiz._id, attempt._id),
      buttonText: "📊 Natijani ko'rish",
    });

    await notificationService.createNotification({
      userId: quiz.createdBy,
      type: 'quiz',
      title: TEACHER_RESULT_TITLE,
      message: formatTeacherResultMessage({
        student,
        quizTitle: quiz.title,
        correctCount,
        totalQuestions,
        scorePercent,
        passed,
      }),
      meta: { quizId: quiz._id, attemptId: attempt._id, studentId },
      url: frontendLinks.teacherQuizResults(quiz._id),
      buttonText: "📋 Natijalarni ko'rish",
    });
  } else {
    // Ochiq savol bor — o'qituvchi tekshirgandan keyin (reviewOpenEnded) student
    // xabar oladi, o'qituvchiga esa faqat "tekshirish kerak" xabari yetarli
    const openEndedCount = questions.filter((q) => q.type === 'open_ended').length;

    await notificationService.createNotification({
      userId: quiz.createdBy,
      type: 'quiz',
      title: '📝 Tekshirish kerak',
      message: `${studentLine}\n📚 Fan: "${quiz.title}"\n❓ ${openEndedCount} ta ochiq savolga javob yubordi — tekshirib, baholab bering`,
      meta: { quizId: quiz._id, attemptId: attempt._id, studentId },
      url: frontendLinks.reviewOpenEnded(quiz._id, attempt._id),
      buttonText: '🌐 Saytda tekshirish',
      // Ba'zi o'qituvchilar uchun botning o'zida tekshirish qulayroq — bot.js'dagi
      // callback_query handler shu tugmani bosilganda /tekshir oqimini boshlaydi
      callbackData: `startreview_${attempt._id}`,
      callbackButtonText: '🤖 Botda tekshirish',
    });
  }

  await attempt.save();

  return attempt;
};

// ─────────────────────────────────────────
// LOG VIOLATION (anti-cheat)
// ─────────────────────────────────────────
// Bitta urinishda saqlanadigan yozuvlar chegarasi — so'rovlar bilan bazani to'ldirib
// yubormaslik uchun (undan keyingilari hisobga olinmaydi)
const MAX_STORED_VIOLATIONS = 100;

const logViolation = async (attemptId, studentId, { kind, durationMs = null }) => {
  const attempt = await QuizAttempt.findOneAndUpdate(
    {
      _id: attemptId,
      student: studentId,
      status: 'in_progress',
      [`violations.${MAX_STORED_VIOLATIONS - 1}`]: { $exists: false },
    },
    {
      $push: {
        violations: {
          kind,
          at: new Date(),
          durationMs: durationMs == null ? null : Math.round(durationMs),
        },
      },
    },
    { returnDocument: 'after' }
  );

  if (!attempt) {
    const existing = await QuizAttempt.findById(attemptId).select('student status violations');
    if (!existing) throw new ApiError(404, 'Attempt topilmadi');
    if (existing.student.toString() !== studentId.toString()) {
      throw new ApiError(403, 'Bu attempt sizniki emas');
    }
    if (existing.status !== 'in_progress') {
      throw new ApiError(400, 'Bu attempt allaqachon yakunlangan');
    }
    // Chegara to'lgan — yangisi yozilmaydi, mavjud son qaytariladi
    return { violationCount: existing.violations.length };
  }

  return { violationCount: attempt.violations.length };
};

// ─────────────────────────────────────────
// GET MY ATTEMPTS
// ─────────────────────────────────────────
const getMyAttempts = async (quizId, studentId) => {
  const attempts = await QuizAttempt.find({ quiz: quizId, student: studentId }).sort({
    attemptNumber: 1,
  });

  const [quiz, student] = await Promise.all([
    Quiz.findById(quizId).populate('createdBy', 'tarif'),
    User.findById(studentId).select('grade'),
  ]);
  const matchedGrade = findMatchingTargetGrade(quiz, student?.grade);
  const maxAttempts = getEffectiveMaxAttempts(quiz, quiz.createdBy?.tarif, matchedGrade);

  return {
    attempts,
    attemptsUsed: attempts.length,
    attemptsRemaining: maxAttempts - attempts.length,
    maxAttempts,
  };
};

// ─────────────────────────────────────────
// GET ALL RESULTS (teacher / admin)
// ─────────────────────────────────────────
const getQuizResults = async (quizId, teacherId, role) => {
  const quiz = await Quiz.findById(quizId);
  if (!quiz) throw new ApiError(404, 'Quiz topilmadi');

  const isOwner = quiz.createdBy.toString() === teacherId.toString();
  const isAdmin = ['admin', 'superadmin'].includes(role);

  if (!isOwner && !isAdmin) {
    throw new ApiError(403, "Siz bu quiz natijalarini ko'ra olmaysiz");
  }

  const attempts = await QuizAttempt.find({
    quiz: quizId,
    status: { $in: ['submitted', 'reviewed', 'expired'] },
  })
    .populate('student', 'name phone grade')
    .sort({ createdAt: -1 });

  return attempts;
};

// ─────────────────────────────────────────
// REVIEW OPEN ENDED (teacher)
// ─────────────────────────────────────────
// fromBot — bot o'qituvchiga natijani o'zi (/tekshir eslatmasi bilan) yuboradi,
// shuning uchun o'qituvchining Telegram nusxasi yuborilmaydi (ilovadagi bildirishnoma qoladi)
const reviewOpenEnded = async (attemptId, teacherId, reviewedAnswers, { fromBot = false } = {}) => {
  // reviewedAnswers = [{ questionId, pointsEarned, isCorrect, feedback? }]
  // isCorrect va pointsEarned bir-biridan mustaqil — ustoz qisman ball berib,
  // baribir "to'liq to'g'ri emas" deb belgilashi mumkin (yoki aksincha)

  const attempt = await QuizAttempt.findById(attemptId).populate({
    path: 'quiz',
    populate: { path: 'createdBy', select: 'name' },
  });
  if (!attempt) throw new ApiError(404, 'Attempt topilmadi');

  if (attempt.quiz.createdBy._id.toString() !== teacherId.toString()) {
    throw new ApiError(403, 'Siz bu attemptni tekshira olmaysiz');
  }

  let earnedPoints = 0;

  attempt.answers = attempt.answers.map((ans) => {
    const reviewed = reviewedAnswers.find(
      (r) => r.questionId.toString() === ans.question.toString()
    );

    if (reviewed) {
      ans.pointsEarned = reviewed.pointsEarned;
      ans.isCorrect = Boolean(reviewed.isCorrect);
      ans.feedback = reviewed.feedback ?? null;
    }

    earnedPoints += ans.pointsEarned;
    return ans;
  });

  const scorePercent =
    attempt.totalPoints > 0 ? Math.round((earnedPoints / attempt.totalPoints) * 100) : 0;

  attempt.earnedPoints = earnedPoints;
  attempt.scorePercent = scorePercent;
  attempt.passed = scorePercent >= attempt.quiz.passingScore;
  attempt.status = 'reviewed';

  await awardQuizDiamonds(attempt, attempt.quiz.title, attempt.quiz.createdBy?.name);

  await attempt.save();

  const correctCount = attempt.answers.filter((a) => a.isCorrect).length;
  const totalQuestions = attempt.answers.length;

  await notificationService.createNotification({
    userId: attempt.student,
    type: 'quiz',
    title: '✅ Natijangiz baholandi',
    message: `📚 Fan: "${attempt.quiz.title}"\n👨‍🏫 O'qituvchi: ${attempt.quiz.createdBy?.name ?? '—'}\n📊 Yakuniy natija: ${correctCount}/${totalQuestions} to'g'ri (${scorePercent}%)\n${attempt.passed ? "🎉 Testdan muvaffaqiyatli o'tdingiz!" : "📌 Afsuski, testdan o'ta olmadingiz"}`,
    meta: { quizId: attempt.quiz._id, attemptId: attempt._id },
    url: frontendLinks.quizAttemptResult(attempt.quiz._id, attempt._id),
    buttonText: "📊 Natijani ko'rish",
  });

  // O'qituvchiga — avtomatik baholangan testlardagi bilan bir xil "📥 Yangi natija"
  const student = await User.findById(attempt.student).select('name grade');
  await notificationService.createNotification({
    userId: attempt.quiz.createdBy._id,
    type: 'quiz',
    title: TEACHER_RESULT_TITLE,
    message: formatTeacherResultMessage({
      student,
      quizTitle: attempt.quiz.title,
      correctCount,
      totalQuestions,
      scorePercent,
      passed: attempt.passed,
    }),
    meta: { quizId: attempt.quiz._id, attemptId: attempt._id, studentId: attempt.student },
    url: frontendLinks.teacherQuizResults(attempt.quiz._id),
    buttonText: "📋 Natijalarni ko'rish",
    skipTelegram: fromBot,
  });

  return attempt;
};

// quizAttempt.service.js ga qo'shish
const getAttemptById = async (attemptId, userId, role) => {
  const attempt = await QuizAttempt.findById(attemptId)
    .populate('student', 'name phone grade')
    .populate('answers.question', 'text type points');

  if (!attempt) throw new ApiError(404, 'Attempt topilmadi');

  const isOwner = attempt.student._id.toString() === userId.toString();
  const isTeacher = ['teacher', 'admin', 'superadmin'].includes(role);

  if (!isOwner && !isTeacher) {
    throw new ApiError(403, "Siz bu attemptni ko'ra olmaysiz");
  }

  return attempt;
};

// DELETE /quizzes/attempts/:attemptId — superadmin: test xato ketgan/noto'g'ri
// ishlangan urinishni butunlay o'chiradi (shu bilan student uni qayta urinib
// ko'rishi mumkin bo'ladi — maxAttempts hisobidan ham chiqib ketadi). Agar shu
// urinish uchun diamond allaqachon berilgan bo'lsa, xuddi shu formula bilan
// qayta hisoblab, studentdan qaytarib olinadi (0'dan pastga tushmaydi)
const deleteAttempt = async (attemptId, actorId = null) => {
  const attempt = await QuizAttempt.findById(attemptId).populate('quiz', 'title');
  if (!attempt) throw new ApiError(404, 'Attempt topilmadi');

  if (attempt.diamondsAwarded) {
    // diamondsEarned — haqiqatda berilgan miqdor. U saqlanmagan eski urinishlar uchun
    // avvalgidek formula bo'yicha (hozirgi tarif bilan) qayta hisoblanadi
    let diamondAmount = attempt.diamondsEarned;
    if (diamondAmount == null) {
      const student = await User.findById(attempt.student).select('tarif');
      const baseAmount = Math.round((attempt.scorePercent / 100) * QUIZ_MAX_REWARD * 100) / 100;
      diamondAmount = applyDiamondMultiplier(baseAmount, student?.tarif);
    }

    if (diamondAmount > 0) {
      await changeDiamonds({
        userId: attempt.student,
        delta: -diamondAmount,
        source: 'attempt_revoked',
        ref: { kind: 'attempt', id: attempt._id, title: attempt.quiz?.title ?? null },
        actorId,
        mode: 'clampAtZero',
      });
    }
  }

  await attempt.deleteOne();
};

// GET /quizzes/pending-reviews — avval oxirgi N ta faol testning har biri uchun
// GET /:id/results chaqirilib, status='submitted' bo'lganlar yig'ilardi. Endi
// bitta so'rov bilan, eng eski submittedAt birinchi (navbat tartibida)
const getPendingReviews = async ({ quizId, page, limit }, teacherId, role) => {
  const { skip, limit: pageLimit } = getPagination({ page, limit });

  const filter = { status: 'submitted' };

  if (quizId) {
    if (role === 'teacher') {
      const quiz = await Quiz.findById(quizId);
      if (!quiz || quiz.createdBy.toString() !== teacherId.toString()) {
        throw new ApiError(403, "Siz bu quiz natijalarini ko'ra olmaysiz");
      }
    }
    filter.quiz = quizId;
  } else if (role === 'teacher') {
    const myQuizIds = await Quiz.find({ createdBy: teacherId }).distinct('_id');
    filter.quiz = { $in: myQuizIds };
  }
  // admin/superadmin, quizId berilmagan bo'lsa — hamma quizlar bo'yicha

  const [items, total] = await Promise.all([
    QuizAttempt.find(filter)
      .populate('student', 'name grade avatar')
      .populate('quiz', 'title')
      .sort({ submittedAt: 1 })
      .skip(skip)
      .limit(pageLimit),
    QuizAttempt.countDocuments(filter),
  ]);

  return { items, total };
};

// GET /quizzes/pending-reviews/count — menyudagi son belgisi uchun yengil endpoint
const getPendingReviewsCount = async (teacherId, role) => {
  const filter = { status: 'submitted' };

  if (role === 'teacher') {
    const myQuizIds = await Quiz.find({ createdBy: teacherId }).distinct('_id');
    filter.quiz = { $in: myQuizIds };
  }

  return QuizAttempt.countDocuments(filter);
};

module.exports = {
  formatTeacherResultMessage,
  TEACHER_RESULT_TITLE,
  startAttempt,
  submitAttempt,
  logViolation,
  getMyAttempts,
  getQuizResults,
  reviewOpenEnded,
  getAttemptById,
  deleteAttempt,
  getPendingReviews,
  getPendingReviewsCount,
};
