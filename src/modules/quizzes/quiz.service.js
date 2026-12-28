// src/modules/quizzes/quiz.service.js

const Quiz = require('./quiz.model');
const pick = require('../../utils/pick');
const Question = require('../questions/question.model');
const QuizAttempt = require('../quiz-attempts/quizAttempt.model');
const User = require('../users/user.model');
const ApiError = require('../../utils/ApiError');
const { getPagination, buildMeta } = require('../../utils/paginate');
const {
  ELEMENTARY_MAX_GRADE,
  MIDDLE_MAX_GRADE,
  MIN_QUESTIONS_ELEMENTARY,
  MIN_QUESTIONS_MIDDLE,
  MIN_QUESTIONS_SENIOR,
} = require('../../config/quizRules');
const quizActivation = require('./quizActivation.service');
const questionModel = require('../questions/question.model');
const notificationService = require('../notifications/notification.service');
const { frontendLinks } = require('../../config/frontendLinks');

// Standart tarifdagi o'qituvchining testlarida studentlar faqat 1 marta urina oladi —
// ko'proq urinish (quiz.maxAttempts) faqat o'qituvchi premium tarifga o'tgandan keyin ishlaydi.
// Bu yerda hisoblanadi (saqlanmaydi), shuning uchun o'qituvchi keyin premium olsa,
// mavjud quizlarni qayta sozlamasdan avtomatik ko'proq urinish ochiladi.
const STANDARD_MAX_ATTEMPTS = 1;

// matchedGrade — shu sinf uchun targetGrades'dagi mos yozuv (bo'lishi yoki bo'lmasligi
// mumkin); uning maxAttempts override'i bo'lsa o'shani, aks holda quiz.maxAttempts'ni
// "so'ralgan" qiymat sifatida oladi, so'ng standart/premium chegarasi qo'llaniladi
const getEffectiveMaxAttempts = (quiz, teacherTarif, matchedGrade) => {
  const requested = matchedGrade?.maxAttempts ?? quiz.maxAttempts;
  if (teacherTarif === 'premium') return requested;
  return Math.min(requested, STANDARD_MAX_ATTEMPTS);
};

// Shu sinf uchun amal qiladigan test ishlash vaqti (daqiqada) — targetGrades
// yozuvida alohida ko'rsatilmagan bo'lsa quiz darajasidagi umumiy qiymat qaytadi
const getEffectiveTimeLimit = (quiz, matchedGrade) => matchedGrade?.timeLimit ?? quiz.timeLimit;

// Studentning grade.number/letter'i quiz.targetGrades'dagi biror yozuvga mos keladimi —
// mos kelsa o'sha yozuvni qaytaradi (aks holda null — student bu testga kira olmaydi).
// letter=null bo'lgan yozuv shu grade raqamining barcha parallellarini qamrab oladi.
const findMatchingTargetGrade = (quiz, studentGrade) => {
  if (!studentGrade?.number) return null;
  return (
    quiz.targetGrades.find(
      (g) => g.number === studentGrade.number && (!g.letter || g.letter === studentGrade.letter)
    ) ?? null
  );
};

// findMatchingTargetGrade'ning MongoDB ekvivalenti — targetGrades ichida studentning
// sinfiga mos yozuv bor testlar (letter null/bo'sh — shu raqamning barcha parallellari).
// Studentda sinf bo'lmasa null qaytaradi — chaqiruvchi bo'sh natija qaytarishi kerak.
const buildStudentGradeFilter = (studentGrade) => {
  if (!studentGrade?.number) return null;
  const letters = [null, ''];
  if (studentGrade.letter) letters.push(studentGrade.letter);
  return {
    targetGrades: { $elemMatch: { number: studentGrade.number, letter: { $in: letters } } },
  };
};

const GRADE_MISMATCH_MESSAGE = 'Bu test sizning sinfingiz uchun emas';
const NOT_ASSIGNED_MESSAGE = 'Bu test sizga berilmagan';
const MAX_TARGET_TEACHERS = 200;

const STAFF_ROLES = ['admin', 'superadmin'];
const isTeacherQuiz = (quiz) => quiz.audience === 'teachers';
const idOf = (ref) => String(ref?._id ?? ref);
// userId — o'qituvchi ekanini chaqiruvchi tekshiradi (allTeachers'da rol ro'yxatdan bilinmaydi)
const isAssignedTeacher = (quiz, userId) =>
  isTeacherQuiz(quiz) &&
  (quiz.allTeachers
    ? idOf(quiz.createdBy) !== String(userId)
    : (quiz.targetTeachers ?? []).some((t) => idOf(t) === String(userId)));
