// src/modules/quiz-attempts/quizAttempt.service.js

const { withTransaction } = require('../../utils/transaction');
const QuizAttempt = require('./quizAttempt.model');
const Quiz = require('../quizzes/quiz.model');
const {
  getEffectiveMaxAttempts,
  getEffectiveTimeLimit,
  findMatchingTargetGrade,
  getEffectiveAvailability,
  GRADE_MISMATCH_MESSAGE,
  NOT_ASSIGNED_MESSAGE,
  isTeacherQuiz,
  isAssignedTeacher,
  canManageQuiz,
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
const { notifyParentsOfAttempt } = require('../parents/parent.notifier');

// Vaqt limiti tugagandan keyin ham shuncha soniya ichida kelgan submit qabul qilinadi
// (tarmoq kechikishi uchun zahira)
const SUBMIT_GRACE_SECONDS = 20;

// Testni o'quvchi ham, (audience='teachers' bo'lsa) o'qituvchi ham ishlashi mumkin
const takerLabel = (user) => (user?.role === 'teacher' ? "O'qituvchi" : "O'quvchi");
const attemptResultUrl = (quiz, attemptId) =>
  isTeacherQuiz(quiz)
    ? frontendLinks.assignedQuizResult(quiz._id, attemptId)
    : frontendLinks.quizAttemptResult(quiz._id, attemptId);

// O'qituvchiga boradigan "📥 Yangi natija" xabari matni — avtomatik baholangan test,
// saytda va botda ochiq savollarni baholash: uchala holatda ham bir xil shakl
const formatTeacherResultMessage = ({ student, quizTitle, correctCount, totalQuestions, scorePercent, passed }) => {
  const studentGrade = formatGrade(student?.grade);
  return (
    `👤 ${takerLabel(student)}: ${student?.name ?? 'Talaba'}${studentGrade ? `\n🏫 Sinf: ${studentGrade}` : ''}\n` +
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
// Commit the status before side effects. On replica sets, the award and its
// ledger entry are part of the same transaction as the conditional update.
const commitAttempt = async (attempt, previousStatus, quizTitle, teacherName) => {
  const eligible = attempt.status === 'reviewed' && previousStatus !== 'reviewed'
    && attempt.attemptNumber === 1 && !attempt.diamondsAwarded;
  let diamondAmount = 0;
  // Olmos faqat o'quvchiga beriladi (o'qituvchi o'ziga berilgan testdan olmos olmaydi)
  const student = eligible ? await User.findById(attempt.student).select('tarif role') : null;
  if (eligible && student?.role !== 'teacher') {
    const baseAmount = Math.round((attempt.scorePercent / 100) * QUIZ_MAX_REWARD * 100) / 100;
    diamondAmount = applyDiamondMultiplier(baseAmount, student?.tarif);
    attempt.diamondsAwarded = true;
    if (diamondAmount > 0) attempt.diamondsEarned = diamondAmount;
  }

  const commit = async (session) => {
    const result = await QuizAttempt.updateOne(
      { _id: attempt._id, status: previousStatus, __v: attempt.__v },
      {
        $set: {
          answers: attempt.answers, totalPoints: attempt.totalPoints, earnedPoints: attempt.earnedPoints,
          scorePercent: attempt.scorePercent, passed: attempt.passed, status: attempt.status,
          submittedAt: attempt.submittedAt, autoSubmitReason: attempt.autoSubmitReason,
          draftAnswers: [], diamondsAwarded: attempt.diamondsAwarded, diamondsEarned: attempt.diamondsEarned,
        },
        $inc: { __v: 1 },
      },
      { session, runValidators: true }
    );
    if (!result.matchedCount) {
      throw new ApiError(400, 'Bu attempt allaqachon yakunlangan', 'ATTEMPT_CONFLICT');
    }
    if (diamondAmount > 0) {
      await changeDiamonds({
        userId: attempt.student,
        delta: diamondAmount,
        source: 'quiz',
        ref: { kind: 'attempt', id: attempt._id, title: quizTitle ?? null },
        session,
      });
    }
  };
  if (diamondAmount > 0) await withTransaction(commit);
  else await commit(null);
  attempt.__v += 1;
  if (diamondAmount <= 0) return;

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
const shuffleInPlace = (items) => {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
};

// Savol mazmuni bo'yicha kalit: bir xil savol testga ikki marta qo'shilgan bo'lsa
// (masalan Word'dan qayta import) — ikkalasi bir kalit oladi. Rasm manzili kalitda
// qoladi, shuning uchun matni bir xil, lekin rasmi boshqa savollar alohida hisoblanadi
const normalizeContent = (html) =>
  String(html ?? '')
    .replace(/<img[^>]*\ssrc=["']?([^"'\s>]+)[^>]*>/gi, ' [img:$1] ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;| /gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const questionContentKey = (q) =>
  [q.type, normalizeContent(q.text), ...(q.options ?? []).map((o) => normalizeContent(o.text))].join(
    '\u0001'
  );

// quiz.questionsPerAttempt bo'lsa — barcha savollardan shuncha tasodifiy savol (Fisher–Yates).
// Mazmuni bir xil savollardan urinishga faqat bittasi tushadi (o'quvchi bir savolni ikki
// marta ko'rmasin). Takror yo'q va savollar yetarli bo'lmasa undefined: urinishga hammasi tushadi
const pickAttemptQuestions = async (quiz) => {
  const limit = quiz.questionsPerAttempt;
  if (!limit) return undefined;
  const questions = await Question.find({ quiz: quiz._id }).select('_id text type options').lean();

  // Har bir mazmun guruhidan tasodifiy bittasi
  const unique = new Map();
  for (const q of shuffleInPlace(questions)) {
    const key = questionContentKey(q);
    if (!unique.has(key)) unique.set(key, q._id);
  }
  const ids = [...unique.values()];

  if (ids.length === questions.length && ids.length <= limit) return undefined;
  return ids.slice(0, limit);
};

const startAttempt = async (quizId, studentId) => {
  const quiz = await Quiz.findById(quizId).populate('createdBy', 'tarif');
  if (!quiz) throw new ApiError(404, 'Quiz topilmadi');
  if (!quiz.isActive) throw new ApiError(400, 'Bu quiz faol emas');

  // Bu quiz studentning sinfi (grade.number/letter) uchun mo'ljallanganmi —
  // bir nechta sinf (masalan 3-A, 3-B, 4-A) tanlangan bo'lishi mumkin
  const student = await User.findById(studentId).select('grade role');
  // O'qituvchilar testida sinf yo'q (matchedGrade = null) — quiz darajasidagi qiymatlar ishlaydi
  const matchedGrade =
    student?.role === 'student' ? findMatchingTargetGrade(quiz, student.grade) : null;
  if (student?.role === 'teacher') {
    if (!isAssignedTeacher(quiz, studentId)) throw new ApiError(403, NOT_ASSIGNED_MESSAGE);
  } else if (!matchedGrade) {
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

  // Tugallanmagan attempt bo'lsa — qayta boshlash o'rniga davom ettiradi. Urinishlar
  // limitidan OLDIN tekshiriladi: ochiq urinishning o'zi ham sanaladi, aks holda
  // oxirgi ruxsat etilgan urinishni (masalan 1 urinishli testda) davom ettirib bo'lmasdi
  await QuizAttempt.init();
  const history = await QuizAttempt.find({ quiz: quizId, student: studentId })
    .select('status attemptNumber').sort({ attemptNumber: -1 }).lean();
  const active = history.find((item) => item.status === 'in_progress');
  if (active) return QuizAttempt.findById(active._id);
  const attemptCount = history.length;

  // Standart tarifdagi o'qituvchining testida 1 martagacha, premiumda so'ralgan
  // qiymatgacha (matchedGrade'da alohida ko'rsatilgan bo'lsa o'sha, aks holda quiz.maxAttempts)
  const requestedMaxAttempts = matchedGrade?.maxAttempts ?? quiz.maxAttempts;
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

  // Deleting an older attempt frees quota but must not reuse a surviving number.
  const attemptNumber = (history[0]?.attemptNumber ?? 0) + 1;
  try {
    return await QuizAttempt.create({
      quiz: quizId,
      student: studentId,
      attemptNumber,
      questions: await pickAttemptQuestions(quiz),
      startedAt: new Date(),
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const winner = await QuizAttempt.findOne({ quiz: quizId, student: studentId, status: 'in_progress' });
    if (winner) return winner;
    throw new ApiError(400, 'Bu attempt allaqachon yakunlangan');
  }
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
  // Oshib ketgan bo'lsa hozir yuborilgan javoblar QABUL QILINMAYDI (aks holda student
  // cheksiz vaqt javob izlab, keyin oddiy submit qilib normal baho olishi mumkin edi):
  // faqat vaqt ichida serverga saqlangan javoblar (draftAnswers) baholanadi, ular
  // bo'lmasa urinish 'expired' (0 ball). Bu urinish ham maxAttempts hisobiga kiradi.
  const deadline = await getAttemptDeadline(attempt, quiz);
  if (Date.now() > deadline.getTime() + SUBMIT_GRACE_SECONDS * 1000) {
    const { graded } = await closeOverdueAttempt(attempt, quiz, deadline);
    if (graded) return attempt;
    const limitMinutes = Math.round((deadline - attempt.startedAt) / 60000);
    throw new ApiError(
      400,
      `Vaqt tugagan (${limitMinutes} daqiqa) — bu urinish bekor qilindi`,
      'ATTEMPT_EXPIRED'
    );
  }

  // Bo'sh javoblar ('' / -1 / null) javob berilmagan deb hisoblanadi
  const given = (answers ?? []).filter((a) => hasGivenAnswer(a.givenAnswer));
  return finalizeAttempt(attempt, quiz, given, { autoSubmitReason });
};

// Urinishning vaqt limiti tugaydigan payt — o'quvchining sinfi uchun targetGrades'dagi
// timeLimit, bo'lmasa quiz.timeLimit (daqiqada)
const getAttemptDeadline = async (attempt, quiz) => {
  const student = await User.findById(attempt.student).select('grade');
  const limit = getEffectiveTimeLimit(quiz, findMatchingTargetGrade(quiz, student?.grade));
  return new Date(attempt.startedAt.getTime() + limit * 60 * 1000);
};

const hasGivenAnswer = (value) =>
  !(value === undefined || value === null || value === '' || value === -1);

// Vaqti o'tgan urinishni yopadi: vaqt ichida saqlangan javoblar bo'lsa — ular bo'yicha
// odatdagidek baholanadi (autoSubmitReason 'time'), bo'lmasa 'expired' (0 ball).
// Ikkala holatda ham submittedAt = vaqt tugagan payt (davomiylik limitdan oshmaydi)
const closeOverdueAttempt = async (attempt, quiz, deadline) => {
  const saved = (attempt.draftAnswers ?? [])
    .filter((a) => hasGivenAnswer(a.givenAnswer))
    .map((a) => ({ questionId: a.question, givenAnswer: a.givenAnswer }));

  if (saved.length > 0) {
    await finalizeAttempt(attempt, quiz, saved, { autoSubmitReason: 'time', submittedAt: deadline });
    return { graded: true };
  }

  attempt.status = 'expired';
  attempt.submittedAt = deadline;
  attempt.autoSubmitReason = 'time';
  attempt.draftAnswers = [];
  await commitAttempt(attempt, 'in_progress', quiz.title);
  // Ota-onaga: test vaqti javobsiz tugadi
  await notifyParentsOfAttempt(attempt, { quizTitle: quiz.title });
  return { graded: false };
};

// Javoblarni baholab urinishni yakunlaydi va o'quvchi/o'qituvchiga xabar yuboradi
const finalizeAttempt = async (
  attempt,
  quiz,
  answers,
  { autoSubmitReason = null, submittedAt = new Date() } = {}
) => {
  const studentId = attempt.student;
  // Tasodifiy tanlangan savollar bo'lsa — faqat ular baholanadi (jami ball ham shulardan)
  const picked = attempt.questions?.length ? { _id: { $in: attempt.questions } } : {};
  const questions = await Question.find({ quiz: attempt.quiz, ...picked });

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
  attempt.submittedAt = submittedAt;
  attempt.autoSubmitReason = autoSubmitReason ?? null;
  attempt.draftAnswers = [];

  const [student, teacher] = await Promise.all([
    User.findById(studentId).select('name grade role'),
    User.findById(quiz.createdBy).select('name'),
  ]);

  // O'qituvchiga boradigan xabarlarda o'quvchi ismi bilan birga sinfi ham ko'rsatiladi
  const studentGrade = formatGrade(student?.grade);
  const studentLine = `👤 ${takerLabel(student)}: ${student?.name ?? 'Talaba'}${studentGrade ? `\n🏫 Sinf: ${studentGrade}` : ''}`;

  const correctCount = evaluatedAnswers.filter((a) => a.isCorrect).length;
  const totalQuestions = evaluatedAnswers.length;

  await commitAttempt(attempt, 'in_progress', quiz.title, teacher?.name);

  if (attempt.status === 'reviewed') {
    // Avtomatik baholangan (ochiq savolsiz) — natija darhol tayyor,
    // shuning uchun ham studentga, ham testni tuzgan o'qituvchiga xabar boradi
    await notificationService.createNotification({
      userId: attempt.student,
      type: 'quiz',
      title: passed ? "🏆 Test yakunlandi — o'tdingiz!" : '📊 Test yakunlandi',
      message: `📚 Fan: "${quiz.title}"\n👨‍🏫 O'qituvchi: ${teacher?.name ?? '—'}\n✅ Natija: ${correctCount}/${totalQuestions} ta savolga to'g'ri javob berdingiz (${scorePercent}%)\n${passed ? "🎉 Tabriklaymiz, testdan muvaffaqiyatli o'tdingiz!" : "💪 O'tish balidan past natija — qayta urinib ko'ring!"}`,
      meta: { quizId: quiz._id, attemptId: attempt._id },
      url: attemptResultUrl(quiz, attempt._id),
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

  // Ota-onaga faqat yakuniy natija boradi — ochiq savolli test ustoz baholagach (reviewOpenEnded)
  if (attempt.status === 'reviewed') {
    await notifyParentsOfAttempt(attempt, {
      quizTitle: quiz.title,
      teacherName: teacher?.name,
      correctCount,
      totalQuestions,
    });
  }

  return attempt;
};

// ─────────────────────────────────────────
// SAVE DRAFT ANSWERS
// ─────────────────────────────────────────
// Test davomida belgilangan javoblarni (baholamasdan) saqlaydi — har safar to'liq
// ro'yxat keladi va eskisini almashtiradi. Vaqt tugagach qabul qilinmaydi.
const MAX_DRAFT_ANSWERS = 500;

const saveDraftAnswers = async (attemptId, studentId, answers) => {
  const attempt = await QuizAttempt.findById(attemptId).select('quiz student status startedAt');
  if (!attempt) throw new ApiError(404, 'Attempt topilmadi');
  if (attempt.student.toString() !== studentId.toString()) {
    throw new ApiError(403, 'Bu attempt sizniki emas');
  }
  if (attempt.status !== 'in_progress') {
    throw new ApiError(400, 'Bu attempt allaqachon yakunlangan');
  }

  const quiz = await Quiz.findById(attempt.quiz).select('timeLimit targetGrades');
  const deadline = await getAttemptDeadline(attempt, quiz);
  if (Date.now() > deadline.getTime() + SUBMIT_GRACE_SECONDS * 1000) {
    throw new ApiError(400, 'Vaqt tugagan — javoblar saqlanmadi', 'ATTEMPT_EXPIRED');
  }

  const draftAnswers = answers
    .slice(0, MAX_DRAFT_ANSWERS)
    .filter((a) => hasGivenAnswer(a.givenAnswer))
    .map((a) => ({ question: a.questionId, givenAnswer: a.givenAnswer }));
  const savedAt = new Date();

  // Shu orada yakunlangan bo'lsa (submit/cron) — tegmaymiz
  const result = await QuizAttempt.updateOne(
    { _id: attemptId, status: 'in_progress' },
    { $set: { draftAnswers, draftSavedAt: savedAt } }
  );
  if (result.matchedCount === 0) throw new ApiError(400, 'Bu attempt allaqachon yakunlangan');

  return { savedCount: draftAnswers.length, savedAt };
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

// O'chirilgan o'quvchi populate'da null bo'lib qoladi va ID'si yo'qoladi.
// ID'ni qaytarib qo'yamiz — frontend bitta o'quvchining urinishlarini
// guruhlay olsin va attempt.student._id kabi joylar yiqilmasin.
const populateStudentKeepingId = async (docs, select) => {
  const list = (Array.isArray(docs) ? docs : [docs]).filter(Boolean);
  const ids = list.map((doc) => doc.student);
  await QuizAttempt.populate(list, { path: 'student', select });
  list.forEach((doc, i) => {
    if (!doc.student && ids[i]) doc.student = ids[i];
  });
  return docs;
};

// Populate qilingan yoki qilinmagan student maydonidan ID
const studentIdOf = (attempt) => attempt.student?._id ?? attempt.student;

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
  }).sort({ createdAt: -1 });

  return populateStudentKeepingId(attempts, 'name phone grade');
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

  const previousStatus = attempt.status;
  if (!['submitted', 'reviewed'].includes(previousStatus)) {
    throw new ApiError(400, 'Urinish baholashga tayyor emas');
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

  await commitAttempt(attempt, previousStatus, attempt.quiz.title, attempt.quiz.createdBy?.name);

  const correctCount = attempt.answers.filter((a) => a.isCorrect).length;
  const totalQuestions = attempt.answers.length;

  await notificationService.createNotification({
    userId: attempt.student,
    type: 'quiz',
    title: '✅ Natijangiz baholandi',
    message: `📚 Fan: "${attempt.quiz.title}"\n👨‍🏫 O'qituvchi: ${attempt.quiz.createdBy?.name ?? '—'}\n📊 Yakuniy natija: ${correctCount}/${totalQuestions} to'g'ri (${scorePercent}%)\n${attempt.passed ? "🎉 Testdan muvaffaqiyatli o'tdingiz!" : "📌 Afsuski, testdan o'ta olmadingiz"}`,
    meta: { quizId: attempt.quiz._id, attemptId: attempt._id },
    url: attemptResultUrl(attempt.quiz, attempt._id),
    buttonText: "📊 Natijani ko'rish",
  });

  // O'qituvchiga — avtomatik baholangan testlardagi bilan bir xil "📥 Yangi natija"
  const student = await User.findById(attempt.student).select('name grade role');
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

  await notifyParentsOfAttempt(attempt, {
    quizTitle: attempt.quiz.title,
    teacherName: attempt.quiz.createdBy?.name,
    correctCount,
    totalQuestions,
  });

  return attempt;
};

// quizAttempt.service.js ga qo'shish
const getAttemptById = async (attemptId, userId, role) => {
  const attempt = await QuizAttempt.findById(attemptId).populate(
    'answers.question',
    'text type points'
  );

  if (!attempt) throw new ApiError(404, 'Attempt topilmadi');
  await populateStudentKeepingId(attempt, 'name phone grade');

  const isOwner = String(studentIdOf(attempt)) === String(userId);
  // Urinishda savollar qaysi javobi to'g'riligi bilan ko'rinadi — boshqa o'qituvchiga berilmaydi
  const quiz = isOwner ? null : await Quiz.findById(attempt.quiz).select('createdBy');
  const canManage =
    ['admin', 'superadmin'].includes(role) ||
    (role === 'teacher' && quiz && canManageQuiz(quiz, userId, role));

  if (!isOwner && !canManage) {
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
      .populate('quiz', 'title')
      .sort({ submittedAt: 1 })
      .skip(skip)
      .limit(pageLimit),
    QuizAttempt.countDocuments(filter),
  ]);

  await populateStudentKeepingId(items, 'name grade avatar');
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

// Vaqti o'tib ketgan, lekin hech kim yubormagan urinishlarni yopadi (o'quvchi tabni
// yopgan, internet uzilgan...). Aks holda ular abadiy 'in_progress' qolib,
// o'qituvchi natijalarida umuman ko'rinmasdi. Cron (jobs/quizAttemptExpiry.scheduler)
// chaqiradi. Yopish qoidasi submitAttempt'dagi kech yuborish bilan bir xil
// (closeOverdueAttempt): vaqt ichida saqlangan javoblar baholanadi, bo'lmasa 'expired'.
//
// Frontend taymer 0 bo'lganda javoblarni o'zi yuboradi, backend esa GRACE ichida
// qabul qiladi — o'sha yuborish bilan to'qnashmaslik uchun qo'shimcha zahira kutiladi
const EXPIRY_SAFETY_SECONDS = 2 * 60;

const expireOverdueAttempts = async ({ now = new Date() } = {}) => {
  const candidates = await QuizAttempt.find({ status: 'in_progress' })
    .select('quiz student startedAt')
    .populate('quiz', 'timeLimit targetGrades')
    .populate('student', 'grade')
    .lean();

  const result = { checked: candidates.length, expired: 0, graded: 0, failed: 0 };

  for (const candidate of candidates) {
    // Test o'chirilgan bo'lsa limitni bilmaymiz — tegmaymiz
    if (!candidate.quiz || !candidate.startedAt) continue;
    const limit = getEffectiveTimeLimit(
      candidate.quiz,
      findMatchingTargetGrade(candidate.quiz, candidate.student?.grade)
    );
    if (!limit) continue;

    const deadline = new Date(new Date(candidate.startedAt).getTime() + limit * 60 * 1000);
    const closeAfter = deadline.getTime() + (SUBMIT_GRACE_SECONDS + EXPIRY_SAFETY_SECONDS) * 1000;
    if (now.getTime() < closeAfter) continue;

    try {
      // Shu orada o'quvchi yuborgan bo'lsa — tegmaymiz
      const attempt = await QuizAttempt.findOne({ _id: candidate._id, status: 'in_progress' });
      if (!attempt) continue;
      const quiz = await Quiz.findById(attempt.quiz);
      if (!quiz) continue;

      const { graded } = await closeOverdueAttempt(attempt, quiz, deadline);
      if (graded) result.graded += 1;
      else result.expired += 1;
    } catch (error) {
      // Bitta urinishdagi xato qolganlarini to'xtatmasin — keyingi safar qayta uriniladi
      if (error.code === 'ATTEMPT_CONFLICT') continue;
      result.failed += 1;
      console.error(`❌ Urinishni yopib bo'lmadi (${candidate._id}):`, error.message);
    }
  }

  return result;
};

module.exports = {
  formatTeacherResultMessage,
  expireOverdueAttempts,
  TEACHER_RESULT_TITLE,
  startAttempt,
  submitAttempt,
  saveDraftAnswers,
  logViolation,
  getMyAttempts,
  getQuizResults,
  reviewOpenEnded,
  getAttemptById,
  deleteAttempt,
  getPendingReviews,
  getPendingReviewsCount,
};