// Test egasi yoki admin — to'g'ri javoblar va natijalarni faqat ular ko'radi
const canManageQuiz = (quiz, userId, role) =>
  STAFF_ROLES.includes(role) || (Boolean(userId) && idOf(quiz.createdBy) === String(userId));

// Tanlangan o'qituvchilar ro'yxatini tekshiradi va takrorlarsiz ID'larni qaytaradi
const resolveTargetTeachers = async (targetTeachers, ownerId) => {
  if (!Array.isArray(targetTeachers) || targetTeachers.length === 0) {
    throw new ApiError(400, "Kamida 1 ta o'qituvchi tanlanishi shart");
  }
  const ids = [...new Set(targetTeachers.map(String))];
  if (ids.length > MAX_TARGET_TEACHERS) {
    throw new ApiError(400, `Ko'pi bilan ${MAX_TARGET_TEACHERS} ta o'qituvchi tanlash mumkin`);
  }
  if (ids.includes(String(ownerId))) {
    throw new ApiError(400, "Testni o'zingizga bera olmaysiz");
  }
  const valid = ids.every((id) => /^[0-9a-f]{24}$/i.test(id));
  const found = valid ? await User.countDocuments({ _id: { $in: ids }, role: 'teacher' }) : 0;
  if (found !== ids.length) {
    throw new ApiError(400, "Tanlangan o'qituvchilardan biri topilmadi");
  }
  return ids;
};

// Faol testni olgan, lekin hali xabar bormagan o'qituvchilarga bildirishnoma yuboradi
const notifyAssignedTeachers = async (quizId) => {
  try {
    const quiz = await Quiz.findById(quizId).select('+notifiedTeachers').populate('createdBy', 'name');
    if (!quiz || !isTeacherQuiz(quiz) || !quiz.isActive) return;
    const notified = new Set((quiz.notifiedTeachers ?? []).map(String));
    const targets = quiz.allTeachers
      ? await User.find({
          role: 'teacher',
          isVerified: true,
          isBlocked: { $ne: true },
          _id: { $ne: quiz.createdBy?._id },
        }).distinct('_id')
      : quiz.targetTeachers;
    const fresh = targets.filter((id) => !notified.has(String(id)));
    if (fresh.length === 0) return;

    await Quiz.updateOne({ _id: quizId }, { $addToSet: { notifiedTeachers: { $each: fresh } } });
    await Promise.all(
      fresh.map((userId) =>
        notificationService.createNotification({
          userId,
          type: 'quiz',
          title: '📝 Sizga test berildi',
          message: `📚 Test: "${quiz.title}"\n👨‍🏫 Kimdan: ${quiz.createdBy?.name ?? '—'}\n⏱ Vaqt: ${quiz.timeLimit} daqiqa`,
          meta: { quizId: quiz._id },
          url: frontendLinks.assignedQuiz(quiz._id),
          buttonText: "📝 Testni ko'rish",
          // Hammaga berilganda faqat ilovadagi bildirishnoma — Telegram'ga ommaviy xabar ketmasin
          skipTelegram: quiz.allTeachers,
        })
      )
    );
  } catch (error) {
    // Xabar ketmasa ham test saqlangan — asosiy amal yiqilmasin
    console.error("O'qituvchilarga test xabari yuborilmadi:", error.message);
  }
};

// Shu student uchun amal qiladigan boshlash oralig'i — mos kelgan targetGrade
// yozuvida alohida belgilangan bo'lsa o'shani, aks holda quiz darajasidagi
// umumiy availableFrom/availableUntil'ni qaytaradi
const getEffectiveAvailability = (quiz, matchedGrade) => ({
  availableFrom: matchedGrade?.availableFrom ?? quiz.availableFrom,
  availableUntil: matchedGrade?.availableUntil ?? quiz.availableUntil,
});

// Har bir targetGrades yozuvini o'zining effektiv (haqiqiy) maxAttempts/timeLimit
// qiymatlari bilan boyitadi — GET javoblarida ko'rsatish uchun (har bir sinf
// boshqacha bo'lishi mumkinligi sababli, yagona umumiy qiymat yetarli emas)
const enrichTargetGrades = (quiz, teacherTarif) =>
  quiz.targetGrades.map((g) => ({
    ...(g.toObject ? g.toObject() : g),
    effectiveMaxAttempts: getEffectiveMaxAttempts(quiz, teacherTarif, g),
    effectiveTimeLimit: getEffectiveTimeLimit(quiz, g),
  }));

// ─────────────────────────────────────────
// CREATE QUIZ
// ─────────────────────────────────────────
const createQuiz = async ({
  title,
  description,
  targetType,
  targetId,
  passingScore,
  maxAttempts,
  timeLimit,
  availableFrom,
  availableUntil,
  targetGrades,
  audience,
  targetTeachers,
  allTeachers,
  antiCheat,
  createdBy,
}) => {
  const forTeachers = audience === 'teachers';
  if (forTeachers && targetType !== 'standalone') {
    throw new ApiError(400, "O'qituvchilar uchun test kurs yoki darsga bog'lanmaydi");
  }

  if (targetType !== 'standalone' && !targetId) {
    throw new ApiError(400, 'Course yoki Lesson uchun targetId kiritilishi shart');
  }

  if (!forTeachers && (!Array.isArray(targetGrades) || targetGrades.length === 0)) {
    throw new ApiError(400, 'Kamida 1 ta sinf (masalan 3-A) tanlanishi shart');
  }
  const grades = forTeachers ? [] : targetGrades;
  const forAll = forTeachers && allTeachers === true;
  const teachers = forTeachers && !forAll ? await resolveTargetTeachers(targetTeachers, createdBy) : [];

  if (availableFrom && availableUntil && new Date(availableUntil) <= new Date(availableFrom)) {
    throw new ApiError(400, "availableUntil availableFrom dan keyin bo'lishi kerak");
  }

  for (const g of grades) {
    if (g.availableFrom && g.availableUntil && new Date(g.availableUntil) <= new Date(g.availableFrom)) {
      throw new ApiError(
        400,
        `${g.number}${g.letter ? `-${g.letter}` : ''}-sinf uchun availableUntil availableFrom dan keyin bo'lishi kerak`
      );
    }
  }

  const quiz = await Quiz.create({
    title,
    description,
    targetType,
    targetId: targetType === 'standalone' ? null : targetId,
    passingScore: passingScore ?? 60,
    maxAttempts: maxAttempts ?? 3,
    timeLimit,
    availableFrom: availableFrom ?? null,
    availableUntil: availableUntil ?? null,
    targetGrades: grades,
    audience: forTeachers ? 'teachers' : 'students',
    targetTeachers: teachers,
    allTeachers: forAll,
    ...(antiCheat ? { antiCheat: pick(antiCheat, ['enabled', 'maxViolations']) } : {}),
    createdBy,
  });

  return quiz;
};

// Bitta sinf raqami bo'yicha minimal savol soni — uch bosqich: 1-4 (boshlang'ich), 5-8 (o'rta), 9-11 (yuqori)
const getMinQuestions = (gradeNumber) => {
  if (gradeNumber <= ELEMENTARY_MAX_GRADE) return MIN_QUESTIONS_ELEMENTARY;
  if (gradeNumber <= MIDDLE_MAX_GRADE) return MIN_QUESTIONS_MIDDLE;
  return MIN_QUESTIONS_SENIOR;
};

const getGradeTierLabel = (gradeNumber) => {
  if (gradeNumber <= ELEMENTARY_MAX_GRADE) return "boshlang'ich sinflar";
  if (gradeNumber <= MIDDLE_MAX_GRADE) return '5-8-sinflar';
  return '9-sinf va undan yuqori sinflar';
};

// "3-A, 3-B, 4-A" ko'rinishida — xato xabarlarida va bildirishnomalarda ishlatiladi
const formatTargetGrades = (targetGrades) =>
  targetGrades.map((g) => (g.letter ? `${g.number}-${g.letter}` : `${g.number}-sinf`)).join(', ');

// Bir nechta sinf tanlangan bo'lsa (masalan 3 va 4-sinf aralash), eng "og'ir"
// (ko'proq savol talab qiladigan) sinfga qarab minimal savol soni belgilanadi —
// shunda quiz har qanday tanlangan sinf uchun yetarlicha chuqur bo'ladi
const getStrictestGradeNumber = (targetGrades) => {
  const uniqueNumbers = [...new Set(targetGrades.map((g) => g.number))];
  return uniqueNumbers.reduce((max, n) => (getMinQuestions(n) > getMinQuestions(max) ? n : max));
};

// Ro'yxatdagi test yonida ko'rinadigan "mening urinishlarim" xulosasi
// (attempts — attemptNumber bo'yicha o'sish tartibida)
const summarizeAttempts = (attempts, maxAttempts) => ({
  attemptsUsed: attempts.length,
  attemptsRemaining: Math.max(0, maxAttempts - attempts.length),
  maxAttempts,
  bestScorePercent: attempts.length ? Math.max(...attempts.map((a) => a.scorePercent)) : null,
  hasInProgress: attempts.some((a) => a.status === 'in_progress'),
  lastStatus: attempts[attempts.length - 1]?.status ?? null,
});

// ─────────────────────────────────────────
// GET QUIZZES ASSIGNED — o'qituvchiga berilgan (o'zi ishlaydigan) faol testlar
// ─────────────────────────────────────────
const getAssignedQuizzes = async (teacherId, { page, limit }) => {
  const filter = {
    isActive: true,
    audience: 'teachers',
    $or: [{ targetTeachers: teacherId }, { allTeachers: true, createdBy: { $ne: teacherId } }],
  };
  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });

  const [quizzes, total] = await Promise.all([
    Quiz.find(filter)
      .select('-targetTeachers')
      .populate('createdBy', 'name tarif')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageLimit),
    Quiz.countDocuments(filter),
  ]);
  const quizIds = quizzes.map((q) => q._id);

  const [questionCounts, attempts] = await Promise.all([
    Question.aggregate([
      { $match: { quiz: { $in: quizIds } } },
      { $group: { _id: '$quiz', count: { $sum: 1 } } },
    ]),
    QuizAttempt.find({ quiz: { $in: quizIds }, student: teacherId })
      .select('quiz scorePercent status attemptNumber')
      .sort({ attemptNumber: 1 }),
  ]);
  const countMap = new Map(questionCounts.map((q) => [String(q._id), q.count]));

  return {
    quizzes: quizzes.map((quiz) => ({
      ...quiz.toObject(),
      questionsCount: countMap.get(String(quiz._id)) ?? 0,
      myAttempts: summarizeAttempts(
        attempts.filter((a) => String(a.quiz) === String(quiz._id)),
        getEffectiveMaxAttempts(quiz, quiz.createdBy?.tarif, null)
      ),
    })),
    meta: buildMeta(total, currentPage, pageLimit),
  };
};

// ─────────────────────────────────────────
// GET QUIZZES — filter bo'yicha
// ─────────────────────────────────────────
const getQuizzes = async ({ targetType, targetId, page, limit }, requesterId, requesterRole) => {
  const filter = { isActive: true };
  // O'qituvchilarga berilgan testlar umumiy ro'yxatda ko'rinmaydi (GET /quizzes/assigned'da)
  if (!STAFF_ROLES.includes(requesterRole)) filter.audience = { $ne: 'teachers' };

  if (targetType) filter.targetType = targetType;
  if (targetType && targetId) filter.targetId = targetId;

  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });

  // Student faqat o'z sinfi (targetGrades) uchun mo'ljallangan testlarni ko'radi —
  // filtr DB darajasida, shuning uchun meta.total ham shu bo'yicha hisoblanadi
  let studentGrade;
  if (requesterRole === 'student') {
    const student = requesterId ? await User.findById(requesterId).select('grade') : null;
    studentGrade = student?.grade;
    const gradeFilter = buildStudentGradeFilter(studentGrade);
    if (!gradeFilter) {
      return { quizzes: [], meta: buildMeta(0, currentPage, pageLimit) };
    }
    Object.assign(filter, gradeFilter);
  }

  const [quizzes, total] = await Promise.all([
    Quiz.find(filter)
      .populate('createdBy', 'name phone tarif')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageLimit),
    Quiz.countDocuments(filter),
  ]);

  const quizIds = quizzes.map((q) => q._id);

  // Har bir quiz uchun savollar soni — N+1 o'rniga bitta $group so'rov
  const questionCounts = await Question.aggregate([
    { $match: { quiz: { $in: quizIds } } },
    { $group: { _id: '$quiz', count: { $sum: 1 } } },
  ]);
  const questionCountMap = new Map(questionCounts.map((q) => [q._id.toString(), q.count]));

  // Student uchun: oldin har bir quiz uchun alohida GET /my-attempts chaqirilardi —
  // endi shu yerning o'zida, bitta so'rov bilan hisoblanadi
  let attemptsByQuiz = new Map();
  if (requesterId && requesterRole === 'student') {
    const attempts = await QuizAttempt.find({ quiz: { $in: quizIds }, student: requesterId })
      .select('quiz scorePercent status attemptNumber')
      .sort({ attemptNumber: 1 });

    for (const attempt of attempts) {
      const key = attempt.quiz.toString();
      if (!attemptsByQuiz.has(key)) attemptsByQuiz.set(key, []);
      attemptsByQuiz.get(key).push(attempt);
    }
  }

  const enrichedQuizzes = quizzes.map((quiz) => {
    const questionsCount = questionCountMap.get(quiz._id.toString()) ?? 0;
    const targetGrades = enrichTargetGrades(quiz, quiz.createdBy?.tarif);
    const enriched = { ...quiz.toObject(), targetGrades, questionsCount };

    if (requesterRole === 'student') {
      const matchedGrade = findMatchingTargetGrade(quiz, studentGrade);
      const maxAttempts = getEffectiveMaxAttempts(quiz, quiz.createdBy?.tarif, matchedGrade);
      enriched.myAttempts = summarizeAttempts(
        attemptsByQuiz.get(quiz._id.toString()) ?? [],
        maxAttempts
      );
    }

    return enriched;
  });

  return { quizzes: enrichedQuizzes, meta: buildMeta(total, currentPage, pageLimit) };
};

// ─────────────────────────────────────────
// GET QUIZZES MY — filter bo'yicha o'qituvchini o'zini testlarini ko'rsatadi
// ─────────────────────────────────────────
const getQuizzesMy = async ({ id, targetType, targetId, search, isActive, page, limit }) => {
  const filter = { createdBy: id };

  if (targetType) filter.targetType = targetType;
  if (targetType && targetId) filter.targetId = targetId;
  // isActive: "true" | "false" — boshqa qiymatlar e'tiborsiz qoldiriladi
  if (isActive === 'true' || isActive === 'false') filter.isActive = isActive === 'true';
  // search — test nomi bo'yicha (regex maxsus belgilari ekranlanadi)
  if (typeof search === 'string' && search.trim()) {
    const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.title = { $regex: escaped, $options: 'i' };
  }

  const { skip, limit: pageLimit, page: currentPage } = getPagination({ page, limit });

  const [quizzes, total] = await Promise.all([
    Quiz.find(filter)
      .populate('createdBy', 'name phone tarif')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageLimit),
    Quiz.countDocuments(filter),
  ]);

  const quizIds = quizzes.map((q) => q._id);

  // Ikkalasi ham bitta $group so'rov — har bir quiz uchun alohida so'rov (N+1) o'rniga
  const [questionCounts, attemptStatsAgg] = await Promise.all([
    Question.aggregate([
      { $match: { quiz: { $in: quizIds } } },
      { $group: { _id: '$quiz', count: { $sum: 1 } } },
    ]),
    QuizAttempt.aggregate([
      // passRate/avgScore — boshqa stats endpointlar (stats.service, course.service)
      // bilan bir xil qoida: 'expired' urinishlar hisobga kirmaydi (texnik xato, baho emas)
      { $match: { quiz: { $in: quizIds }, status: { $in: ['submitted', 'reviewed'] } } },
      {
        $group: {
          _id: '$quiz',
          attemptsCount: { $sum: 1 },
          avgScore: { $avg: '$scorePercent' },
          passedCount: { $sum: { $cond: ['$passed', 1, 0] } },
          pendingReviews: { $sum: { $cond: [{ $eq: ['$status', 'submitted'] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const questionCountMap = new Map(questionCounts.map((q) => [q._id.toString(), q.count]));
  const attemptStatsMap = new Map(attemptStatsAgg.map((s) => [s._id.toString(), s]));

  const quizzesWithCounts = quizzes.map((quiz) => {
    const key = quiz._id.toString();
    const questionsCount = questionCountMap.get(key) ?? 0;
    const targetGrades = enrichTargetGrades(quiz, quiz.createdBy?.tarif);
    const s = attemptStatsMap.get(key);

    const stats = {
      attemptsCount: s?.attemptsCount ?? 0,
      avgScorePercent: s?.avgScore ? Math.round(s.avgScore) : 0,
      passRate: s?.attemptsCount ? Math.round((s.passedCount / s.attemptsCount) * 100) : 0,
      pendingReviews: s?.pendingReviews ?? 0,
    };

    return { ...quiz.toObject(), questionsCount, targetGrades, stats };
  });

  return {
    quizzes: quizzesWithCounts,
    meta: buildMeta(total, currentPage, pageLimit),
  };
};

// ─────────────────────────────────────────
// GET SINGLE QUIZ (studentga — javoblarsiz)
// ─────────────────────────────────────────
const getQuizById = async (quizId, requesterId, requesterRole) => {
  const quiz = await Quiz.findById(quizId).populate('createdBy', 'name phone tarif');
  if (!quiz) throw new ApiError(404, 'Quiz topilmadi');

  if (requesterRole === 'student') {
    const student = requesterId ? await User.findById(requesterId).select('grade') : null;
    if (!findMatchingTargetGrade(quiz, student?.grade)) {
      throw new ApiError(403, GRADE_MISMATCH_MESSAGE);
    }
  }

  const forTeachers = isTeacherQuiz(quiz);
  const canManage = canManageQuiz(quiz, requesterId, requesterRole);
  const isAssigned = requesterRole === 'teacher' && isAssignedTeacher(quiz, requesterId);
  if (forTeachers && !canManage && !isAssigned) {
    throw new ApiError(403, NOT_ASSIGNED_MESSAGE);
  }

  const questions = await Question.find({ quiz: quizId })
    // O'qituvchilar testida namuna javob ham yashiriladi
    .select(forTeachers ? '-correctAnswer -sampleAnswer' : '-correctAnswer')
    .sort({ order: 1 });

  const targetGrades = enrichTargetGrades(quiz, quiz.createdBy?.tarif);
  const result = { ...quiz.toObject(), targetGrades };
  // Test yana kimlarga berilgani faqat egasi va adminga ko'rinadi
  if (!canManage) delete result.targetTeachers;

  return { quiz: result, questions };
};

// ─────────────────────────────────────────
// GET SINGLE QUIZ (teacherga — javoblar bilan)
// ─────────────────────────────────────────
const getQuizByIdWithAnswers = async (quizId, requesterId, requesterRole) => {
  const quiz = await Quiz.findById(quizId)
    .populate('createdBy', 'name phone tarif')
    .populate('targetTeachers', 'name phone');
  if (!quiz) throw new ApiError(404, 'Quiz topilmadi');
  if (!canManageQuiz(quiz, requesterId, requesterRole)) {
    throw new ApiError(403, "Siz bu testning javoblarini ko'ra olmaysiz");
  }

  const questions = await Question.find({ quiz: quizId }).sort({ order: 1 });

  const targetGrades = enrichTargetGrades(quiz, quiz.createdBy?.tarif);

  return { quiz: { ...quiz.toObject(), targetGrades }, questions };
};

// ─────────────────────────────────────────
// UPDATE QUIZ
// ─────────────────────────────────────────
// createdBy (egalik) o'zgartirilmaydi
const QUIZ_UPDATABLE_FIELDS = [
  'title', 'description', 'targetType', 'targetId', 'passingScore', 'maxAttempts',
  'timeLimit', 'targetGrades', 'availableFrom', 'availableUntil', 'isActive',
  'antiCheat', 'questionsPerAttempt', 'targetTeachers', 'allTeachers',
];
// quiz (savolni boshqa quiz'ga ko'chirish) o'zgartirilmaydi
const QUESTION_UPDATABLE_FIELDS = ['text', 'type', 'options', 'correctAnswer', 'sampleAnswer', 'points', 'order'];

const updateQuiz = async (quizId, userId, rawUpdate) => {
  const updateData = pick(rawUpdate, QUIZ_UPDATABLE_FIELDS);
  const quiz = await Quiz.findById(quizId);
  if (!quiz) throw new ApiError(404, 'Quiz topilmadi');

  if (quiz.createdBy.toString() !== userId.toString()) {
    throw new ApiError(403, 'Siz bu quizni tahrirlay olmaysiz');
  }

  // antiCheat qisman yuborilishi mumkin (masalan faqat enabled) — yuborilmagan
  // maydon mavjud qiymatida qoladi, butun obyekt almashib ketmaydi
  if (updateData.antiCheat !== undefined) {
    updateData.antiCheat = {
      enabled: quiz.antiCheat?.enabled ?? true,
      maxViolations: quiz.antiCheat?.maxViolations ?? 3,
      ...pick(updateData.antiCheat ?? {}, ['enabled', 'maxViolations']),
    };
  }

  // Test turi (audience) o'zgarmaydi — faqat shu turga tegishli maydonlar qabul qilinadi
  const forTeachers = isTeacherQuiz(quiz);
  if (forTeachers) {
    delete updateData.targetGrades;
    delete updateData.targetType;
    delete updateData.targetId;
    const forAll =
      updateData.allTeachers === undefined
        ? Boolean(quiz.allTeachers)
        : [true, 'true'].includes(updateData.allTeachers);
    updateData.allTeachers = forAll;
    if (forAll) {
      updateData.targetTeachers = [];
    } else if (updateData.targetTeachers !== undefined || quiz.allTeachers) {
      // "Hammaga" o'chirilsa — aniq o'qituvchilar ko'rsatilishi shart
      updateData.targetTeachers = await resolveTargetTeachers(updateData.targetTeachers, quiz.createdBy);
    }
  } else {
    delete updateData.targetTeachers;
    delete updateData.allTeachers;
  }

  if (updateData.targetGrades !== undefined && !updateData.targetGrades?.length) {
    throw new ApiError(400, 'Kamida 1 ta sinf (masalan 3-A) tanlanishi shart');
  }

  // PATCH'da validator yo'q: bo'sh qiymat — "barcha savollar", aks holda musbat butun son
  const perAttemptChanged = 'questionsPerAttempt' in updateData;
  if (perAttemptChanged) {
    const raw = updateData.questionsPerAttempt;
    if (raw === null || raw === '' || raw === undefined) {
      updateData.questionsPerAttempt = null;
    } else if (!Number.isInteger(Number(raw)) || Number(raw) < 1) {
      throw new ApiError(400, "Har bir o'quvchiga tushadigan savollar soni musbat butun son bo'lishi kerak");
    } else {
      updateData.questionsPerAttempt = Number(raw);
    }
  }

  // O'qituvchilar uchun testda sinf yo'q — kamida bitta savol bo'lsa yetarli
  if (forTeachers && updateData.isActive && !(await Question.exists({ quiz: quizId }))) {
    throw new ApiError(400, "Testni faollashtirish uchun kamida 1 ta savol qo'shing");
  }

  // Faol testda har bir o'quvchiga tushadigan savollar ham minimal sondan kam bo'lmasin
  if (!forTeachers && (updateData.isActive || (quiz.isActive && updateData.isActive !== false && perAttemptChanged))) {
    const targetGrades = updateData.targetGrades ?? quiz.targetGrades;
    const strictestNumber = getStrictestGradeNumber(targetGrades);
    const minQuestions = getMinQuestions(strictestNumber);
    const questionCount = await Question.countDocuments({ quiz: quizId });
    const perAttempt = perAttemptChanged ? updateData.questionsPerAttempt : quiz.questionsPerAttempt;

    if (perAttempt && perAttempt < minQuestions && questionCount >= minQuestions) {
      const tier = getGradeTierLabel(strictestNumber);
      throw new ApiError(
        400,
        `${tier} uchun har bir o'quvchiga kamida ${minQuestions} ta savol tushishi kerak, hozir ${perAttempt} ta`
      );
    }

    if (questionCount < minQuestions) {
      const tier = getGradeTierLabel(strictestNumber);
      throw new ApiError(
        400,
        `Quizni faollashtirish uchun ${tier} (${formatTargetGrades(targetGrades)}) uchun kamida ${minQuestions} ta savol bo'lishi kerak, hozir ${questionCount} ta`
      );
    }
  }

  // isActive form/JSON'dan satr bo'lib kelishi ham mumkin — modeldagi kabi boolean'ga o'giriladi
  const nextActive =
    updateData.isActive === undefined ? quiz.isActive : [true, 'true', 1, '1', 'yes'].includes(updateData.isActive);
  const activating = nextActive && !quiz.isActive;
  // Standart tarif: haftasiga cheklangan sondagi yangi test (403 PREMIUM_REQUIRED)
  if (activating) await quizActivation.assertCanActivate(quiz);

  const updated = await Quiz.findByIdAndUpdate(quizId, updateData, { returnDocument: 'after', runValidators: true });
  if (activating) await quizActivation.recordActivation(quiz);
  else if (quiz.isActive && !nextActive) await quizActivation.recordLegacy(quiz);
  if (forTeachers && nextActive) await notifyAssignedTeachers(quizId);
  return updated;
};

// ─────────────────────────────────────────
// DELETE QUIZ
// ─────────────────────────────────────────
const deleteQuiz = async (quizId, userId, role) => {
  const quiz = await Quiz.findById(quizId);
  if (!quiz) throw new ApiError(404, 'Quiz topilmadi');

  const isOwner = quiz.createdBy.toString() === userId.toString();
  const isAdmin = ['admin', 'superadmin'].includes(role);

  if (!isOwner && !isAdmin) {
    throw new ApiError(403, "Siz bu quizni o'chira olmaysiz");
  }

  await Question.deleteMany({ quiz: quizId });
  await quiz.deleteOne();
};

// ─────────────────────────────────────────
// ADD QUESTION
// ─────────────────────────────────────────
const addQuestion = async (
  quizId,
  userId,
  { text, type, options, correctAnswer, sampleAnswer, points, order }
) => {
  const quiz = await Quiz.findById(quizId);
  if (!quiz) throw new ApiError(404, 'Quiz topilmadi');

  if (quiz.createdBy.toString() !== userId.toString()) {
    throw new ApiError(403, "Siz bu quizga savol qo'sha olmaysiz");
  }

  if (type === 'multiple_choice') {
    if (!options || options.length < 2) {
      throw new ApiError(400, 'Multiple choice uchun kamida 2 ta variant kerak');
    }
    if (correctAnswer === undefined || correctAnswer === null) {
      throw new ApiError(400, "To'g'ri javob ko'rsatilishi shart");
    }
  }

  if (type === 'true_false' && typeof correctAnswer !== 'boolean') {
    throw new ApiError(400, "True/False uchun javob true yoki false bo'lishi kerak");
  }

  const question = await Question.create({
    quiz: quizId,
    text,
    type,
    options: type === 'multiple_choice' ? options : [],
    correctAnswer: type === 'open_ended' ? null : correctAnswer,
    sampleAnswer: type === 'open_ended' ? (sampleAnswer ?? null) : null, // ← qo'shildi
    points: points ?? 1,
    order: order ?? 0,
  });

  return question;
};

// ─────────────────────────────────────────
// UPDATE QUESTION
// ─────────────────────────────────────────
const updateQuestion = async (questionId, userId, updateData) => {
  const question = await Question.findById(questionId).populate('quiz');
  if (!question) throw new ApiError(404, 'Savol topilmadi');

  if (question.quiz.createdBy.toString() !== userId.toString()) {
    throw new ApiError(403, 'Siz bu savolni tahrirlay olmaysiz');
  }

  const updated = await Question.findByIdAndUpdate(
    questionId,
    pick(updateData, QUESTION_UPDATABLE_FIELDS),
    { returnDocument: 'after', runValidators: true }
  );
  return updated;
};

// ─────────────────────────────────────────
// DELETE QUESTION
// ─────────────────────────────────────────
const deleteQuestion = async (questionId, userId) => {
  const question = await Question.findById(questionId).populate('quiz');
  if (!question) throw new ApiError(404, 'Savol topilmadi');

  if (question.quiz.createdBy.toString() !== userId.toString()) {
    throw new ApiError(403, "Siz bu savolni o'chira olmaysiz");
  }

  await question.deleteOne();
};

module.exports = {
  createQuiz,
  getQuizzes,
  getQuizzesMy,
  getQuizById,
  getQuizByIdWithAnswers,
  updateQuiz,
  deleteQuiz,
  addQuestion,
  updateQuestion,
  deleteQuestion,
  getEffectiveMaxAttempts,
  getEffectiveTimeLimit,
  findMatchingTargetGrade,
  buildStudentGradeFilter,
  GRADE_MISMATCH_MESSAGE,
  NOT_ASSIGNED_MESSAGE,
  isTeacherQuiz,
  isAssignedTeacher,
  canManageQuiz,
  getAssignedQuizzes,
  getEffectiveAvailability,
  enrichTargetGrades,
  formatTargetGrades,
};
